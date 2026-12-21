import { Account, Address, SorobanDataBuilder, xdr } from '@stellar/stellar-sdk';
import * as SorobanRpc from '@stellar/stellar-sdk/rpc';
import { vi } from 'vitest';

/** The ledger sequence every fake source account starts with. */
export const DEFAULT_ACCOUNT_SEQUENCE = '100';
/** The hash every fake submission answers with unless overridden. */
export const DEFAULT_TX_HASH = 'abc123';
/** The ledger sequence fake ledger responses report. */
export const DEFAULT_LEDGER_SEQUENCE = 1;
/**
 * The ledger close time (Unix seconds) fake responses report until
 * `setLedgerTime` moves the clock. Zero, never the wall clock, so a test
 * that does not set a time is still deterministic.
 */
export const DEFAULT_LEDGER_TIME = 0;

export interface FakeTransportOptions {
  /** Sequence number of the accounts `getAccount` returns. Defaults to `100`. */
  accountSequence?: string;
  /** Hash reported by `sendTransaction` and `getTransaction`. Defaults to `abc123`. */
  hash?: string;
  /** Status `sendTransaction` answers with. Defaults to `PENDING`. */
  sendStatus?: SorobanRpc.Api.SendTransactionStatus;
  /** Status `getTransaction` answers with. Defaults to `SUCCESS`. */
  transactionStatus?: SorobanRpc.Api.GetTransactionStatus;
  /** Return value of a simulation that `respondWith` does not answer. Defaults to void. */
  simulationResult?: xdr.ScVal;
  /**
   * Ledger close time (Unix seconds) responses report until `setLedgerTime`
   * changes it. Defaults to {@link DEFAULT_LEDGER_TIME}.
   */
  ledgerTime?: number;
}

/** Rejects a ledger time that is not a whole Unix timestamp in seconds. */
function assertLedgerTime(timestamp: number): void {
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw new RangeError(
      `Ledger time must be a non-negative integer Unix timestamp in seconds, got ${timestamp}.`,
    );
  }
}

/**
 * An in-memory replacement for `SorobanRpc.Server`.
 *
 * Constructing one swaps the RPC methods the SDK (and the dashboard) call
 * for equivalents backed by canned responses, so code under test runs
 * unchanged — no network, no fixtures on disk, no prototype stubs to hand-roll.
 * Every method stays a `vi.fn`, so a test can still override a single call with
 * `mockResolvedValueOnce`/`mockRejectedValueOnce` and assert on `mock.calls`.
 *
 * Ledger time is deterministic: responses report {@link DEFAULT_LEDGER_TIME}
 * (or the `ledgerTime` option) until `setLedgerTime(timestamp)` moves the
 * clock, and then report that time until it changes again. Tests that care
 * about a vesting boundary set the clock instead of reading `Date.now`.
 *
 * Call `restore()` (or `vi.restoreAllMocks()`) when the test file is done.
 */
export type FakeTransport = ReturnType<typeof createFakeTransport>;

function createTimeoutError(message = 'RPC request timed out'): Error {
  return Object.assign(new Error(message), { name: 'TimeoutError', code: 'ETIMEDOUT' });
}

