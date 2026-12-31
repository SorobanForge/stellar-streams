import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { StreamsClient } from '@stellar-starter-kit/sdk';
import type { Stream, StreamStatus } from '@stellar-starter-kit/types';
import { useStream, useStreams, useWithdrawStream } from './index';

/** A rejection shaped like the SDK's `StreamsError`, without importing the built package. */
function streamsError(message: string, code: string, contractCode: number): Error {
  return Object.assign(new Error(message), { name: 'StreamsError', code, contractCode });
}

function stream(id: string, overrides: Partial<Stream> = {}): Stream {
  return {
    id,
    sender: 'GSENDER',
    recipient: 'GRECIPIENT',
    token: 'CTOKEN',
    totalAmount: '1000',
    withdrawn: '0',
    startTime: 100,
    endTime: 200,
    cliffTime: 100,
    label: '',
    reference: '',
    cancelled: false,
    pausedAt: null,
    totalPaused: 0,
    ...overrides,
  };
}

describe('useWithdrawStream (#565)', () => {
  it('passes the stream id and write options to the client', async () => {
    const withdraw = vi.fn().mockResolvedValue({ hash: 'tx-withdraw' });
    const client = { withdraw } as unknown as StreamsClient;
    const controller = new AbortController();

    const { result } = renderHook(() => useWithdrawStream(client));

    await act(async () => {
      await result.current.mutate(7, 250n, { signal: controller.signal, fee: '2000' });
    });

    expect(withdraw).toHaveBeenCalledWith(7, { signal: controller.signal, fee: '2000' });
  });

  it('keeps the transaction hash and the withdrawn amount', async () => {
    const withdraw = vi.fn().mockResolvedValue({ hash: 'tx-withdraw' });
    const client = { withdraw } as unknown as StreamsClient;

    const { result } = renderHook(() => useWithdrawStream(client));
    expect(result.current.result).toBeNull();

    await act(async () => {
      await result.current.mutate(7, '250');
    });

    expect(withdraw).toHaveBeenCalledWith(7);
    expect(result.current.result).toEqual({ hash: 'tx-withdraw', amount: 250n });

    act(() => result.current.reset());
    expect(result.current.result).toBeNull();
  });

  it('reports a null amount when none was passed', async () => {
    const withdraw = vi.fn().mockResolvedValue({ hash: 'tx-all' });
    const client = { withdraw } as unknown as StreamsClient;

    const { result } = renderHook(() => useWithdrawStream(client));
    await act(async () => {
      await result.current.mutate(7);
    });

    expect(result.current.result).toEqual({ hash: 'tx-all', amount: null });
  });

  it('surfaces a paused stream rejection and rolls the optimistic withdrawal back', async () => {
    const paused = streamsError('Stream is paused', 'STREAM_PAUSED', 16);
    const withdraw = vi.fn().mockRejectedValue(paused);
    const getStream = vi.fn().mockResolvedValue(stream('7', { withdrawn: '100' }));
    const claimable = vi.fn().mockResolvedValue(0n);
    const client = { withdraw, getStream, claimable } as unknown as StreamsClient;

    const { result } = renderHook(() => ({
      reader: useStream(client, '7'),
      withdrawal: useWithdrawStream(client),
    }));
    await waitFor(() => expect(result.current.reader.stream?.withdrawn).toBe('100'));

    await act(async () => {
      await expect(result.current.withdrawal.mutate('7', 50n)).resolves.toBeNull();
    });

    expect(result.current.withdrawal.status).toBe('error');
    expect(result.current.withdrawal.errorCode).toBe('STREAM_PAUSED');
    expect(result.current.withdrawal.error).toBe('Stream is paused');
    expect(result.current.withdrawal.result).toBeNull();
    // The optimistic +50 is undone, so the reader shows what the chain has.
    expect(result.current.reader.stream?.withdrawn).toBe('100');
  });
});

describe('useStreams status filter (#567)', () => {
  // At t=150: #1 streams, #2 has not started, #3 has ended, #4 was cancelled.
  const now = () => 150;
  const all = [
    stream('1'),
    stream('2', { startTime: 300, endTime: 400, cliffTime: 300 }),
    stream('3', { startTime: 0, endTime: 100, cliffTime: 0 }),
    stream('4', { cancelled: true }),
  ];

  const client = (page: { streams: Stream[]; cursor?: string }) =>
    ({ listStreams: vi.fn().mockResolvedValue(page) }) as unknown as StreamsClient;

  it.each<[StreamStatus, string[]]>([
    ['streaming', ['1']],
    ['scheduled', ['2']],
    ['completed', ['3']],
    ['cancelled', ['4']],
  ])('returns only %s streams', async (status, ids) => {
    const { result } = renderHook(() =>
      useStreams(client({ streams: all, cursor: 'c-1' }), 'GSENDER', { status, now }),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.streams.map((s) => s.id)).toEqual(ids);
  });

  it('returns every stream without a filter', async () => {
    const { result } = renderHook(() =>
      useStreams(client({ streams: all, cursor: 'c-1' }), 'GSENDER', { now }),
    );

    await waitFor(() => expect(result.current.streams).toHaveLength(4));
  });

  it('keeps the cursor and hasMore when the filter leaves nothing on the page', async () => {
    const listStreams = vi
      .fn()
      .mockResolvedValueOnce({ streams: [stream('1')], cursor: 'c-1' })
      .mockResolvedValueOnce({ streams: [stream('4', { cancelled: true })], cursor: 'c-2' });
    const lister = { listStreams } as unknown as StreamsClient;

    const { result } = renderHook(() =>
      useStreams(lister, 'GSENDER', { status: 'cancelled', now }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.streams).toEqual([]);
    expect(result.current.cursor).toBe('c-1');
    expect(result.current.hasMore).toBe(true);

    await act(async () => {
      await result.current.loadMore();
    });

    expect(listStreams).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'c-1' }));
    expect(result.current.streams.map((s) => s.id)).toEqual(['4']);
  });
});
