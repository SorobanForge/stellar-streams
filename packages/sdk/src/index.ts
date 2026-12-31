import {
  Account,
  Address,
  Asset,
  Contract,
  FeeBumpTransaction,
  Memo,
  StrKey,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import * as SorobanRpc from '@stellar/stellar-sdk/rpc';
// Explicit extension: tsc keeps this specifier as written in dist, and Node's
// ESM resolver will not load a directory, so the published entry fails without it.
import { decodeSplitEvent, decodeStreamEvent } from './events.js';
// Type-only: the SDK never imports another workspace package at runtime, so
// its tests run in CI's `test` job straight off a checkout with no build step.
import type {
  ContractId,
  CreateEscrowParams,
  CreateStreamParams,
  Escrow,
  Split,
  Stream,
  StreamConfig,
} from '@stellar-starter-kit/types';
import {
  ContractResponseError,
  normalizeConfig,
  normalizeEscrow,
  normalizeSplit,
  normalizeStream,
} from '@stellar-starter-kit/types';
import { parseTokenAmount } from '@stellar-starter-kit/utils';

/**
 * A memo for a write transaction. Text memos are for exchange-style deposit
 * tags; id memos carry a 64-bit unsigned integer. The protocol forbids memos
 * on Soroban transactions, so a write with a memo is rejected before any
 * network call (malformed memos keep their validation message).
 */
export type TransactionMemo =
  { type: 'text'; value: string } | { type: 'id'; value: string | number | bigint };

/**
 * Options for changing an operation from outside, e.g. cancelling it when a page
 * unmounts, bumping the fee under load, or previewing a call without sending it.
 */
export interface WriteOptions {
  /** Aborts the wallet prompt, the submission, and the confirmation poll for this call. */
  signal?: AbortSignal;
  /**
   * Base fee for the transaction in stroops. Overrides the client's default
   * write fee. Resource fees discovered by the simulation are still added on
   * top by Soroban assembly.
   *
   * Pass a decimal integer string (`'1500'`) or a number (`1500`). A number
   * must be a safe integer (at most `Number.MAX_SAFE_INTEGER`), so a value
   * that was already rounded is rejected rather than sent. Either form must be
   * a positive whole number, and is checked before any network call. The
   * protocol caps a transaction's total fee at a uint32 (4294967295).
   */
  fee?: string | number;
  /**
   * Ceiling for this call's base fee, in stroops. Together with the client's
   * `maxFee` option, the stricter (lower) value wins. A call whose fee would
   * exceed it throws before the wallet prompt opens.
   */
  maxFee?: string;
  /** Memo option. Rejected with an error because Soroban transactions cannot carry a memo. */
  memo?: TransactionMemo;
  /**
   * Simulate and assemble the transaction without signing or submitting it.
   * Resolves with the assembled transaction, its minimum resource fee, the
   * simulated CPU/memory cost, and any authorization entries the call needs.
   */
  simulateOnly?: boolean;
}

/**
 * A stream's vested and claimable amounts read together, mirroring the
 * contract's `VestingSummary` struct. Both are in the token's smallest unit.
 */
export interface VestingSummary {
  /** Total amount vested so far, including what has already been withdrawn. */
  vested: bigint;
  /** Vested-but-unclaimed amount the recipient could withdraw right now. */
  claimable: bigint;
}

/**
 * What a `withdraw` call would pay right now, mirroring the contract's
 * `WithdrawPreview` struct. All three amounts are in the token's smallest unit.
 */
export interface WithdrawPreview {
  /** Claimable amount before the protocol fee. */
  gross: bigint;
  /** Protocol fee that would be sent to the treasury. */
  fee: bigint;
  /** Amount the recipient would actually receive. */
  net: bigint;
}

/** The result of a submitted write. */
export interface WriteResult {
  /** Hash of the confirmed transaction. */
  hash: string;
}

/** The result of a write call made with `simulateOnly: true`. */
export interface SimulationResult {
  /** The transaction assembled from the simulation, ready to be signed elsewhere. */
  transaction: Transaction;
  /** Minimum resource fee, in stroops, reported by the simulation. */
  minResourceFee: string;
  /** CPU instructions the invocation is expected to consume, as a decimal string. */
  cpuInsns: string;
  /** Memory bytes the invocation is expected to use, as a decimal string. */
  memBytes: string;
  /** Authorization entries discovered by the simulation; may be empty. */
  auth: xdr.SorobanAuthorizationEntry[];
}

/**
 * `simulateOnly: true` changes the return type of a write call; every other
 * call still resolves with the confirmed transaction hash.
 */
export type WriteResultFor<O extends WriteOptions> = O extends { simulateOnly: true }
  ? SimulationResult
  : WriteResult;

/** A pre-fetched source account accepted by {@link StreamsClientOptions.sourceAccount}. */
export type InjectedSourceAccount =
  | Account
  | {
      /** Stellar account id (`G...`) of the source account. */
      accountId: string;
      /** Current sequence number, as a decimal string, number or bigint. */
      sequence: string | number | bigint;
    };

/** Arguments for {@link waitForTransaction}. */
export interface WaitForTransactionOptions {
  /** Hash of the submitted transaction to wait for. */
  hash: string;
  /** Soroban RPC endpoint to poll for the transaction. */
  rpcUrl: string;
  /** Network passphrase the transaction was signed for. */
  networkPassphrase: string;
  /** Delay between confirmation polls in milliseconds. Defaults to 1s. */
  pollIntervalMs?: number;
  /** How long to wait for confirmation before timing out. Defaults to 30s. */
  pollTimeoutMs?: number;
  /** Cancels the wait; a pre-aborted signal polls nothing. */
  signal?: AbortSignal;
}

/**
 * Wait for a transaction submitted elsewhere (another SDK, the CLI, or a
 * wallet) to confirm, polling `getTransaction` with the same status handling
 * and failure text as every client write.
 *
 * Resolves as soon as the transaction reports `SUCCESS`, rejects with the
 * contract diagnostics when it reports `FAILED`, and rejects after
 * `pollTimeoutMs` while it is still `NOT_FOUND`. A successful invoke also
 * resolves with the contract's return value when the node reports one.
 *
 * @param options - Transaction hash, RPC endpoint, network passphrase and poll
 *   timings or abort signal.
 * @returns `{ hash }` once confirmed, plus `returnValue` when the node reports one.
 * @throws Error when the transaction failed or polling timed out.
 * @example
 * ```typescript
 * import { waitForTransaction } from '@stellar-starter-kit/sdk';
 *
 * const confirmed = await waitForTransaction({
 *   hash,
 *   rpcUrl: 'https://soroban-testnet.stellar.org',
 *   networkPassphrase: 'Test SDF Network ; September 2015',
 * });
 * console.log(`confirmed ${confirmed.hash}`);
 * ```
 */
export async function waitForTransaction(
  options: WaitForTransactionOptions,
): Promise<{ hash: string; returnValue?: xdr.ScVal }> {
  const transport = new SorobanRpc.Server(options.rpcUrl) as StreamsTransport;
  return pollTransaction(transport, options.hash, {
    pollIntervalMs: options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
    pollTimeoutMs: options.pollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS,
    signal: options.signal,
  });
}

/**
 * Options for constructing a {@link StreamsClient}: where the `stream`
 * contract lives, how to reach Soroban RPC, and which account signs writes.
 *
 * Only `contractId`, `rpcUrl` and `networkPassphrase` are required. Reads work
 * with just those three plus a `publicKey`; every write additionally needs
 * `signTransaction`.
 *
 * @example
 * ```typescript
 * import { StreamsClient } from '@stellar-starter-kit/sdk';
 *
 * const client = new StreamsClient({
 *   contractId: process.env.NEXT_PUBLIC_STREAM_CONTRACT_ID!,
 *   rpcUrl: 'https://soroban-testnet.stellar.org',
 *   networkPassphrase: 'Test SDF Network ; September 2015',
 *   publicKey: address,
 *   signTransaction: (txXdr) => wallet.signTransaction(txXdr),
 * });
 * ```
 *
 * @example
 * ```typescript
 * // Simulated locally before a real submit is expensive (e.g. a batch of
 * // `createStream` calls already covered by one simulation): skip it, and
 * // accept that contract errors only surface once the transaction is sent.
 * const fastClient = new StreamsClient({
 *   contractId,
 *   rpcUrl,
 *   networkPassphrase,
 *   publicKey: address,
 *   signTransaction,
 *   skipSimulation: true,
 *   pollIntervalMs: 500,
 *   pollTimeoutMs: 60_000,
 * });
 * ```
 */
export interface StreamsClientOptions {
  /** The deployed contract id (C...): the `stream` contract for `StreamsClient`, the `escrow` contract for `EscrowClient`. */
  contractId: string;
  /**
   * Soroban RPC endpoint, e.g. https://soroban-testnet.stellar.org.
   *
   * Either this or {@link rpcUrls} is required. `rpcUrls` takes precedence
   * when both are given.
   */
  rpcUrl?: string;
  /**
   * Soroban RPC endpoints ordered by preference: the first is the primary and
   * later entries are failover hosts. Transport failures (a network error, a
   * timeout, or a 5xx response) rotate to the next host; application errors
   * such as a failed simulation do not. The last healthy host stays sticky.
   *
   * When set, this takes precedence over {@link rpcUrl}.
   */
  rpcUrls?: string[];
  /** Network passphrase the contract is deployed on. */
  networkPassphrase: string;
  /** Connected account used as the source/simulation account. */
  publicKey?: string;
  /**
   * Pre-fetched source account, skipping the client's initial `getAccount`
   * round trip. Accepts a `@stellar/stellar-sdk` `Account` or an account id
   * plus its current sequence number. The value seeds the client's account
   * cache; `invalidateAccount()` drops it and the next call fetches the account
   * from RPC again.
   *
   * @example
   * ```typescript
   * const client = new StreamsClient({
   *   contractId,
   *   rpcUrl,
   *   networkPassphrase,
   *   publicKey: accountId,
   *   signTransaction,
   *   sourceAccount: new Account(accountId, '42'),
   * });
   * ```
   */
  sourceAccount?: InjectedSourceAccount;
  /** Signer provided by the wallet layer. Required for state-changing calls. */
  signTransaction?: (
    xdr: string,
    opts: { networkPassphrase: string; address: string },
  ) => Promise<string>;
  /**
   * The Soroban RPC calls made by this client. Defaults to a `SorobanRpc.Server`
   * built from the configured URL(s); pass an in-memory fake in tests to run
   * the suite without a network. Pass an array (one per `rpcUrls` entry) or use
   * {@link transportFactory} to exercise failover with fakes.
   */
  transport?: StreamsTransport | StreamsTransport[];
  /**
   * Builds the transport for each configured RPC URL. Defaults to
   * `(url) => new SorobanRpc.Server(url)`; inject one in tests to exercise
   * failover without a network.
   */
  transportFactory?: (rpcUrl: string) => StreamsTransport;
  /**
   * How long a single Soroban RPC request may take, in milliseconds, before it
   * rejects with an {@link RpcTimeoutError}. Defaults to
   * {@link DEFAULT_REQUEST_TIMEOUT_MS} (30s). Set `0` (or `Infinity`) to disable.
   *
   * Applies to every request, through the default transport, an injected
   * `transport` (single or array) and every `transportFactory` result. A
   * timeout counts as a transport failure, so with several {@link rpcUrls} the
   * request is retried on the next host. A {@link FailoverTransport} passed as
   * `transport` is used unchanged; wrap its endpoints in a
   * {@link TimeoutTransport} yourself.
   *
   * This bounds each RPC round trip; {@link pollTimeoutMs} still bounds how
   * long a submitted transaction may take to confirm overall.
   */
  requestTimeoutMs?: number;
  /** Default signal for write calls. A per-call signal takes precedence over it. */
  signal?: AbortSignal;
  /**
   * Skip the pre-flight simulation write calls run before asking for a
   * signature, e.g. when the same call was just simulated elsewhere. Errors
   * are then only discovered once the transaction is submitted.
   */
  skipSimulation?: boolean;
  /**
   * Ceiling for the base fee of every write transaction, in stroops. A
   * per-call `WriteOptions.maxFee` overrides it; the stricter (lower) value
   * wins. A call whose fee would exceed it throws before the wallet prompt
   * opens. Leave unset for no ceiling beyond the caller's own `fee`.
   */
  maxFee?: string;
  /** Base delay between confirmation polls and submission retries. Defaults to 1s. */
  pollIntervalMs?: number;
  /** How long to wait for a submitted transaction to confirm. Defaults to 30s. */
  pollTimeoutMs?: number;
  /**
   * Called after a transport-level failure rotates the client to another RPC
   * host. The rotation is also logged with `console.warn`; use this hook for
   * structured telemetry.
   */
  onRpcFailover?: (event: RpcFailoverEvent) => void;
  /**
   * Sponsor the submission fees of every write with a fee-bump transaction.
   * The connected wallet still signs the inner transaction, so the contract
   * sees the user as the source account; only the fee comes from `feeSource`.
   * Leave this unset to submit the wallet-signed transaction unchanged.
   */
  feeBump?: FeeBumpOptions;
}

/** Details of a {@link StreamsClientOptions.rpcUrls} host rotation. */
export interface RpcFailoverEvent {
  /** Host that failed. */
  from: string;
  /** Host the client will use for subsequent calls. */
  to: string;
  /** The transport error that triggered the rotation. */
  error: unknown;
}

/** Configuration for {@link StreamsClientOptions.feeBump}. */
export interface FeeBumpOptions {
  /** Account that pays the fees, e.g. a faucet or the dashboard's treasury. */
  feeSource: string;
  /** Signer for `feeSource`. Receives the fee-bump envelope, not the inner one. */
  signTransaction: (
    xdr: string,
    opts: { networkPassphrase: string; address: string },
  ) => Promise<string>;
  /**
   * Fee the sponsor pays per included operation, in stroops — the same meaning
   * as `TransactionBuilder.buildFeeBumpTransaction`'s second argument. Must be
   * at least the inner transaction's own fee rate. Defaults to that rate, so
   * the sponsor pays the rate the user's transaction already committed to for
   * the inner operations plus the fee-bump envelope itself.
   */
  baseFee?: string | number;
}

/**
 * The Soroban RPC surface the clients call. The default implementation is
 * `SorobanRpc.Server`; tests inject an in-memory fake instead of stubbing the
 * server prototype, so no call can accidentally reach the network.
 */
export interface StreamsTransport {
  getAccount(address: string): Promise<Account>;
  simulateTransaction(tx: Transaction): Promise<SorobanRpc.Api.SimulateTransactionResponse>;
  prepareTransaction(tx: Transaction): Promise<Transaction>;
  sendTransaction(
    tx: Transaction | FeeBumpTransaction,
  ): Promise<SorobanRpc.Api.SendTransactionResponse>;
  getTransaction(hash: string): Promise<SorobanRpc.Api.GetTransactionResponse>;
  /** Chain tip, used by `listStreams` to anchor its default ledger window. */
  getLatestLedger(): Promise<SorobanRpc.Api.GetLatestLedgerResponse>;
  /** Contract event scan, the transport `listStreams` pages through. */
  getEvents(request: SorobanRpc.Api.GetEventsRequest): Promise<SorobanRpc.Api.GetEventsResponse>;
}

/**
 * Rotates {@link StreamsTransport} calls across configured RPC endpoints when a
 * host fails at the transport level: a network error, a timeout, or a 5xx
 * response. Application-level failures (contract errors reported by a
 * simulation, a rejected transaction, an aborted call) are rethrown unchanged
 * so they never hide a real problem behind another host.
 *
 * A rotated host stays active until it too fails, which keeps reads on one
 * sticky node instead of round-robining every request.
 */
export class FailoverTransport implements StreamsTransport {
  private index = 0;

  constructor(
    private readonly endpoints: Array<{ url: string; transport: StreamsTransport }>,
    private readonly onRotate?: (event: RpcFailoverEvent) => void,
  ) {
    if (endpoints.length === 0) {
      throw new Error('At least one RPC endpoint is required.');
    }
  }

  /** The URL of the host currently serving requests. */
  get activeUrl(): string {
    return this.endpoints[this.index]!.url;
  }

  /** Every configured URL, in preference order. */
  get urls(): string[] {
    return this.endpoints.map((endpoint) => endpoint.url);
  }

  private async run<T>(call: (transport: StreamsTransport) => Promise<T>): Promise<T> {
    const failures: RpcEndpointFailure[] = [];
    for (let attempt = 0; attempt < this.endpoints.length; attempt++) {
      const endpoint = this.endpoints[this.index]!;
      try {
        return await call(endpoint.transport);
      } catch (error) {
        if (!isTransportFailure(error)) throw error;
        failures.push({ url: endpoint.url, error });
        if (this.endpoints.length === 1) break;
        const from = endpoint.url;
        this.index = (this.index + 1) % this.endpoints.length;
        // Every host has now failed once: report them all together below
        // instead of announcing a rotation back to the host that failed first.
        if (failures.length === this.endpoints.length) break;
        const to = this.activeUrl;
        console.warn(`[stellar-streams] RPC ${from} failed; failing over to ${to}.`, error);
        this.onRotate?.({ from, to, error });
      }
    }
    throw transportError(failures);
  }

  getAccount(address: string): Promise<Account> {
    return this.run((transport) => transport.getAccount(address));
  }

  simulateTransaction(tx: Transaction): Promise<SorobanRpc.Api.SimulateTransactionResponse> {
    return this.run((transport) => transport.simulateTransaction(tx));
  }

  prepareTransaction(tx: Transaction): Promise<Transaction> {
    return this.run((transport) => transport.prepareTransaction(tx));
  }

  sendTransaction(
    tx: Transaction | FeeBumpTransaction,
  ): Promise<SorobanRpc.Api.SendTransactionResponse> {
    return this.run((transport) => transport.sendTransaction(tx));
  }

  getTransaction(hash: string): Promise<SorobanRpc.Api.GetTransactionResponse> {
    return this.run((transport) => transport.getTransaction(hash));
  }

  getLatestLedger(): Promise<SorobanRpc.Api.GetLatestLedgerResponse> {
    return this.run((transport) => transport.getLatestLedger());
  }

  getEvents(request: SorobanRpc.Api.GetEventsRequest): Promise<SorobanRpc.Api.GetEventsResponse> {
    return this.run((transport) => transport.getEvents(request));
  }
}

/** One host's transport failure, as recorded by {@link FailoverTransport}. */
export interface RpcEndpointFailure {
  /** The RPC host the request was sent to. */
  url: string;
  /** The transport error that host produced. */
  error: unknown;
}

/**
 * Thrown when a Soroban RPC request fails at the transport level (a network
 * error, a timeout, or a 5xx response) on every host it was sent to.
 *
 * The message names each host in the order it was tried, with the error it
 * produced, so a log line says which endpoint failed:
 * `connect ECONNREFUSED (https://a.example); then request timed out (https://b.example)`.
 * The last host's error is kept as `cause`, and its HTTP status (if any) as
 * `status`, so retry logic classifies it like the original error.
 *
 * A single host's {@link RpcTimeoutError} already names that host and is
 * thrown unchanged rather than wrapped.
 */
export class RpcTransportError extends Error {
  override readonly name = 'RpcTransportError';
  /** HTTP status of the last host's failure, when it had one. */
  readonly status?: number;

  constructor(
    /** Every host tried, in order, with the error each produced. Never empty. */
    readonly failures: readonly RpcEndpointFailure[],
  ) {
    super(failures.map(describeEndpointFailure).join('; then '));
    const last = failures.at(-1);
    this.cause = last?.error;
    const status = httpStatus(last?.error);
    if (status !== undefined) this.status = status;
  }

  /** The host that produced the final failure. */
  get url(): string {
    return this.failures.at(-1)!.url;
  }

  /** Every host tried, in order. */
  get urls(): string[] {
    return this.failures.map((failure) => failure.url);
  }
}

/** `<message> (<url>)`, without repeating a URL the message already names. */
function describeEndpointFailure({ url, error }: RpcEndpointFailure): string {
  const message = (error instanceof Error ? error.message : String(error)).replace(/\.$/, '');
  return message.includes(url) ? message : `${message} (${url})`;
}

/** The error a {@link FailoverTransport} throws once every host has failed. */
function transportError(failures: RpcEndpointFailure[]): unknown {
  const [only] = failures;
  // A lone timeout already says which host it was and how long it waited.
  if (failures.length === 1 && only!.error instanceof RpcTimeoutError && only!.error.url) {
    return only!.error;
  }
  return new RpcTransportError(failures);
}

/**
 * Default for {@link StreamsClientOptions.requestTimeoutMs}: how long a single
 * Soroban RPC request may take before it is abandoned. Long enough for a slow
 * simulation of a full batch, short enough that a hung host does not leave a UI
 * spinning until the browser gives up on its own.
 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

/** The {@link StreamsTransport} methods a {@link TimeoutTransport} can time out. */
export type StreamsTransportMethod = keyof StreamsTransport;

/**
 * Thrown when a single Soroban RPC request does not settle within
 * {@link StreamsClientOptions.requestTimeoutMs}.
 *
 * Its `name` is `'TimeoutError'`, so it is recognisable with either
 * `error instanceof RpcTimeoutError` or `error.name === 'TimeoutError'`, and the
 * client treats it as a transport failure: with several {@link
 * StreamsClientOptions.rpcUrls} configured, a timed-out request rotates to the
 * next host exactly like a refused connection or a 5xx response.
 */
export class RpcTimeoutError extends Error {
  override readonly name = 'TimeoutError';

  constructor(
    /** The transport method that timed out, e.g. `'simulateTransaction'`. */
    readonly method: StreamsTransportMethod,
    /** The timeout that elapsed, in milliseconds. */
    readonly timeoutMs: number,
    /** The RPC host the request was sent to, when known. */
    readonly url?: string,
  ) {
    super(
      `Soroban RPC ${method} timed out after ${timeoutMs}ms` +
        (url === undefined ? '.' : ` (${url}).`),
    );
  }
}

/**
 * Wraps a {@link StreamsTransport} so every call rejects with an
 * {@link RpcTimeoutError} once `timeoutMs` elapses without an answer.
 *
 * The client applies it automatically, to both the default
 * `SorobanRpc.Server` transport and injected ones, using
 * {@link StreamsClientOptions.requestTimeoutMs}. It is exported for callers that
 * build their own {@link FailoverTransport}, which the client uses as-is.
 *
 * The underlying request is not cancelled (the transport interface carries no
 * abort signal); its eventual result is simply ignored. A `timeoutMs` of `0`,
 * a negative number or `Infinity` disables the timeout and returns calls
 * unchanged.
 *
 * @example
 * ```typescript
 * const transport = new TimeoutTransport(new SorobanRpc.Server(url), 10_000, url);
 * ```
 */
export class TimeoutTransport implements StreamsTransport {
  constructor(
    private readonly inner: StreamsTransport,
    /** Per-request timeout in milliseconds. */
    readonly timeoutMs: number = DEFAULT_REQUEST_TIMEOUT_MS,
    /** Host label included in timeout errors. */
    private readonly url?: string,
  ) {}

  private run<T>(method: StreamsTransportMethod, call: () => Promise<T>): Promise<T> {
    const { timeoutMs } = this;
    if (!(timeoutMs > 0) || timeoutMs === Infinity) return call();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new RpcTimeoutError(method, timeoutMs, this.url)),
        timeoutMs,
      );
      let pending: Promise<T>;
      try {
        pending = Promise.resolve(call());
      } catch (error) {
        clearTimeout(timer);
        reject(error);
        return;
      }
      pending.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  getAccount(address: string): Promise<Account> {
    return this.run('getAccount', () => this.inner.getAccount(address));
  }

  simulateTransaction(tx: Transaction): Promise<SorobanRpc.Api.SimulateTransactionResponse> {
    return this.run('simulateTransaction', () => this.inner.simulateTransaction(tx));
  }

  prepareTransaction(tx: Transaction): Promise<Transaction> {
    return this.run('prepareTransaction', () => this.inner.prepareTransaction(tx));
  }

  sendTransaction(
    tx: Transaction | FeeBumpTransaction,
  ): Promise<SorobanRpc.Api.SendTransactionResponse> {
    return this.run('sendTransaction', () => this.inner.sendTransaction(tx));
  }

  getTransaction(hash: string): Promise<SorobanRpc.Api.GetTransactionResponse> {
    return this.run('getTransaction', () => this.inner.getTransaction(hash));
  }

  getLatestLedger(): Promise<SorobanRpc.Api.GetLatestLedgerResponse> {
    return this.run('getLatestLedger', () => this.inner.getLatestLedger());
  }

  getEvents(request: SorobanRpc.Api.GetEventsRequest): Promise<SorobanRpc.Api.GetEventsResponse> {
    return this.run('getEvents', () => this.inner.getEvents(request));
  }
}

