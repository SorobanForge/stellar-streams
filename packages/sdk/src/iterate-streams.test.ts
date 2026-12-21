import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scValToNative, xdr } from '@stellar/stellar-sdk';
import type { Stream } from '@stellar-starter-kit/types';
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

const eventId = (ledger: number, index = 1) =>
  `${(BigInt(ledger) << 32n).toString().padStart(19, '0')}-${String(index).padStart(10, '0')}`;

describe('iterateStreams', () => {
  let rpc: ReturnType<typeof mockRpc>;

  beforeEach(() => {
    rpc = mockRpc();
    rpc.simulateTransaction.mockImplementation(async (tx) => {
      if (invokedCall(tx).method !== 'get_stream') throw new Error('unexpected simulation');
      const id = scValToNative(invokedArgs(tx)[0]!) as bigint;
      return simulationSuccess(streamScVal({ id }));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('yields streams across multiple listStreams pages', async () => {
    const client = makeClient();
    const pageSpy = vi
      .spyOn(client, 'listStreams')
      .mockResolvedValueOnce({
        streams: [{ id: '1' } as Stream],
        cursor: 'cursor-1',
      })
      .mockResolvedValueOnce({
        streams: [{ id: '2' } as Stream],
        cursor: 'cursor-2',
      })
      .mockResolvedValueOnce({ streams: [], cursor: 'cursor-3' });

    const ids: string[] = [];
    for await (const stream of client.iterateStreams({
      address: PUBLIC_KEY,
      pageSize: 2,
      maxLedgers: 50,
      startLedger: 10,
    })) {
      ids.push(stream.id);
    }

    expect(ids).toEqual(['1', '2']);
    expect(pageSpy).toHaveBeenCalledTimes(3);
    expect(pageSpy.mock.calls[0]![0]).toEqual({
      address: PUBLIC_KEY,
      pageSize: 2,
      maxLedgers: 50,
      startLedger: 10,
    });
    expect(pageSpy.mock.calls[1]![0]).toEqual({
      address: PUBLIC_KEY,
      cursor: 'cursor-1',
      pageSize: 2,
      maxLedgers: 50,
    });
    expect(pageSpy.mock.calls[2]![0]).toEqual({
      address: PUBLIC_KEY,
      cursor: 'cursor-2',
      pageSize: 2,
      maxLedgers: 50,
    });
    expect(rpc.calls()).toBe(0);
  });

  it('stops without yielding when a page is empty', async () => {
    const client = makeClient();
    const pageSpy = vi
      .spyOn(client, 'listStreams')
      .mockResolvedValue({ streams: [], cursor: 'cursor-1' });

    const ids: string[] = [];
    for await (const stream of client.iterateStreams({ address: PUBLIC_KEY })) {
      ids.push(stream.id);
    }

    expect(ids).toEqual([]);
    expect(pageSpy).toHaveBeenCalledTimes(1);
  });

  it('stops when the RPC keeps returning the same cursor', async () => {
    const client = makeClient();
    const stream = { id: '1' } as Stream;
    const pageSpy = vi
      .spyOn(client, 'listStreams')
      .mockResolvedValue({ streams: [stream], cursor: 'same-cursor' });

    const ids: string[] = [];
    for await (const item of client.iterateStreams({ address: PUBLIC_KEY })) {
      ids.push(item.id);
    }

    expect(ids).toEqual(['1']);
    expect(pageSpy).toHaveBeenCalledTimes(2);
  });

  it('stops when the signal aborts between pages', async () => {
    const client = makeClient();
    const controller = new AbortController();
    const pageSpy = vi
      .spyOn(client, 'listStreams')
      .mockResolvedValueOnce({ streams: [{ id: '1' } as Stream], cursor: 'cursor-1' })
      .mockResolvedValueOnce({ streams: [{ id: '2' } as Stream], cursor: 'cursor-2' });

    const ids: string[] = [];
    await expect(
      (async () => {
        for await (const stream of client.iterateStreams({
          address: PUBLIC_KEY,
          signal: controller.signal,
        })) {
          ids.push(stream.id);
          controller.abort(new Error('stopped between pages'));
        }
      })(),
    ).rejects.toThrow('stopped between pages');

    expect(ids).toEqual(['1']);
    expect(pageSpy).toHaveBeenCalledTimes(1);
    expect(rpc.calls()).toBe(0);
  });

  it('pages real event windows with its own cursor and respects the ledger span', async () => {
    const validStreams = new Set([1n, 2n]);
    rpc.simulateTransaction.mockImplementation(async (tx) => {
      const id = scValToNative(invokedArgs(tx)[0]!) as bigint;
      return simulationSuccess(
        validStreams.has(id) ? streamScVal({ id }) : xdr.ScVal.scvVoid(),
      );
    });
    rpc.getEvents
      .mockResolvedValueOnce(
        eventsPage([createdEvent(1, { ledger: 11, id: eventId(11) })], {
          cursor: eventId(11),
          latestLedger: 12,
        }),
      )
      .mockResolvedValueOnce(eventsPage([], { cursor: eventId(11), latestLedger: 12 }))
      .mockResolvedValueOnce(
        eventsPage([createdEvent(2, { ledger: 21, id: eventId(21) })], {
          cursor: eventId(21),
          latestLedger: 22,
        }),
      )
      .mockResolvedValueOnce(eventsPage([], { cursor: eventId(21), latestLedger: 22 }));

    const ids: string[] = [];
    for await (const stream of makeClient().iterateStreams({
      address: PUBLIC_KEY,
      startLedger: 10,
      maxLedgers: 10,
      pageSize: 5,
    })) {
      ids.push(stream.id);
    }

    expect(ids).toEqual(['1', '2']);
    expect(rpc.getEvents).toHaveBeenCalledTimes(4);
    expect(rpc.getEvents.mock.calls[0]![0]).toEqual(
      expect.objectContaining({ startLedger: 10, limit: 5 }),
    );
    expect(rpc.getEvents.mock.calls[0]![0]).not.toHaveProperty('endLedger');
    expect(rpc.getEvents.mock.calls[2]![0]).toEqual(
      expect.objectContaining({ cursor: eventId(11), limit: 5 }),
    );
  });
});