export function createFakeTransport(options: FakeTransportOptions = {}) {
  const proto = SorobanRpc.Server.prototype;
  const hash = options.hash ?? DEFAULT_TX_HASH;
  let ledgerTime = options.ledgerTime ?? DEFAULT_LEDGER_TIME;
  assertLedgerTime(ledgerTime);

  const getAccount = vi.spyOn(proto, 'getAccount');
  const simulateTransaction = vi.spyOn(proto, 'simulateTransaction');
  const prepareTransaction = vi.spyOn(proto, 'prepareTransaction');
  const sendTransaction = vi.spyOn(proto, 'sendTransaction');
  const getTransaction = vi.spyOn(proto, 'getTransaction');
  const getLatestLedger = vi.spyOn(proto, 'getLatestLedger');

  const spies = [
    getAccount,
    simulateTransaction,
    prepareTransaction,
    sendTransaction,
    getTransaction,
    getLatestLedger,
  ];

  const applyHealthyDefaults = () => {
    getAccount.mockImplementation(async (address: string) => {
      const sequence = options.accountSequence ?? DEFAULT_ACCOUNT_SEQUENCE;
      return new Account(address, sequence);
    });
    simulateTransaction.mockImplementation(async () =>
      simulationSuccess(options.simulationResult ?? xdr.ScVal.scvVoid(), ledgerTime),
    );
    prepareTransaction.mockImplementation(
      async (tx) => tx as Awaited<ReturnType<typeof proto.prepareTransaction>>,
    );
    sendTransaction.mockImplementation(async () =>
      sendResponse(options.sendStatus ?? 'PENDING', { hash, latestLedgerCloseTime: ledgerTime }),
    );
    getTransaction.mockImplementation(async () =>
      txResponse(options.transactionStatus ?? SorobanRpc.Api.GetTransactionStatus.SUCCESS, {
        txHash: hash,
        latestLedgerCloseTime: ledgerTime,
      }),
    );
    getLatestLedger.mockImplementation(
      async () =>
        ({
          id: 'ledger-hash',
          sequence: DEFAULT_LEDGER_SEQUENCE,
          protocolVersion: '22',
          closeTime: String(ledgerTime),
          headerXdr: undefined,
          metadataXdr: undefined,
        }) as unknown as SorobanRpc.Api.GetLatestLedgerResponse,
    );
  };

  applyHealthyDefaults();

  return {
    getAccount,
    simulateTransaction,
    prepareTransaction,
    sendTransaction,
    getTransaction,
    getLatestLedger,
    /**
     * Sets the ledger close time (Unix seconds) every later response
     * reports, until it is set again. Throws on a negative or fractional
     * timestamp rather than silently reporting a time no ledger could have.
     */
    setLedgerTime: (timestamp: number) => {
      assertLedgerTime(timestamp);
      ledgerTime = timestamp;
    },
    /** The ledger close time responses currently report, in Unix seconds. */
    getLedgerTime: () => ledgerTime,
    /** Total RPC round trips recorded since the transport was created or reset. */
    calls: () => spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0),
    /** Clears recorded calls and resets every RPC method back to its healthy default. */
    reset: () => {
      spies.forEach((spy) => spy.mockReset());
      applyHealthyDefaults();
    },
    /** Restores the real `SorobanRpc.Server` methods. */
    restore: () => spies.forEach((spy) => spy.mockRestore()),
    /**
     * Answers every simulation with the ScVal registered for the simulated
     * method name, e.g. `respondWith({ get_stream: streamScVal() })`.
     */
    respondWith: (results: Record<string, xdr.ScVal>) => {
      simulateTransaction.mockImplementation(simulateByMethod(results, () => ledgerTime));
    },
    /**
     * Forces every RPC call on this transport to reject with a timeout error
     * until {@link FakeTransport.reset} is called.
     */
    failWithTimeout: (error: Error = createTimeoutError()) => {
      spies.forEach((spy) => spy.mockRejectedValue(error));
    },
    /**
     * Forces `simulateTransaction` to resolve with a diagnostic
     * {@link simulationError} response until {@link FakeTransport.reset} is called.
     */
    failSimulation: (error: string, events: xdr.DiagnosticEvent[] = []) => {
      simulateTransaction.mockImplementation(async () =>
        simulationError(error, events, ledgerTime),
      );
    },
  };
}

/** A successful simulation whose return value is `retval`, at `ledgerTime`. */
export function simulationSuccess(retval: xdr.ScVal, ledgerTime: number = DEFAULT_LEDGER_TIME) {
  assertLedgerTime(ledgerTime);
  return {
    id: '1',
    latestLedger: DEFAULT_LEDGER_SEQUENCE,
    latestLedgerCloseTime: ledgerTime,
    events: [],
    _parsed: true,
    transactionData: new SorobanDataBuilder(),
    minResourceFee: '0',
    result: { auth: [], retval },
  } as unknown as SorobanRpc.Api.SimulateTransactionResponse;
}

/**
 * A failed simulation whose RPC error message is `error`, with optional
 * diagnostic events, at `ledgerTime`.
 */
export function simulationError(
  error: string,
  events: xdr.DiagnosticEvent[] = [],
  ledgerTime: number = DEFAULT_LEDGER_TIME,
) {
  assertLedgerTime(ledgerTime);
  return {
    id: '1',
    latestLedger: DEFAULT_LEDGER_SEQUENCE,
    latestLedgerCloseTime: ledgerTime,
    events,
    _parsed: true,
    error,
  } as unknown as SorobanRpc.Api.SimulateTransactionErrorResponse;
}

