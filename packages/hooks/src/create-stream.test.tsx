import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { StreamsClient } from '@stellar-starter-kit/sdk';
import type { ContractId, CreateStreamParams } from '@stellar-starter-kit/types';
import { useCreateStream } from './index';

/** A promise plus its resolver, so a test can hold a create in flight. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** A rejection shaped like the SDK's `StreamsError`, without importing the built package. */
function streamsError(message: string, code: string): Error {
  return Object.assign(new Error(message), { name: 'StreamsError', contractCode: 7, code });
}

const params: CreateStreamParams = {
  sender: 'GSENDER',
  recipient: 'GRECIPIENT',
  token: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC' as ContractId,
  amount: '10000000',
  startTime: 0,
  endTime: 1_000,
  cliffTime: 0,
};

describe('useCreateStream (#564)', () => {
  it('exposes status, error, result and create, and reports a confirmed create', async () => {
    const createStream = vi.fn().mockResolvedValue({ hash: 'tx-create' });
    const client = { createStream } as unknown as StreamsClient;

    const { result } = renderHook(() => useCreateStream(client));

    expect(result.current).toMatchObject({ status: 'idle', error: null, result: null });
    expect(typeof result.current.create).toBe('function');

    let created: { hash: string } | null = null;
    await act(async () => {
      created = await result.current.create(params);
    });

    expect(createStream).toHaveBeenCalledWith(params);
    expect(created).toEqual({ hash: 'tx-create' });
    expect(result.current.status).toBe('success');
    expect(result.current.result).toEqual({ hash: 'tx-create' });
    expect(result.current.error).toBeNull();

    act(() => result.current.reset());
    expect(result.current.result).toBeNull();
  });

  it('surfaces a typed contract error with its code and no result', async () => {
    const createStream = vi
      .fn()
      .mockRejectedValue(streamsError('Invalid schedule', 'INVALID_SCHEDULE'));
    const client = { createStream } as unknown as StreamsClient;
    const onError = vi.fn();

    const { result } = renderHook(() => useCreateStream(client, { onError }));

    await act(async () => {
      await expect(result.current.create(params)).resolves.toBeNull();
    });

    expect(result.current.status).toBe('error');
    expect(result.current.error).toBe('Invalid schedule');
    expect(result.current.errorCode).toBe('INVALID_SCHEDULE');
    expect(result.current.result).toBeNull();
    expect(onError).toHaveBeenCalledWith('Invalid schedule');
  });

  it('passes the abort signal to the client and reports the abort', async () => {
    const controller = new AbortController();
    const createStream = vi.fn(
      (_params: CreateStreamParams, opts: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          opts.signal.addEventListener('abort', () =>
            reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })),
          );
        }),
    );
    const client = { createStream } as unknown as StreamsClient;

    const { result } = renderHook(() => useCreateStream(client));

    let pending!: Promise<{ hash: string } | null>;
    act(() => {
      pending = result.current.create(params, { signal: controller.signal });
    });
    expect(result.current.status).toBe('pending');
    expect(createStream).toHaveBeenCalledWith(params, { signal: controller.signal });

    await act(async () => {
      controller.abort();
      await pending;
    });

    expect(result.current.status).toBe('error');
    expect(result.current.error).toBe('The operation was aborted');
    expect(result.current.result).toBeNull();
  });

  it('ignores a create that resolves after unmount', async () => {
    const call = deferred<{ hash: string }>();
    const createStream = vi.fn(() => call.promise);
    const client = { createStream } as unknown as StreamsClient;
    const onSuccess = vi.fn();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const { result, unmount } = renderHook(() => useCreateStream(client, { onSuccess }));

    let pending!: Promise<{ hash: string } | null>;
    act(() => {
      pending = result.current.create(params);
    });
    unmount();

    await act(async () => {
      call.resolve({ hash: 'late' });
      // The caller that awaited it still gets the result.
      await expect(pending).resolves.toEqual({ hash: 'late' });
    });

    expect(onSuccess).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
