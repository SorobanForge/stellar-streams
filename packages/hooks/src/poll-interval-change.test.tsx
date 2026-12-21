import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamsClient } from '@stellar-starter-kit/sdk';
import type { Stream } from '@stellar-starter-kit/types';
import { useStream } from './index';

const NOW_MS = 1_700_000_000_000;

/** A stream that is still streaming at `NOW_MS`, so it keeps being polled. */
const live: Stream = {
  id: '1',
  sender: 'GSENDER',
  recipient: 'GRECIPIENT',
  token: 'CTOKEN',
  totalAmount: '1000',
  withdrawn: '0',
  startTime: NOW_MS / 1000 - 100,
  endTime: NOW_MS / 1000 + 100_000,
  cliffTime: NOW_MS / 1000 - 100,
  label: '',
  reference: '',
  cancelled: false,
  pausedAt: null,
  totalPaused: 0,
};

/** Advances the clock in steps, letting React commit between them as a browser would. */
async function advance(ms: number, step = 250) {
  for (let elapsed = 0; elapsed < ms; elapsed += step) {
    await act(async () => vi.advanceTimersByTimeAsync(Math.min(step, ms - elapsed)));
  }
}

describe('useStream follows a pollMs change without remounting (#572)', () => {
  let getStream: ReturnType<typeof vi.fn>;
  let client: StreamsClient;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW_MS);
    getStream = vi.fn().mockResolvedValue(live);
    client = { getStream, claimable: vi.fn().mockResolvedValue(0n) } as unknown as StreamsClient;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const mount = (pollMs: number) =>
    renderHook(({ ms }: { ms: number }) => useStream(client, 1, { pollMs: ms }), {
      initialProps: { ms: pollMs },
    });

  it('moves from 5s to 1s on the next tick', async () => {
    const { rerender } = mount(5_000);
    await advance(0);
    expect(getStream).toHaveBeenCalledTimes(1); // the mount read

    await advance(2_000);
    expect(getStream).toHaveBeenCalledTimes(1); // no 5s tick yet

    rerender({ ms: 1_000 });
    await advance(1_000);
    expect(getStream).toHaveBeenCalledTimes(2); // the first 1s tick

    await advance(3_000);
    expect(getStream).toHaveBeenCalledTimes(5); // one read per second
  });

  it('keeps exactly one timer active across changes', async () => {
    const { rerender } = mount(5_000);
    await advance(0);
    expect(vi.getTimerCount()).toBe(1);

    rerender({ ms: 1_000 });
    expect(vi.getTimerCount()).toBe(1);
    rerender({ ms: 2_500 });
    expect(vi.getTimerCount()).toBe(1);

    // The old 5s and 1s timers were cleared: only the 2.5s cadence remains.
    const before = getStream.mock.calls.length;
    await advance(5_000);
    expect(getStream.mock.calls.length - before).toBe(2);
  });

  it('stops polling when pollMs becomes zero', async () => {
    const { result, rerender } = mount(1_000);
    await advance(0);
    await advance(2_000);
    expect(result.current.isPolling).toBe(true);
    const before = getStream.mock.calls.length;

    rerender({ ms: 0 });

    expect(result.current.isPolling).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    await advance(10_000);
    expect(getStream.mock.calls.length).toBe(before);
  });

  it('starts polling again when pollMs goes back above zero', async () => {
    const { result, rerender } = mount(0);
    await advance(0);
    await advance(3_000);
    expect(getStream).toHaveBeenCalledTimes(1);

    rerender({ ms: 1_000 });
    await advance(2_000);

    expect(result.current.isPolling).toBe(true);
    expect(getStream).toHaveBeenCalledTimes(3);
  });
});