export function sendResponse(
  status: SorobanRpc.Api.SendTransactionStatus,
  extra: Partial<SorobanRpc.Api.SendTransactionResponse> = {},
): SorobanRpc.Api.SendTransactionResponse {
  return {
    status,
    hash: DEFAULT_TX_HASH,
    latestLedger: DEFAULT_LEDGER_SEQUENCE,
    latestLedgerCloseTime: DEFAULT_LEDGER_TIME,
    ...extra,
  };
}

export function txResponse(
  status: SorobanRpc.Api.GetTransactionStatus,
  extra: Record<string, unknown> = {},
): SorobanRpc.Api.GetTransactionResponse {
  return {
    status,
    txHash: DEFAULT_TX_HASH,
    latestLedger: DEFAULT_LEDGER_SEQUENCE,
    latestLedgerCloseTime: DEFAULT_LEDGER_TIME,
    oldestLedger: DEFAULT_LEDGER_SEQUENCE,
    oldestLedgerCloseTime: DEFAULT_LEDGER_TIME,
    ...extra,
  } as unknown as SorobanRpc.Api.GetTransactionResponse;
}

/** A `txFailed` result whose operation was a trapped contract invocation. */
export function trappedResult(): xdr.TransactionResult {
  return new xdr.TransactionResult({
    feeCharged: 100n,
    result: xdr.TransactionResultResult.txFailed([
      xdr.OperationResult.opInner(
        xdr.OperationResultTr.invokeHostFunction(
          xdr.InvokeHostFunctionResult.invokeHostFunctionTrapped(),
        ),
      ),
    ]),
    ext: xdr.TransactionResultExt.v0(),
  });
}

/** A `txBadSeq` result, i.e. the submission used a stale sequence number. */
export function badSequenceResult(): xdr.TransactionResult {
  return new xdr.TransactionResult({
    feeCharged: 0n,
    result: xdr.TransactionResultResult.txBadSeq(),
    ext: xdr.TransactionResultExt.v0(),
  });
}

/** A host diagnostic event reporting `Error(Contract, #code)` and a message. */
export function contractErrorEvent(code: number, message: string): xdr.DiagnosticEvent {
  return new xdr.DiagnosticEvent({
    inSuccessfulContractCall: false,
    event: new xdr.ContractEvent({
      ext: xdr.ExtensionPoint.v0(),
      contractId: null,
      type: xdr.ContractEventType.diagnostic,
      body: xdr.ContractEventBody.v0(
        new xdr.ContractEventV0({
          topics: [xdr.ScVal.scvSymbol('error'), xdr.ScVal.scvError(xdr.ScError.sceContract(code))],
          data: xdr.ScVal.scvString(message),
        }),
      ),
    }),
  });
}

/** The contract and method a simulated transaction invokes. */
export function invokedCall(tx: unknown): { contractId: string; method: string } {
  const op = (tx as { operations: Array<{ func?: xdr.HostFunction }> }).operations[0];
  const func = op!.func!;
  if (func.type !== 'hostFunctionTypeInvokeContract') {
    throw new Error(`Expected an invokeContract host function, got ${func.type}`);
  }
  const call = func.invokeContract;
  return {
    contractId: Address.fromScAddress(call.contractAddress).toString(),
    method: call.functionName.toString(),
  };
}

/**
 * Answers each simulated call with the ScVal registered for its method name.
 * `ledgerTime` may be a fixed timestamp or a getter read per call, which is
 * how the fake transport keeps simulations on its deterministic clock.
 */
export function simulateByMethod(
  results: Record<string, xdr.ScVal>,
  ledgerTime: number | (() => number) = DEFAULT_LEDGER_TIME,
) {
  return async (tx: Parameters<SorobanRpc.Server['simulateTransaction']>[0]) => {
    const { method } = invokedCall(tx);
    const retval = results[method];
    if (!retval) throw new Error(`Unexpected simulation of ${method}`);
    return simulationSuccess(retval, typeof ledgerTime === 'function' ? ledgerTime() : ledgerTime);
  };
}
