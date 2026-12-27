import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Account,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
} from '@stellar/stellar-sdk';
import * as SorobanRpc from '@stellar/stellar-sdk/rpc';
import { TEST_CLIENT_DEFAULTS, createTestClient } from './client';
import {
  ARBITER,
  CONTRACT_ID,
  NETWORK_PASSPHRASE,
  PUBLIC_KEY,
  RECIPIENT,
  THIRD_RECIPIENT,
  escrowFixture,
  partialMilestoneScheduleFixture,
  split3RecipientFixture,
  splitFixture,
  streamFixture,
  streamScVal,
} from './fixtures';
import { contractErrorEvent, createFakeTransport, simulationError } from './transport';

function nextStreamIdTx() {
  return new TransactionBuilder(new Account(PUBLIC_KEY, '1'), {
    fee: '100',
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(new Contract(CONTRACT_ID).call('next_stream_id'))
    .setTimeout(30)
    .build();
}

const server = () => new SorobanRpc.Server('https://rpc.invalid');

describe('createFakeTransport', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('answers getAccount in memory with the configured sequence', async () => {
    const transport = createFakeTransport({ accountSequence: '42' });

    const account = await server().getAccount(PUBLIC_KEY);
    expect(account.accountId()).toBe(PUBLIC_KEY);
    expect(account.sequenceNumber()).toBe('42');
    expect(transport.calls()).toBe(1);

    transport.reset();
    expect(transport.calls()).toBe(0);
  });

  it('simulates a call by its contract method name', async () => {
    const transport = createFakeTransport();
    transport.respondWith({ next_stream_id: nativeToScVal(7n, { type: 'u64' }) });

    const response = await server().simulateTransaction(nextStreamIdTx());
    if (SorobanRpc.Api.isSimulationError(response)) throw new Error('unexpected failure');

    expect(scValToNative(response.result!.retval)).toBe(7n);
  });

  it('reports an unregistered method instead of guessing a result', async () => {
    createFakeTransport().respondWith({});

    await expect(server().simulateTransaction(nextStreamIdTx())).rejects.toThrow(
      'Unexpected simulation of next_stream_id',
    );
  });

  it('submits, then confirms with the configured status and hash', async () => {
    createFakeTransport({
      hash: 'deadbeef',
      sendStatus: 'PENDING',
      transactionStatus: SorobanRpc.Api.GetTransactionStatus.SUCCESS,
    });

    await expect(server().sendTransaction(nextStreamIdTx())).resolves.toMatchObject({
      status: 'PENDING',
      hash: 'deadbeef',
    });
    await expect(server().getTransaction('deadbeef')).resolves.toMatchObject({
      status: SorobanRpc.Api.GetTransactionStatus.SUCCESS,
    });
  });

  it('reports a deterministic ledger time until setLedgerTime moves it', async () => {
    const transport = createFakeTransport();
    expect(transport.getLedgerTime()).toBe(0);

    // No wall clock anywhere: the default is fixed, and every ledger
    // response agrees on it.
    await expect(server().getLatestLedger()).resolves.toMatchObject({ closeTime: '0' });
    await expect(server().sendTransaction(nextStreamIdTx())).resolves.toMatchObject({
      latestLedgerCloseTime: 0,
    });

    transport.setLedgerTime(1_700_000_000);
    expect(transport.getLedgerTime()).toBe(1_700_000_000);
    await expect(server().getLatestLedger()).resolves.toMatchObject({
      closeTime: '1700000000',
    });
    await expect(server().sendTransaction(nextStreamIdTx())).resolves.toMatchObject({
      latestLedgerCloseTime: 1_700_000_000,
    });
    await expect(server().getTransaction('abc123')).resolves.toMatchObject({
      latestLedgerCloseTime: 1_700_000_000,
    });

    // Simulations follow the same clock, including through respondWith.
    transport.respondWith({ next_stream_id: nativeToScVal(7n, { type: 'u64' }) });
    const simulation = await server().simulateTransaction(nextStreamIdTx());
    expect(simulation).toMatchObject({ latestLedgerCloseTime: 1_700_000_000 });

    // The time holds until it changes again — a vesting boundary test can
    // step across the boundary explicitly instead of racing Date.now.
    transport.setLedgerTime(1_700_000_060);
    await expect(server().getLatestLedger()).resolves.toMatchObject({
      closeTime: '1700000060',
    });
  });

  it('accepts an initial ledgerTime and rejects impossible timestamps', () => {
    const transport = createFakeTransport({ ledgerTime: 1_500 });
    expect(transport.getLedgerTime()).toBe(1_500);

    expect(() => transport.setLedgerTime(-1)).toThrow(RangeError);
    expect(() => transport.setLedgerTime(1.5)).toThrow(RangeError);
    expect(() => transport.setLedgerTime(Number.NaN)).toThrow(RangeError);
    // A rejected set leaves the clock where it was.
    expect(transport.getLedgerTime()).toBe(1_500);

    transport.restore();
    expect(() => createFakeTransport({ ledgerTime: -5 })).toThrow(RangeError);
  });

  it('restores the real RPC methods', () => {
    const transport = createFakeTransport();
    expect(vi.isMockFunction(SorobanRpc.Server.prototype.getAccount)).toBe(true);

    transport.restore();
    expect(vi.isMockFunction(SorobanRpc.Server.prototype.getAccount)).toBe(false);
  });

  describe('failure injection', () => {
    it('rejects with the timeout error when a timeout is forced', async () => {
      const transport = createFakeTransport();
      transport.failWithTimeout();

      await expect(server().getAccount(PUBLIC_KEY)).rejects.toMatchObject({
        name: 'TimeoutError',
        code: 'ETIMEDOUT',
        message: 'RPC request timed out',
      });
      await expect(server().simulateTransaction(nextStreamIdTx())).rejects.toMatchObject({
        name: 'TimeoutError',
        code: 'ETIMEDOUT',
      });

      const customTimeout = new Error('custom 5s timeout');
      transport.failWithTimeout(customTimeout);
      await expect(server().sendTransaction(nextStreamIdTx())).rejects.toThrow(customTimeout);
    });

    it('returns a diagnostic response when a simulation error is forced', async () => {
      const transport = createFakeTransport();
      const diagnostic = contractErrorEvent(5, 'nothing to withdraw');
      transport.failSimulation('Error(Contract, #5)', [diagnostic]);

      const response = await server().simulateTransaction(nextStreamIdTx());
      expect(SorobanRpc.Api.isSimulationError(response)).toBe(true);
      if (!SorobanRpc.Api.isSimulationError(response)) throw new Error('expected simulation error');
      expect(response.error).toBe('Error(Contract, #5)');
      expect(response.events).toEqual([diagnostic]);
    });

    it('supports one-shot failure overrides without altering subsequent calls', async () => {
      const transport = createFakeTransport();
      transport.simulateTransaction.mockResolvedValueOnce(
        simulationError('Error(Contract, #4)', [contractErrorEvent(4, 'stream not found')]),
      );

      const first = await server().simulateTransaction(nextStreamIdTx());
      expect(SorobanRpc.Api.isSimulationError(first)).toBe(true);

      const second = await server().simulateTransaction(nextStreamIdTx());
      expect(SorobanRpc.Api.isSimulationError(second)).toBe(false);
    });

    it('resets the fake back to a healthy state after injected failures', async () => {
      const transport = createFakeTransport({ accountSequence: '77', hash: 'healthy-hash' });

      transport.failWithTimeout();
      await expect(server().getAccount(PUBLIC_KEY)).rejects.toThrow('RPC request timed out');

      transport.failSimulation('Error(Contract, #5)');
      const failedSim = await server().simulateTransaction(nextStreamIdTx());
      expect(SorobanRpc.Api.isSimulationError(failedSim)).toBe(true);
      expect(transport.calls()).toBe(2);

      transport.reset();
      expect(transport.calls()).toBe(0);

      const account = await server().getAccount(PUBLIC_KEY);
      expect(account.sequenceNumber()).toBe('77');

      const healthySim = await server().simulateTransaction(nextStreamIdTx());
      expect(SorobanRpc.Api.isSimulationError(healthySim)).toBe(false);

      await expect(server().sendTransaction(nextStreamIdTx())).resolves.toMatchObject({
        status: 'PENDING',
        hash: 'healthy-hash',
      });
      await expect(server().getTransaction('healthy-hash')).resolves.toMatchObject({
        status: SorobanRpc.Api.GetTransactionStatus.SUCCESS,
      });
    });
  });
});

describe('createTestClient', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('builds a client with test-safe defaults and shares one transport', () => {
    const { client, transport, withClient } = createTestClient((config) => ({ config }));

    expect(client.config).toEqual(TEST_CLIENT_DEFAULTS);
    expect(withClient().config).toEqual(TEST_CLIENT_DEFAULTS);
    expect(withClient({ pollIntervalMs: 5 }).config).toEqual({
      ...TEST_CLIENT_DEFAULTS,
      pollIntervalMs: 5,
    });

    transport.restore();
    expect(vi.isMockFunction(SorobanRpc.Server.prototype.simulateTransaction)).toBe(false);
  });

  it('applies create-level overrides to every client it builds', () => {
    const { client, withClient } = createTestClient((config) => config, { pollTimeoutMs: 10 });

    expect(client.pollTimeoutMs).toBe(10);
    expect(withClient({ skipSimulation: true }).skipSimulation).toBe(true);
  });
});