/**
 * Whether an error came from reaching an RPC host rather than from the
 * application response it returned. Both `fetch`/axios and the Stellar SDK
 * report host failures with different shapes, so the classifier accepts the
 * common cases and deliberately leaves everything else untouched.
 */
function isTransportFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error instanceof RpcTimeoutError || error instanceof RpcTransportError) return true;
  if (error.name === 'AbortError' || error.name === 'StreamsError') return false;
  const status = httpStatus(error);
  if (status !== undefined) return status >= 500 || status === 408 || status === 429;
  const code = (error as { code?: unknown }).code;
  if (
    typeof code === 'string' &&
    [
      'ECONNABORTED',
      'ECONNREFUSED',
      'ECONNRESET',
      'ENETUNREACH',
      'ENOTFOUND',
      'EAI_AGAIN',
      'ETIMEDOUT',
      'UND_ERR_CONNECT_TIMEOUT',
      'UND_ERR_HEADERS_TIMEOUT',
      'UND_ERR_SOCKET',
    ].includes(code)
  ) {
    return true;
  }
  if (['NetworkError', 'TimeoutError', 'FetchError'].includes(error.name)) return true;
  return /failed to fetch|fetch failed|network error|socket hang up|timed? ?out/i.test(
    error.message,
  );
}

/** Extracts an HTTP status from axios-, fetch- and `Response`-shaped errors. */
function httpStatus(error: unknown): number | undefined {
  const candidate = error as {
    status?: unknown;
    statusCode?: unknown;
    response?: { status?: unknown };
  };
  for (const value of [candidate.status, candidate.statusCode, candidate.response?.status]) {
    if (typeof value === 'number') return value;
  }
  return undefined;
}

/**
 * On-chain metadata of a SEP-41 token contract (any SAC or custom Soroban
 * token), as returned by {@link StreamsClient.getTokenMetadata}.
 *
 * Scale and display token amounts with `decimals` from the token itself — only
 * SACs (XLM and issued assets) are guaranteed to use 7.
 *
 * @example
 * ```typescript
 * import { formatTokenAmount } from '@stellar-starter-kit/utils';
 *
 * const meta: TokenMetadata = await client.getTokenMetadata(token);
 * // meta => { contractId: 'C…', decimals: 7, symbol: 'USDC' }
 * const human = formatTokenAmount(stream.claimable, meta.decimals);
 * console.log(`${human} ${meta.symbol}`);
 * ```
 */
export interface LatestLedger {
  sequence: number;
  closeTime: number | null;
}

export class TokenMetadataError extends Error {
  readonly tokenId: string;
  readonly field: 'decimals' | 'symbol';

  constructor(tokenId: string, field: 'decimals' | 'symbol', message: string) {
    super(message);
    this.name = 'TokenMetadataError';
    this.tokenId = tokenId;
    this.field = field;
  }
}

function toTokenMetadata(tokenId: string, rawDecimals: unknown, rawSymbol: unknown): TokenMetadata {
  if (
    typeof rawDecimals !== 'number' ||
    !Number.isInteger(rawDecimals) ||
    rawDecimals < 0 ||
    rawDecimals > 38
  ) {
    throw new TokenMetadataError(
      tokenId,
      'decimals',
      `Token ${tokenId} returned no usable decimals.`,
    );
  }
  if (typeof rawSymbol !== 'string' || rawSymbol.trim() === '') {
    throw new TokenMetadataError(tokenId, 'symbol', `Token ${tokenId} returned no usable symbol.`);
  }
  return { contractId: tokenId, decimals: rawDecimals, symbol: rawSymbol };
}

export interface TokenMetadata {
  contractId: string;
  /** Decimal places of the smallest unit. Read from the token; never assume 7. */
  decimals: number;
  symbol: string;
}

/**
 * The Stellar Asset Contract id for a classic asset (`'native'` for XLM, or
 * `CODE:ISSUER` / an `Asset`) on the given network. Use it as the `token` of a
 * stream when streaming an issued asset.
 *
 * @param asset - `'native'`, a `CODE:ISSUER` string, or an `Asset` instance
 *   from `@stellar/stellar-sdk`.
 * @param networkPassphrase - Passphrase of the network the asset exists on,
 *   e.g. `'Test SDF Network ; September 2015'`.
 * @returns The SAC contract id (`C...`) for that asset on that network.
 * @throws Error when a string is neither `'native'` nor a `CODE:ISSUER` pair.
 * @example
 * ```typescript
 * import { assetContractId } from '@stellar-starter-kit/sdk';
 *
 * const XLM = assetContractId('native', 'Test SDF Network ; September 2015');
 * const USDC = assetContractId(`USDC:${usdcIssuer}`, 'Test SDF Network ; September 2015');
 * // Pass the result straight to createStream:
 * await client.createStream({ sender, recipient, token: USDC, amount, startTime, endTime, cliffTime });
 * ```
 */
export function assetContractId(
  asset: Asset | 'native' | string,
  networkPassphrase: string,
): string {
  let resolved: Asset;
  if (asset instanceof Asset) {
    resolved = asset;
  } else if (asset === 'native') {
    resolved = Asset.native();
  } else {
    const [code, issuer] = asset.split(':');
    if (!code || !issuer) {
      throw new Error(`Expected an asset as 'native' or 'CODE:ISSUER', got: ${asset}`);
    }
    resolved = new Asset(code, issuer);
  }
  return resolved.contractId(networkPassphrase);
}

/**
 * The contract interface version this SDK is built against.
 *
 * Must match `CONTRACT_VERSION` in `contracts/version/src/lib.rs`, which is the
 * value every contract's `version()` view returns; it is the one place the
 * number is written in TypeScript. Bump it in the same release that bumps the
 * contract interface, then compare deployments against it with
 * {@link describeVersionMismatch}.
 */
export const SUPPORTED_CONTRACT_VERSION = 2;

/**
 * Compare a contract's reported interface version with the version this SDK was
 * built against, so a stale dashboard or a mismatched deployment fails loudly
 * instead of half-working.
 *
 * @param onChainVersion - The `u32` reported by
 *   {@link StreamsClient.getVersion} / {@link EscrowClient.getVersion}.
 * @param supportedVersion - The version to compare against; defaults to
 *   {@link SUPPORTED_CONTRACT_VERSION}.
 * @returns A message explaining the difference, or `null` when the two agree.
 * @example
 * ```typescript
 * import { describeVersionMismatch } from '@stellar-starter-kit/sdk';
 *
 * const problem = describeVersionMismatch(await client.getVersion());
 * if (problem) console.error(problem);
 * ```
 */
export function describeVersionMismatch(
  onChainVersion: number,
  supportedVersion: number = SUPPORTED_CONTRACT_VERSION,
): string | null {
  if (onChainVersion === supportedVersion) return null;
  const direction = onChainVersion > supportedVersion ? 'newer' : 'older';
  return (
    `The contract reports interface version ${onChainVersion}, which is ${direction} than the ` +
    `version this SDK is built against (${supportedVersion}). Calls may fail or decode ` +
    `unexpected values. Upgrade the SDK, or point the client at a version ${supportedVersion} ` +
    'deployment.'
  );
}

const DEFAULT_POLL_INTERVAL_MS = 1_000;
const DEFAULT_POLL_TIMEOUT_MS = 30_000;
/** Base fee used for write transactions when the caller does not pass `fee`. */
const DEFAULT_WRITE_FEE = '1000000';
/** Upper bound for the exponential backoff applied to `TRY_AGAIN_LATER`. */
const MAX_BACKOFF_MS = 8_000;
/** Must match `MAX_LABEL_LEN` in the stream contract. */
const MAX_LABEL_BYTES = 64;
/** Must match `MAX_REFERENCE_LEN` in the stream contract. */
const MAX_REFERENCE_BYTES = 128;
/**
 * Most streams one `createStreams` call may create. Must match `MAX_BATCH` in
 * the stream contract: a larger batch is rejected with `BATCH_TOO_LARGE`.
 */
export const MAX_BATCH_STREAMS = 14;
/** `getStream` calls {@link StreamsClient.listStreams} runs at a time. */
const STREAM_FETCH_CONCURRENCY = 8;

/**
 * `setTimeout` as a promise. When `signal` aborts — before or during the wait —
 * the timer is cleared and the promise rejects with the abort reason, so an
 * aborted call never leaves a pending timer behind.
 */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(signal));
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** The abort reason the way `fetch` reports it: the signal's reason, or an `AbortError`. */
function abortReason(signal?: AbortSignal): Error {
  return (
    (signal?.reason as Error | undefined) ??
    new DOMException('This operation was aborted', 'AbortError')
  );
}

/** Throws the abort reason when `signal` has aborted; a no-op otherwise. */
function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortReason(signal);
}

/** Integer division rounded up, for splitting a total fee across operations. */
function ceilDiv(total: bigint, parts: bigint): bigint {
  return (total + parts - 1n) / parts;
}

/** Raised when the network rejects a submission because its sequence number is stale. */
class StaleSequenceError extends Error {}

/**
 * Stable identifiers for the stream contract's `StreamError` enum, carried on
 * {@link StreamsError.code} so UI code can branch on a name instead of a
 * message. Codes outside this table leave `code` `undefined` and keep the raw
 * diagnostics in `message`.
 *
 * @example
 * ```typescript
 * import { StreamsError, type StreamErrorCode } from '@stellar-starter-kit/sdk';
 *
 * const COPY: Partial<Record<StreamErrorCode, string>> = {
 *   NOTHING_TO_WITHDRAW: 'Nothing has vested yet — check the schedule.',
 *   STREAM_NOT_FOUND: 'This stream no longer exists.',
 *   UNAUTHORIZED: 'Only the recipient can withdraw a stream.',
 * };
 *
 * try {
 *   await client.withdraw(id);
 * } catch (error) {
 *   if (error instanceof StreamsError && error.code) {
 *     console.error(COPY[error.code] ?? error.message);
 *   }
 * }
 * ```
 */
export type StreamErrorCode =
  | 'INVALID_AMOUNT'
  | 'INVALID_TIME_RANGE'
  | 'INVALID_CLIFF'
  | 'STREAM_NOT_FOUND'
  | 'NOTHING_TO_WITHDRAW'
  | 'UNAUTHORIZED'
  | 'INVALID_FEE'
  | 'ALREADY_CANCELLED'
  | 'ALREADY_INITIALIZED'
  | 'TREASURY_NOT_SET'
  | 'METADATA_TOO_LONG'
  | 'INVALID_START_TIME'
  | 'EMPTY_BATCH'
  | 'BATCH_TOO_LARGE'
  | 'BATCH_OVERFLOW'
  | 'STREAM_PAUSED'
  | 'NOT_PAUSED'
  | 'STREAM_COMPLETED'
  | 'AMOUNT_OVERFLOW'
  | 'REDUCTION_BELOW_VESTED'
  | 'INVALID_REDUCTION'
  | 'SAME_RECIPIENT'
  | 'PAUSE_WINDOW_EXCEEDED'
  | 'INVALID_STATE_TRANSITION'
  | 'INTENT_NOT_FOUND'
  | 'INTENT_CALLER_MISMATCH'
  | 'INTENT_CALLEE_MISMATCH'
  | 'INTENT_OPERATION_MISMATCH'
  | 'INTENT_PAYLOAD_MISMATCH'
  | 'INTENT_NETWORK_MISMATCH'
  | 'INTENT_EXPIRED'
  | 'INTENT_INVALID_EXPIRY'
  | 'INTENT_ALREADY_EXISTS';

/**
 * Stable identifiers for the splits contract's `SplitError` enum. They share
 * the numeric-code space of the `splits` contract, so they are listed
 * separately from {@link StreamErrorCode}. {@link SplitsError.code}
 * uses these names for split contract failures.
 *
 * @example
 * ```typescript
 * import type { SplitErrorCode } from '@stellar-starter-kit/sdk';
 *
 * const isRecipientsProblem = (code: SplitErrorCode) =>
 *   code === 'EmptyRecipients' || code === 'LengthMismatch' || code === 'DuplicateRecipient';
 * ```
 */
export type SplitErrorCode =
  | 'EmptyRecipients'
  | 'LengthMismatch'
  | 'InvalidShares'
  | 'InvalidAmount'
  | 'DuplicateRecipient'
  | 'SplitNotFound'
  | 'Unauthorized'
  | 'ShareOverflow'
  | 'RecipientIndexOutOfBounds'
  | 'InvalidStateTransition'
  | 'IntentNotFound'
  | 'IntentCallerMismatch'
  | 'IntentCalleeMismatch'
  | 'IntentOperationMismatch'
  | 'IntentPayloadMismatch'
  | 'IntentNetworkMismatch'
  | 'IntentExpired'
  | 'IntentInvalidExpiry'
  | 'IntentAlreadyExists';

/**
 * The splits contract's numeric codes, kept in sync with `SplitError`. Every
 * discriminant in `contracts/splits/src/lib.rs` has an entry.
 */
export const SPLIT_ERROR_CODES: Record<number, SplitErrorCode> = {
  1: 'EmptyRecipients',
  2: 'LengthMismatch',
  3: 'InvalidShares',
  4: 'InvalidAmount',
  5: 'DuplicateRecipient',
  6: 'SplitNotFound',
  7: 'Unauthorized',
  8: 'ShareOverflow',
  9: 'RecipientIndexOutOfBounds',
  10: 'InvalidStateTransition',
  11: 'IntentNotFound',
  12: 'IntentCallerMismatch',
  13: 'IntentCalleeMismatch',
  14: 'IntentOperationMismatch',
  15: 'IntentPayloadMismatch',
  16: 'IntentNetworkMismatch',
  17: 'IntentExpired',
  18: 'IntentInvalidExpiry',
  19: 'IntentAlreadyExists',
};

/**
 * Raised when a splits-contract call fails with one of its own errors.
 * `code` is the stable name and `contractCode` is the raw numeric value.
 */
export class SplitsError extends Error {
  /** Stable identifier for the contract error, e.g. `SplitNotFound`. */
  readonly code?: SplitErrorCode;
  /** The raw numeric code from the contract's `SplitError` enum. */
  readonly contractCode?: number;

  constructor(message: string, contractCode?: number) {
    super(message);
    this.name = 'SplitsError';
    this.contractCode = contractCode;
    this.code = contractCode === undefined ? undefined : SPLIT_ERROR_CODES[contractCode];
  }
}
/**
 * The one place the stream contract's numeric codes are named. Must stay in
 * sync with the `StreamError` enum in `contracts/stream/src/lib.rs`; codes
 * outside this table fall back to the raw error message instead of failing the
 * mapping.
 */
