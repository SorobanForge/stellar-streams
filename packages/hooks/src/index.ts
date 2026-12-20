import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StreamsClient, WriteOptions } from '@stellar-starter-kit/sdk';
import {
  getStreamStatus,
  type CreateStreamParams,
  type Stream,
  type StreamConfig,
  type StreamStatus,
} from '@stellar-starter-kit/types';
import { dedupeRequest } from './request-cache.js';
import { useContractMutation, type MutationOptions, type MutationResult } from './mutation.js';
import {
  applyOptimistic,
  clearSettledOptimistic,
  notifyOptimisticRefresh,
  pushOptimistic,
  registerOptimisticRefresh,
  rollbackOptimistic,
  settleOptimistic,
  subscribeOptimistic,
} from './optimistic.js';

export * from './splits.js';
export * from './escrow.js';
export * from './token-metadata.js';
// `useEscrow.ts` repeats the `EscrowId` type, so its names are re-exported
// explicitly to keep the barrel free of ambiguous star exports.
export { isEscrowFinal, useEscrow } from './useEscrow.js';
export type { UseEscrowOptions, UseEscrowResult } from './useEscrow.js';
export type { MutationOptions, MutationResult, MutationStatus } from './mutation.js';

/** Tracks browser connectivity as a lightweight proxy for network status. */
export function useStellarNetworkStatus(): boolean {
  const [isOnline, setIsOnline] = useState(true);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return isOnline;
}

/** Any stream id accepted by the `StreamsClient` read and write methods. */
export type StreamId = bigint | number | string;

/** Extra attempts after the first failed refresh. */
const DEFAULT_RETRIES = 2;
/** Delay before the first retry; each further attempt doubles it. */
const DEFAULT_RETRY_DELAY_MS = 500;
/** Upper bound for the exponential backoff delay. */
const DEFAULT_MAX_RETRY_DELAY_MS = 8_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface UseStreamOptions {
  /** Poll interval in milliseconds. `0` (the default) disables polling. */
  pollMs?: number;
  /** Extra fetch attempts after the first failure. Defaults to `2`. */
  retries?: number;
  /** Delay before the first retry. Each further attempt doubles it. Defaults to `500`. */
  retryDelayMs?: number;
  /** Upper bound for the backoff delay. Defaults to `8000`. */
  maxRetryDelayMs?: number;
}

export interface UseStreamResult {
  stream: Stream | null;
  claimable: bigint;
  loading: boolean;
  error: string | null;
  /**
   * `true` while the displayed values come from an earlier successful load —
   * a refresh attempt failed and the hook is backing off, or the retries are
   * exhausted. Cleared by the next successful load, so a UI can show a subtle
   * "reconnecting" hint instead of blanking the stream.
   */
  isStale: boolean;
  /** `true` while interval polling is active (enabled and tab is visible). */
  isPolling: boolean;
  /** Unix timestamp (ms) of the last successful load, or `null` if none yet. */
  lastUpdatedAt: number | null;
  refresh: () => Promise<void>;
}

/**
 * Loads a single stream (and its claimable balance) from a `StreamsClient`,
 * re-fetching whenever the client or id changes, and exposing a `refresh`.
 *
 * Concurrent reads of the same stream are deduplicated: hooks that mount in the
 * same tick with the same client and id share one `getStream` call (and one
 * `claimable` call) instead of each firing their own simulation. `refresh()`
 * bypasses that cache and always performs a fresh read.
 */
/**
 * Whether a stream can no longer change on its own: it was cancelled, or its
 * schedule has ended so everything has vested. Withdrawals still change
 * `withdrawn`, but those come from this app and refresh the stream themselves.
 */
function isFinalStream(stream: Stream | null): boolean {
  if (!stream) return false;
  return stream.cancelled || Date.now() / 1000 >= stream.endTime;
}

