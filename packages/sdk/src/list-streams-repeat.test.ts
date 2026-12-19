import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scValToNative, xdr } from '@stellar/stellar-sdk';
import {
  PUBLIC_KEY,
  createdEvent,
  eventsPage,
  invokedArgs,
  invokedCall,
  makeClient,
  mockRpc,
  simulationSuccess,
  streamScVal,
} from './test-helpers';

/** A TOID-shaped event id/cursor at the given ledger and event index. */
const eventId = (ledger: number, index = 1) =>
  `${(BigInt(ledger) << 32n).toString().padStart(19, '0')}-${String(index).padStart(10, '0')}`;

/** A `created` event for `streamId` with a distinct event id at `ledger`. */
const event = (streamId: number, ledger: number) =>
  createdEvent(streamId, { ledger, id: eventId(ledger) });

describe('listStreams stops on a page that adds no new events (#556)', () => {
  let rpc: ReturnType<typeof mockRpc>;

  beforeEach(() => {
    rpc = mockRpc();
    rpc.simulateTransaction.mockImplementation(async (tx) => {
      if (invokedCall(tx).method !== 'get_stream') throw new Error('unexpected simulation');
      const id = scValToNative(invokedArgs(tx)[0]!) as bigint;
      return simulationSuccess(id > 0n ? streamScVal({ id }) : xdr.ScVal.scvVoid());
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('stops at a fully repeated page and resumes after the last event scanned', async () => {
    const first = eventsPage([event(1, 10), event(2, 11)], { cursor: 'page-1' });
    // The node answers the next cursor with the same page again, every time.
    rpc.getEvents.mockResolvedValueOnce(first).mockResolvedValue(first);

    const result = await makeClient().listStreams({ address: PUBLIC_KEY, startLedger: 1 });

    expect(result.streams.map((stream) => stream.id)).toEqual(['1', '2']);
    // One request for the page, one that came back repeated: no loop.
    expect(rpc.getEvents).toHaveBeenCalledTimes(2);
    expect(result.cursor).toBe(eventId(11));
  });

  it('keeps the new events of a partially repeated page and goes on', async () => {
    rpc.getEvents
      .mockResolvedValueOnce(eventsPage([event(1, 10), event(2, 11)], { cursor: 'page-1' }))
      // Overlaps the last event of the first page, then adds one.
      .mockResolvedValueOnce(eventsPage([event(2, 11), event(3, 12)], { cursor: 'page-2' }))
      .mockResolvedValueOnce(eventsPage([], { cursor: 'page-3' }));

    const result = await makeClient().listStreams({ address: PUBLIC_KEY, startLedger: 1 });

    expect(result.streams.map((stream) => stream.id)).toEqual(['1', '2', '3']);
    expect(rpc.getEvents).toHaveBeenCalledTimes(3);
    expect(result.cursor).toBe('page-3');
  });

  it('stops a cursor scan at a repeated page too', async () => {
    const page = eventsPage([event(4, 20)], { cursor: eventId(20) });
    rpc.getEvents.mockResolvedValue(page);

    const result = await makeClient().listStreams({
      address: PUBLIC_KEY,
      cursor: eventId(19),
      maxLedgers: 1_000,
    });

    expect(result.streams.map((stream) => stream.id)).toEqual(['4']);
    expect(rpc.getEvents).toHaveBeenCalledTimes(2);
    expect(result.cursor).toBe(eventId(20));
  });
});