const STREAM_ERROR_CODES: Record<number, StreamErrorCode> = {
  1: 'INVALID_AMOUNT',
  2: 'INVALID_TIME_RANGE',
  3: 'INVALID_CLIFF',
  4: 'STREAM_NOT_FOUND',
  5: 'NOTHING_TO_WITHDRAW',
  6: 'UNAUTHORIZED',
  7: 'INVALID_FEE',
  8: 'ALREADY_CANCELLED',
  9: 'ALREADY_INITIALIZED',
  10: 'TREASURY_NOT_SET',
  11: 'METADATA_TOO_LONG',
  12: 'INVALID_START_TIME',
  13: 'EMPTY_BATCH',
  14: 'BATCH_TOO_LARGE',
  15: 'BATCH_OVERFLOW',
  16: 'STREAM_PAUSED',
  17: 'NOT_PAUSED',
  18: 'STREAM_COMPLETED',
  19: 'AMOUNT_OVERFLOW',
  20: 'REDUCTION_BELOW_VESTED',
  21: 'INVALID_REDUCTION',
  22: 'SAME_RECIPIENT',
  23: 'PAUSE_WINDOW_EXCEEDED',
  24: 'INVALID_STATE_TRANSITION',
  25: 'INTENT_NOT_FOUND',
  26: 'INTENT_CALLER_MISMATCH',
  27: 'INTENT_CALLEE_MISMATCH',
  28: 'INTENT_OPERATION_MISMATCH',
  29: 'INTENT_PAYLOAD_MISMATCH',
  30: 'INTENT_NETWORK_MISMATCH',
  31: 'INTENT_EXPIRED',
  32: 'INTENT_INVALID_EXPIRY',
  33: 'INTENT_ALREADY_EXISTS',
};

/**
 * Raised when a call fails with one of the stream contract's own errors, e.g.
 * withdrawing from a stream with nothing vested. `code` is a stable identifier
 * that survives contract redeploys; `contractCode` is the raw numeric code.
 * Both are undefined when the failure is not a known contract error, in which
 * case `message` carries the raw diagnostics.
 *
 * Thrown by every {@link StreamsClient} method that reaches the contract:
 * reads from the pre-flight simulation, writes from the simulation *and* from
 * submission / confirmation polling.
 *
 * @example
 * ```typescript
 * import { StreamsError } from '@stellar-starter-kit/sdk';
 *
 * try {
 *   await client.withdraw(streamId);
 * } catch (error) {
 *   if (error instanceof StreamsError) {
 *     error.name;          // 'StreamsError'
 *     error.code;          // e.g. 'NOTHING_TO_WITHDRAW', or undefined
 *     error.contractCode;  // e.g. 5 — the raw `StreamError` enum value
 *     error.message;       // includes the contract diagnostics
 *   }
 * }
 * ```
 */
export class StreamsError extends Error {
  /** Stable identifier for the contract error, e.g. `STREAM_NOT_FOUND`. */
  readonly code?: StreamErrorCode;
  /** The raw numeric code from the contract's `StreamError` enum. */
  readonly contractCode?: number;

  /**
   * @param message - Human-readable failure text, always including the raw
   *   simulation or submission diagnostics.
   * @param contractCode - Numeric `StreamError` value decoded from those
   *   diagnostics; omit it when the failure is not a contract error.
   * @example
   * ```typescript
   * const known = new StreamsError('Simulation of withdraw failed: Error(Contract, #5)', 5);
   * known.code; // 'NOTHING_TO_WITHDRAW'
   * const unknown = new StreamsError('Simulation of get_stream failed: HostError(sceBuiltin)');
   * unknown.code; // undefined — the message stays untouched
   * ```
   */
  constructor(message: string, contractCode?: number) {
    super(message);
    this.name = 'StreamsError';
    this.contractCode = contractCode;
    this.code = contractCode === undefined ? undefined : STREAM_ERROR_CODES[contractCode];
  }
}

/** Stable identifiers for the escrow contract's `EscrowError` enum. */
export type EscrowErrorCode =
  | 'ESCROW_NOT_FOUND'
  | 'ESCROW_ALREADY_EXISTS'
  | 'INVALID_AMOUNT'
  | 'UNAUTHORIZED_OPERATION'
  | 'INVALID_STATE_TRANSITION'
  | 'DEADLINE_NOT_REACHED'
  | 'DEADLINE_EXPIRED'
  | 'ALREADY_FINALIZED'
  | 'INVALID_DEADLINE'
  | 'MILESTONE_SCHEDULE_NOT_FOUND'
  | 'MILESTONE_INDEX_OUT_OF_RANGE'
  | 'MILESTONE_ALREADY_RELEASED'
  | 'MILESTONE_SCHEDULE_INVALID'
  | 'INVALID_ARBITER'
  | 'INTENT_NOT_FOUND'
  | 'INTENT_CALLER_MISMATCH'
  | 'INTENT_CALLEE_MISMATCH'
  | 'INTENT_OPERATION_MISMATCH'
  | 'INTENT_PAYLOAD_MISMATCH'
  | 'INTENT_NETWORK_MISMATCH'
  | 'INTENT_EXPIRED'
  | 'INTENT_INVALID_EXPIRY'
  | 'INTENT_ALREADY_EXISTS';

/** Events requested per `getEvents` call when {@link StreamsClient.listStreams} pages. */
export const DEFAULT_EVENT_PAGE_SIZE = 100;

/**
 * Ledgers scanned by {@link StreamsClient.listStreams} when no `startLedger` is
 * given: 1000 ledgers is roughly two hours of slots and stays inside the event
 * window a public Soroban RPC node retains. Pass an explicit range to look
 * further back.
 */
export const DEFAULT_EVENT_LOOKBACK_LEDGERS = 1000;

/** `getEvents` topic matcher for "any ScVal at this position". */
const ANY_TOPIC = '*';

/**
 * Arguments for {@link StreamsClient.listStreams}.
 */
export interface ListStreamsOptions {
  /** Address to find streams for, as either the sender or the recipient. */
  address: string;
  /**
   * Opaque paging token returned by a previous `listStreams` call. When set,
   * the scan resumes immediately after that token and `startLedger`/`endLedger`
   * must be omitted (the RPC API rejects mixing a cursor with a ledger range).
   */
  cursor?: string;
  /**
   * First ledger to scan, inclusive. Defaults to
   * `latestLedger - maxLedgers`, read from the RPC node.
   * Must be within the node's event retention window; earlier ledgers are not
   * recoverable from `getEvents` and need an indexer.
   */
  startLedger?: number;
  /**
   * Last ledger to scan, inclusive. Defaults to the chain tip when the scan
   * starts, so concurrent creations are not picked up mid-call.
   */
  endLedger?: number;
  /**
   * Events per RPC page. Defaults to {@link DEFAULT_EVENT_PAGE_SIZE}. Lower it
   * if the node rejects the request or the payloads are large.
   */
  pageSize?: number;
  /**
   * Maximum ledger span a single call will scan before returning its cursor.
   * Defaults to {@link DEFAULT_EVENT_LOOKBACK_LEDGERS}. A page that crosses the
   * boundary is returned whole, so the next call resumes without a gap.
   */
  maxLedgers?: number;
  /** Aborts the scan between RPC pages. */
  signal?: AbortSignal;
}

/** The page returned by {@link StreamsClient.listStreams}. */
export interface ListStreamsResult {
  /** Streams matching the address and cursor window, oldest first. */
  streams: Stream[];
  /** Opaque paging token to pass as `cursor` on the next call. */
  cursor: string;
}

/**
 * Raised when a `listStreams` cursor is not a paging token returned by the
 * RPC API. Cursors are opaque, so a value from another network or a truncated
 * token fails before any RPC request is made.
 */
export class InvalidCursorError extends Error {
  /** The rejected cursor. */
  readonly cursor: string;

  constructor(cursor: string) {
    super(
      `Invalid cursor: ${cursor}. Expected the opaque paging token returned by a previous listStreams call.`,
    );
    this.name = 'InvalidCursorError';
    this.cursor = cursor;
  }
}

/**
 * The one place the escrow contract's numeric codes are named. Must stay in
 * sync with the `EscrowError` enum in `contracts/escrow/src/lib.rs`.
 */
const ESCROW_ERROR_CODES: Record<number, EscrowErrorCode> = {
  1: 'ESCROW_NOT_FOUND',
  2: 'ESCROW_ALREADY_EXISTS',
  3: 'INVALID_AMOUNT',
  4: 'UNAUTHORIZED_OPERATION',
  5: 'INVALID_STATE_TRANSITION',
  6: 'DEADLINE_NOT_REACHED',
  7: 'DEADLINE_EXPIRED',
  8: 'ALREADY_FINALIZED',
  // Code 2 is intentionally absent; it is retired in the contract enum.
  9: 'INVALID_DEADLINE',
  10: 'MILESTONE_SCHEDULE_NOT_FOUND',
  11: 'MILESTONE_INDEX_OUT_OF_RANGE',
  12: 'MILESTONE_ALREADY_RELEASED',
  13: 'MILESTONE_SCHEDULE_INVALID',
  14: 'INVALID_ARBITER',
  15: 'INTENT_NOT_FOUND',
  16: 'INTENT_CALLER_MISMATCH',
  17: 'INTENT_CALLEE_MISMATCH',
  18: 'INTENT_OPERATION_MISMATCH',
  19: 'INTENT_PAYLOAD_MISMATCH',
  20: 'INTENT_NETWORK_MISMATCH',
  21: 'INTENT_EXPIRED',
  22: 'INTENT_INVALID_EXPIRY',
  23: 'INTENT_ALREADY_EXISTS',
};

/** The escrow counterpart of `StreamsError`; raised for `EscrowClient` failures. */
export class EscrowError extends Error {
  /** Stable identifier for the escrow contract error, e.g. `ESCROW_NOT_FOUND`. */
  readonly code?: EscrowErrorCode;
  /** The raw numeric code from the contract's `EscrowError` enum. */
  readonly contractCode?: number;

  constructor(message: string, contractCode?: number) {
    super(message);
    this.name = 'EscrowError';
    this.contractCode = contractCode;
    this.code = contractCode === undefined ? undefined : ESCROW_ERROR_CODES[contractCode];
  }
}

/** Every contract error code the SDK can carry, across all three contracts. */
export type ContractErrorCode = StreamErrorCode | SplitErrorCode | EscrowErrorCode;

/**
 * The one place user-facing text for every contract error code lives. The
 * messages are short, fixed English sentences and never include raw contract
 * codes, RPC details or diagnostics.
 */
const ERROR_DESCRIPTIONS: Record<ContractErrorCode, string> = {
  // Stream contract
  INVALID_AMOUNT: 'Enter an amount greater than zero.',
  INVALID_TIME_RANGE: 'The end time must be after the start time.',
  INVALID_CLIFF: 'The cliff time is outside the stream period.',
  STREAM_NOT_FOUND: 'This stream was not found.',
  NOTHING_TO_WITHDRAW: 'Nothing has vested to withdraw yet.',
  UNAUTHORIZED: 'You are not allowed to do that.',
  INVALID_FEE: 'The fee is not valid for this operation.',
  ALREADY_CANCELLED: 'This stream is already cancelled.',
  ALREADY_INITIALIZED: 'The contract is already set up.',
  TREASURY_NOT_SET: 'The treasury address is not set.',
  METADATA_TOO_LONG: 'The label or reference is too long.',
  INVALID_START_TIME: 'The start time is not valid.',
  EMPTY_BATCH: 'Select at least one stream.',
  BATCH_TOO_LARGE: 'Too many streams in one request.',
  BATCH_OVERFLOW: 'The batch total is too large.',
  STREAM_PAUSED: 'This stream is paused.',
  NOT_PAUSED: 'This stream is not paused.',
  STREAM_COMPLETED: 'This stream is already complete.',
  AMOUNT_OVERFLOW: 'The amount is too large.',
  REDUCTION_BELOW_VESTED: 'You cannot reduce below the vested amount.',
  INVALID_REDUCTION: 'The new amount is not valid.',
  SAME_RECIPIENT: 'The new recipient is the same as the current one.',
  PAUSE_WINDOW_EXCEEDED: 'The pause limit has been reached.',
  INVALID_STATE_TRANSITION: 'This action is not allowed in the current state.',
  INTENT_NOT_FOUND: 'This intent was not found or has already been used.',
  INTENT_CALLER_MISMATCH: 'The intent caller does not match this operation.',
  INTENT_CALLEE_MISMATCH: 'The intent callee does not match this operation.',
  INTENT_OPERATION_MISMATCH: 'The intent operation does not match this operation.',
  INTENT_PAYLOAD_MISMATCH: 'The intent payload does not match this operation.',
  INTENT_NETWORK_MISMATCH: 'The intent was bound for a different network.',
  INTENT_EXPIRED: 'This intent has expired.',
  INTENT_INVALID_EXPIRY: 'The intent expiry is not valid.',
  INTENT_ALREADY_EXISTS: 'This intent is already pending.',
  // Splits contract
  EmptyRecipients: 'Add at least one recipient.',
  LengthMismatch: 'The recipient and share lists must be the same length.',
  InvalidShares: 'The shares are not valid.',
  InvalidAmount: 'Enter an amount greater than zero.',
  DuplicateRecipient: 'Each recipient can appear only once.',
  SplitNotFound: 'This split was not found.',
  Unauthorized: 'You are not allowed to do that.',
  ShareOverflow: 'The total shares are too large.',
  RecipientIndexOutOfBounds: 'That recipient does not exist.',
  InvalidStateTransition: 'This action is not allowed in the current state.',
  IntentNotFound: 'This intent was not found or has already been used.',
  IntentCallerMismatch: 'The intent caller does not match this operation.',
  IntentCalleeMismatch: 'The intent callee does not match this operation.',
  IntentOperationMismatch: 'The intent operation does not match this operation.',
  IntentPayloadMismatch: 'The intent payload does not match this operation.',
  IntentNetworkMismatch: 'The intent was bound for a different network.',
  IntentExpired: 'This intent has expired.',
  IntentInvalidExpiry: 'The intent expiry is not valid.',
  IntentAlreadyExists: 'This intent is already pending.',
  // Escrow contract
  ESCROW_NOT_FOUND: 'This escrow was not found.',
  ESCROW_ALREADY_EXISTS: 'This escrow already exists.',
  UNAUTHORIZED_OPERATION: 'You are not allowed to do that.',
  DEADLINE_NOT_REACHED: 'The deadline has not passed yet.',
  DEADLINE_EXPIRED: 'The deadline has passed.',
  ALREADY_FINALIZED: 'This escrow is already closed.',
  INVALID_DEADLINE: 'The deadline must be in the future.',
  MILESTONE_SCHEDULE_NOT_FOUND: 'This escrow has no milestone schedule.',
  MILESTONE_INDEX_OUT_OF_RANGE: 'That milestone does not exist.',
  MILESTONE_ALREADY_RELEASED: 'That milestone was already released.',
  MILESTONE_SCHEDULE_INVALID: 'The milestone schedule is not valid.',
  INVALID_ARBITER: 'The arbiter must differ from the payer and payee.',
};

/**
 * Return a short, safe English message for a stream, split or escrow contract
 * error. Known codes (on {@link StreamsError}, {@link EscrowError}, or any
 * error carrying a {@link SplitErrorCode}) map to a fixed sentence. Anything
 * else falls back to the original message, untouched, so callers never see raw
 * codes or stack details added by this helper.
 *
 * @example
 * ```typescript
 * import { describeError } from '@stellar-starter-kit/sdk';
 *
 * try {
 *   await client.withdraw(streamId);
 * } catch (error) {
 *   showToast(describeError(error));
 * }
 * ```
 */
export function describeError(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (
      typeof code === 'string' &&
      Object.prototype.hasOwnProperty.call(ERROR_DESCRIPTIONS, code)
    ) {
      return ERROR_DESCRIPTIONS[code as ContractErrorCode];
    }
  }
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (typeof error === 'string' && error.length > 0) return error;
  return 'The transaction failed.';
}

/** Arguments for {@link EscrowClient.releaseMilestone}. */
export interface ReleaseMilestoneParams {
  /** Escrow id as `bigint`, `number`, or decimal string. */
  id: bigint | number | string;
  /** Zero-based index of the milestone to release. */
  index: number;
  /** Payer or arbiter authorizing the release. */
  caller: string;
}

/** Arguments for {@link EscrowClient.createMilestoneEscrow}. */
export interface CreateMilestoneEscrowParams extends CreateEscrowParams {
  /** Milestone amounts in the token's smallest unit, in release order. */
  milestoneAmounts: readonly bigint[];
}

/** The result of a confirmed {@link EscrowClient.createEscrow} call. */
export interface CreateEscrowResult extends WriteResult {
  /** Id the contract assigned to the new escrow. */
  id: bigint;
}

/**
 * `simulateOnly: true` changes the return type of `createEscrow` like every
 * other write; a confirmed create resolves with its id and hash.
 */
export type CreateEscrowResultFor<O extends WriteOptions> = O extends { simulateOnly: true }
  ? SimulationResult
  : CreateEscrowResult;

/** The result of a confirmed {@link EscrowClient.createMilestoneEscrow} call. */
export interface CreateMilestoneEscrowResult extends WriteResult {
  /** Id the contract assigned to the new escrow. */
  id: bigint;
}

/** Arguments for {@link EscrowClient.setMilestones}. */
export interface SetMilestonesParams {
  /** Escrow id as `bigint`, `number`, or decimal string. */
  id: bigint | number | string;
  /** Payer authorizing the schedule; the contract rejects any other caller. */
  caller: string;
  /**
   * Milestone amounts in the token's smallest unit, in release order. The
   * contract requires at least two positive entries that sum to the escrow
   * amount.
   */
  amounts: readonly bigint[];
}

/**
 * Shared machinery for the SDK's contract clients: caches the source account,
 * simulates read calls, and runs the pre-flight/sign/submit/poll pipeline for
 * write calls. Subclasses name the contract's error codes and add the methods.
 */
abstract class SorobanClient {
  protected readonly transport: StreamsTransport;
  private readonly rpc: FailoverTransport;
  private readonly options: StreamsClientOptions;
  /**
   * The source account (and its sequence number), fetched once and shared by
   * every simulate/invoke call. Cached as a promise so concurrent reads — e.g.
   * `getStream` and `claimable` issued together — share one `getAccount`.
   */
  private account: Promise<Account> | null = null;

  /**
   * @param options - Endpoint, contract id, network and (for writes) the
   *   connected account plus its signer. See {@link StreamsClientOptions}.
   * @example
   * ```typescript
   * // Read-only client: safe to construct during SSR without a wallet.
   * const publicClient = new StreamsClient({
   *   contractId,
   *   rpcUrl: 'https://soroban-testnet.stellar.org',
   *   networkPassphrase: 'Test SDF Network ; September 2015',
   *   publicKey: serviceAccountPublicKey,
   * });
   * await publicClient.getConfig();
   * ```
   */
  constructor(options: StreamsClientOptions) {
    this.options = options;
    const urls = configuredRpcUrls(options);
    const timeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    // Every per-host transport gets its own timeout, inside the failover
    // layer, so a hung host rotates to the next one like any other failure.
    const endpoint = (url: string, transport: StreamsTransport) => ({
      url,
      transport: new TimeoutTransport(transport, timeoutMs, url),
    });
    if (options.transport instanceof FailoverTransport) {
      this.rpc = options.transport;
    } else if (Array.isArray(options.transport)) {
      if (options.transport.length === 0) {
        throw new Error('Pass at least one injected transport, or leave `transport` unset.');
      }
      this.rpc = new FailoverTransport(
        options.transport.map((transport, index) =>
          endpoint(urls[index] ?? `injected transport ${index + 1}`, transport),
        ),
        options.onRpcFailover,
      );
    } else if (options.transport) {
      const url = urls[0] ?? 'injected transport';
      this.rpc = new FailoverTransport([endpoint(url, options.transport)], options.onRpcFailover);
    } else {
      if (urls.length === 0) {
        throw new Error('Configure at least one RPC endpoint with `rpcUrl` or `rpcUrls`.');
      }
      const create =
        options.transportFactory ??
        ((url: string) => new SorobanRpc.Server(url) as StreamsTransport);
      this.rpc = new FailoverTransport(
        urls.map((url) => endpoint(url, create(url))),
        options.onRpcFailover,
      );
    }
    this.transport = this.rpc;
    if (options.sourceAccount !== undefined) {
      const injected = injectedAccount(options.sourceAccount);
      this.account = Promise.resolve(injected);
    }
  }

