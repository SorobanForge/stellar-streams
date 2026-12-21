import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamsClient } from '@stellar-starter-kit/sdk';
import type { Stream } from '@stellar-starter-kit/types';
import { usePauseStream, useStream } from './index';

const NOW_MS = 1_700_000_000_000;
const NOW_S = NOW_MS / 1000;

function stream(overrides: Partial<Stream> = {}): Stream {
  return {
    id: '1',
    sender: 'GSENDER',
    recipient: 'GRECIPIENT',
    token: 'CTOKEN',
    totalAmount: '1000',
    withdrawn: '0',
    startTime: NOW_S - 100,
    endTime: NOW_S + 10_000,
    cliffTime: NOW_S - 100,
    label: '',
    reference: '',
    cancelled: false,
    pausedAt: null,
    totalPaused: 0,
    ...overrides,
  };
}

function clientReturning(...reads: Stream[]) {
  const getStream = vi.fn();
  for (const read of reads) getStream.mockResolvedValueOnce(read);
  getStream.mockResolvedValue(reads[reads.length - 1]);
  const claimable = vi.fn().mockResolvedValue(0n);
  return { client: { getStream, claimable } as unknown as StreamsClient, getStream };
}

/** Lets the pending reads settle without moving the clock. */
const flush = () => act(async () => vi.advanceTimersByTimeAsync(0));
/**
 * Moves the clock on a second at a time, letting React commit between steps as
 * it would in a browser (one long `act` would batch every interval tick before
 * the hook could react to what the reads returned).
 */
async function tick(ms: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 1_000) {
    await act(async () => vi.advanceTimersByTimeAsync(Math.min(1_000, ms - elapsed)));
  }
}

describe('useStream stops polling a final stream (#570)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW_MS);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps polling a stream that is still streaming', async () => {
    const { client, getStream } = clientReturning(stream());
    const { result } = renderHook(() => useStream(client, 1, { pollMs: 1_000 }));
    await flush();

    await tick(3_000);
    expect(getStream).toHaveBeenCalledTimes(4);
    expect(result.current.isPolling).toBe(true);
  });

  it('schedules no request once a poll reads a cancelled stream', async () => {
    const { client, getStream } = clientReturning(stream(), stream({ cancelled: true }));
    const { result } = renderHook(() => useStream(client, 1, { pollMs: 1_000 }));
    await flush();
    expect(getStream).toHaveBeenCalledTimes(1);

    await tick(1_000);
    expect(getStream).toHaveBeenCalledTimes(2);
    expect(result.current.stream?.cancelled).toBe(true);
    expect(result.current.isPolling).toBe(false);

    await tick(10_000);
    expect(getStream).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never starts polling a stream that has already ended', async () => {
    const ended = stream({ startTime: NOW_S - 200, cliffTime: NOW_S - 200, endTime: NOW_S - 1 });
    const { client, getStream } = clientReturning(ended);
    const { result } = renderHook(() => useStream(client, 1, { pollMs: 1_000 }));
    await flush();

    await tick(5_000);
    expect(getStream).toHaveBeenCalledTimes(1);
    expect(result.current.isPolling).toBe(false);
  });

  it('stops once a streaming stream reaches its end', async () => {
    const { client, getStream } = clientReturning(stream({ endTime: NOW_S + 2 }));
    renderHook(() => useStream(client, 1, { pollMs: 1_000 }));
    await flush();

    // Reads at t+1 (still streaming) and t+2 (ended), then nothing more.
    await tick(10_000);
    expect(getStream).toHaveBeenCalledTimes(3);
  });

  it('still reads on a manual refresh after polling has stopped', async () => {
    const { client, getStream } = clientReturning(
      stream({ cancelled: true }),
      stream({ cancelled: true, withdrawn: '400' }),
    );
    const { result } = renderHook(() => useStream(client, 1, { pollMs: 1_000 }));
    await flush();
    await tick(5_000);
    expect(getStream).toHaveBeenCalledTimes(1);

    await act(async () => {
      await result.current.refresh();
    });

    expect(getStream).toHaveBeenCalledTimes(2);
    expect(result.current.stream?.withdrawn).toBe('400');
    // The refresh read another final stream, so polling stays off.
    await tick(5_000);
    expect(getStream).toHaveBeenCalledTimes(2);
  });
});

describe('a mutation pending at unmount (#571)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('passes the abort signal to the client call', async () => {
    const pause = vi.fn().mockResolvedValue({ hash: 'tx-pause' });
    const client = { pause } as unknown as StreamsClient;
    const controller = new AbortController();

    const { result } = renderHook(() => usePauseStream(client));
    await act(async () => {
      await result.current.mutate(1, { signal: controller.signal });
    });

    expect(pause).toHaveBeenCalledWith(1, { signal: controller.signal });
  });

  it('sets no state and logs no React warning when the wallet resolves after unmount', async () => {
    let approve: (value: { hash: string }) => void = () => {};
    const pause = vi.fn(
      () =>
        new Promise<{ hash: string }>((resolve) => {
          approve = resolve;
        }),
    );
    const client = { pause } as unknown as StreamsClient;
    const onSuccess = vi.fn();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const { result, unmount } = renderHook(() => usePauseStream(client, { onSuccess }));
    let pending!: Promise<{ hash: string } | null>;
    act(() => {
      pending = result.current.mutate(1, { signal: new AbortController().signal });
    });
    expect(result.current.status).toBe('pending');

    unmount();
    await act(async () => {
      approve({ hash: 'tx-late' });
    });

    // The caller still gets the confirmed transaction...
    await expect(pending).resolves.toEqual({ hash: 'tx-late' });
    // ...but the gone component was neither updated nor called back.
    expect(onSuccess).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
    expect(consoleWarn).not.toHaveBeenCalled();
  });

  it('sets no state when the call fails after unmount, and the caller gets null', async () => {
    let fail: (reason: unknown) => void = () => {};
    const pause = vi.fn(
      () =>
        new Promise<{ hash: string }>((_resolve, reject) => {
          fail = reject;
        }),
    );
    const client = { pause } as unknown as StreamsClient;
    const onError = vi.fn();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    const { result, unmount } = renderHook(() => usePauseStream(client, { onError }));
    let pending!: Promise<{ hash: string } | null>;
    act(() => {
      pending = result.current.mutate(1);
    });

    unmount();
    await act(async () => {
      fail(new Error('User rejected the request'));
    });

    await expect(pending).resolves.toBeNull();
    expect(onError).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });
});