export function useStream(
  client: StreamsClient | null,
  id: StreamId | null,
  pollMs?: number,
): UseStreamResult;
export function useStream(
  client: StreamsClient | null,
  id: StreamId | null,
  options?: UseStreamOptions,
): UseStreamResult;
export function useStream(
  client: StreamsClient | null,
  id: StreamId | null,
  options: number | UseStreamOptions = {},
): UseStreamResult {
  const settings: UseStreamOptions = typeof options === 'number' ? { pollMs: options } : options;
  const pollMs = settings.pollMs ?? 0;
  const retries = settings.retries ?? DEFAULT_RETRIES;
  const retryDelayMs = settings.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const maxRetryDelayMs = settings.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;

  const [stream, setStream] = useState<Stream | null>(null);
  const [claimable, setClaimable] = useState<bigint>(0n);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isStale, setIsStale] = useState(false);
  const [isPolling, setIsPolling] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  // Whether the last chain read showed a final stream (cancelled or past its
  // end). Taken from the read, not the optimistic overlay, so a cancel that is
  // rolled back resumes polling.
  const [settled, setSettled] = useState(false);
  const mounted = useRef(true);
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  // Last value read from the chain; pending mutations are overlaid on it.
  const baseRef = useRef<Stream | null>(null);
  const key = id === null ? null : String(id);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /**
   * Reads the stream and its claimable balance. Automatic reads share the
   * in-flight cache; `bypassCache` is used by the manual `refresh()` so a user
   * action never receives a pending value from another component's read.
   */
  const load = useCallback(
    async (bypassCache: boolean) => {
      if (!client || id === null) {
        baseRef.current = null;
        setSettled(false);
        setStream(null);
        setClaimable(0n);
        setError(null);
        setIsStale(false);
        setLastUpdatedAt(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        for (let attempt = 0; ; attempt += 1) {
          try {
            const readStream = () => client.getStream(id);
            const readClaimable = () => client.claimable(id).catch(() => 0n);
            const [nextStream, nextClaimable] = await Promise.all([
              bypassCache
                ? readStream()
                : dedupeRequest(client, `stream:${String(id)}`, readStream),
              bypassCache
                ? readClaimable()
                : dedupeRequest(client, `claimable:${String(id)}`, readClaimable),
            ]);
            if (!mounted.current) return;
            baseRef.current = nextStream;
            setSettled(isFinalStream(nextStream));
            // A fresh read supersedes the optimistic values of settled writes.
            if (key !== null) clearSettledOptimistic(client, key);
            setStream(key === null ? nextStream : applyOptimistic(client, key, nextStream));
            setClaimable(nextClaimable);
            setError(null);
            setIsStale(false);
            setLastUpdatedAt(Date.now());
            return;
          } catch (err) {
            if (!mounted.current) return;
            // Keep the last good value visible while a transient read retries.
            setIsStale(true);
            if (attempt >= retries) {
              setError(err instanceof Error ? err.message : 'Failed to load stream');
              return;
            }
            await sleep(Math.min(retryDelayMs * 2 ** attempt, maxRetryDelayMs));
            if (!mounted.current) return;
          }
        }
      } finally {
        if (mounted.current) setLoading(false);
      }
    },
    [client, id, key, retries, retryDelayMs, maxRetryDelayMs],
  );

  /** Manual refresh: always bypasses the in-flight cache. */
  const refresh = useCallback(() => load(true), [load]);

  useEffect(() => {
    void load(false);
  }, [load]);

  // Re-render whenever a pending mutation changes this stream's overlay.
  useEffect(() => {
    if (!client || key === null) return;
    return subscribeOptimistic(client, key, () => {
      if (!mounted.current) return;
      setStream(applyOptimistic(client, key, baseRef.current));
    });
  }, [client, key]);

  // Let mutations reconcile through this hook's refresh, which bypasses the
  // shared read cache and always sees post-transaction state.
  useEffect(() => {
    if (!client || key === null) return;
    return registerOptimisticRefresh(client, key, refresh);
  }, [client, key, refresh]);

  // Handle polling with visibility awareness
  useEffect(() => {
    // Skip during SSR, when polling is disabled, and once the stream is final:
    // a cancelled or completed stream cannot vest further, so another read
    // would only return the same values. `refresh()` still reads on demand.
    if (
      typeof window === 'undefined' ||
      !pollMs ||
      pollMs <= 0 ||
      !client ||
      id === null ||
      settled
    ) {
      setIsPolling(false);
      return;
    }

    const clearTimer = () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };

    const startPolling = () => {
      clearTimer();
      timerRef.current = setInterval(() => void refresh(), pollMs);
      setIsPolling(true);
    };

    const stopPolling = () => {
      clearTimer();
      setIsPolling(false);
    };

    // Handle visibility changes
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        // Resume polling with immediate refresh
        clearTimer();
        void refresh();
        startPolling();
      } else if (document.visibilityState === 'hidden') {
        // Pause polling when tab is hidden
        stopPolling();
      }
    };

    const isVisible = typeof document === 'undefined' || document.visibilityState !== 'hidden';
    if (isVisible) {
      startPolling();
    } else {
      stopPolling();
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    // Cleanup
    return () => {
      clearTimer();
      if (mounted.current) setIsPolling(false);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [pollMs, refresh, client, id, settled]);

  return { stream, claimable, loading, error, isStale, isPolling, lastUpdatedAt, refresh };
}