  /**
   * The newest ledger the active RPC host has closed: its sequence and, when
   * the host reports it, its close time. Compare a cached event cursor's
   * ledger with `sequence` to see how far behind it is.
   *
   * The read goes through the same transport as every other call, so it uses
   * the active host, fails over to the next on a transport failure, and is
   * bounded by {@link StreamsClientOptions.requestTimeoutMs}.
   *
   * @returns `{ sequence, closeTime }`. `closeTime` is a Unix timestamp in
   *   seconds, or `null` when the host's RPC version does not report one.
   * @example
   * ```typescript
   * const { sequence } = await client.getLatestLedger();
   * console.log(`cursor is ${sequence - cursorLedger} ledgers behind`);
   * ```
   */
  async getLatestLedger(): Promise<LatestLedger> {
    const response = await this.transport.getLatestLedger();
    // `closeTime` is Unix seconds as a string. Older RPC versions leave it out
    // even though the response type declares it, so check before converting.
    const raw: unknown = response.closeTime;
    const closeTime =
      typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw))
        ? Number(raw)
        : null;
    return { sequence: response.sequence, closeTime };
  }

  /** The RPC host currently serving requests, useful when diagnosing latency. */
  get activeRpcUrl(): string {
    return this.rpc.activeUrl;
  }

  /** Every configured RPC URL, in preference order. */
  get rpcUrls(): string[] {
    return this.rpc.urls;
  }

  /** Numeric contract codes the subclass knows, keyed by their stable names. */
  protected abstract readonly errorCodes: Record<number, string>;

  /** Builds the subclass's error type for a contract failure. */
  protected abstract newContractError(message: string, contractCode: number | undefined): Error;

  /** Builds the contract handle on demand (kept lazy so the client can be
   * constructed before a contract id is configured, e.g. during SSR). */
  protected get contract(): Contract {
    if (!this.options.contractId) {
      throw new Error('No contract id configured.');
    }
    return new Contract(this.options.contractId);
  }

  /** The connected wallet's address, for calls that pass it as an argument. */
  protected get publicKey(): string | undefined {
    return this.options.publicKey;
  }

  /**
   * The configured contract id.
   *
   * @returns The `stream` contract id (`C...`) the client was constructed with.
   * @example
   * ```typescript
   * if (client.contractId !== expectedContractId) {
   *   throw new Error('Client is pointed at the wrong deployment.');
   * }
   * ```
   */
  get contractId(): string {
    return this.options.contractId;
  }

  /**
   * Returns a fresh copy of the cached source account, fetching it on first
   * use. A copy is handed out because `TransactionBuilder.build()` increments
   * the sequence number of the account it is given, and simulations must not
   * advance the cached sequence.
   */
  private async sourceAccount(): Promise<Account> {
    const { publicKey } = this.options;
    if (!publicKey) {
      throw new Error('A connected wallet (publicKey) is required for this operation.');
    }
    if (!this.account) {
      const pending = this.transport.getAccount(publicKey);
      this.account = pending;
      // Don't cache failures; the next call should retry the fetch.
      pending.catch(() => {
        if (this.account === pending) this.account = null;
      });
    }
    const cached = await this.account;
    return new Account(cached.accountId(), cached.sequenceNumber());
  }

  /**
   * Drops the cached source account so the next call re-fetches it. Called
   * automatically after every submitted write (its sequence number has been
   * consumed); call it yourself if the account is used from elsewhere.
   *
   * @returns Nothing.
   * @example
   * ```typescript
   * // The source account also transacts outside this client, so its cached
   * // sequence number may be stale before the next write.
   * client.invalidateAccount();
   * await client.withdraw(streamId);
   * ```
   */
  invalidateAccount(): void {
    this.account = null;
  }

  /**
   * The deployed contract's interface version, read from its `version()` view.
   *
   * `stream`, `splits` and `escrow` all report the shared `CONTRACT_VERSION`
   * constant, so `StreamsClient` and `EscrowClient` answer with the same number
   * for one deployment. Compare the result with {@link SUPPORTED_CONTRACT_VERSION}
   * — {@link describeVersionMismatch} turns the comparison into a message —
   * before trusting a deployment a dashboard was configured with.
   *
   * @returns The contract's `u32` interface version.
   * @throws StreamsError / EscrowError when the simulation fails.
   * @example
   * ```typescript
   * import { describeVersionMismatch } from '@stellar-starter-kit/sdk';
   *
   * const onChain = await client.getVersion();
   * const problem = describeVersionMismatch(onChain);
   * if (problem) throw new Error(problem);
   * ```
   */
  async getVersion(): Promise<number> {
    return (await this.simulate('version')) as number;
  }

  /** Simulates a read-only call on the client's contract and returns the decoded result. */
  protected simulate(method: string, ...args: xdr.ScVal[]): Promise<unknown> {
    return this.simulateOn(this.contract, method, ...args);
  }

  /** Simulates a read-only call and rejects with AbortError when `signal` aborts. */
  protected async simulateRead(
    method: string,
    args: xdr.ScVal[],
    signal?: AbortSignal,
  ): Promise<unknown> {
    throwIfAborted(signal);
    const result = await this.simulate(method, ...args);
    throwIfAborted(signal);
    return result;
  }

  /** Simulates a read-only call on any contract and returns the decoded result. */
  protected async simulateOn(
    contract: Contract,
    method: string,
    ...args: xdr.ScVal[]
  ): Promise<unknown> {
    const account = await this.sourceAccount();
    const tx = new TransactionBuilder(account, {
      fee: '100',
      networkPassphrase: this.options.networkPassphrase,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(30)
      .build();

    const response = await this.transport.simulateTransaction(tx);
    if (SorobanRpc.Api.isSimulationError(response)) {
      throw this.simulationFailure(method, response.error);
    }
    const retval = response.result?.retval;
    if (!retval) {
      throw new Error(`Simulation of ${method} returned no value.`);
    }
    return scValToNative(retval);
  }

  /** Builds, signs, submits and confirms a state-changing contract call. */
  protected async invoke<O extends WriteOptions>(
    method: string,
    args: xdr.ScVal[],
    opts: O = {} as O,
    capture?: { contractEvents?: xdr.ContractEvent[]; returnValue?: xdr.ScVal },
  ): Promise<WriteResultFor<O>> {
    const { publicKey, signTransaction, networkPassphrase } = this.options;
    if (!publicKey) {
      throw new Error('A connected wallet (publicKey) is required for this operation.');
    }
    if (!opts.simulateOnly && !signTransaction) {
      throw new Error('A connected wallet is required to submit transactions.');
    }
    const signal = opts.signal ?? this.options.signal;
    const fee = opts.fee === undefined ? DEFAULT_WRITE_FEE : validateFee(opts.fee);
    // Enforce the fee ceiling before any transaction is built or a wallet
    // prompt is opened. The stricter of the client and per-call maxFee wins.
    const maxFee = maxFeeLimit(this.options.maxFee, opts.maxFee);
    assertWithinMaxFee(fee, maxFee);
    if (opts.memo !== undefined) {
      // Validate first so malformed memos keep their specific error message.
      toMemo(opts.memo);
      // SDK 17 rejects memos on Soroban transactions, so fail before any network call.
      throw new Error('Soroban transactions cannot have a memo; remove the memo option.');
    }

    // A cached sequence can go stale if the account transacted elsewhere; in
    // that case re-fetch it once and rebuild instead of failing the call.
    for (let attempt = 0; ; attempt++) {
      throwIfAborted(signal);
      const account = await this.sourceAccount();
      throwIfAborted(signal);
      const builder = new TransactionBuilder(account, {
        fee,
        networkPassphrase,
      })
        .addOperation(this.contract.call(method, ...args))
        .setTimeout(30);
      const tx = builder.build();

      // Simulate before preparing so a call that cannot succeed fails with the
      // contract's own error instead of an opaque failure mid-assembly — and
      // without opening a wallet prompt for a doomed transaction. A dry run
      // always simulates, because that simulation *is* the result.
      let simulated: SorobanRpc.Api.SimulateTransactionResponse | undefined;
      if (opts.simulateOnly || !this.options.skipSimulation) {
        simulated = await this.transport.simulateTransaction(tx);
        throwIfAborted(signal);
        if (SorobanRpc.Api.isSimulationError(simulated)) {
          throw this.simulationFailure(method, simulated.error);
        }
      }

      if (opts.simulateOnly) {
        return this.dryRun(
          tx,
          simulated as SorobanRpc.Api.SimulateTransactionSuccessResponse,
        ) as WriteResultFor<O>;
      }

      throwIfAborted(signal);
      const prepared = await this.transport.prepareTransaction(tx);
      // Never open a wallet prompt for a call the caller already cancelled.
      throwIfAborted(signal);
      const signedXdr = await signTransaction!(prepared.toXDR(), {
        networkPassphrase,
        address: publicKey,
      });
      throwIfAborted(signal);

      const inner = TransactionBuilder.fromXDR(signedXdr, networkPassphrase) as Transaction;

      let hash: string;
      try {
        hash = await this.submit(
          this.options.feeBump ? await this.bumpFees(inner, maxFee) : inner,
          signal,
        );
      } catch (error) {
        this.invalidateAccount();
        if (error instanceof StaleSequenceError && attempt === 0) continue;
        throw error;
      }
      // Invalidation point: once the network has accepted the transaction its
      // sequence number is consumed (whether it later succeeds or fails).
      this.invalidateAccount();
      return this.poll(hash, signal, capture) as unknown as WriteResultFor<O>;
    }
  }

  /**
   * Assembles a simulated transaction without signing or submitting it, and
   * reports the resource estimates callers use to budget a write.
   */
  private dryRun(
    tx: Transaction,
    simulated: SorobanRpc.Api.SimulateTransactionSuccessResponse,
  ): SimulationResult {
    const assembled = SorobanRpc.assembleTransaction(tx, simulated).build();
    const resources = simulated.transactionData?.build().resources;
    return {
      transaction: assembled,
      minResourceFee: simulated.minResourceFee ?? '0',
      cpuInsns: resources ? resources.instructions.toString() : '0',
      // Soroban charges for both reading ledger entries and writing them back.
      memBytes: resources ? (resources.diskReadBytes + resources.writeBytes).toString() : '0',
      auth: simulated.result?.auth ?? [],
    };
  }

  /**
   * Wraps a wallet-signed inner transaction in a fee-bump transaction signed by
   * the configured sponsor. The inner transaction keeps the user as its source
   * account and signature, so the contract still attributes the call to them;
   * the sponsor only adds an envelope that pays the fee.
   *
   * @throws StreamsError when the sponsor's signer returns something other than
   * a signed fee-bump envelope.
   */
  private async bumpFees(inner: Transaction, maxFee?: string): Promise<FeeBumpTransaction> {
    const { feeBump } = this.options;
    if (!feeBump) {
      throw new Error('bumpFees called without a feeBump hook.');
    }
    const { networkPassphrase } = this.options;
    const { feeSource, signTransaction, baseFee } = feeBump;
    // `buildFeeBumpTransaction` rejects a rate below the inner transaction's
    // own, so borrowing that rate is both the cheapest and the always-valid
    // default: the sponsor pays it once per inner operation and once for the
    // fee-bump envelope itself.
    const rate =
      baseFee === undefined
        ? ceilDiv(BigInt(inner.fee), BigInt(inner.operations.length)).toString()
        : String(baseFee);
    // The outer (sponsor) fee is capped by the same ceiling as the inner fee.
    assertWithinMaxFee(rate, maxFee);

    const unsigned = TransactionBuilder.buildFeeBumpTransaction(
      feeSource,
      rate,
      inner,
      networkPassphrase,
    );
    const signedXdr = await signTransaction(unsigned.toXDR(), {
      networkPassphrase,
      address: feeSource,
    });
    const signed = TransactionBuilder.fromXDR(signedXdr, networkPassphrase);
    if (!(signed instanceof FeeBumpTransaction)) {
      throw new StreamsError(
        `feeBump.signTransaction for ${feeSource} must return the signed fee-bump envelope it was given.`,
      );
    }
    return signed;
  }

  private get pollIntervalMs(): number {
    return this.options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  }

  private get pollTimeoutMs(): number {
    return this.options.pollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;
  }

  /**
   * Submits a signed transaction. `TRY_AGAIN_LATER` means the RPC node queued
   * nothing (e.g. its mempool is full), so the same envelope is resent with
   * exponential backoff instead of surfacing an error to the user.
   */
  private async submit(
    tx: Transaction | FeeBumpTransaction,
    signal?: AbortSignal,
  ): Promise<string> {
    const startedAt = Date.now();
    let delay = this.pollIntervalMs;
    for (;;) {
      throwIfAborted(signal);
      const submitted = await this.transport.sendTransaction(tx);
      if (submitted.status === 'ERROR') {
        if (innermostResult(submitted.errorResult?.result)?.type === 'txBadSeq') {
          throw new StaleSequenceError(
            `Transaction ${submitted.hash} used a stale sequence number.`,
          );
        }
        throw this.newContractError(
          `Transaction ${submitted.hash} was rejected: ${describeTransactionResult(submitted.errorResult)}` +
            describeDiagnostics(submitted.diagnosticEvents),
          contractErrorCodeFromEvents(submitted.diagnosticEvents),
        );
      }
      if (submitted.status !== 'TRY_AGAIN_LATER') {
        // PENDING or DUPLICATE: the transaction is in flight; confirm it by polling.
        return submitted.hash;
      }
      const elapsed = Date.now() - startedAt;
      if (elapsed + delay > this.pollTimeoutMs) {
        throw new Error(
          `RPC kept answering TRY_AGAIN_LATER for transaction ${submitted.hash} after ${formatElapsed(elapsed)}.`,
        );
      }
      await sleep(delay, signal);
      delay = Math.min(delay * 2, MAX_BACKOFF_MS);
    }
  }

  /**
   * Polls `getTransaction` until the transaction succeeds, fails, or times out.
   * A successful invoke also reports the contract's return value, which is the
   * only truthful source for values the caller cannot predict, such as the ids
   * allocated by `create_streams`.
   */
  private poll(
    hash: string,
    signal?: AbortSignal,
    capture?: { contractEvents?: xdr.ContractEvent[]; returnValue?: xdr.ScVal },
  ): Promise<{
    hash: string;
    returnValue?: xdr.ScVal;
  }> {
    return pollTransaction(this.transport, hash, {
      pollIntervalMs: this.pollIntervalMs,
      pollTimeoutMs: this.pollTimeoutMs,
      signal,
      capture,
    });
  }

  /**
   * A subclass error for a failed simulation. Known contract codes are named in
   * the message; unknown ones keep the raw error text untouched.
   */
  private simulationFailure(method: string, error: string): Error {
    const contractCode = contractErrorCode(error);
    const code = contractCode === undefined ? undefined : this.errorCodes[contractCode];
    if (code === undefined) {
      return this.newContractError(`Simulation of ${method} failed: ${error}`, contractCode);
    }
    return this.newContractError(
      `Simulation of ${method} failed: ${code} (contract error #${contractCode}) — ${error}`,
      contractCode,
    );
  }
}

/** One stream in a {@link StreamsClient.createStreams} batch. */
export interface CreateStreamsEntry {
  /** Address that receives the stream. */
  recipient: string;
  /** Amount to lock, in the token's smallest unit, as a decimal integer string. */
  amount: string;
  /** Unix seconds the stream starts vesting. */
  startTime: number;
  /** Unix seconds the stream is fully vested; must be after `startTime`. */
  endTime: number;
  /** Unix seconds before which nothing is claimable; between start and end. */
  cliffTime: number;
}

/**
 * Arguments for {@link StreamsClient.createStreamFromAmount}. Same as
 * {@link CreateStreamParams}, but `amount` is a human-readable decimal string in
 * the token's display unit (for example `'12.5'` XLM) instead of smallest units.
 */
export type CreateStreamFromAmountParams = Omit<CreateStreamParams, 'amount'> & {
  /** Human-readable amount in the token's display unit, e.g. `'12.5'`. */
  amount: string;
};

/** Arguments for {@link StreamsClient.setMetadata}. */
export interface SetMetadataParams {
  /** Stream id as `bigint`, `number`, or decimal string. */
  id: bigint | number | string;
  /** Sender of the stream; its address is passed as the contract's explicit `sender` argument. */
  sender: string;
  /** New label, at most 64 UTF-8 bytes. */
  label: string;
  /** New reference, at most 128 UTF-8 bytes. */
  reference: string;
}

/** Arguments for {@link StreamsClient.createStreams}. */
export interface CreateStreamsParams {
  /** Account that funds every stream and signs the batch. */
  sender: string;
  /** Token contract id (`C...`) every stream locks. */
  token: ContractId;
  /** Streams to create, 1 to {@link MAX_BATCH_STREAMS} entries. */
  entries: CreateStreamsEntry[];
}

/** The result of a confirmed {@link StreamsClient.createStreams} call. */
export interface CreateStreamsResult extends WriteResult {
  /** Ids allocated by the contract, in `entries` order. */
  ids: bigint[];
}

/**
 * `simulateOnly: true` changes the return type of `createStreams` like every
 * other write; a confirmed batch resolves with its ids and hash.
 */
export type CreateStreamsResultFor<O extends WriteOptions> = O extends { simulateOnly: true }
  ? SimulationResult
  : CreateStreamsResult;

/**
 * A typed client for the Stellar Streams protocol. Read calls simulate against
 * Soroban RPC. Write calls are simulated first — aborting with a readable
 * {@link StreamsError} before any wallet prompt when the contract would reject
 * them — then prepared, signed by the injected wallet signer, submitted, and
 * polled to completion. Write calls accept an `AbortSignal` that cancels the
 * wallet prompt, the submission and the confirmation poll.
 *
 * One client per (contract, network) pair is enough: the source account and
 * each token's metadata are cached on the instance, and concurrent reads share
 * a single `getAccount` round trip.
 * @example
 * ```typescript
 * import { StreamsClient, assetContractId } from '@stellar-starter-kit/sdk';
 *
 * const client = new StreamsClient({
 *   contractId: process.env.NEXT_PUBLIC_STREAM_CONTRACT_ID!,
 *   rpcUrl: 'https://soroban-testnet.stellar.org',
 *   networkPassphrase: 'Test SDF Network ; September 2015',
 *   publicKey: address,
 *   signTransaction: (txXdr) => wallet.signTransaction(txXdr),
 * });
 *
 * const stream = await client.getStream(1n);
 * const claimable = stream ? await client.claimable(stream.id) : 0n;
 * ```
 */
export class StreamsClient extends SorobanClient {
  protected readonly errorCodes = STREAM_ERROR_CODES;

  protected newContractError(message: string, contractCode: number | undefined): Error {
    return new StreamsError(message, contractCode);
  }

  /** Token metadata never changes for a deployed contract, so cache it per id. */
  private readonly tokens = new Map<string, Promise<TokenMetadata>>();

  /**
   * Fetch a stream by id, decoded from the contract's `Stream` struct into the
   * camelCase `Stream` shape (`u64`/`i128` fields arrive as decimal strings).
   *
   * @param id - Stream id as `bigint`, `number`, or decimal string.
   * @returns The stream, or `null` when no stream with that id exists.
   * @throws StreamsError when the simulation fails with a contract error.
   * @example
   * ```typescript
   * const stream = await client.getStream(12);
   * if (stream) {
   *   console.log(stream.recipient, stream.totalAmount, stream.cancelled);
   * }
   * ```
   */
  async getStream(id: bigint | number | string): Promise<Stream | null> {
    const raw = await this.simulate('get_stream', nativeToScVal(BigInt(id), { type: 'u64' }));
    return raw === null ? null : normalizeStream(raw);
  }

  /**
   * Fetch multiple streams by id in a single simulation.
   *
   * The returned array is aligned with `ids`: each position holds the stream
   * for that id, or `null` when no stream exists. Duplicate ids are encoded
   * once and their result is repeated in the output. An empty input resolves
   * to `[]` without an RPC call.
   *
   * @param ids - Stream ids as `bigint`, `number`, or decimal strings.
   * @returns Streams aligned with `ids`, with `null` for missing ids.
   * @throws StreamsError when the simulation fails with a contract error.
   * @example
   * ```typescript
   * const streams = await client.getStreams([1n, 2n, 3n]);
   * const found = streams.filter((stream): stream is Stream => stream !== null);
   * ```
   */
  async getStreams(ids: readonly (bigint | number | string)[]): Promise<(Stream | null)[]> {
    if (ids.length === 0) return [];
    const normalized = ids.map((id) => BigInt(id));
    const unique: bigint[] = [];
    const positions: number[] = [];
    const indexById = new Map<string, number>();
    for (const id of normalized) {
      const key = id.toString();
      let index = indexById.get(key);
      if (index === undefined) {
        index = unique.length;
        indexById.set(key, index);
        unique.push(id);
      }
      positions.push(index);
    }
    const raw = await this.simulate('get_streams', nativeToScVal(unique, { type: 'u64' }));
    if (!Array.isArray(raw)) {
      throw new ContractResponseError('get_streams', '<response>', 'an array');
    }
    const decoded = raw.map((entry) =>
      entry === null || entry === undefined ? null : normalizeStream(entry),
    );
    return positions.map((index) => decoded[index] ?? null);
  }

  /**
   * Fetch protocol configuration: who can set the treasury and the protocol fee.
   *
   * @returns The admin, treasury and `feeBps`, or `null` when the contract has
   *   not been initialized yet.
   * @throws StreamsError when the simulation fails with a contract error.
   * @example
   * ```typescript
   * const config = await client.getConfig();
   * if (!config) console.warn('Deploy the contract, then call initialize().');
   * else console.log(`Fee: ${config.feeBps / 100}% (admin ${config.admin})`);
   * ```
   */
  async getConfig(): Promise<StreamConfig | null> {
    const raw = await this.simulate('get_config');
    if (raw === null) return null;
    return normalizeConfig(raw);
  }

  /**
   * Currently withdrawable amount for a stream, in the token's smallest unit.
   *
   * @param id - Stream id as `bigint`, `number`, or decimal string.
   * @returns Vested-but-unclaimed amount; `0n` before the cliff or once
   *   everything has been withdrawn.
   * @throws StreamsError when the simulation fails with a contract error, e.g.
   *   `STREAM_NOT_FOUND` (contract error `#4`) for an unknown id.
   * @example
   * ```typescript
   * import { formatTokenAmount } from '@stellar-starter-kit/utils';
   *
   * const { decimals } = await client.getTokenMetadata(stream.token);
   * const claimable = await client.claimable(stream.id);
   * console.log(`${formatTokenAmount(claimable, decimals)} withdrawable now`);
   * ```
   */
  async claimable(id: bigint | number | string): Promise<bigint> {
    return (await this.simulate('claimable', nativeToScVal(BigInt(id), { type: 'u64' }))) as bigint;
  }

  /**
   * Currently withdrawable amounts for several streams in one simulation,
   * aligned with `ids`: each position holds the claimable amount for that id,
   * or `null` when no stream exists with that id.
   *
   * An empty input throws before any RPC call.
   *
   * @param ids - Stream ids as `bigint`, `number`, or decimal strings.
   * @returns Claimable amounts aligned with `ids`, with `null` for unknown ids.
   * @throws Error when `ids` is empty.
   * @throws StreamsError when the simulation fails with a contract error.
   * @example
   * ```typescript
   * const amounts = await client.claimableBatch([1n, 2n, 3n]);
   * ```
   */
  async claimableBatch(ids: readonly (bigint | number | string)[]): Promise<(bigint | null)[]> {
    if (ids.length === 0) {
      throw new Error('claimableBatch requires at least one stream id.');
    }
    const normalized = ids.map((id) => BigInt(id));
    const raw = await this.simulate('claimable_batch', nativeToScVal(normalized, { type: 'u64' }));
    if (!Array.isArray(raw)) {
      throw new ContractResponseError('claimable_batch', '<response>', 'an array');
    }
    return raw.map((entry) => (entry === null || entry === undefined ? null : (entry as bigint)));
  }

  /**
   * Total amount vested so far, in the token's smallest unit — including what
   * has already been withdrawn.
   *
   * @param id - Stream id as `bigint`, `number`, or decimal string.
   * @returns Vested amount; equals the total once `endTime` has passed.
   * @throws StreamsError when the simulation fails with a contract error, e.g.
   *   `STREAM_NOT_FOUND` (contract error `#4`) for an unknown id.
   * @example
   * ```typescript
   * const vested = await client.vested(stream.id);
   * const progress = Number(vested) / Number(stream.totalAmount); // 0…1
   * ```
   */
  async vested(id: bigint | number | string): Promise<bigint> {
    return (await this.simulate('vested', nativeToScVal(BigInt(id), { type: 'u64' }))) as bigint;
  }

  /**
   * The part of a stream's total that has not vested yet, in the token's
   * smallest unit — `totalAmount - vested`, clamped at zero.
   *
   * @param id - Stream id as `bigint`, `number`, or decimal string.
   * @param signal - Cancels the read; a pre-aborted signal makes no RPC call.
   * @returns Unvested amount as a `bigint`.
   * @throws StreamsError when the simulation fails with a contract error, e.g.
   *   `STREAM_NOT_FOUND` (contract error `#4`) for an unknown id.
   */
  async getUnvested(id: bigint | number | string, signal?: AbortSignal): Promise<bigint> {
    const idArg = nativeToScVal(BigInt(id), { type: 'u64' });
    const raw = await this.simulateRead('unvested', [idArg], signal);
    if (typeof raw !== 'bigint') {
      throw new ContractResponseError('unvested', '<response>', 'a bigint');
    }
    return raw;
  }

  /**
   * Preview what {@link withdraw} would pay right now: the gross claimable
   * amount, the protocol fee and the net recipient payout, all from the
   * contract's own calculation.
   *
   * @param id - Stream id as `bigint`, `number`, or decimal string.
   * @param signal - Cancels the read; a pre-aborted signal makes no RPC call.
   * @returns `{ gross, fee, net }` as `bigint` amounts in the token's smallest unit.
   * @throws StreamsError when the simulation fails with a contract error, e.g.
   *   `STREAM_NOT_FOUND` or `STREAM_PAUSED`.
   */
  async previewWithdraw(
    id: bigint | number | string,
    signal?: AbortSignal,
  ): Promise<WithdrawPreview> {
    const idArg = nativeToScVal(BigInt(id), { type: 'u64' });
    const raw = await this.simulateRead('preview_withdraw', [idArg], signal);
    return normalizeWithdrawPreview(raw);
  }

  /**
   * Read a stream's vested and claimable amounts in one call, from a single
   * contract read — cheaper and consistent compared with calling
   * {@link vested} and {@link claimable} back to back.
   *
   * @param id - Stream id as `bigint`, `number`, or decimal string.
   * @returns `{ vested, claimable }` as `bigint` amounts in the token's smallest unit.
   * @throws StreamsError when the simulation fails with a contract error, e.g.
   *   `STREAM_NOT_FOUND` (contract error `#4`) for an unknown id.
   * @example
   * ```typescript
   * const { vested, claimable } = await client.getVestingSummary(stream.id);
   * console.log(`${claimable} of ${vested} vested is withdrawable now`);
   * ```
   */
  async getVestingSummary(id: bigint | number | string): Promise<VestingSummary> {
    const raw = await this.simulate('vesting_summary', nativeToScVal(BigInt(id), { type: 'u64' }));
    return normalizeVestingSummary(raw);
  }

  /**
   * The id the next stream will receive.
   *
   * @returns The pending stream id, starting at `1n` on a fresh deployment.
   * @throws StreamsError when the simulation fails with a contract error.
   * @example
   * ```typescript
   * const nextId = await client.nextStreamId();
   * const { hash } = await client.createStream(params);
   * // `nextId` is the id this write consumed, so the stream can be read back:
   * const created = await client.getStream(nextId);
   * ```
   */
  async nextStreamId(): Promise<bigint> {
    return (await this.simulate('next_stream_id')) as bigint;
  }

  /**
   * Find the streams involving an address by scanning the contract's
   * `("stream", "created", id)` events and loading each match with
   * {@link StreamsClient.getStream}.
   *
   * This is a stopgap until a real indexer exists: `getEvents` only serves a
   * node's retained event window (about 1000 ledgers on the public endpoints),
   * so `startLedger` has to fall inside it, and an empty result means "nothing
   * created in the scanned range" rather than "no streams".
   *
   * @param options - the address to search for, as sender or recipient, plus
   * the ledger window, page size and optional resume cursor.
   * @returns `{ streams, cursor }`: the matching streams ordered by the ledger
   * their `created` event landed in (oldest first), and the opaque paging token
   * to pass back as `cursor` for the next incremental scan. Streams whose
   * storage entry has been archived are skipped.
   * @throws Error when `address` is not a Stellar address or the ledger range
   * is empty or unusable, or when a cursor is mixed with a ledger range.
   * @throws InvalidCursorError when `cursor` is not an RPC paging token.
   * @throws StreamsError when a `getStream` lookup for a matched event fails.
   */
  async listStreams(options: ListStreamsOptions): Promise<ListStreamsResult> {
    const { address, cursor } = options;
    assertStreamAddress(address);
    const pageSize = options.pageSize ?? DEFAULT_EVENT_PAGE_SIZE;
    if (pageSize < 1) {
      throw new Error(`pageSize must be at least 1, got: ${pageSize}.`);
    }
    const maxLedgers = options.maxLedgers ?? DEFAULT_EVENT_LOOKBACK_LEDGERS;
    if (!Number.isInteger(maxLedgers) || maxLedgers < 1) {
      throw new Error(`maxLedgers must be a positive integer, got: ${maxLedgers}.`);
    }
    if (cursor !== undefined) {
      assertCursor(cursor);
      if (options.startLedger !== undefined || options.endLedger !== undefined) {
        throw new Error('cursor cannot be combined with startLedger or endLedger.');
      }
    }
    const signal = options.signal;

    let startLedger = options.startLedger;
    let endLedger = options.endLedger;
    if (cursor === undefined && startLedger === undefined) {
      // Anchor the default window on the node's own tip: that is the only
      // reference guaranteed to keep the scan inside its event retention.
      const { sequence } = await this.transport.getLatestLedger();
      startLedger = Math.max(1, sequence - maxLedgers);
      if (endLedger === undefined) endLedger = sequence;
    }
    if (startLedger !== undefined && endLedger !== undefined && endLedger < startLedger) {
      throw new Error(`endLedger ${endLedger} precedes startLedger ${startLedger}.`);
    }

    const filters = [
      {
        type: 'contract' as const,
        contractIds: [this.contract.contractId()],
        topics: [[topicSymbol('stream'), topicSymbol('created'), ANY_TOPIC]],
      },
    ];

    const ids: bigint[] = [];
    const seen = new Set<string>();
    let nextCursor = cursor ?? '';
    let page: SorobanRpc.Api.GetEventsResponse;
    // Event ids already scanned, and the last one: a node that answers a cursor
    // with a page it already sent would otherwise loop until the window ends.
    const scanned = new Set<string>();
    let lastScanned: string | undefined;
    /** Drops events already scanned; `null` when the page has nothing new. */
    const unscanned = (
      events: SorobanRpc.Api.EventResponse[],
    ): SorobanRpc.Api.EventResponse[] | null => {
      const fresh = events.filter((event) => !event.id || !scanned.has(event.id));
      if (events.length > 0 && fresh.length === 0) return null;
      for (const event of fresh) {
        if (!event.id) continue;
        scanned.add(event.id);
        lastScanned = event.id;
      }
      return fresh;
    };

    if (cursor !== undefined) {
      // Soroban RPC rejects a getEvents request that mixes a cursor with a
      // ledger range, so bound the window on this side of the wire.
      page = await this.transport.getEvents({ filters, cursor, limit: pageSize });
      throwIfAborted(signal);
      if (endLedger === undefined) {
        const from = cursorLedger(cursor);
        endLedger = Math.min(page.latestLedger, from + maxLedgers);
      }
    } else {
      page = await this.transport.getEvents({
        filters,
        startLedger: startLedger!,
        ...(endLedger === undefined ? {} : { endLedger }),
        limit: pageSize,
      });
      throwIfAborted(signal);
      // Freeze the tip at the first response so streams created while this call
      // runs cannot appear on a later page and shift the end from under it.
      if (endLedger === undefined) {
        endLedger = Math.min(page.latestLedger, startLedger! + maxLedgers);
      }
    }

    for (;;) {
      throwIfAborted(signal);
      if (cursor !== undefined) {
        // A cursor scan takes each page whole: returning a mid-page cursor
        // would re-fetch the same events forever. The window may overshoot by
        // at most one page, and the returned cursor always makes progress.
        const fresh = unscanned(page.events);
        if (fresh === null) {
          // A repeated page: stop, and resume after the last event scanned.
          if (lastScanned) nextCursor = lastScanned;
          break;
        }
        for (const event of fresh) {
          if (event.id) nextCursor = event.id;
          collectStreamId(event, address, undefined, ids, seen);
        }
        const lastLedger = page.events.at(-1)?.ledger;
        if (lastLedger !== undefined && endLedger !== undefined && lastLedger >= endLedger) break;
        if (page.events.length === 0 || !page.cursor) {
          if (page.cursor) nextCursor = page.cursor;
          break;
        }
        nextCursor = page.cursor;
        page = await this.transport.getEvents({ filters, cursor: page.cursor, limit: pageSize });
        throwIfAborted(signal);
        continue;
      }

      let reachedEnd = false;
      const fresh = unscanned(page.events);
      if (fresh === null) {
        // A repeated page: stop, and resume after the last event scanned.
        if (lastScanned) nextCursor = lastScanned;
        break;
      }
      for (const event of fresh) {
        if (endLedger !== undefined && event.ledger > endLedger) {
          reachedEnd = true;
          break;
        }
        // Advancing by event id keeps the cursor at the last event this window
        // consumed, so resuming cannot skip anything the page also carried.
        if (event.id) nextCursor = event.id;
        collectStreamId(event, address, endLedger, ids, seen);
      }
      if (reachedEnd) break;
      if (page.events.length === 0 || !page.cursor) {
        if (page.cursor) nextCursor = page.cursor;
        break;
      }
      nextCursor = page.cursor;
      page = await this.transport.getEvents({ filters, cursor: page.cursor, limit: pageSize });
      throwIfAborted(signal);
    }

    const streams: Stream[] = [];
    for (let i = 0; i < ids.length; i += STREAM_FETCH_CONCURRENCY) {
      const batch = await Promise.all(
        ids.slice(i, i + STREAM_FETCH_CONCURRENCY).map((id) => this.getStream(id)),
      );
      streams.push(...batch.filter((stream): stream is Stream => stream !== null));
    }
    return { streams, cursor: nextCursor };
  }

  /**
   * Yield every stream matching `options` page by page. Each iteration calls
   * {@link listStreams} with the cursor returned by the previous page, until a
   * page has no streams, the cursor stops advancing, or `signal` aborts. The
   * first page honors the ledger window (`startLedger`/`endLedger`/`maxLedgers`)
   * and every page keeps `pageSize` and `maxLedgers`.
   *
   * @param options - Same filters as {@link listStreams}, including `signal`.
   * @returns An async generator of matching streams in ledger order.
   * @throws Error when any page's arguments are invalid.
   * @throws InvalidCursorError when a cursor is not an RPC paging token.
   * @throws StreamsError when a matched stream cannot be read.
   * @example
   * ```typescript
   * const controller = new AbortController();
   * for await (const stream of client.iterateStreams({
   *   address,
   *   maxLedgers: 500,
   *   pageSize: 50,
   *   signal: controller.signal,
   * })) {
   *   console.log(stream.id, stream.recipient);
   * }
   * ```
   */
  async *iterateStreams(options: ListStreamsOptions): AsyncGenerator<Stream, void, void> {
    const signal = options.signal;
    let cursor = options.cursor;
    const seenCursors = new Set<string>();
    const seenStreams = new Set<string>();
    if (cursor !== undefined) seenCursors.add(cursor);
    for (;;) {
      throwIfAborted(signal);
      const page = await this.listStreams(
        cursor === undefined
          ? options
          : {
              address: options.address,
              cursor,
              pageSize: options.pageSize,
              maxLedgers: options.maxLedgers,
              signal,
            },
      );
      throwIfAborted(signal);
      if (page.streams.length === 0) return;
      for (const stream of page.streams) {
        throwIfAborted(signal);
        if (seenStreams.has(stream.id)) continue;
        seenStreams.add(stream.id);
        yield stream;
      }
      if (!page.cursor) return;
      const repeated = seenCursors.has(page.cursor);
      seenCursors.add(page.cursor);
      cursor = page.cursor;
      // An explicit endLedger is covered completely by the first listStreams
      // scan, so later pages would move beyond the requested window.
      if (options.endLedger !== undefined || repeated) return;
    }
  }

  /**
   * Reads `decimals` and `symbol` from a token contract. Works for any SEP-41
   * token: the native XLM SAC, an issued asset's SAC (see {@link assetContractId}),
   * or a custom Soroban token. Results are cached per contract id.
   *
   * @param tokenId - Token contract id (`C...`).
   * @returns The token's `contractId`, `decimals` and `symbol`.
   * @throws Error when `tokenId` is not a valid `C...` contract address —
   *   before any network call.
   * @throws StreamsError when the token does not implement SEP-41 `decimals`
   *   or `symbol`.
   * @throws TokenMetadataError when the token answers without usable
   *   `decimals` or `symbol`.
   * @example
   * ```typescript
   * import { parseTokenAmount } from '@stellar-starter-kit/utils';
   *
   * const token = assetContractId('native', 'Test SDF Network ; September 2015');
   * const { decimals, symbol } = await client.getTokenMetadata(token); // 7, 'XLM'
   * const amount = parseTokenAmount('100', decimals).toString();       // '1000000000'
   * ```
   */
  /**
   * Forgets cached token metadata, so the next {@link getTokenMetadata} call
   * reads the token contract again. Metadata of a deployed token does not
   * change, so this is only needed after a redeploy on a local network or in
   * tests.
   *
   * @param tokenId - Token contract id to forget. Omit it to forget every token.
   * @example
   * ```typescript
   * client.clearTokenMetadataCache(token); // one token
   * client.clearTokenMetadataCache(); // all of them
   * ```
   */
  clearTokenMetadataCache(tokenId?: string): void {
    if (tokenId === undefined) this.tokens.clear();
    else this.tokens.delete(tokenId);
  }

  async getTokenMetadata(tokenId: ContractId): Promise<TokenMetadata> {
    assertTokenId(tokenId);
    let pending = this.tokens.get(tokenId);
    if (!pending) {
      const token = new Contract(tokenId);
      pending = Promise.all([
        this.simulateOn(token, 'decimals'),
        this.simulateOn(token, 'symbol'),
      ]).then(([decimals, symbol]) => toTokenMetadata(tokenId, decimals, symbol));
      this.tokens.set(tokenId, pending);
      pending.catch(() => this.tokens.delete(tokenId));
    }
    return pending;
  }

  /**
   * Lock tokens and open a new stream. `params.token` may be any token
   * contract id; `params.amount` is in that token's smallest unit, so scale it
   * by the token's own `decimals` (see {@link getTokenMetadata}), not by 7.
   * `params.amount` accepts a decimal string or a `bigint`: a caller holding a
   * `bigint` (a claimable or vested result, say) can pass it as-is, and the
   * client stringifies it before the same validation runs.
   *
   * Inputs are validated before the transaction is built: an invalid address,
   * a non-positive amount, an inconsistent schedule or oversized metadata
   * throws a field-named error without spending a network round trip or a
   * wallet signature. `params.label` and `params.reference` default to no
   * metadata (empty strings).
   *
   * @param params - Sender, recipient, token, amount in the token's smallest
   *   unit (decimal string or `bigint`), the `startTime`/`endTime`/`cliffTime`
   *   schedule (Unix seconds), and optional `label` (64 bytes) / `reference`
   *   (128 bytes) metadata.
   * @returns The hash of the confirmed transaction; resolve the new stream id
   *   with {@link nextStreamId} before the call or by reading events after it.
   * @throws Error when a field is invalid — `sender`/`recipient` are not
   *   `G...`/`C...` addresses, `token` is not a `C...` address, `amount` is not
   *   a positive integer that fits in an `i128`, `endTime <= startTime`,
   *   `cliffTime` is outside the schedule, or the metadata is too long.
   * @throws Error when no `publicKey` / `signTransaction` was configured.
   * @throws StreamsError when the pre-flight simulation or the submitted
   *   transaction is rejected by the contract — e.g. `INVALID_AMOUNT`,
   *   `INVALID_TIME_RANGE`, `INVALID_CLIFF` or `METADATA_TOO_LONG`. The whole
   *   `amount` is pulled from `sender` with the token's own `transfer`, so a
   *   token that refuses the move fails the call too.
   * @example
   * ```typescript
   * import { assetContractId } from '@stellar-starter-kit/sdk';
   * import { parseTokenAmount } from '@stellar-starter-kit/utils';
   *
   * const now = Math.floor(Date.now() / 1_000);
   * const token = assetContractId('native', 'Test SDF Network ; September 2015');
   * const { decimals } = await client.getTokenMetadata(token);
   *
   * // 100 XLM vesting linearly over 30 days, no cliff.
   * const { hash } = await client.createStream({
   *   sender: address,
   *   recipient,
   *   token,
   *   amount: parseTokenAmount('100', decimals).toString(),
   *   startTime: now,
   *   endTime: now + 30 * 86_400,
   *   cliffTime: now,
   *   label: 'Payroll Q3',
   *   reference: 'INV-2026-07',
   * });
   * console.log(`stream funded in ${hash}`);
   * ```
   */
  async createStream<O extends WriteOptions = WriteOptions>(
    params: CreateStreamParams,
    opts: O = {} as O,
  ): Promise<WriteResultFor<O>> {
    const label = params.label ?? '';
    const reference = params.reference ?? '';
    assertAddress(params.sender, 'sender');
    assertAddress(params.recipient, 'recipient');
    assertTokenId(params.token);
    // `amount` may be a bigint; stringify first so validation and the error
    // messages are identical for both input forms.
    const amount = parseAmount(params.amount.toString());
    assertSchedule(params.startTime, params.endTime, params.cliffTime);
    assertMetadata(label, reference);
    return this.invoke(
      'create_stream',
      [
        addressToScVal(params.sender),
        addressToScVal(params.recipient),
        addressToScVal(params.token),
        nativeToScVal(amount, { type: 'i128' }),
        nativeToScVal(BigInt(params.startTime), { type: 'u64' }),
        nativeToScVal(BigInt(params.endTime), { type: 'u64' }),
        nativeToScVal(BigInt(params.cliffTime), { type: 'u64' }),
        nativeToScVal(label, { type: 'string' }),
        nativeToScVal(reference, { type: 'string' }),
      ],
      opts,
    );
  }

  /**
   * Like {@link createStream}, but takes a human-readable amount in the token's
   * display unit instead of smallest units. The scale comes from the token's
   * own `decimals()`, read through the cached {@link getTokenMetadata} — no
   * extra metadata round trip on repeat calls with the same token.
   *
   * `amount` is a plain decimal string (`'12.5'`, `'.5'`, `'100'`). Fractional
   * digits beyond the token's precision are truncated toward zero, matching
   * {@link parseTokenAmount} from `@stellar-starter-kit/utils`. The scaled value
   * must be a positive integer that fits in an `i128`, otherwise it throws
   * before the transaction is built or a wallet prompt is opened.
   *
   * All other fields are validated before the metadata lookup. The contract
   * call itself is identical to `createStream`'s, so simulation errors and
   * write options behave the same way.
   *
   * @param params - Same as {@link CreateStreamParams}, except `amount` is a
   *   decimal string in the token's display unit.
   * @param opts - per-call write options; `opts.signal` aborts the prompt, submission and poll.
   * @returns The hash of the confirmed transaction.
   * @throws Error when a field is invalid, `amount` does not scale to a
   *   positive `i128`, or the token metadata cannot be read.
   * @throws StreamsError when the contract rejects the stream.
   * @example
   * ```typescript
   * // A 7-decimal token: 12.5 -> 125000000 stroops.
   * const { hash } = await client.createStreamFromAmount({
   *   sender: address,
   *   recipient,
   *   token: xlmSac,
   *   amount: '12.5',
   *   startTime: now,
   *   endTime: now + 86_400,
   *   cliffTime: now,
   * });
   * ```
   */
  async createStreamFromAmount<O extends WriteOptions = WriteOptions>(
    params: CreateStreamFromAmountParams,
    opts: O = {} as O,
  ): Promise<WriteResultFor<O>> {
    const label = params.label ?? '';
    const reference = params.reference ?? '';
    // Validate everything that does not need token metadata up front, so a
    // malformed schedule or address never costs a network round trip.
    assertAddress(params.sender, 'sender');
    assertAddress(params.recipient, 'recipient');
    assertTokenId(params.token);
    assertSchedule(params.startTime, params.endTime, params.cliffTime);
    assertMetadata(label, reference);

    const { decimals } = await this.getTokenMetadata(params.token);
    const amount = parseTokenAmount(params.amount, decimals);
    if (amount <= 0n) {
      throw new Error(`Invalid amount: ${params.amount}. Must be greater than 0.`);
    }
    if (amount > I128_MAX) {
      throw new Error(`Invalid amount: ${params.amount}. Must fit in a signed 128-bit integer.`);
    }
    return this.createStream({ ...params, amount: amount.toString() }, opts);
  }

  /**
   * Create up to {@link MAX_BATCH_STREAMS} streams in one transaction, the
   * payroll path: `sender` funds every stream and authorizes once, instead of
   * sending one transaction per recipient.
   *
   * The contract's `create_streams(sender, token, entries)` takes each entry as
   * `(recipient, amount, start_time, cliff_time, end_time)`. Entries carry no
   * metadata: batch streams store an empty `label` and `reference`. The call is
   * all-or-nothing, so one invalid entry moves no tokens and allocates no ids.
   *
   * Every entry is validated with the same rules as {@link createStream} before
   * the transaction is built, and an empty or oversized batch is rejected
   * without a network round trip. The resolved `ids` are the ids the contract
   * allocated, in input order (`ids[i]` belongs to `entries[i]`).
   *
   * @param params - `sender`, `token`, and the entries to create.
   * @param opts - per-call write options; `opts.signal` aborts the prompt, submission and poll.
   * @returns `{ ids, hash }`: the allocated stream ids and the confirmed
   *   transaction hash. With `simulateOnly: true` it resolves with the
   *   simulation instead, like every other write.
   * @throws Error when `sender`/`token` is invalid, `entries` is empty or has
   *   more than {@link MAX_BATCH_STREAMS} items, or an entry's recipient,
   *   amount or schedule is invalid — before any network call.
   * @throws Error when no `publicKey` / `signTransaction` was configured.
   * @throws StreamsError when the contract rejects the batch — `EMPTY_BATCH`,
   *   `BATCH_TOO_LARGE`, `BATCH_OVERFLOW`, `INVALID_AMOUNT`,
   *   `INVALID_START_TIME`, `INVALID_TIME_RANGE` or `INVALID_CLIFF`.
   * @example
   * ```typescript
   * const now = Math.floor(Date.now() / 1_000);
   * const { ids, hash } = await client.createStreams({
   *   sender: address,
   *   token: USDC,
   *   entries: payroll.map(({ recipient, amount }) => ({
   *     recipient,
   *     amount: parseTokenAmount(amount, decimals).toString(),
   *     startTime: now,
   *     endTime: now + 30 * 86_400,
   *     cliffTime: now,
   *   })),
   * });
   * // ids[i] is the stream created for entries[i].
   * ```
   */
  async createStreams<O extends WriteOptions = WriteOptions>(
    params: CreateStreamsParams,
    opts: O = {} as O,
  ): Promise<CreateStreamsResultFor<O>> {
    assertAddress(params.sender, 'sender');
    assertTokenId(params.token);
    if (params.entries.length === 0) {
      throw new Error('Invalid entries: a batch must contain at least one stream.');
    }
    if (params.entries.length > MAX_BATCH_STREAMS) {
      throw new Error(
        `Invalid entries: ${params.entries.length} streams. A batch may contain at most ${MAX_BATCH_STREAMS}.`,
      );
    }

    // Same per-entry rules as `createStream`; the contract applies them again.
    // Entries are encoded in the contract's tuple order, which puts the cliff
    // before the end time.
    const entries = params.entries.map((entry) => {
      assertAddress(entry.recipient, 'recipient');
      const amount = parseAmount(entry.amount);
      assertSchedule(entry.startTime, entry.endTime, entry.cliffTime);
      return xdr.ScVal.scvVec([
        addressToScVal(entry.recipient),
        nativeToScVal(amount, { type: 'i128' }),
        nativeToScVal(BigInt(entry.startTime), { type: 'u64' }),
        nativeToScVal(BigInt(entry.cliffTime), { type: 'u64' }),
        nativeToScVal(BigInt(entry.endTime), { type: 'u64' }),
      ]);
    });

    const outcome = await this.invoke(
      'create_streams',
      [addressToScVal(params.sender), addressToScVal(params.token), xdr.ScVal.scvVec(entries)],
      opts,
    );
    if (opts.simulateOnly) return outcome as CreateStreamsResultFor<O>;

    const { hash, returnValue } = outcome as unknown as {
      hash: string;
      returnValue?: xdr.ScVal;
    };
    if (!returnValue) {
      throw new Error(
        `Transaction ${hash} confirmed without a return value, so the created stream ids are unknown.`,
      );
    }
    return { hash, ids: scValToNative(returnValue) as bigint[] } as CreateStreamsResultFor<O>;
  }

  /**
   * Withdraw the vested balance of a stream to its recipient. Only the
   * recipient's own key (or contract) can authorize it.
   *
   * @param id - Stream id as `bigint`, `number`, or decimal string.
   * @param opts - per-call write options; `opts.signal` aborts the prompt, submission and poll.
   * @returns `{ hash }` of the confirmed transaction; the amount actually
   *   transferred (vested minus the protocol fee) is not surfaced by the SDK,
   *   so read the stream again to see the new `withdrawn` total.
   * @throws Error when no `publicKey` / `signTransaction` was configured.
   * @throws StreamsError when the contract rejects the call — `STREAM_NOT_FOUND`,
   *   `NOTHING_TO_WITHDRAW` (before the cliff or when fully withdrawn), or
   *   `TREASURY_NOT_SET` when a fee is configured without a treasury.
   * @example
   * ```typescript
   * try {
   *   const { hash } = await client.withdraw(stream.id);
   *   console.log(`withdrawn in ${hash}`);
   * } catch (error) {
   *   if (error instanceof StreamsError && error.code === 'NOTHING_TO_WITHDRAW') {
   *     console.log(`vested from ${new Date(stream.cliffTime * 1_000)}`);
   *   }
   * }
   * ```
   */
  async withdraw<O extends WriteOptions = WriteOptions>(
    id: bigint | number | string,
    opts: O = {} as O,
  ): Promise<WriteResultFor<O>> {
    return this.invoke('withdraw', [nativeToScVal(BigInt(id), { type: 'u64' })], opts);
  }

  /**
   * Cancel a stream, refunding the unvested balance to the sender. Only the
   * sender can authorize it, and cancelling twice is an error rather than a
   * no-op.
   *
   * @param id - Stream id as `bigint`, `number`, or decimal string.
   * @param opts - per-call write options; `opts.signal` aborts the prompt, submission and poll.
   * @returns The hash of the confirmed transaction; the stream keeps
   *   `cancelled: true` and the recipient can still withdraw what vested.
   * @throws Error when no `publicKey` / `signTransaction` was configured.
   * @throws StreamsError when the contract rejects the call — `STREAM_NOT_FOUND`
   *   or `ALREADY_CANCELLED`.
   * @example
   * ```typescript
   * const { hash } = await client.cancel(stream.id);
   * const cancelled = await client.getStream(stream.id);
   * console.log(cancelled?.cancelled === true); // true
   * ```
   */
  async cancel<O extends WriteOptions = WriteOptions>(
    id: bigint | number | string,
    opts: O = {} as O,
  ): Promise<WriteResultFor<O>> {
    return this.invoke('cancel', [nativeToScVal(BigInt(id), { type: 'u64' })], opts);
  }

  /**
   * Add `amount` to a stream's deposit without changing its payment rate. Only
   * the sender can authorize it, and only while the stream is still streaming:
   * cancelled or already-finished streams are rejected. The schedule's end time
   * is extended in proportion to the deposit, so already-vested tokens stay
   * vested.
   *
   * @param id - Stream id as `bigint`, `number`, or decimal string.
   * @param amount - Amount to add, in the token's smallest unit, as a positive
   *   decimal integer (`bigint`, number, or string).
   * @param opts - per-call write options; `opts.signal` aborts the prompt, submission and poll.
   * @returns `{ hash }` of the confirmed transaction. Read the stream again to
   *   see the new `totalAmount` and `endTime`.
   * @throws Error when `amount` is not a positive integer, or no
   *   `publicKey` / `signTransaction` was configured.
   * @throws StreamsError when the contract rejects the call — `STREAM_NOT_FOUND`,
   *   `INVALID_AMOUNT`, `ALREADY_CANCELLED`, `STREAM_COMPLETED` or
   *   `AMOUNT_OVERFLOW`.
   * @example
   * ```typescript
   * const { hash } = await client.topUp(stream.id, '50000000');
   * const toppedUp = await client.getStream(stream.id);
   * ```
   */
  async topUp<O extends WriteOptions = WriteOptions>(
    id: bigint | number | string,
    amount: bigint | number | string,
    opts: O = {} as O,
  ): Promise<WriteResultFor<O>> {
    const parsed = parseAmount(amount.toString());
    return this.invoke(
      'top_up',
      [nativeToScVal(BigInt(id), { type: 'u64' }), nativeToScVal(parsed, { type: 'i128' })],
      opts,
    );
  }

  /**
   * Pause a stream so nothing further vests until it is resumed. Only the
   * sender can authorize it; pausing an already-paused stream is a no-op.
   *
   * @param id - Stream id as `bigint`, `number`, or decimal string.
   * @param opts - per-call write options; `opts.signal` aborts the prompt, submission and poll.
   * @returns The hash of the confirmed transaction.
   * @throws Error when no `publicKey` / `signTransaction` was configured.
   * @throws StreamsError when the contract rejects the call — `STREAM_NOT_FOUND`
   *   or `ALREADY_CANCELLED`.
   * @example
   * ```typescript
   * await client.pause(stream.id);
   * // withdraw() now fails with StreamsError code 'STREAM_PAUSED'.
   * ```
   */
  async pause<O extends WriteOptions = WriteOptions>(
    id: bigint | number | string,
    opts: O = {} as O,
  ): Promise<WriteResultFor<O>> {
    return this.invoke('pause', [nativeToScVal(BigInt(id), { type: 'u64' })], opts);
  }

  /**
   * Resume a paused stream. Vesting picks up where it stopped; the time spent
   * paused does not count toward the schedule. Only the sender can authorize
   * it; resuming a stream that is not paused is a no-op.
   *
   * @param id - Stream id as `bigint`, `number`, or decimal string.
   * @param opts - per-call write options; `opts.signal` aborts the prompt, submission and poll.
   * @returns The hash of the confirmed transaction.
   * @throws Error when no `publicKey` / `signTransaction` was configured.
   * @throws StreamsError when the contract rejects the call — `STREAM_NOT_FOUND`
   *   or `ALREADY_CANCELLED`.
   * @example
   * ```typescript
   * await client.resume(stream.id);
   * ```
   */
  async resume<O extends WriteOptions = WriteOptions>(
    id: bigint | number | string,
    opts: O = {} as O,
  ): Promise<WriteResultFor<O>> {
    return this.invoke('resume', [nativeToScVal(BigInt(id), { type: 'u64' })], opts);
  }

  /**
   * Hand a stream off to `newRecipient`, e.g. after a key rotation or a sale.
   * The connected wallet signs as the contract's `caller` and must be the
   * stream's current recipient, otherwise the call fails with `UNAUTHORIZED`.
   *
   * Everything not yet withdrawn — including a balance that has vested but was
   * never claimed — becomes withdrawable by `newRecipient` only, so call
   * `withdraw` first to keep what has already vested.
   *
   * @param id - Stream id as `bigint`, `number`, or decimal string.
   * @param newRecipient - The `G...` or `C...` address that takes over the stream.
   * @param opts - per-call write options; `opts.signal` aborts the prompt, submission and poll.
   * @returns The hash of the confirmed transaction.
   * @throws Error when no `publicKey` was configured, or `newRecipient` is not a valid address.
   * @throws StreamsError when the contract rejects the call — `STREAM_NOT_FOUND`,
   *   `UNAUTHORIZED` or `SAME_RECIPIENT`.
   */
  async transferRecipient<O extends WriteOptions = WriteOptions>(
    id: bigint | number | string,
    newRecipient: string,
    opts: O = {} as O,
  ): Promise<WriteResultFor<O>> {
    const { publicKey } = this;
    if (!publicKey) {
      throw new Error('A connected wallet is required to submit transactions.');
    }
    assertAddress(newRecipient, 'newRecipient');
    return this.invoke(
      'transfer_recipient',
      [
        nativeToScVal(BigInt(id), { type: 'u64' }),
        addressToScVal(publicKey),
        addressToScVal(newRecipient),
      ],
      opts,
    );
  }

  /**
   * Replace a stream's `label` and `reference` metadata. Only the stream's
   * sender may call it, and only while the stream is not cancelled.
   *
   * The id, sender and metadata limits are validated before any simulation or
   * wallet prompt. Over-long label or reference values throw here; the
   * contract's own rejections surface as `StreamsError` codes
   * `METADATA_TOO_LONG` or `ALREADY_CANCELLED`.
   *
   * @param params - stream id, sender, label and reference.
   * @param opts - per-call write options; `opts.signal` aborts the prompt, submission and poll.
   * @returns The hash of the confirmed transaction.
   * @throws Error when `sender` is not a valid address or the metadata is too
   *   long, or no `publicKey` / `signTransaction` was configured.
   * @throws StreamsError when the contract rejects the call — `METADATA_TOO_LONG`,
   *   `ALREADY_CANCELLED`, `STREAM_NOT_FOUND` or `UNAUTHORIZED`.
   * @example
   * ```typescript
   * await client.setMetadata({ id: stream.id, sender: address, label: 'Payroll', reference: 'INV-1' });
   * ```
   */
  async setMetadata<O extends WriteOptions = WriteOptions>(
    params: SetMetadataParams,
    opts: O = {} as O,
  ): Promise<WriteResultFor<O>> {
    assertAddress(params.sender, 'sender');
    assertMetadata(params.label, params.reference);
    return this.invoke(
      'set_metadata',
      [
        nativeToScVal(BigInt(params.id), { type: 'u64' }),
        addressToScVal(params.sender),
        nativeToScVal(params.label, { type: 'string' }),
        nativeToScVal(params.reference, { type: 'string' }),
      ],
      opts,
    );
  }

  /**
   * Reduce a stream's total deposit, refunding the difference to the sender.
   * Only the sender may reduce a stream. `newTotal` is the new total amount in
   * the token's smallest unit, as a positive decimal integer string (or a
   * `bigint`); it must be below the current total and at least what has already
   * vested, as enforced by the contract.
   *
   * The amount is validated before a transaction is built or a wallet prompt
   * is opened, and encoded as the contract's `i128` argument.
   *
   * @param id - Stream id as `bigint`, `number`, or decimal string.
   * @param newTotal - New total amount, in the token's smallest unit.
   * @param opts - per-call write options; `opts.signal` aborts the prompt, submission and poll.
   * @returns The hash of the confirmed transaction.
   * @throws Error when `newTotal` is not a positive decimal integer that fits
   *   in an `i128`, or no `publicKey` / `signTransaction` was configured.
   * @throws StreamsError when the contract rejects the call — `STREAM_NOT_FOUND`,
   *   `UNAUTHORIZED`, `ALREADY_CANCELLED`, `REDUCTION_BELOW_VESTED`,
   *   `INVALID_REDUCTION` or `AMOUNT_OVERFLOW`.
   * @example
   * ```typescript
   * const { hash } = await client.reduceStream(stream.id, '500000000'); // halve a 100 XLM stream
   * ```
   */
  async reduceStream<O extends WriteOptions = WriteOptions>(
    id: bigint | number | string,
    newTotal: string | bigint,
    opts: O = {} as O,
  ): Promise<WriteResultFor<O>> {
    const value = parseAmount(newTotal.toString());
    return this.invoke(
      'reduce_stream',
      [nativeToScVal(BigInt(id), { type: 'u64' }), nativeToScVal(value, { type: 'i128' })],
      opts,
    );
  }
}

/** Parameters for creating a reusable split configuration. */
export interface CreateSplitParams {
  /** Account or contract authorizing this configuration. */
  creator: string;
  /** Recipient addresses in payout order. */
  recipients: readonly string[];
  /** Positive integer weights, matching `recipients` positionally. */
  shares: readonly number[];
}

export class SplitInputError extends Error {
  constructor(
    public readonly code:
      | 'EMPTY_RECIPIENTS'
      | 'LENGTH_MISMATCH'
      | 'DUPLICATE_RECIPIENT'
      | 'INVALID_SHARES'
      | 'SHARE_OVERFLOW',
    message: string,
  ) {
    super(message);
    this.name = 'SplitInputError';
  }
}

/** An escrow's milestone schedule, as returned by {@link EscrowClient.getMilestones}. */
export interface EscrowMilestones {
  /** Each milestone's amount in the token's smallest unit, as a decimal string. */
  amounts: string[];
  /** `released[i]` is `true` once milestone `i` has been paid to the payee. */
  released: boolean[];
}

/**
 * A typed client for the escrow contract, mirroring `StreamsClient`: reads
 * simulate against Soroban RPC, writes run through the same pre-flight, sign,
 * submit, and poll pipeline (and accept an `AbortSignal`).
 */
/** Arguments for {@link EscrowClient.listRecentEscrowIds}. */
export interface ListRecentEscrowIdsOptions {
  /** Most ids to return, newest first. Defaults to 20. */
  limit?: number;
  /** Ledgers scanned back from the tip. Defaults to {@link DEFAULT_EVENT_LOOKBACK_LEDGERS}. */
  maxLedgers?: number;
  /** Events per RPC page. Defaults to {@link DEFAULT_EVENT_PAGE_SIZE}. */
  pageSize?: number;
  /** Aborts the scan between RPC pages. */
  signal?: AbortSignal;
}

export class EscrowClient extends SorobanClient {
  protected readonly errorCodes = ESCROW_ERROR_CODES;

  protected newContractError(message: string, contractCode: number | undefined): Error {
    return new EscrowError(message, contractCode);
  }

  /** Fetch an escrow by id. Returns `null` if it does not exist. */
  async getEscrow(id: bigint | number | string): Promise<Escrow | null> {
    const raw = await this.simulate('get_escrow', nativeToScVal(BigInt(id), { type: 'u64' }));
    return raw === null ? null : normalizeEscrow(raw);
  }

  /**
   * The id the next escrow will receive.
   *
   * @returns The pending escrow id, starting at `1n` on a fresh deployment.
   * @throws EscrowError when the simulation fails with a contract error.
   * @example
   * ```typescript
   * const nextId = await client.nextEscrowId();
   * const { hash } = await client.createEscrow({ ...params, id: nextId });
   * // `nextId` is the id this write consumed, so the escrow can be read back:
   * const created = await client.getEscrow(nextId);
   * ```
   */
  /**
   * Ids of recently created escrows, newest first, read from the contract's
   * `("escrow", "created", id)` events.
   *
   * Like {@link StreamsClient.listStreams} this only sees the node's retained
   * event window, so an empty result means "nothing created in the scanned
   * range". Load each id with {@link EscrowClient.getEscrow} for its status.
   */
  async listRecentEscrowIds(options: ListRecentEscrowIdsOptions = {}): Promise<bigint[]> {
    const limit = options.limit ?? 20;
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error(`limit must be a positive integer, got: ${limit}.`);
    }
    const maxLedgers = options.maxLedgers ?? DEFAULT_EVENT_LOOKBACK_LEDGERS;
    if (!Number.isInteger(maxLedgers) || maxLedgers < 1) {
      throw new Error(`maxLedgers must be a positive integer, got: ${maxLedgers}.`);
    }
    const pageSize = options.pageSize ?? DEFAULT_EVENT_PAGE_SIZE;
    const { signal } = options;

    const { sequence } = await this.transport.getLatestLedger();
    throwIfAborted(signal);
    const filters = [
      {
        type: 'contract' as const,
        contractIds: [this.contract.contractId()],
        topics: [[topicSymbol('escrow'), topicSymbol('created'), ANY_TOPIC]],
      },
    ];

    const ids: bigint[] = [];
    const seen = new Set<string>();
    const scanned = new Set<string>();
    let page = await this.transport.getEvents({
      filters,
      startLedger: Math.max(1, sequence - maxLedgers),
      endLedger: sequence,
      limit: pageSize,
    });
    for (;;) {
      throwIfAborted(signal);
      const fresh = page.events.filter((event) => !event.id || !scanned.has(event.id));
      if (page.events.length > 0 && fresh.length === 0) break;
      for (const event of fresh) {
        if (event.id) scanned.add(event.id);
        const topic = event.topic[2];
        if (!topic) continue;
        const id = BigInt(scValToNative(topic) as bigint | number);
        const key = id.toString();
        if (seen.has(key)) continue;
        seen.add(key);
        ids.push(id);
      }
      if (page.events.length < pageSize || !page.cursor) break;
      page = await this.transport.getEvents({ filters, cursor: page.cursor, limit: pageSize });
    }
    return ids.reverse().slice(0, limit);
  }

  async nextEscrowId(): Promise<bigint> {
    return (await this.simulate('next_escrow_id')) as bigint;
  }

  /** Whether the zero-based milestone index has already been released. */
  async isMilestoneReleased(id: bigint | number | string, index: number): Promise<boolean> {
    return (await this.simulate(
      'is_milestone_released',
      nativeToScVal(BigInt(id), { type: 'u64' }),
      nativeToScVal(index, { type: 'u32' }),
    )) as boolean;
  }

  /**
   * The amount still held for the payee: the sum of every unreleased
   * milestone, or the full amount for an escrow without a schedule.
   */
  async getRemainingAmount(id: bigint | number | string): Promise<bigint> {
    const raw = await this.simulate('remaining_amount', nativeToScVal(BigInt(id), { type: 'u64' }));
    if (typeof raw !== 'bigint') {
      throw new ContractResponseError('escrow', 'remaining_amount', 'a bigint');
    }
    return raw;
  }

  /**
   * Fetch an escrow's milestone schedule and which milestones have been paid.
   *
   * Returns `null` when the escrow has no schedule (a plain, single-release
   * escrow, or an unknown id). Otherwise `amounts[i]` is milestone `i`'s amount
   * in the token's smallest unit, as a decimal string, and `released[i]` says
   * whether it has been paid out. The released flags are read in parallel, one
   * `is_milestone_released` simulation per milestone.
   *
   * @example
   * ```typescript
   * const schedule = await escrowClient.getMilestones(7);
   * // => { amounts: ['250', '750'], released: [true, false] }
   * ```
   */
  async getMilestones(id: bigint | number | string): Promise<EscrowMilestones | null> {
    const escrowId = nativeToScVal(BigInt(id), { type: 'u64' });
    const raw = await this.simulate('get_milestones', escrowId);
    if (raw === null || raw === undefined) return null;
    if (!Array.isArray(raw)) {
      throw new Error('Unexpected get_milestones response: expected a list of amounts.');
    }
    const amounts = raw.map((amount) => {
      if (typeof amount !== 'bigint') {
        throw new Error('Unexpected get_milestones response: expected i128 amounts.');
      }
      return amount.toString();
    });
    const released = await Promise.all(
      amounts.map(
        async (_, index) =>
          (await this.simulate(
            'is_milestone_released',
            escrowId,
            nativeToScVal(index, { type: 'u32' }),
          )) === true,
      ),
    );
    return { amounts, released };
  }

  /**
   * Create an escrow in the `created` (unfunded) state. `payer` must sign for
   * it; the contract assigns and returns the new id.
   *
   * @returns `{ id, hash }`: the allocated escrow id and the confirmed
   *   transaction hash. With `simulateOnly: true` it resolves with the
   *   simulation instead, like every other write.
   */
  async createEscrow<O extends WriteOptions = WriteOptions>(
    params: CreateEscrowParams,
    opts: O = {} as O,
  ): Promise<CreateEscrowResultFor<O>> {
    assertTokenId(params.token);
    const outcome = await this.invoke(
      'create_escrow',
      [
        addressToScVal(params.payer),
        addressToScVal(params.payee),
        addressToScVal(params.arbiter),
        addressToScVal(params.token),
        nativeToScVal(BigInt(params.amount), { type: 'i128' }),
        nativeToScVal(BigInt(params.deadline), { type: 'u64' }),
      ],
      opts,
    );
    if (opts.simulateOnly) return outcome as CreateEscrowResultFor<O>;

    const { hash, returnValue } = outcome as unknown as {
      hash: string;
      returnValue?: xdr.ScVal;
    };
    if (!returnValue) {
      throw new Error(
        `Transaction ${hash} confirmed without a return value, so the created escrow id is unknown.`,
      );
    }
    const id = scValToNative(returnValue);
    if (typeof id !== 'bigint') {
      throw new Error(
        `Transaction ${hash} returned an unexpected escrow id; expected a u64 value.`,
      );
    }
    return { id, hash } as CreateEscrowResultFor<O>;
  }

  /**
   * Create an escrow and attach its milestone schedule in one flow.
   *
   * The contract assigns the escrow id and only returns it once the create
   * transaction confirms, so the schedule has to be a second transaction. The
   * payer signs both. When the second transaction fails, the escrow already
   * exists without a schedule and the same payer can call
   * {@link EscrowClient.setMilestones} to attach it later; the escrow has not
   * been funded at this point, so no funds are at risk.
   *
   * `hash` is the hash of the `set_milestones` transaction — the one that makes
   * the escrow usable as a milestone escrow.
   */
  async createMilestoneEscrow<O extends WriteOptions = WriteOptions>(
    params: CreateMilestoneEscrowParams,
    opts: O = {} as O,
  ): Promise<CreateMilestoneEscrowResult | SimulationResult> {
    if (params.milestoneAmounts.length < 2) {
      throw new Error('Invalid milestone schedule: at least two amounts are required.');
    }
    const amounts = params.milestoneAmounts.map((amount) => BigInt(amount));
    if (amounts.some((amount) => amount <= 0n)) {
      throw new Error('Invalid milestone schedule: every amount must be positive.');
    }
    const total = amounts.reduce((sum, amount) => sum + amount, 0n);
    if (total !== BigInt(params.amount)) {
      throw new Error('Invalid milestone schedule: the amounts must sum to the escrow amount.');
    }

    const created = await this.createEscrow(params, opts);
    // A simulation has no assigned id yet, so the schedule is not submitted.
    if (opts.simulateOnly) return created as unknown as SimulationResult;
    const { id } = created as unknown as CreateEscrowResult;
    const scheduled = (await this.setMilestones(
      { id, caller: params.payer, amounts },
      opts,
    )) as unknown as { hash: string };
    return { id, hash: scheduled.hash };
  }

  /**
   * Attach (or replace) the milestone schedule of an unfunded escrow. Only the
   * payer may call this, and only while the escrow is in the `created` state;
   * the contract requires at least two positive amounts that sum to the escrow
   * amount.
   */
  async setMilestones<O extends WriteOptions = WriteOptions>(
    params: SetMilestonesParams,
    opts: O = {} as O,
  ): Promise<WriteResultFor<O>> {
    return this.invoke(
      'set_milestones',
      [
        nativeToScVal(BigInt(params.id), { type: 'u64' }),
        addressToScVal(params.caller),
        nativeToScVal(
          params.amounts.map((amount) => BigInt(amount)),
          { type: ['i128'] },
        ),
      ],
      opts,
    );
  }

  /** Fund the escrow, transferring its amount of the token from the payer. */
  async fundEscrow<O extends WriteOptions = WriteOptions>(
    id: bigint | number | string,
    opts: O = {} as O,
  ): Promise<WriteResultFor<O>> {
    return this.invoke('fund_escrow', [nativeToScVal(BigInt(id), { type: 'u64' })], opts);
  }

  /** Release the funds to the payee. `caller` must be the payer or the arbiter. */
  async releaseEscrow<O extends WriteOptions = WriteOptions>(
    id: bigint | number | string,
    caller: string,
    opts: O = {} as O,
  ): Promise<WriteResultFor<O>> {
    return this.invoke(
      'release_escrow',
      [nativeToScVal(BigInt(id), { type: 'u64' }), addressToScVal(caller)],
      opts,
    );
  }

  /** Release one zero-based milestone to the payee. `caller` must be the payer or arbiter. */
  async releaseMilestone<O extends WriteOptions = WriteOptions>(
    params: ReleaseMilestoneParams,
    opts: O = {} as O,
  ): Promise<WriteResultFor<O>> {
    return this.invoke(
      'release_milestone',
      [
        nativeToScVal(BigInt(params.id), { type: 'u64' }),
        nativeToScVal(params.index, { type: 'u32' }),
        addressToScVal(params.caller),
      ],
      opts,
    );
  }

  /** Refund the funds to the payer. `caller` must be the payee or the arbiter. */
  async refundEscrow<O extends WriteOptions = WriteOptions>(
    id: bigint | number | string,
    caller: string,
    opts: O = {} as O,
  ): Promise<WriteResultFor<O>> {
    return this.invoke(
      'refund_escrow',
      [nativeToScVal(BigInt(id), { type: 'u64' }), addressToScVal(caller)],
      opts,
    );
  }

  /**
   * Cancel the escrow. `caller` must be the payer; a funded escrow can only be
   * cancelled once its deadline has passed.
   */
  async cancelEscrow<O extends WriteOptions = WriteOptions>(
    id: bigint | number | string,
    caller: string,
    opts: O = {} as O,
  ): Promise<WriteResultFor<O>> {
    return this.invoke(
      'cancel_escrow',
      [nativeToScVal(BigInt(id), { type: 'u64' }), addressToScVal(caller)],
      opts,
    );
  }
}

