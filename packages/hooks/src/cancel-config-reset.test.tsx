import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StreamsClient } from '@stellar-starter-kit/sdk';
import type { StreamConfig } from '@stellar-starter-kit/types';
import { useCancelStream, useStreamConfig } from './index';
import { clearStreamConfigCache } from './useStreamConfig';

/** A promise plus its settlers, so a test can hold a call in flight. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (reason: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A rejection shaped like the SDK's `StreamsError`, without importing the built package. */
function streamsError(message: string, code: string, contractCode: number): Error {
  return Object.assign(new Error(message), { name: 'StreamsError', code, contractCode });
}

describe('useCancelStream (#566)', () => {
  it('cancels a stream and reports the confirmed hash in the shared mutation shape', async () => {
    const cancel = vi.fn().mockResolvedValue({ hash: 'tx-cancel' });
    const client = { cancel } as unknown as StreamsClient;

    const { result } = renderHook(() => useCancelStream(client));
    expect(Object.keys(result.current).sort()).toEqual(
      ['error', 'errorCode', 'hash', 'mutate', 'reset', 'status'].sort(),
    );

    await act(async () => {
      await result.current.mutate(9);
    });

    expect(cancel).toHaveBeenCalledWith(9);
    expect(result.current).toMatchObject({ status: 'success', hash: 'tx-cancel', error: null });
  });

  it('passes the abort signal to the client so the pending call can be cancelled', async () => {
    const controller = new AbortController();
    const cancel = vi.fn(
      (_id: unknown, opts: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          opts.signal.addEventListener('abort', () =>
            reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })),
          );
        }),
    );
    const client = { cancel } as unknown as StreamsClient;

    const { result } = renderHook(() => useCancelStream(client));
    let pending!: Promise<{ hash: string } | null>;
    act(() => {
      pending = result.current.mutate(9, { signal: controller.signal });
    });
    expect(cancel).toHaveBeenCalledWith(9, { signal: controller.signal });

    await act(async () => {
      controller.abort();
      await pending;
    });

    expect(result.current.status).toBe('error');
    expect(result.current.error).toBe('The operation was aborted');
  });

  it('surfaces an AlreadyCancelled contract error by its code', async () => {
    const cancel = vi
      .fn()
      .mockRejectedValue(streamsError('Stream already cancelled', 'ALREADY_CANCELLED', 5));
    const client = { cancel } as unknown as StreamsClient;

    const { result } = renderHook(() => useCancelStream(client));
    await act(async () => {
      await expect(result.current.mutate(9)).resolves.toBeNull();
    });

    expect(result.current.status).toBe('error');
    expect(result.current.errorCode).toBe('ALREADY_CANCELLED');
    expect(result.current.hash).toBeNull();
  });
});

describe('mutation state follows resetKey (#569)', () => {
  it('clears the error and hash when the key changes after a failure', async () => {
    const cancel = vi.fn().mockRejectedValue(new Error('Stream already cancelled'));
    const client = { cancel } as unknown as StreamsClient;

    const { result, rerender } = renderHook(
      ({ id }: { id: string }) => useCancelStream(client, { resetKey: id }),
      { initialProps: { id: '1' } },
    );
    await act(async () => {
      await result.current.mutate('1');
    });
    expect(result.current.error).toBe('Stream already cancelled');

    rerender({ id: '2' });

    expect(result.current).toMatchObject({
      status: 'idle',
      error: null,
      errorCode: null,
      hash: null,
    });
  });

  it('clears a success too', async () => {
    const cancel = vi.fn().mockResolvedValue({ hash: 'tx-1' });
    const client = { cancel } as unknown as StreamsClient;

    const { result, rerender } = renderHook(
      ({ id }: { id: string }) => useCancelStream(client, { resetKey: id }),
      { initialProps: { id: '1' } },
    );
    await act(async () => {
      await result.current.mutate('1');
    });
    expect(result.current.hash).toBe('tx-1');

    rerender({ id: '2' });
    expect(result.current.hash).toBeNull();
    expect(result.current.status).toBe('idle');
  });

  it('ignores a call for the old key that settles after the switch', async () => {
    const first = deferred<{ hash: string }>();
    const cancel = vi.fn(() => first.promise);
    const client = { cancel } as unknown as StreamsClient;
    const onError = vi.fn();

    const { result, rerender } = renderHook(
      ({ id }: { id: string }) => useCancelStream(client, { resetKey: id, onError }),
      { initialProps: { id: '1' } },
    );
    let pending!: Promise<{ hash: string } | null>;
    act(() => {
      pending = result.current.mutate('1');
    });
    expect(result.current.status).toBe('pending');

    rerender({ id: '2' });
    expect(result.current.status).toBe('idle');

    await act(async () => {
      first.reject(new Error('Stream already cancelled'));
      await pending;
    });

    // The old stream's failure belongs to the old stream: nothing changed here.
    expect(result.current).toMatchObject({ status: 'idle', error: null });
    expect(onError).not.toHaveBeenCalled();
  });

  it('lets a call for the new key start while the old one is still in flight', async () => {
    const first = deferred<{ hash: string }>();
    const cancel = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce({ hash: 'tx-2' });
    const client = { cancel } as unknown as StreamsClient;

    const { result, rerender } = renderHook(
      ({ id }: { id: string }) => useCancelStream(client, { resetKey: id }),
      { initialProps: { id: '1' } },
    );
    act(() => {
      void result.current.mutate('1');
    });
    rerender({ id: '2' });

    await act(async () => {
      await result.current.mutate('2');
    });
    expect(result.current.hash).toBe('tx-2');

    await act(async () => {
      first.resolve({ hash: 'tx-1' });
      await first.promise;
    });
    expect(result.current.hash).toBe('tx-2');
  });
});

