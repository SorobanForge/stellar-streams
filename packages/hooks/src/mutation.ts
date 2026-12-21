import { useCallback, useEffect, useRef, useState } from 'react';

/** Lifecycle of a single mutation. */
export type MutationStatus = 'idle' | 'pending' | 'success' | 'error';

export interface MutationOptions {
  /** Called once the transaction confirms, with its hash. */
  onSuccess?: (result: { hash: string }) => void;
  /** Called on failure, with the same message exposed as `error`. */
  onError?: (message: string) => void;
  /**
   * What the mutation is about, e.g. the stream id a page shows. When it
   * changes, the hook returns to `idle` (clearing `error`, `errorCode` and
   * `hash`), so an error for one stream is never shown on another. A call still
   * in flight for the previous value settles without touching the state or
   * calling back, and a new call may start at once.
   */
  resetKey?: unknown;
}

export interface MutationResult<TArgs extends unknown[]> {
  /**
   * Submits the mutation. Resolves to the confirmed `{ hash }`, or to `null`
   * when the call was skipped (no client, or another mutation is already in
   * flight) or when it failed — failures surface through `error` and `status`.
   */
  mutate: (...args: TArgs) => Promise<{ hash: string } | null>;
  status: MutationStatus;
  error: string | null;
  /**
   * Stable identifier carried by the failure, e.g. `EscrowError.code`
   * (`'UNAUTHORIZED_OPERATION'`) or `StreamsError.code` (`'ALREADY_CANCELLED'`).
   * `null` when the failure did not expose a string `code`, so a UI can branch
   * on the contract outcome without parsing the message.
   */
  errorCode: string | null;
  /** Hash of the last confirmed transaction; cleared by `reset`. */
  hash: string | null;
  /** Returns the hook to `idle` and clears `error` and `hash`. */
  reset: () => void;
}

export type MutationRunner<TClient extends object, TArgs extends unknown[]> = (
  client: TClient,
  ...args: TArgs
) => Promise<{ hash: string }>;

/**
 * Reads the stable code a typed contract error exposes. The SDK's
 * `StreamsError` and `EscrowError` both set a string `code`, so the state
 * machine can carry it without depending on either class.
 */
function errorCodeOf(err: unknown): string | null {
  if (typeof err !== 'object' || err === null) return null;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && code.length > 0 ? code : null;
}

/**
 * Shared state machine behind every mutation hook: one call in flight per hook
 * instance, a single `status`, and the confirmed hash. A second call while a
 * mutation is pending is a documented no-op resolving to `null`.
 */
export function useContractMutation<TClient extends object, TArgs extends unknown[]>(
  client: TClient | null,
  run: MutationRunner<TClient, TArgs> | null,
  options: MutationOptions,
): MutationResult<TArgs> {
  const [status, setStatus] = useState<MutationStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [hash, setHash] = useState<string | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  // Bumped whenever `resetKey` changes: a call started under an older value
  // must not write its outcome over the new key's state.
  const generation = useRef(0);
  const [currentKey, setCurrentKey] = useState<unknown>(options.resetKey);
  if (!Object.is(currentKey, options.resetKey)) {
    // Adjusting state while rendering, as React recommends for "reset when a
    // prop changes": the stale error never reaches the screen.
    setCurrentKey(options.resetKey);
    setStatus('idle');
    setError(null);
    setErrorCode(null);
    setHash(null);
  }

  useEffect(() => {
    generation.current += 1;
    inFlight.current = false;
  }, [currentKey]);
  // Read through a ref so `mutate` keeps a stable identity even when a caller
  // passes inline arrow functions.
  const callbacks = useRef(options);

  useEffect(() => {
    callbacks.current = options;
  }, [options]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const mutate = useCallback(
    async (...args: TArgs): Promise<{ hash: string } | null> => {
      if (!client || !run || inFlight.current) return null;

      inFlight.current = true;
      const started = generation.current;
      // Still current: mounted, and no `resetKey` change since the call began.
      const current = () => mounted.current && generation.current === started;
      setStatus('pending');
      setError(null);
      setErrorCode(null);
      setHash(null);
      try {
        const result = await run(client, ...args);
        // A transaction that settles after unmount, or after the caller moved
        // on to another `resetKey`, has no UI left to update; ignore it rather
        // than writing state or firing another component's callback late.
        if (current()) {
          setHash(result.hash);
          setStatus('success');
          callbacks.current.onSuccess?.(result);
        }
        return result;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Transaction failed';
        const code = errorCodeOf(err);
        if (current()) {
          setError(message);
          setErrorCode(code);
          setStatus('error');
          callbacks.current.onError?.(message);
        }
        return null;
      } finally {
        if (generation.current === started) inFlight.current = false;
      }
    },
    [client, run],
  );

  const reset = useCallback(() => {
    setStatus('idle');
    setError(null);
    setErrorCode(null);
    setHash(null);
  }, []);

  return { mutate, status, error, errorCode, hash, reset };
}