/** Validate a decoded `WithdrawPreview` struct and keep its amounts as `bigint`. */
function normalizeWithdrawPreview(raw: unknown): WithdrawPreview {
  if (typeof raw !== 'object' || raw === null) {
    throw new ContractResponseError('withdraw preview', '<response>', 'an object');
  }
  const { gross, fee, net } = raw as Record<string, unknown>;
  for (const [field, value] of [
    ['gross', gross],
    ['fee', fee],
    ['net', net],
  ] as const) {
    if (typeof value !== 'bigint') {
      throw new ContractResponseError('withdraw preview', field, 'a bigint');
    }
  }
  return { gross: gross as bigint, fee: fee as bigint, net: net as bigint };
}

/** The result of a confirmed {@link SplitsClient.createSplit} call. */
export interface CreateSplitResult extends WriteResult {
  /** Id the contract assigned to the new split, read from its `SplitCreated` event. */
  id: bigint;
}

/** `simulateOnly: true` changes a `createSplit` return type to {@link SimulationResult}. */
export type CreateSplitResultFor<O extends WriteOptions> = O extends { simulateOnly: true }
  ? SimulationResult
  : CreateSplitResult;

/** Inputs for {@link SplitsClient.distribute}. `amount` is in the token's smallest unit. */
export interface DistributeSplitParams {
  /** Split id as `bigint`, `number`, or decimal string. */
  splitId: bigint | number | string;
  /** Address funding the distribution; its authorization is required. */
  from: string;
  /** Token contract id (`C...`) being distributed. */
  token: string;
  /** Amount to distribute, in the token's smallest unit. */
  amount: bigint | number | string;
}