describe('fixtures', () => {
  it('builds stream, escrow, and split values with overrides', () => {
    expect(streamFixture({ id: '7', cancelled: true })).toMatchObject({
      id: '7',
      cancelled: true,
      totalAmount: '1000000000',
      sender: PUBLIC_KEY,
    });
    expect(escrowFixture({ status: 'released' })).toMatchObject({
      status: 'released',
      payee: RECIPIENT,
      amount: '1000000000',
    });
    expect(splitFixture({ shares: [100] })).toMatchObject({ shares: [100], totalShares: 100 });
  });

  it('builds a valid three-recipient split fixture', () => {
    const split = split3RecipientFixture();

    expect(split.recipients).toEqual([RECIPIENT, ARBITER, THIRD_RECIPIENT]);
    expect(split.recipients).toHaveLength(3);
    expect(split.shares).toEqual([50, 30, 20]);
    expect(split.shares.reduce((sum: number, shares: number) => sum + shares, 0)).toBe(
      split.totalShares,
    );
    expect(new Set(split.recipients).size).toBe(3);
  });

  it('builds a partial milestone schedule fixture with valid timing', () => {
    const schedule = partialMilestoneScheduleFixture();

    expect(schedule.startTime).toBeLessThan(schedule.cliffTime);
    expect(schedule.cliffTime).toBeLessThan(schedule.endTime);
    expect(schedule.cancelled).toBe(false);
    expect(schedule.withdrawn).toBe('0');
  });

  it('allows schedule and split fixtures to be customized', () => {
    expect(partialMilestoneScheduleFixture({ id: '9', endTime: 3_000 })).toMatchObject({
      id: '9',
      endTime: 3_000,
    });
    expect(
      split3RecipientFixture({ recipients: [RECIPIENT, ARBITER, THIRD_RECIPIENT], shares: [40, 35, 25] }),
    ).toMatchObject({ shares: [40, 35, 25], totalShares: 100 });
  });

  it('encodes a stream struct the way get_stream returns it', () => {
    const decoded = scValToNative(streamScVal({ label: 'Q4 payroll', total_amount: 2_500_000n }));

    expect(decoded).toMatchObject({
      label: 'Q4 payroll',
      total_amount: 2_500_000n,
      recipient: RECIPIENT,
      cancelled: false,
    });
  });
});