export interface UseStreamConfigOptions {
  /** Extra fetch attempts after the first failure. Defaults to `2`. */
  retries?: number;
  /** Delay before the first retry. Each further attempt doubles it. Defaults to `500`. */
  retryDelayMs?: number;
  /** Upper bound for the backoff delay. Defaults to `8000`. */
  maxRetryDelayMs?: number;
}

export interface UseStreamConfigResult {
  /** Protocol config, or `null` before the first load or on an uninitialized contract. */
  config: StreamConfig | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

/**
 * Loads the protocol configuration (admin, treasury and fee) from a
 * `StreamsClient`, re-fetching whenever the client changes and exposing a
 * `refresh`.
 *
 * An uninitialized contract resolves to `config === null` with no error.
 * Concurrent mounts for the same client share one in-flight `getConfig` call
 * through the request cache; `refresh()` bypasses that cache and always
 * performs a fresh read.
 */
export function useStreamConfig(
  client: StreamsClient | null,
  options: UseStreamConfigOptions = {},
): UseStreamConfigResult {
  const retries = options.retries ?? DEFAULT_RETRIES;
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const maxRetryDelayMs = options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;

  const [config, setConfig] = useState<StreamConfig | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(
    async (bypassCache: boolean) => {
      if (!client) {
        setConfig(null);
        setError(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        for (let attempt = 0; ; attempt += 1) {
          try {
            const readConfig = () => client.getConfig();
            const request = bypassCache
              ? readConfig()
              : dedupeRequest(client, 'config', readConfig);
            const nextConfig = await request;
            if (!mounted.current) return;
            setConfig(nextConfig);
            setError(null);
            return;
          } catch (err) {
            if (!mounted.current) return;
            if (attempt >= retries) {
              setError(err instanceof Error ? err.message : 'Failed to load stream config');
              return;
            }
            await sleep(Math.min(retryDelayMs * 2 ** attempt, maxRetryDelayMs));
            if (!mounted.current) return;
          }
        }
      } finally {
        if (mounted.current) setLoading(false);
      }
    },
    [client, retries, retryDelayMs, maxRetryDelayMs],
  );

  /** Manual refresh: always bypasses the in-flight cache. */
  const refresh = useCallback(() => load(true), [load]);

  useEffect(() => {
    void load(false);
  }, [load]);

  return { config, loading, error, refresh };
}

export type StreamMutationOptions = MutationOptions;
export type StreamMutationResult<TArgs extends unknown[]> = MutationResult<TArgs>;

/** Arguments of {@link useCreateStream}'s `create` (and `mutate`). */
export type CreateStreamArgs = [params: CreateStreamParams, controlOptions?: StreamControlOptions];

/** What {@link useCreateStream} returns: the shared mutation state, plus `create` and `result`. */
export interface UseCreateStreamResult extends StreamMutationResult<CreateStreamArgs> {
  /**
   * Opens the stream. The same function as `mutate`: resolves to the confirmed
   * `{ hash }`, or to `null` when the call was skipped or failed. Pass
   * `{ signal }` to abort the wallet prompt, submission and confirmation poll.
   */
  create: StreamMutationResult<CreateStreamArgs>['mutate'];
  /** The confirmed result of the last successful create; `null` otherwise. */
  result: { hash: string } | null;
}

/**
 * Creates a stream, exposing the pending/success/error state to the caller.
 *
 * It follows the shape of the other stream mutations: one call in flight at a
 * time, a typed contract failure's code in `errorCode` (e.g.
 * `'INVALID_SCHEDULE'`), and an optional `{ signal }` that aborts the call. A
 * create that settles after the component unmounts updates nothing.
 */
export function useCreateStream(
  client: StreamsClient | null,
  options: StreamMutationOptions = {},
): UseCreateStreamResult {
  const run = useCallback(
    (streams: StreamsClient, params: CreateStreamParams, controlOptions?: StreamControlOptions) =>
      controlOptions ? streams.createStream(params, controlOptions) : streams.createStream(params),
    [],
  );
  const mutation = useContractMutation<StreamsClient, CreateStreamArgs>(client, run, options);
  const { hash, status } = mutation;
  const result = useMemo(
    () => (status === 'success' && hash !== null ? { hash } : null),
    [hash, status],
  );
  return { ...mutation, create: mutation.mutate, result };
}

/** Amount being withdrawn, in the token's smallest unit. */
export type WithdrawAmount = bigint | number | string;

/** Per-call options for the sender controls (pause and resume). */
export interface StreamControlOptions {
  /** Aborts the wallet prompt, submission, and confirmation poll for this call. */
  signal?: AbortSignal;
}

/**
 * Per-call write options for a withdrawal: abort signal, fee and fee ceiling.
 * `simulateOnly` is left out, since a hook call always submits.
 */
export type StreamWriteOptions = Omit<WriteOptions, 'simulateOnly'>;

/** Arguments of {@link useWithdrawStream}'s `mutate`. */
export type WithdrawStreamArgs = [
  id: StreamId,
  amount?: WithdrawAmount,
  writeOptions?: StreamWriteOptions,
];

/** What a confirmed withdrawal leaves behind. */
export interface WithdrawStreamOutcome {
  /** Hash of the confirmed transaction. */
  hash: string;
  /**
   * The amount passed to `mutate`, in the token's smallest unit, or `null` when
   * none was passed (the contract then withdrew whatever had vested).
   */
  amount: bigint | null;
}

export interface WithdrawStreamResult extends StreamMutationResult<WithdrawStreamArgs> {
  /** The last confirmed withdrawal, or `null` before one succeeds (and after `reset`). */
  result: WithdrawStreamOutcome | null;
}

/**
 * Withdraws the vested balance of a stream to its recipient.
 *
 * When the withdrawn `amount` is supplied, the change is applied optimistically:
 * every mounted `useStream` for the id shows the new `withdrawn` value
 * immediately. A confirmed transaction triggers a refetch before the optimistic
 * value is dropped; a failed one rolls the display back. Concurrent mutations
 * keep independent overlays, so a failing withdraw cannot undo a cancel (or
 * vice versa).
 */
export function useWithdrawStream(
  client: StreamsClient | null,
  options: StreamMutationOptions = {},
): WithdrawStreamResult {
  // The amount of the call in flight (or last confirmed), kept for `result`.
  const [withdrawing, setWithdrawing] = useState<bigint | null>(null);
  const run = useCallback(
    async (
      streams: StreamsClient,
      id: StreamId,
      amount?: WithdrawAmount,
      writeOptions?: StreamWriteOptions,
    ) => {
      const key = String(id);
      let opId: number | null = null;
      let delta: bigint | null = null;
      if (amount !== undefined) {
        try {
          delta = BigInt(amount);
        } catch {
          // An unparseable amount only skips the optimistic update, not the write.
          delta = null;
        }
      }
      setWithdrawing(delta);
      if (delta !== null) {
        const added = delta;
        opId = pushOptimistic(streams, key, (stream) => ({
          withdrawn: (BigInt(stream.withdrawn) + added).toString(),
        }));
      }

      try {
        const result = writeOptions
          ? await streams.withdraw(id, writeOptions)
          : await streams.withdraw(id);
        if (opId !== null) {
          settleOptimistic(streams, key, opId);
          void notifyOptimisticRefresh(streams, key);
        }
        return result;
      } catch (err) {
        if (opId !== null) rollbackOptimistic(streams, key, opId);
        throw err;
      }
    },
    [],
  );
  const mutation = useContractMutation<StreamsClient, WithdrawStreamArgs>(client, run, options);
  const { hash, status } = mutation;
  const result = useMemo(
    () => (status === 'success' && hash !== null ? { hash, amount: withdrawing } : null),
    [hash, status, withdrawing],
  );
  return { ...mutation, result };
}

/**
 * Cancels a stream, refunding the unvested balance to its sender.
 *
 * The stream is marked `cancelled` optimistically in every mounted
 * `useStream` for the id, then reconciled by a refetch on success or rolled
 * back on failure.
 */
export function useCancelStream(
  client: StreamsClient | null,
  options: StreamMutationOptions = {},
): StreamMutationResult<[StreamId]> {
  const run = useCallback(async (streams: StreamsClient, id: StreamId) => {
    const key = String(id);
    const opId = pushOptimistic(streams, key, () => ({ cancelled: true }));
    try {
      const result = await streams.cancel(id);
      settleOptimistic(streams, key, opId);
      void notifyOptimisticRefresh(streams, key);
      return result;
    } catch (err) {
      rollbackOptimistic(streams, key, opId);
      throw err;
    }
  }, []);
  return useContractMutation<StreamsClient, [StreamId]>(client, run, options);
}

/** A stream total accepted by `reduce_stream`, in the token's smallest unit. */
export type StreamTotal = bigint | number | string;

/** Inputs for `reduce_stream`: the stream to shrink and its new total. */
export interface ReduceStreamParams {
  /** Stream whose total should be reduced. */
  id: StreamId;
  /** New total, in the token's smallest unit. Must not be negative. */
  newTotal: StreamTotal;
}

/**
 * The `reduce_stream` write the hook uses. The SDK does not expose it yet, so
 * the hook is typed structurally (like the split hooks): a client whose
 * `reduceStream(id, newTotal)` submits the transaction satisfies it, and a
 * future `StreamsClient.reduceStream` needs no change here.
 */
export interface ReduceStreamsClientLike {
  reduceStream(id: StreamId, newTotal: bigint): Promise<{ hash: string }>;
}

/**
 * Partially cancels a stream by lowering its total without cancelling it.
 *
 * Only the stream's sender may reduce it, and the contract rejects a total
 * below what has already vested (`ReductionBelowVested`) or one that is not a
 * reduction (`InvalidReduction`); the hook leaves those decisions to the
 * contract. It only refuses a negative total locally, which cannot be a valid
 * amount and should never reach the network.
 *
 * While the write is in flight, every mounted `useStream` for the id shows the
 * new `totalAmount`. A confirmed transaction refetches those readers before the
 * optimistic value is dropped, and a failed one rolls the display back.
 */
export function useReduceStream(
  client: ReduceStreamsClientLike | null,
  options: StreamMutationOptions = {},
): StreamMutationResult<[ReduceStreamParams]> {
  const run = useCallback(async (streams: ReduceStreamsClientLike, params: ReduceStreamParams) => {
    let newTotal: bigint;
    try {
      newTotal = BigInt(params.newTotal);
    } catch {
      throw new Error('Stream total must be a whole number of base units');
    }
    if (newTotal < 0n) {
      throw new Error('Stream total cannot be negative');
    }

    const key = String(params.id);
    const opId = pushOptimistic(streams, key, () => ({ totalAmount: newTotal.toString() }));
    try {
      const result = await streams.reduceStream(params.id, newTotal);
      settleOptimistic(streams, key, opId);
      void notifyOptimisticRefresh(streams, key);
      return result;
    } catch (err) {
      rollbackOptimistic(streams, key, opId);
      throw err;
    }
  }, []);
  return useContractMutation<ReduceStreamsClientLike, [ReduceStreamParams]>(client, run, options);
}

/**
 * Pauses accrual for a stream. Only the sender can authorize it.
 *
 * The stream is marked paused optimistically in every mounted
 * `useStream` for the id, then reconciled by a refetch on success or rolled
 * back on failure.
 */
export function usePauseStream(
  client: StreamsClient | null,
  options: StreamMutationOptions = {},
): StreamMutationResult<[StreamId, controlOptions?: StreamControlOptions]> {
  const run = useCallback(
    async (streams: StreamsClient, id: StreamId, controlOptions?: StreamControlOptions) => {
      const key = String(id);
      const now = Math.floor(Date.now() / 1000);
      const opId = pushOptimistic(streams, key, () => ({ pausedAt: now }));
      try {
        const result = controlOptions
          ? await streams.pause(id, controlOptions)
          : await streams.pause(id);
        settleOptimistic(streams, key, opId);
        void notifyOptimisticRefresh(streams, key);
        return result;
      } catch (err) {
        rollbackOptimistic(streams, key, opId);
        throw err;
      }
    },
    [],
  );
  return useContractMutation<StreamsClient, [StreamId, controlOptions?: StreamControlOptions]>(
    client,
    run,
    options,
  );
}

/**
 * Resumes accrual for a stream. Only the sender can authorize it.
 *
 * The stream is marked resumed optimistically in every mounted
 * `useStream` for the id, then reconciled by a refetch on success or rolled
 * back on failure.
 */
export function useResumeStream(
  client: StreamsClient | null,
  options: StreamMutationOptions = {},
): StreamMutationResult<[StreamId, controlOptions?: StreamControlOptions]> {
  const run = useCallback(
    async (streams: StreamsClient, id: StreamId, controlOptions?: StreamControlOptions) => {
      const key = String(id);
      const now = Math.floor(Date.now() / 1000);
      const opId = pushOptimistic(streams, key, (stream) => {
        const added = stream.pausedAt ? Math.max(0, now - stream.pausedAt) : 0;
        return {
          pausedAt: null,
          totalPaused: (stream.totalPaused ?? 0) + added,
        };
      });
      try {
        const result = controlOptions
          ? await streams.resume(id, controlOptions)
          : await streams.resume(id);
        settleOptimistic(streams, key, opId);
        void notifyOptimisticRefresh(streams, key);
        return result;
      } catch (err) {
        rollbackOptimistic(streams, key, opId);
        throw err;
      }
    },
    [],
  );
  return useContractMutation<StreamsClient, [StreamId, controlOptions?: StreamControlOptions]>(
    client,
    run,
    options,
  );
}

/** Arguments for {@link useTopUpStream}. */
export interface TopUpStreamArgs {
  /** Stream id as `bigint`, `number`, or decimal string. */
  id: StreamId;
  /** Amount to add, in the token's smallest unit, as a positive integer. */
  amount: TopUpAmount;
}

/** A top-up amount in the token's smallest unit. */
export type TopUpAmount = bigint | number | string;

/** Alias for {@link TopUpStreamArgs}, kept for earlier callers. */
export type TopUpStreamParams = TopUpStreamArgs;

/**
 * Adds funds to a stream, extending its schedule at the current payment rate.
 *
 * Only the stream's sender may top it up, and the contract rejects a cancelled
 * or completed stream (`ALREADY_CANCELLED`, `STREAM_COMPLETED`) or an amount
 * that would overflow (`AMOUNT_OVERFLOW`). Those decisions stay in the
 * contract; the hook only rejects a non-positive or non-integer amount locally,
 * which can never be a valid top-up and should not open a wallet prompt.
 *
 * A confirmed transaction asks every mounted `useStream` for the id to refetch
 * so the new total and end date appear without waiting for a poll. There is no
 * optimistic total: the new total depends on the contract's rounding.
 */
export function useTopUpStream(
  client: StreamsClient | null,
  options: StreamMutationOptions = {},
): StreamMutationResult<[TopUpStreamArgs]> {
  const run = useCallback(async (streams: StreamsClient, params: TopUpStreamArgs) => {
    let amount: bigint;
    const message = `Must be a positive integer greater than zero, in the token's smallest unit, got: ${String(params.amount)}`;
    try {
      amount = BigInt(params.amount);
    } catch {
      throw new Error(message);
    }
    if (amount <= 0n) {
      throw new Error(message);
    }

    const result = await streams.topUp(params.id, amount);
    void notifyOptimisticRefresh(streams, String(params.id));
    return result;
  }, []);
  return useContractMutation<StreamsClient, [TopUpStreamArgs]>(client, run, options);
}

export interface UseStreamsResult {
  /** Streams involving the address, or an empty array while loading / unsupported. */
  streams: Stream[];
  loading: boolean;
  error: string | null;
  /** Re-run the listing, e.g. after creating or cancelling a stream. */
  refresh: () => Promise<void>;
  /** Next cursor to fetch, if available. */
  cursor?: string;
  /** Whether there is a next page to fetch. */
  hasMore: boolean;
  /** Fetch the next page of streams using cursor. */
  loadMore: () => Promise<void>;
  /** Whether a loadMore call is in flight. */
  loadingMore: boolean;
}

/**
 * Parameters the SDK's `listStreams` accepts. `signal` is optional so older SDK
 * builds that do not support cancellation can still be called.
 */
export interface ListStreamsParams {
  /** Account whose sender/recipient streams should be returned. */
  address: string;
  /** First ledger to scan; the SDK documents its own default. */
  startLedger?: number;
  /** Number of events to request per RPC page. */
  pageSize?: number;
  /** Cancels the in-flight RPC scan when the hook unmounts or the address changes. */
  signal?: AbortSignal;
}

/** Structural view of the listing method the SDK exposes. */
type StreamsLister = {
  listStreams?: (
    params: ListStreamsParams,
  ) => Promise<Stream[] | { streams: Stream[]; cursor?: string }>;
};

/**
 * Loads the streams that involve `address` (sender or recipient) through the
 * SDK's `listStreams`, re-fetching whenever the client or address changes.
 *
 * The SDK result is either the current `{ streams, cursor }` page or the legacy
 * bare array; both are accepted. If the method is unavailable, `useStreams`
 * degrades gracefully: it returns an empty `streams` array,
 * `loading: false`, and no error instead of throwing.
 *
 * An empty result (a valid address with no streams) also resolves to an empty
 * array with no error. In-flight work is aborted on unmount and whenever the
 * address or client changes, so a stale response can never overwrite newer
 * state.
 */
/** Options for {@link useStreams}. */
export interface UseStreamsOptions {
  /**
   * Return only streams in this status (`'scheduled'`, `'streaming'`,
   * `'completed'` or `'cancelled'`), as `getStreamStatus` derives it from the
   * normalized stream. Omit it for every stream.
   */
  status?: StreamStatus;
  /**
   * The clock the status is judged by, in Unix seconds. Defaults to now; pass
   * one to keep a filtered list stable in tests or snapshots.
   */
  now?: () => number;
}

const nowInSeconds = () => Math.floor(Date.now() / 1000);

export function useStreams(
  client: StreamsClient | null,
  address: string | null | undefined,
  options: UseStreamsOptions = {},
): UseStreamsResult {
  const { status, now = nowInSeconds } = options;
  const [streams, setStreams] = useState<Stream[]>([]);
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  /** Monotonic token: only the latest request may commit state. */
  const requestId = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const refresh = useCallback(async () => {
    const request = ++requestId.current;
    abortRef.current?.abort();
    abortRef.current = null;

    setCursor(undefined);
    setHasMore(false);

    if (!client || !address) {
      setStreams([]);
      setError(null);
      setLoading(false);
      return;
    }

    const listStreams = (client as StreamsClient & StreamsLister).listStreams;
    if (typeof listStreams !== 'function') {
      // The SDK listing API (issue #94) has not shipped yet. An empty list is a
      // safer degradation than an error banner on a dashboard that works.
      setStreams([]);
      setError(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);

    try {
      const found = await listStreams.call(client, { address, signal: controller.signal });
      if (!mounted.current || request !== requestId.current || controller.signal.aborted) return;
      const fetchedStreams = Array.isArray(found) ? found : found.streams;
      const nextCursor = Array.isArray(found) ? undefined : found.cursor;
      setStreams(fetchedStreams);
      setCursor(nextCursor);
      setHasMore(Boolean(nextCursor && nextCursor.length > 0));
    } catch (err) {
      // An aborted request is not an error: the component unmounted or the
      // address changed while it was in flight.
      if (!mounted.current || request !== requestId.current || controller.signal.aborted) return;
      setStreams([]);
      setCursor(undefined);
      setHasMore(false);
      setError(err instanceof Error ? err.message : 'Failed to load streams');
    } finally {
      if (mounted.current && request === requestId.current) setLoading(false);
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, [client, address]);

  const loadMore = useCallback(async () => {
    if (!client || !address || !cursor || loadingMore || loading) return;
    const request = requestId.current;

    const listStreams = (client as StreamsClient & StreamsLister).listStreams;
    if (typeof listStreams !== 'function') return;

    setLoadingMore(true);
    try {
      const found = await listStreams.call(client, { address, cursor });
      if (!mounted.current || request !== requestId.current) return;
      const nextStreams = Array.isArray(found) ? found : found.streams;
      const nextCursor = Array.isArray(found) ? undefined : found.cursor;

      setStreams((prev) => {
        const existingIds = new Set(prev.map((s) => s.id));
        const newItems = nextStreams.filter((s) => !existingIds.has(s.id));
        return [...prev, ...newItems];
      });
      setCursor(nextCursor);
      setHasMore(Boolean(nextCursor && nextCursor.length > 0 && nextStreams.length > 0));
    } catch (err) {
      if (!mounted.current || request !== requestId.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load more streams');
    } finally {
      if (mounted.current && request === requestId.current) setLoadingMore(false);
    }
  }, [client, address, cursor, loadingMore, loading]);

  useEffect(() => {
    void refresh();
    return () => {
      // Invalidate and abort the request when the address/client changes or the
      // component unmounts.
      requestId.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [refresh]);

  // The filter applies to what is shown only. Paging (cursor, hasMore,
  // loadMore) follows the unfiltered pages, so a page with no stream in the
  // status still leads on to the next one.
  const shown = useMemo(
    () =>
      status === undefined
        ? streams
        : streams.filter((stream) => getStreamStatus(stream, now()) === status),
    [streams, status, now],
  );

  return { streams: shown, loading, loadingMore, hasMore, cursor, error, refresh, loadMore };
}