/**
 * A typed client for the splits contract, mirroring `StreamsClient` and
 * `EscrowClient`: reads simulate against Soroban RPC and writes run through the
 * same pre-flight, sign, submit, and poll pipeline.
 */
export class SplitsClient extends SorobanClient {
  protected readonly errorCodes = SPLIT_ERROR_CODES;

  protected newContractError(message: string, contractCode: number | undefined): Error {
    return new SplitsError(message, contractCode);
  }

  async nextSplitId(): Promise<bigint> {
    return (await this.simulate('next_split_id')) as bigint;
  }

  /**
   * Fetch a split by id and normalize the contract struct into the camelCase
   * `Split` shape (`id` and u64 fields become decimal strings).
   *
   * @param id - Split id as `bigint`, `number`, or decimal string.
   * @param signal - Cancels the read; a pre-aborted signal makes no RPC call.
   * @returns The normalized split, or `null` when no split with that id exists.
   * @throws ContractResponseError when the contract returns a malformed struct.
   * @throws SplitsError when the simulation fails with a contract error.
   */
  async getSplit(id: bigint | number | string, signal?: AbortSignal): Promise<Split | null> {
    const idArg = nativeToScVal(BigInt(id), { type: 'u64' });
    const raw = await this.simulateRead('get_split', [idArg], signal);
    return raw === null ? null : normalizeSplit(raw);
  }

