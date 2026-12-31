import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Address, Keypair, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import * as SorobanRpc from '@stellar/stellar-sdk/rpc';
import type { ContractId, EscrowStatus } from '@stellar-starter-kit/types';
import { EscrowError } from './index';
import {
  CONTRACT_ID,
  PUBLIC_KEY,
  escrowScVal,
  fakeTransport,
  invokedCall,
  makeEscrowClient,
  sendResponse,
  simulationError,
  simulationSuccess,
  txResponse,
} from './test-helpers';

const { GetTransactionStatus } = SorobanRpc.Api;

const PAYEE = Keypair.random().publicKey();
const ARBITER = Keypair.random().publicKey();

it('maps every live discriminant in the Rust escrow error enum', () => {
  const source = readFileSync(
    new URL('../../../contracts/escrow/src/lib.rs', import.meta.url),
    'utf8',
  );
  const enumBody = source.match(/pub enum EscrowError\s*\{([\s\S]*?)^\}/m)?.[1];
  if (!enumBody) {
    throw new Error('EscrowError enum not found in contracts/escrow/src/lib.rs');
  }

  const variants = [...enumBody.matchAll(/^\s*(\w+)(?:\s*=\s*(\d+))?,\s*$/gm)];
  expect(variants.length).toBeGreaterThan(0);

  for (const [, variant, discriminant] of variants) {
    if (!variant || !discriminant) {
      throw new Error('Every EscrowError variant must have an explicit discriminant');
    }

    const expectedCode = variant.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
    expect(new EscrowError('', Number(discriminant)).code).toBe(expectedCode);
  }
});

/** The contract arguments of the first operation of `tx`. */
function callArgs(tx: unknown): xdr.ScVal[] {
  const op = (tx as { operations: Array<{ func: xdr.HostFunction }> }).operations[0];
  const func = op!.func;
  if (func.type !== 'hostFunctionTypeInvokeContract') throw new Error('unexpected host function');
  return func.invokeContract.args;
}

