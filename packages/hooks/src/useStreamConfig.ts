import { useCallback, useEffect, useRef, useState } from 'react';
import type { StreamsClient } from '@stellar-starter-kit/sdk';
import type { StreamConfig } from '@stellar-starter-kit/types';

export interface UseStreamConfigOptions {
  /** Extra fetch attempts after the first failure. Defaults to `2`. */
  retries?: number;
  /** Delay before the first retry. Each further attempt doubles it. Defaults to `500`. */
  retryDelayMs?: number;
  /** Upper bound for the backoff delay. Defaults to `8000`. */
  maxRetryDelayMs?: number;
}

export interface UseStreamConfigResult {
  /** Admin, treasury and fee, or `null` before the first read and for an uninitialized contract. */
  config: StreamConfig | null;
  loading: boolean;
  error: string | null;
  /** Reads the config again, bypassing the cache, and updates it for later readers. */
  refresh: () => Promise<void>;
}

const DEFAULT_RETRIES = 0;
const DEFAULT_RETRY_DELAY_MS = 500;
const DEFAULT_MAX_RETRY_DELAY_MS = 8000;

async function fetchConfigWithRetry(
  client: StreamsClient,
  retries: number,
  retryDelayMs: number,
  maxRetryDelayMs: number,
): Promise<StreamConfig | null> {
  let attempt = 0;
  while (true) {
    try {
      return await client.getConfig();
    } catch (err) {
      if (attempt >= retries) throw err;
      const delay = Math.min(retryDelayMs * 2 ** attempt, maxRetryDelayMs);
      attempt += 1;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

/**
 * The protocol config each client has read, one promise per client. A
 * deployed contract's config changes only through an admin call, so every
 * `useStreamConfig` for a client shares one read, including ones that mount
 * later. A failed read is dropped, so the next reader tries again.
 */
let configCache = new WeakMap<StreamsClient, Promise<StreamConfig | null>>();

function readConfig(
  client: StreamsClient,
  fresh: boolean,
  retries: number,
  retryDelayMs: number,
  maxRetryDelayMs: number,
): Promise<StreamConfig | null> {
  const cached = fresh ? undefined : configCache.get(client);
  if (cached) return cached;
  const pending = fetchConfigWithRetry(client, retries, retryDelayMs, maxRetryDelayMs);
  configCache.set(client, pending);
  pending.catch(() => {
    if (configCache.get(client) === pending) configCache.delete(client);
  });
  return pending;
}

/** Forgets every cached config. For tests, so one test's read never serves another. */
export function clearStreamConfigCache(): void {
  configCache = new WeakMap();
}

/**
 * Reads the stream contract's protocol config: who administers it, where fees
 * go, and the fee in basis points.
 *
 * Every component that calls it with the same client shares one RPC read, so
 * a page and its header can both ask without paying twice. `config` is `null`
 * while loading and when the contract has not been initialized yet; the
 * latter is not an error.
 */
export function useStreamConfig(
  client: StreamsClient | null,
  options: UseStreamConfigOptions = {},
): UseStreamConfigResult {
  const retries = options.retries ?? DEFAULT_RETRIES;
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const maxRetryDelayMs = options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;
  const [config, setConfig] = useState<StreamConfig | null>(null);
  const [loading, setLoading] = useState(client !== null);
  const [error, setError] = useState<string | null>(null);
  /** Only the latest load may commit state. */
  const request = useRef(0);

  const load = useCallback(
    async (fresh: boolean) => {
      const id = ++request.current;
      if (!client) {
        setConfig(null);
        setError(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const next = await readConfig(client, fresh, retries, retryDelayMs, maxRetryDelayMs);
        if (id !== request.current) return;
        setConfig(next);
      } catch (err) {
        if (id !== request.current) return;
        setConfig(null);
        setError(err instanceof Error ? err.message : 'Failed to load the stream config');
      } finally {
        if (id === request.current) setLoading(false);
      }
    },
    [client, retries, retryDelayMs, maxRetryDelayMs],
  );

  useEffect(() => {
    void load(false);
    return () => {
      // Unmounted or the client changed: whatever is in flight commits nothing.
      request.current += 1;
    };
  }, [load]);

  const refresh = useCallback(() => load(true), [load]);

  return { config, loading, error, refresh };
}