  /**
   * Create a split with `creator` as its owner. `shares[i]` is the weight of
   * `recipients[i]`. The new split id is decoded from the `SplitCreated` event
   * the contract emits.
   *
   * @param params - Creator, recipients and matching share weights.
   * @param opts - Per-call write options, including `simulateOnly` and `maxFee`.
   * @returns The confirmed transaction hash and new split id, or a
   *   {@link SimulationResult} with `simulateOnly: true`.
   * @throws Error when the lists differ in length, are empty, or hold an
   *   invalid address, duplicate recipient or non-positive share.
   * @throws SplitsError when the contract rejects the call.
   */
  async createSplit<O extends WriteOptions = WriteOptions>(
    params: CreateSplitParams,
    opts: O = {} as O,
  ): Promise<CreateSplitResultFor<O>> {
    assertAddress(params.creator, 'creator');
    if (params.recipients.length === 0) {
      throw new SplitInputError('EMPTY_RECIPIENTS', 'At least one split recipient is required.');
    }
    if (params.recipients.length !== params.shares.length) {
      throw new SplitInputError(
        'LENGTH_MISMATCH',
        `Invalid split: ${params.recipients.length} recipients and ${params.shares.length} shares. Both lists must have the same length.`,
      );
    }
    const seen = new Set<string>();
    let totalShares = 0n;
    for (let i = 0; i < params.recipients.length; i++) {
      const recipient = params.recipients[i]!;
      assertAddress(recipient, `recipients[${i}]`);
      if (seen.has(recipient)) {
        throw new SplitInputError(
          'DUPLICATE_RECIPIENT',
          `Invalid split: recipient ${recipient} appears more than once.`,
        );
      }
      seen.add(recipient);
      const share = params.shares[i]!;
      if (!Number.isInteger(share) || share <= 0 || share > 0xffffffff) {
        throw new SplitInputError(
          'INVALID_SHARES',
          `Invalid split: share ${share} for recipient ${recipient} must be a positive u32.`,
        );
      }
      totalShares += BigInt(share);
      if (totalShares > 0xffff_ffffn) {
        throw new SplitInputError('SHARE_OVERFLOW', 'The sum of split shares must fit in a u32.');
      }
    }

    const capture: { contractEvents?: xdr.ContractEvent[]; returnValue?: xdr.ScVal } = {};
    const outcome = await this.invoke(
      'create_split',
      [
        addressToScVal(params.creator),
        xdr.ScVal.scvVec(params.recipients.map((recipient) => addressToScVal(recipient))),
        xdr.ScVal.scvVec(params.shares.map((share) => nativeToScVal(share, { type: 'u32' }))),
      ],
      opts,
      capture,
    );
    if (opts.simulateOnly) return outcome as CreateSplitResultFor<O>;

    const { hash, returnValue } = outcome as unknown as {
      hash: string;
      returnValue?: xdr.ScVal;
    };
    const contractEvents = capture.contractEvents;
    let id: bigint | undefined;
    for (const event of contractEvents ?? []) {
      try {
        const body = event.body.v0;
        const decoded = decodeSplitEvent(body.topics, body.data);
        if (decoded?.type === 'SplitCreated') {
          id = decoded.id;
          break;
        }
      } catch {
        // Skip events we cannot decode; the return value below is a fallback.
      }
    }
    if (id === undefined && returnValue) {
      const native = scValToNative(returnValue);
      if (typeof native === 'bigint') id = native;
    }
    if (id === undefined) {
      throw new Error(
        `Transaction ${hash} confirmed without a SplitCreated event, so the new split id is unknown.`,
      );
    }
    return { hash, id } as CreateSplitResultFor<O>;
  }