describe('EscrowClient reads', () => {
  let rpc: ReturnType<typeof fakeTransport>;

  beforeEach(() => {
    rpc = fakeTransport();
    rpc.simulateTransaction.mockImplementation(
      async (tx: Parameters<ReturnType<typeof fakeTransport>['simulateTransaction']>[0]) => {
        if (invokedCall(tx).method !== 'get_escrow') {
          throw new Error(`Unexpected simulation of ${invokedCall(tx).method}`);
        }
        return simulationSuccess(xdr.ScVal.scvVoid());
      },
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('decodes an escrow into the domain shape with its status name', async () => {
    rpc.simulateTransaction.mockResolvedValue(
      simulationSuccess(
        escrowScVal({
          id: 42n,
          payee: PAYEE,
          arbiter: ARBITER,
          amount: 500_000_000n,
          deadline: 2_000n,
          status: 1,
        }),
      ),
    );

    await expect(makeEscrowClient({ transport: rpc }).getEscrow(42)).resolves.toEqual({
      id: '42',
      payer: PUBLIC_KEY,
      payee: PAYEE,
      arbiter: ARBITER,
      token: CONTRACT_ID,
      amount: '500000000',
      deadline: '2000',
      status: 'funded',
    });
  });

  it.each([
    [0, 'created'],
    [1, 'funded'],
    [2, 'released'],
    [3, 'refunded'],
    [4, 'cancelled'],
  ] as Array<[number, EscrowStatus]>)('maps contract status %i to %s', async (index, name) => {
    rpc.simulateTransaction.mockResolvedValue(simulationSuccess(escrowScVal({ status: index })));

    const escrow = await makeEscrowClient({ transport: rpc }).getEscrow(1);
    expect(escrow?.status).toBe(name);
  });

  it('returns null for an escrow that does not exist', async () => {
    await expect(makeEscrowClient({ transport: rpc }).getEscrow(99)).resolves.toBeNull();
  });

  it('fails loudly on a status index the contract does not define yet', async () => {
    rpc.simulateTransaction.mockResolvedValue(simulationSuccess(escrowScVal({ status: 9 })));

    await expect(makeEscrowClient({ transport: rpc }).getEscrow(1)).rejects.toThrow(
      'Unknown escrow status index: 9',
    );
  });

  it('addresses the read to the configured escrow contract', async () => {
    await makeEscrowClient({ transport: rpc })
      .getEscrow(1)
      .catch(() => undefined);

    expect(invokedCall(rpc.simulateTransaction.mock.calls[0]![0])).toEqual({
      contractId: CONTRACT_ID,
      method: 'get_escrow',
    });
  });

  it('decodes next_escrow_id for fresh deployment and later values', async () => {
    const client = makeEscrowClient({ transport: rpc });

    // Fresh deployment value of 1n
    rpc.simulateTransaction.mockResolvedValueOnce(
      simulationSuccess(nativeToScVal(1n, { type: 'u64' })),
    );
    await expect(client.nextEscrowId()).resolves.toBe(1n);

    // Later value
    rpc.simulateTransaction.mockResolvedValueOnce(
      simulationSuccess(nativeToScVal(42n, { type: 'u64' })),
    );
    await expect(client.nextEscrowId()).resolves.toBe(42n);

    // Large bigint beyond JS safe integer
    rpc.simulateTransaction.mockResolvedValueOnce(
      simulationSuccess(nativeToScVal(9_007_199_254_740_993n, { type: 'u64' })),
    );
    await expect(client.nextEscrowId()).resolves.toBe(9_007_199_254_740_993n);

    expect(invokedCall(rpc.simulateTransaction.mock.calls[0]![0])).toEqual({
      contractId: CONTRACT_ID,
      method: 'next_escrow_id',
    });
  });

  it('reads whether a milestone is released', async () => {
    rpc.simulateTransaction.mockResolvedValue(simulationSuccess(xdr.ScVal.scvBool(true)));

    await expect(makeEscrowClient({ transport: rpc }).isMilestoneReleased(7, 2)).resolves.toBe(
      true,
    );

    const tx = rpc.simulateTransaction.mock.calls[0]![0];
    expect(invokedCall(tx)).toEqual({
      contractId: CONTRACT_ID,
      method: 'is_milestone_released',
    });
    const args = callArgs(tx);
    expect(scValToNative(args[0]!)).toBe(7n);
    expect(scValToNative(args[1]!)).toBe(2);
  });

  it('reads the remaining amount of an escrow', async () => {
    rpc.simulateTransaction.mockResolvedValue(
      simulationSuccess(nativeToScVal(600n, { type: 'i128' })),
    );

    await expect(makeEscrowClient({ transport: rpc }).getRemainingAmount(7)).resolves.toBe(600n);
    const tx = rpc.simulateTransaction.mock.calls[0]![0];
    expect(invokedCall(tx)).toEqual({
      contractId: CONTRACT_ID,
      method: 'remaining_amount',
    });
    expect(scValToNative(callArgs(tx)[0]!)).toBe(7n);
  });
});

describe('EscrowClient writes', () => {
  let rpc: ReturnType<typeof fakeTransport>;

  beforeEach(() => {
    rpc = fakeTransport();
    rpc.simulateTransaction.mockResolvedValue(simulationSuccess(xdr.ScVal.scvVoid()));
    rpc.sendTransaction.mockResolvedValue(sendResponse('PENDING'));
    rpc.getTransaction.mockResolvedValue(txResponse(GetTransactionStatus.SUCCESS));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('funds an escrow through the shared write pipeline', async () => {
    await expect(makeEscrowClient({ transport: rpc }).fundEscrow(7)).resolves.toEqual({
      hash: 'abc123',
    });
    expect(invokedCall(rpc.simulateTransaction.mock.calls[0]![0])).toEqual({
      contractId: CONTRACT_ID,
      method: 'fund_escrow',
    });
    expect(scValToNative(callArgs(rpc.prepareTransaction.mock.calls[0]![0])[0]!)).toBe(7n);
  });

  it('passes every create_escrow parameter through in contract order and returns the new id', async () => {
    rpc.getTransaction.mockResolvedValue(
      txResponse(GetTransactionStatus.SUCCESS, {
        returnValue: nativeToScVal(42n, { type: 'u64' }),
      }),
    );

    await expect(
      makeEscrowClient({ transport: rpc }).createEscrow({
        payer: PUBLIC_KEY,
        payee: PAYEE,
        arbiter: ARBITER,
        token: CONTRACT_ID as ContractId,
        amount: '500000000',
        deadline: '2000',
      }),
    ).resolves.toEqual({ id: 42n, hash: 'abc123' });

    const args = callArgs(rpc.prepareTransaction.mock.calls[0]![0]);
    expect(Address.fromScVal(args[0]!).toString()).toBe(PUBLIC_KEY);
    expect(Address.fromScVal(args[1]!).toString()).toBe(PAYEE);
    expect(Address.fromScVal(args[2]!).toString()).toBe(ARBITER);
    expect(Address.fromScVal(args[3]!).toString()).toBe(CONTRACT_ID);
    expect(scValToNative(args[4]!)).toBe(500_000_000n);
    expect(scValToNative(args[5]!)).toBe(2_000n);
  });

  it('reports a create_escrow transaction that confirms without a return value', async () => {
    await expect(
      makeEscrowClient({ transport: rpc }).createEscrow({
        payer: PUBLIC_KEY,
        payee: PAYEE,
        arbiter: ARBITER,
        token: CONTRACT_ID as ContractId,
        amount: '500000000',
        deadline: '2000',
      }),
    ).rejects.toThrow('confirmed without a return value');
  });

  it('rejects a token that is not a contract id before touching the RPC', async () => {
    await expect(
      makeEscrowClient({ transport: rpc }).createEscrow({
        payer: PUBLIC_KEY,
        payee: PAYEE,
        arbiter: ARBITER,
        token: PUBLIC_KEY as ContractId, // a G... account, not a token contract
        amount: '1',
        deadline: '2000',
      }),
    ).rejects.toThrow('Invalid token contract id');
    expect(rpc.calls()).toBe(0);
  });

  it.each([
    ['releaseEscrow', 'release_escrow'],
    ['refundEscrow', 'refund_escrow'],
    ['cancelEscrow', 'cancel_escrow'],
  ] as Array<['releaseEscrow' | 'refundEscrow' | 'cancelEscrow', string]>)(
    '%s invokes %s with the caller and payout id',
    async (method, contractMethod) => {
      await makeEscrowClient({ transport: rpc })[method](7, ARBITER);

      const args = callArgs(rpc.prepareTransaction.mock.calls[0]![0]);
      expect(invokedCall(rpc.prepareTransaction.mock.calls[0]![0])).toEqual({
        contractId: CONTRACT_ID,
        method: contractMethod,
      });
      expect(scValToNative(args[0]!)).toBe(7n);
      expect(Address.fromScVal(args[1]!).toString()).toBe(ARBITER);
    },
  );

  it('creates an escrow and attaches its milestone schedule in one flow', async () => {
    rpc.getTransaction.mockResolvedValue(
      txResponse(GetTransactionStatus.SUCCESS, {
        returnValue: nativeToScVal(42n, { type: 'u64' }),
      }),
    );

    await expect(
      makeEscrowClient({ transport: rpc }).createMilestoneEscrow({
        payer: PUBLIC_KEY,
        payee: PAYEE,
        arbiter: ARBITER,
        token: CONTRACT_ID as ContractId,
        amount: '1000',
        deadline: '2000',
        milestoneAmounts: [400n, 600n],
      }),
    ).resolves.toEqual({ id: 42n, hash: 'abc123' });

    expect(rpc.prepareTransaction.mock.calls.map(([tx]) => invokedCall(tx).method)).toEqual([
      'create_escrow',
      'set_milestones',
    ]);
    const scheduleArgs = callArgs(rpc.prepareTransaction.mock.calls[1]![0]);
    expect(scValToNative(scheduleArgs[0]!)).toBe(42n);
    expect(Address.fromScVal(scheduleArgs[1]!).toString()).toBe(PUBLIC_KEY);
    expect(scValToNative(scheduleArgs[2]!)).toEqual([400n, 600n]);
  });

  it.each([
    [[400n], 'at least two amounts are required'],
    [[400n, 0n], 'every amount must be positive'],
    [[400n, 700n], 'the amounts must sum to the escrow amount'],
  ] as const)('rejects an invalid milestone schedule %#', async (milestoneAmounts, message) => {
    await expect(
      makeEscrowClient({ transport: rpc }).createMilestoneEscrow({
        payer: PUBLIC_KEY,
        payee: PAYEE,
        arbiter: ARBITER,
        token: CONTRACT_ID as ContractId,
        amount: '1000',
        deadline: '2000',
        milestoneAmounts,
      }),
    ).rejects.toThrow(message);

    expect(rpc.calls()).toBe(0);
  });

  it('attaches a milestone schedule in contract argument order', async () => {
    await expect(
      makeEscrowClient({ transport: rpc }).setMilestones({
        id: 7,
        caller: PUBLIC_KEY,
        amounts: [400n, 600n],
      }),
    ).resolves.toEqual({ hash: 'abc123' });

    const tx = rpc.prepareTransaction.mock.calls[0]![0];
    expect(invokedCall(tx)).toEqual({
      contractId: CONTRACT_ID,
      method: 'set_milestones',
    });
    const args = callArgs(tx);
    expect(scValToNative(args[0]!)).toBe(7n);
    expect(Address.fromScVal(args[1]!).toString()).toBe(PUBLIC_KEY);
    expect(scValToNative(args[2]!)).toEqual([400n, 600n]);
  });

  it('releases one milestone using the contract argument order', async () => {
    await expect(
      makeEscrowClient({ transport: rpc }).releaseMilestone({
        id: 7,
        index: 2,
        caller: ARBITER,
      }),
    ).resolves.toEqual({ hash: 'abc123' });

    const tx = rpc.prepareTransaction.mock.calls[0]![0];
    expect(invokedCall(tx)).toEqual({
      contractId: CONTRACT_ID,
      method: 'release_milestone',
    });
    const args = callArgs(tx);
    expect(scValToNative(args[0]!)).toBe(7n);
    expect(scValToNative(args[1]!)).toBe(2);
    expect(Address.fromScVal(args[2]!).toString()).toBe(ARBITER);
  });

  it.each([
    [12, 'MILESTONE_ALREADY_RELEASED'],
    [11, 'MILESTONE_INDEX_OUT_OF_RANGE'],
  ] as const)('maps milestone release contract error #%i to %s', async (contractCode, code) => {
    rpc.simulateTransaction.mockResolvedValue(
      simulationError(`HostError: Error(Contract, #${contractCode})`),
    );

    const error = (await makeEscrowClient({ transport: rpc })
      .releaseMilestone({ id: 7, index: contractCode === 11 ? 9 : 0, caller: ARBITER })
      .catch((e: unknown) => e)) as EscrowError;

    expect(error).toBeInstanceOf(EscrowError);
    expect(error.code).toBe(code);
    expect(error.contractCode).toBe(contractCode);
    expect(rpc.sendTransaction).not.toHaveBeenCalled();
  });

  it('maps a failed simulation through the escrow error codes', async () => {
    rpc.simulateTransaction.mockResolvedValue(simulationError('HostError: Error(Contract, #1)'));

    const error = (await makeEscrowClient({ transport: rpc })
      .releaseEscrow(7, ARBITER)
      .catch((e: unknown) => e)) as EscrowError;

    expect(error).toBeInstanceOf(EscrowError);
    expect(error.code).toBe('ESCROW_NOT_FOUND');
    expect(error.contractCode).toBe(1);
    expect(error.message).toBe(
      'Simulation of release_escrow failed: ESCROW_NOT_FOUND (contract error #1) — HostError: Error(Contract, #1)',
    );
    expect(rpc.sendTransaction).not.toHaveBeenCalled();
  });

  it.each([
    ['refundEscrow', 'refund_escrow'],
    ['cancelEscrow', 'cancel_escrow'],
  ] as const)(
    '%s preserves ALREADY_FINALIZED as a typed contract error',
    async (method, contractMethod) => {
      rpc.simulateTransaction.mockResolvedValue(simulationError('HostError: Error(Contract, #8)'));

      const error = (await makeEscrowClient({ transport: rpc })
        [method](7, ARBITER)
        .catch((e: unknown) => e)) as EscrowError;

      expect(invokedCall(rpc.simulateTransaction.mock.calls[0]![0]).method).toBe(contractMethod);
      expect(error).toBeInstanceOf(EscrowError);
      expect(error.code).toBe('ALREADY_FINALIZED');
      expect(error.contractCode).toBe(8);
      expect(rpc.sendTransaction).not.toHaveBeenCalled();
    },
  );
});

describe('EscrowClient.getMilestones', () => {
  let rpc: ReturnType<typeof fakeTransport>;

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Index argument of an `is_milestone_released` simulation. */
  function milestoneIndex(tx: unknown): number {
    return Number(scValToNative(callArgs(tx)[1]!));
  }

  it('returns the amounts with a released flag per milestone', async () => {
    rpc = fakeTransport();
    rpc.simulateTransaction.mockImplementation(async (tx) => {
      const { method } = invokedCall(tx);
      if (method === 'get_milestones') {
        return simulationSuccess(
          xdr.ScVal.scvVec([250n, 250n, 500n].map((v) => nativeToScVal(v, { type: 'i128' }))),
        );
      }
      if (method === 'is_milestone_released') {
        expect(scValToNative(callArgs(tx)[0]!)).toBe(7n);
        return simulationSuccess(xdr.ScVal.scvBool(milestoneIndex(tx) === 0));
      }
      throw new Error(`Unexpected simulation of ${method}`);
    });

    await expect(makeEscrowClient({ transport: rpc }).getMilestones(7)).resolves.toEqual({
      amounts: ['250', '250', '500'],
      released: [true, false, false],
    });
    // One schedule read plus one flag read per milestone.
    expect(rpc.simulateTransaction).toHaveBeenCalledTimes(4);
  });

  it('returns null for an escrow without a schedule', async () => {
    rpc = fakeTransport();
    rpc.simulateTransaction.mockResolvedValue(simulationSuccess(xdr.ScVal.scvVoid()));

    await expect(makeEscrowClient({ transport: rpc }).getMilestones(7)).resolves.toBeNull();
    expect(rpc.simulateTransaction).toHaveBeenCalledTimes(1);
  });
});

describe('EscrowClient.listRecentEscrowIds', () => {
  function createdEvent(id: bigint, eventId: string): SorobanRpc.Api.EventResponse {
    return {
      id: eventId,
      ledger: 1,
      topic: [
        nativeToScVal('escrow', { type: 'symbol' }),
        nativeToScVal('created', { type: 'symbol' }),
        nativeToScVal(id, { type: 'u64' }),
      ],
    } as unknown as SorobanRpc.Api.EventResponse;
  }

  it('returns the created ids newest first, deduplicated and capped by limit', async () => {
    const rpc = fakeTransport();
    rpc.getEvents.mockResolvedValueOnce({
      events: [
        createdEvent(1n, 'a'),
        createdEvent(2n, 'b'),
        createdEvent(2n, 'c'),
        createdEvent(3n, 'd'),
      ],
      cursor: 'd',
      latestLedger: 2000,
    } as unknown as SorobanRpc.Api.GetEventsResponse);

    const ids = await makeEscrowClient({ transport: rpc }).listRecentEscrowIds({ limit: 2 });

    expect(ids).toEqual([3n, 2n]);
    const request = rpc.getEvents.mock.calls[0]![0] as SorobanRpc.Api.GetEventsRequest;
    expect(request.filters[0]!.contractIds).toEqual([CONTRACT_ID]);
  });

  it('returns an empty list when no escrow was created in the window', async () => {
    const rpc = fakeTransport();
    rpc.getEvents.mockResolvedValueOnce({
      events: [],
      cursor: '',
      latestLedger: 2000,
    } as unknown as SorobanRpc.Api.GetEventsResponse);

    await expect(makeEscrowClient({ transport: rpc }).listRecentEscrowIds()).resolves.toEqual([]);
  });

  it('rejects a non-positive limit before any RPC call', async () => {
    const rpc = fakeTransport();
    await expect(
      makeEscrowClient({ transport: rpc }).listRecentEscrowIds({ limit: 0 }),
    ).rejects.toThrow('limit must be a positive integer');
    expect(rpc.getEvents).not.toHaveBeenCalled();
  });
});