describe('useStreamConfig (#568)', () => {
  afterEach(() => {
    clearStreamConfigCache();
  });

  const config: StreamConfig = {
    admin: 'GADMIN',
    treasury: 'GTREASURY',
    feeBps: 25,
  } as StreamConfig;

  function Reader({ client, name }: { client: StreamsClient; name: string }) {
    const { config: value, loading, error } = useStreamConfig(client);
    return (
      <p data-testid={name}>
        {loading ? 'loading' : error ? `error: ${error}` : value ? `fee ${value.feeBps}` : 'none'}
      </p>
    );
  }

  it('shares one RPC read between two consumers in one render tree', async () => {
    const getConfig = vi.fn().mockResolvedValue(config);
    const client = { getConfig } as unknown as StreamsClient;

    render(
      <>
        <Reader client={client} name="header" />
        <Reader client={client} name="page" />
      </>,
    );

    await waitFor(() => expect(screen.getByTestId('header').textContent).toBe('fee 25'));
    expect(screen.getByTestId('page').textContent).toBe('fee 25');
    expect(getConfig).toHaveBeenCalledTimes(1);
  });

  it('returns config, loading and error', async () => {
    const getConfig = vi.fn().mockResolvedValue(config);
    const client = { getConfig } as unknown as StreamsClient;

    const { result } = renderHook(() => useStreamConfig(client));
    expect(result.current.loading).toBe(true);

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.config).toEqual(config);
    expect(result.current.error).toBeNull();
  });

  it('treats a null config from an uninitialized contract as no config, not an error', async () => {
    const getConfig = vi.fn().mockResolvedValue(null);
    const client = { getConfig } as unknown as StreamsClient;

    const { result } = renderHook(() => useStreamConfig(client));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.config).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it('reports a failed read and retries it on the next mount', async () => {
    const getConfig = vi
      .fn()
      .mockRejectedValueOnce(new Error('RPC down'))
      .mockResolvedValueOnce(config);
    const client = { getConfig } as unknown as StreamsClient;

    const first = renderHook(() => useStreamConfig(client));
    await waitFor(() => expect(first.result.current.error).toBe('RPC down'));
    first.unmount();

    const second = renderHook(() => useStreamConfig(client));
    await waitFor(() => expect(second.result.current.config).toEqual(config));
    expect(getConfig).toHaveBeenCalledTimes(2);
  });

  it('reads again on refresh', async () => {
    const getConfig = vi
      .fn()
      .mockResolvedValueOnce(config)
      .mockResolvedValueOnce({ ...config, feeBps: 50 });
    const client = { getConfig } as unknown as StreamsClient;

    const { result } = renderHook(() => useStreamConfig(client));
    await waitFor(() => expect(result.current.config?.feeBps).toBe(25));

    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.config?.feeBps).toBe(50);
  });

  it('returns no config and no read without a client', () => {
    const { result } = renderHook(() => useStreamConfig(null));

    expect(result.current).toMatchObject({ config: null, loading: false, error: null });
  });
});