  /**
   * Distribute `amount` of `token` from `from` across a split's recipients in
   * proportion to their shares. Prepares, signs, submits and polls the
   * transaction, and accepts the same {@link WriteOptions} as every other write.
   *
   * @param params - Split id, funding address, token and amount in smallest units.
   * @param opts - Per-call write options, including `simulateOnly` and `maxFee`.
   * @returns The confirmed transaction hash, or a {@link SimulationResult} with
   *   `simulateOnly: true`.
   * @throws Error when `from`, `token` or `amount` is invalid, or no wallet is connected.
   * @throws SplitsError when the contract rejects the call.
   */
  async distribute<O extends WriteOptions = WriteOptions>(
    params: DistributeSplitParams,
    opts: O = {} as O,
  ): Promise<WriteResultFor<O>> {
    assertAddress(params.from, 'from');
    assertTokenId(params.token);
    const amount = parseAmount(params.amount.toString());
    return this.invoke(
      'distribute',
      [
        nativeToScVal(BigInt(params.splitId), { type: 'u64' }),
        addressToScVal(params.from),
        addressToScVal(params.token),
        nativeToScVal(amount, { type: 'i128' }),
      ],
      opts,
    );
  }
}

/** Validate a decoded `VestingSummary` struct and keep both amounts as `bigint`. */
function normalizeVestingSummary(raw: unknown): VestingSummary {
  if (typeof raw !== 'object' || raw === null) {
    throw new ContractResponseError('vesting summary', '<response>', 'an object');
  }
  const { vested, claimable } = raw as Record<string, unknown>;
  if (typeof vested !== 'bigint') {
    throw new ContractResponseError('vesting summary', 'vested', 'a bigint');
  }
  if (typeof claimable !== 'bigint') {
    throw new ContractResponseError('vesting summary', 'claimable', 'a bigint');
  }
  return { vested, claimable };
}

/** The configured endpoints, primary first, without duplicates or blanks. */
function configuredRpcUrls(options: StreamsClientOptions): string[] {
  const urls: string[] = [];
  const add = (url: string | undefined) => {
    const trimmed = url?.trim();
    if (trimmed && !urls.includes(trimmed)) urls.push(trimmed);
  };
  if (options.rpcUrls?.length) {
    for (const url of options.rpcUrls) add(url);
  } else {
    add(options.rpcUrl);
  }
  return urls;
}

/** Validates a caller-supplied base fee and normalises it to a decimal string. */
function validateFee(fee: string | number): string {
  if (typeof fee === 'number') {
    // Above 2^53 a number may already have been rounded by the time it gets
    // here, so only exact (safe) integers are trusted.
    if (!Number.isSafeInteger(fee) || fee <= 0) {
      throw new Error(
        `Invalid fee: ${fee}. A number fee must be a whole number of stroops between 1 and ` +
          `${Number.MAX_SAFE_INTEGER}; pass a decimal string for larger amounts.`,
      );
    }
    return String(fee);
  }
  if (typeof fee !== 'string' || !/^\d+$/.test(fee)) {
    throw new Error(`Invalid fee: ${fee}. Expected a decimal integer string of stroops.`);
  }
  const value = BigInt(fee);
  if (value <= 0n) {
    throw new Error(`Invalid fee: ${fee}. Must be greater than 0.`);
  }
  return value.toString();
}

/** Validates a fee ceiling and normalises it to a decimal string. */
function validateMaxFee(maxFee: string): string {
  if (!/^\d+$/.test(maxFee)) {
    throw new Error(`Invalid maxFee: ${maxFee}. Expected a decimal integer string of stroops.`);
  }
  const value = BigInt(maxFee);
  if (value <= 0n) {
    throw new Error(`Invalid maxFee: ${maxFee}. Must be greater than 0.`);
  }
  return value.toString();
}

/** The stricter (lower) of the client and per-call fee ceilings, or `undefined`. */
function maxFeeLimit(clientMaxFee?: string, callMaxFee?: string): string | undefined {
  const client = clientMaxFee === undefined ? undefined : BigInt(validateMaxFee(clientMaxFee));
  const call = callMaxFee === undefined ? undefined : BigInt(validateMaxFee(callMaxFee));
  if (client === undefined) return callMaxFee;
  if (call === undefined) return clientMaxFee;
  return call < client ? callMaxFee : clientMaxFee;
}

/** Throws when `fee` exceeds `maxFee`, naming both values. */
function assertWithinMaxFee(fee: string, maxFee?: string): void {
  if (maxFee === undefined) return;
  if (BigInt(fee) > BigInt(validateMaxFee(maxFee))) {
    throw new Error(`Fee ${fee} stroops exceeds the maximum allowed fee of ${maxFee} stroops.`);
  }
}

/** Maximum value of a Stellar id memo: an unsigned 64-bit integer. */
const MAX_MEMO_ID = 2n ** 64n - 1n;
/** A text memo is capped at 28 UTF-8 bytes by the Stellar protocol. */
const MAX_MEMO_TEXT_BYTES = 28;

/** Converts a {@link TransactionMemo} into the SDK's `Memo` value. */
function toMemo(memo: TransactionMemo): Memo {
  if (memo.type === 'text') {
    if (typeof memo.value !== 'string') {
      throw new Error('Invalid memo: text memos require a string value.');
    }
    const bytes = new TextEncoder().encode(memo.value).length;
    if (bytes > MAX_MEMO_TEXT_BYTES) {
      throw new Error(`Invalid memo text: ${bytes} bytes. Must be at most ${MAX_MEMO_TEXT_BYTES}.`);
    }
    return Memo.text(memo.value);
  }
  if (memo.type !== 'id') {
    throw new Error(`Invalid memo type: ${String((memo as { type?: unknown }).type)}.`);
  }
  let id: bigint;
  try {
    id = BigInt(memo.value);
  } catch {
    throw new Error(`Invalid memo id: ${String(memo.value)}. Expected an unsigned 64-bit integer.`);
  }
  if (id < 0n || id > MAX_MEMO_ID) {
    throw new Error(`Invalid memo id: ${id}. Must be between 0 and ${MAX_MEMO_ID}.`);
  }
  return Memo.id(id.toString());
}

function assertTokenId(tokenId: string): void {
  if (!StrKey.isValidContract(tokenId)) {
    throw new Error(`Invalid token contract id: ${tokenId}. Expected a C... contract address.`);
  }
}

function assertAddress(
  address: string,
  field: 'sender' | 'recipient' | 'newRecipient' | 'from' | 'creator' | `recipients[${number}]`,
): void {
  if (!StrKey.isValidEd25519PublicKey(address) && !StrKey.isValidContract(address)) {
    throw new Error(
      `Invalid ${field}: ${address}. Expected a G... account address or C... contract address.`,
    );
  }
}

/**
 * Throws unless `address` decodes as a Stellar account, muxed account, or
 * contract.
 *
 * Unlike the write-path validator this has no sender/recipient to name: listing
 * streams takes one address and matches it against both sides of an event.
 */
function assertStreamAddress(address: string): void {
  try {
    new Address(address);
  } catch {
    throw new Error(`Invalid address: ${address}. Expected a G..., M..., or C... address.`);
  }
}

/** The inclusive range of the contract's `i128` amount argument. */
const I128_MIN = -(1n << 127n);
const I128_MAX = (1n << 127n) - 1n;

/**
 * Parses `params.amount` and enforces the contract's `amount > 0`.
 *
 * The range check runs here rather than being left to XDR encoding so an
 * out-of-range value fails with the same field-named error as any other bad
 * amount, before a transaction is built.
 */
function parseAmount(amount: string): bigint {
  let value: bigint;
  try {
    value = BigInt(amount);
  } catch {
    throw new TypeError(`Invalid amount: ${amount}. Expected a decimal integer string.`);
  }
  if (value < I128_MIN || value > I128_MAX) {
    throw new Error(`Invalid amount: ${amount}. Must fit in a signed 128-bit integer.`);
  }
  if (value <= 0n) {
    throw new Error(`Invalid amount: ${amount}. Must be greater than 0.`);
  }
  return value;
}

/** Mirrors the contract's schedule checks: `start < end` and `cliff` within. */
function assertSchedule(startTime: number, endTime: number, cliffTime: number): void {
  if (endTime <= startTime) {
    throw new Error(`Invalid endTime: ${endTime}. Must be greater than startTime (${startTime}).`);
  }
  if (cliffTime < startTime || cliffTime > endTime) {
    throw new Error(
      `Invalid cliffTime: ${cliffTime}. Must be between startTime (${startTime}) and endTime (${endTime}).`,
    );
  }
}

/**
 * Caps `label`/`reference` the way the contract does: the stored strings are
 * bounded in UTF-8 bytes so a stream's rent stays predictable.
 */
function assertMetadata(label: string, reference: string): void {
  const labelBytes = new TextEncoder().encode(label).length;
  if (labelBytes > MAX_LABEL_BYTES) {
    throw new Error(`Invalid label: ${labelBytes} bytes. Must be at most ${MAX_LABEL_BYTES}.`);
  }
  const referenceBytes = new TextEncoder().encode(reference).length;
  if (referenceBytes > MAX_REFERENCE_BYTES) {
    throw new Error(
      `Invalid reference: ${referenceBytes} bytes. Must be at most ${MAX_REFERENCE_BYTES}.`,
    );
  }
}

/** A topic value, in the base64 XDR encoding `getEvents` filters expect. */
function topicSymbol(symbol: string): string {
  return xdr.ScVal.scvSymbol(symbol).toXDR('base64');
}

/**
 * A paging token is a TOID (19 decimal digits) and an event index (10 digits)
 * separated by a hyphen. Older nodes emitted shorter numeric tokens, so the
 * format check accepts any two decimal groups and leaves their meaning to the
 * node.
 */
function assertCursor(cursor: string): void {
  if (!/^\d+-\d+$/.test(cursor)) throw new InvalidCursorError(cursor);
}

/**
 * The ledger a cursor points at. The TOID's high bits are the ledger sequence;
 * accepting a bare ledger sequence keeps hand-written/test cursors usable.
 */
function cursorLedger(cursor: string): number {
  const prefix = BigInt(cursor.slice(0, cursor.indexOf('-')));
  const ledger = prefix > 0xffff_ffffn ? prefix >> 32n : prefix;
  if (ledger > BigInt(Number.MAX_SAFE_INTEGER)) throw new InvalidCursorError(cursor);
  return Number(ledger);
}

/** Adds a matching stream id to the page, deduplicated across pages. */
function collectStreamId(
  event: SorobanRpc.Api.EventResponse,
  address: string,
  endLedger: number | undefined,
  ids: bigint[],
  seen: Set<string>,
): void {
  if (endLedger !== undefined && event.ledger > endLedger) return;
  const id = createdStreamId(event, address);
  if (id === null) return;
  const key = id.toString();
  if (seen.has(key)) return;
  seen.add(key);
  ids.push(id);
}

/**
 * The id announced by a `("stream", "created", id)` event, or `null` when the
 * event is not one or does not involve `address`.
 *
 * Shape decoding is delegated to the shared protocol decoders in `./events`
 * (merged upstream in #259) so this client and its consumers agree on one
 * definition of the contract event payloads. The address check uses the
 * event's own payload rather than a follow-up read, so a busy contract's
 * unrelated streams cost no RPC round trips per address.
 */
function createdStreamId(event: SorobanRpc.Api.EventResponse, address: string): bigint | null {
  if (!event.inSuccessfulContractCall) return null;
  const decoded = decodeStreamEvent(event.topic, event.value);
  if (!decoded || decoded.type !== 'StreamCreated') return null;
  if (decoded.sender !== address && decoded.recipient !== address) return null;
  return decoded.id;
}

function addressToScVal(address: string): xdr.ScVal {
  return new Address(address).toScVal();
}

/** Builds a fresh account from a pre-fetched {@link InjectedSourceAccount}. */
function injectedAccount(source: InjectedSourceAccount): Account {
  if (source instanceof Account) {
    return new Account(source.accountId(), source.sequenceNumber());
  }
  return new Account(source.accountId, String(source.sequence));
}

/** Options for the shared transaction confirmation poll. */
interface PollTransactionOptions {
  pollIntervalMs: number;
  pollTimeoutMs: number;
  signal?: AbortSignal;
  capture?: { contractEvents?: xdr.ContractEvent[]; returnValue?: xdr.ScVal };
}

/**
 * Polls `getTransaction` until the transaction succeeds, fails, or times out.
 * Shared by every write pipeline and the standalone {@link waitForTransaction}.
 */
async function pollTransaction(
  transport: Pick<StreamsTransport, 'getTransaction'>,
  hash: string,
  { pollIntervalMs, pollTimeoutMs, signal, capture }: PollTransactionOptions,
): Promise<{
  hash: string;
  returnValue?: xdr.ScVal;
}> {
  const startedAt = Date.now();
  for (;;) {
    throwIfAborted(signal);
    const result = await transport.getTransaction(hash);
    if (result.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
      const contractEvents = result.events?.contractEventsXdr?.flat() ?? [];
      if (capture) {
        capture.returnValue = result.returnValue;
        capture.contractEvents = contractEvents;
      }
      return {
        hash,
        returnValue: result.returnValue,
      };
    }
    if (result.status === SorobanRpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(
        `Transaction ${hash} failed: ${describeTransactionResult(result.resultXdr)}` +
          describeDiagnostics(result.diagnosticEventsXdr),
      );
    }
    // NOT_FOUND: not yet included in a ledger.
    const elapsed = Date.now() - startedAt;
    if (elapsed + pollIntervalMs > pollTimeoutMs) {
      throw new Error(
        `Timed out waiting for transaction ${hash} after ${formatElapsed(elapsed)}; it may still land, check the hash on an explorer.`,
      );
    }
    await sleep(pollIntervalMs, signal);
  }
}

function formatElapsed(ms: number): string {
  return `${(ms / 1_000).toFixed(1)}s`;
}

/**
 * The result code that actually describes what happened to the contract call.
 * A fee-bump envelope reports its inner transaction one level down
 * (`txFeeBumpInnerFailed`), and failures like a stale sequence number belong to
 * that inner transaction rather than to the sponsor's envelope.
 */
function innermostResult(
  result: xdr.TransactionResultResult | undefined,
): xdr.TransactionResultResult | xdr.InnerTransactionResultResult | undefined {
  if (!result) return undefined;
  if (result.type === 'txFeeBumpInnerFailed' || result.type === 'txFeeBumpInnerSuccess') {
    return result.innerResultPair.result.result;
  }
  return result;
}

/**
 * Summarises a `TransactionResult` as its result code plus the first
 * operation's code. For a fee-bump envelope the inner transaction's code is
 * reported, since that is the failure the caller cares about.
 */
function describeTransactionResult(result: xdr.TransactionResult | undefined): string {
  if (!result) return 'no result returned';
  try {
    const inner = innermostResult(result.result) ?? result.result;
    const code = inner.type;
    const opResults = inner.type === 'txFailed' || inner.type === 'txSuccess' ? inner.results : [];
    const op = opResults[0];
    if (op && op.type === 'opInner') {
      const tr = op.tr;
      const opCode = tr.type === 'invokeHostFunction' ? tr.invokeHostFunctionResult.type : tr.type;
      return opCode ? `${code} (${opCode})` : code;
    }
    return code;
  } catch {
    return 'unreadable result';
  }
}

/** Extracts the `error` diagnostic events emitted by the host, if any. */
function describeDiagnostics(events: xdr.DiagnosticEvent[] | undefined): string {
  if (!events?.length) return '';
  const messages: string[] = [];
  for (const event of events) {
    try {
      const body = event.event.body.v0;
      const [first, ...rest] = body.topics;
      if (!first || first.type !== 'scvSymbol' || first.value !== 'error') {
        continue;
      }
      messages.push([...rest.map(formatScVal), formatScVal(body.data)].join(' '));
    } catch {
      // Skip events we cannot decode rather than masking the original failure.
    }
  }
  return messages.length ? ` — diagnostics: ${messages.join('; ')}` : '';
}

function formatScVal(value: xdr.ScVal): string {
  if (value.type === 'scvError') {
    const error = value.error;
    if (error.type === 'sceContract') return `Error(Contract, #${error.contractCode})`;
    const kind = error.type.replace(/^sce/, '');
    return `Error(${kind}, ${error.code.name.replace(/^scec/, '')})`;
  }
  try {
    const native = scValToNative(value);
    return typeof native === 'string'
      ? native
      : JSON.stringify(native, (_key, v) => (typeof v === 'bigint' ? v.toString() : v));
  } catch {
    return value.type;
  }
}

/** The contract error code inside a host error string, e.g. `Error(Contract, #4)`. */
function contractErrorCode(message: string): number | undefined {
  const match = /Error\(Contract,\s*#(\d+)\)/.exec(message);
  return match ? Number(match[1]) : undefined;
}

/** The first contract error code among the host's diagnostic events, if any. */
function contractErrorCodeFromEvents(
  events: xdr.DiagnosticEvent[] | undefined,
): number | undefined {
  for (const event of events ?? []) {
    try {
      const [first, second] = event.event.body.v0.topics;
      if (
        first?.type === 'scvSymbol' &&
        first.value === 'error' &&
        second?.type === 'scvError' &&
        second.error.type === 'sceContract'
      ) {
        return second.error.contractCode;
      }
    } catch {
      // Undecodable events are skipped; the message still carries the raw result.
    }
  }
  return undefined;
}
