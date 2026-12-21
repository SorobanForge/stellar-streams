import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamsClient } from '@stellar-starter-kit/sdk';
import type { StreamConfig } from '@stellar-starter-kit/types';
import { useStreamConfig } from './index';
import { clearRequestCache } from './request-cache';

const CONFIG: StreamConfig = {
  admin: 'GADMIN',
  treasury: 'GTREASURY',
  feeBps: 250,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeClient(getConfig: ReturnType<typeof vi.fn>) {
  return { getConfig, client: { getConfig } as unknown as StreamsClient };
}

describe('useStreamConfig', () => {
  beforeEach(() => {
    clearRequestCache();
  });

  it('reports loading while the config is in flight and then the config', async () => {
    const gate = deferred<StreamConfig | null>();
    const getConfig = vi.fn(() => gate.promise);
    const { client } = makeClient(getConfig);

    const { result } = renderHook(() => useStreamConfig(client));

    expect(result.current.loading).toBe(true);
    expect(result.current.config).toBeNull();
    expect(result.current.error).toBeNull();
    expect(getConfig).toHaveBeenCalledTimes(1);

    await act(async () => {
      gate.resolve(CONFIG);
      await gate.promise;
    });

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.config).toEqual(CONFIG);
    expect(result.current.error).toBeNull();
  });

  it('treats an uninitialised contract as a null config without an error', async () => {
    const getConfig = vi.fn(async () => null);
    const { client } = makeClient(getConfig);

    const { result } = renderHook(() => useStreamConfig(client));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.config).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it('shares one getConfig request between concurrent mounts', async () => {
    const gate = deferred<StreamConfig | null>();
    const getConfig = vi.fn(() => gate.promise);
    const { client } = makeClient(getConfig);

    const first = renderHook(() => useStreamConfig(client));
    const second = renderHook(() => useStreamConfig(client));

    expect(getConfig).toHaveBeenCalledTimes(1);

    await act(async () => {
      gate.resolve(CONFIG);
      await gate.promise;
    });

    await waitFor(() => {
      expect(first.result.current.config).toEqual(CONFIG);
      expect(second.result.current.config).toEqual(CONFIG);
    });
    expect(getConfig).toHaveBeenCalledTimes(1);
  });

  it('retries a transient failure and then exposes the config', async () => {
    const getConfig = vi
      .fn()
      .mockRejectedValueOnce(new Error('rpc down'))
      .mockResolvedValueOnce(CONFIG);
    const { client } = makeClient(getConfig);

    const { result } = renderHook(() =>
      useStreamConfig(client, { retries: 1, retryDelayMs: 1, maxRetryDelayMs: 2 }),
    );

    await waitFor(() => expect(result.current.config).toEqual(CONFIG));
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(getConfig).toHaveBeenCalledTimes(2);
  });

  it('surfaces the error after retries are exhausted', async () => {
    const getConfig = vi.fn().mockRejectedValue(new Error('rpc down'));
    const { client } = makeClient(getConfig);

    const { result } = renderHook(() => useStreamConfig(client, { retries: 0 }));

    await waitFor(() => expect(result.current.error).toBe('rpc down'));
    expect(result.current.config).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it('refresh() always performs a fresh read', async () => {
    const getConfig = vi
      .fn()
      .mockResolvedValueOnce(CONFIG)
      .mockResolvedValueOnce({ ...CONFIG, feeBps: 500 });
    const { client } = makeClient(getConfig);

    const { result } = renderHook(() => useStreamConfig(client));
    await waitFor(() => expect(result.current.config).toEqual(CONFIG));

    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.config).toEqual({ ...CONFIG, feeBps: 500 });
    expect(getConfig).toHaveBeenCalledTimes(2);
  });
});
