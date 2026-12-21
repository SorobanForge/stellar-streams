import { computeVestedAmount } from '@stellar-starter-kit/utils';
import type { ContractId } from './branded.js';

export * from './branded.js';

export type StellarNetwork = 'local' | 'testnet' | 'mainnet';

export interface StellarConfig {
  network: StellarNetwork;
  horizonUrl: string;
  rpcUrl: string;
  passphrase: string;
}

export interface WalletState {
  connected: boolean;
  address?: string;
  error?: string;
}

/**
 * A payment stream, mirroring the `stream` Soroban contract.
 * `u64` / `i128` fields are carried as decimal strings because they exceed
 * JavaScript's safe integer range.
 */
export interface Stream {
  id: string;
  sender: string;
  recipient: string;
  token: string;
  totalAmount: string;
  withdrawn: string;
  startTime: number;
  endTime: number;
  cliffTime: number;
  /** Optional human-readable metadata; an empty string when none was set. */
  label: string;
  /** Optional external reference (invoice or grant id); empty when none was set. */
  reference: string;
  cancelled: boolean;
  /** Timestamp at which the stream was last paused, or `null` when running. */
  pausedAt: number | null;
  /** Total seconds the stream has spent paused. */
  totalPaused: number;
}

/** Raw values returned by the Soroban `stream` contract. */
export interface RawStream {
  id: bigint;
  sender: string;
  recipient: string;
  token: string;
  total_amount: bigint;
  withdrawn: bigint;
  start_time: bigint;
  end_time: bigint;
  cliff_time: bigint;
  label: string;
  reference: string;
  cancelled: boolean;
  paused_at?: bigint | null;
  total_paused?: bigint;
}

/** Error raised when a decoded contract response does not match its expected shape. */
export class ContractResponseError extends TypeError {
  readonly contract: string;
  readonly field: string;

  constructor(contract: string, field: string, expected: string) {
    super(`Invalid ${contract} contract response: field "${field}" must be ${expected}.`);
    this.name = 'ContractResponseError';
    this.contract = contract;
    this.field = field;
  }
}

type UnknownRecord = Record<string, unknown>;
const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value);

/** Check the runtime shape returned by the stream contract. */
export function isStream(value: unknown): value is RawStream {
  if (!isRecord(value)) return false;
  const pausedAtValid =
    value.paused_at === undefined ||
    value.paused_at === null ||
    typeof value.paused_at === 'bigint';
  const totalPausedValid =
    value.total_paused === undefined || typeof value.total_paused === 'bigint';
  return (
    typeof value.id === 'bigint' &&
    typeof value.sender === 'string' &&
    typeof value.recipient === 'string' &&
    typeof value.token === 'string' &&
    typeof value.total_amount === 'bigint' &&
    typeof value.withdrawn === 'bigint' &&
    typeof value.start_time === 'bigint' &&
    typeof value.end_time === 'bigint' &&
    typeof value.cliff_time === 'bigint' &&
    typeof value.label === 'string' &&
    typeof value.reference === 'string' &&
    typeof value.cancelled === 'boolean' &&
    pausedAtValid &&
    totalPausedValid
  );
}

function assertStream(value: unknown): asserts value is RawStream {
  const fields: Array<[string, (v: unknown) => boolean, string]> = [
    ['id', (v) => typeof v === 'bigint', 'a bigint'],
    ['sender', (v) => typeof v === 'string', 'a string'],
    ['recipient', (v) => typeof v === 'string', 'a string'],
    ['token', (v) => typeof v === 'string', 'a string'],
    ['total_amount', (v) => typeof v === 'bigint', 'a bigint'],
    ['withdrawn', (v) => typeof v === 'bigint', 'a bigint'],
    ['start_time', (v) => typeof v === 'bigint', 'a bigint'],
    ['end_time', (v) => typeof v === 'bigint', 'a bigint'],
    ['cliff_time', (v) => typeof v === 'bigint', 'a bigint'],
    ['label', (v) => typeof v === 'string', 'a string'],
    ['reference', (v) => typeof v === 'string', 'a string'],
    ['cancelled', (v) => typeof v === 'boolean', 'a boolean'],
  ];
  if (!isRecord(value)) throw new ContractResponseError('stream', '<response>', 'an object');
  for (const [field, check, expected] of fields) {
    if (!check(value[field])) throw new ContractResponseError('stream', field, expected);
  }
  if (
    value.paused_at !== undefined &&
    value.paused_at !== null &&
    typeof value.paused_at !== 'bigint'
  ) {
    throw new ContractResponseError('stream', 'paused_at', 'a bigint or null');
  }
  if (value.total_paused !== undefined && typeof value.total_paused !== 'bigint') {
    throw new ContractResponseError('stream', 'total_paused', 'a bigint');
  }
}

/** Convert the generated snake_case contract result into the UI domain shape. */
export function normalizeStream(raw: unknown): Stream {
  assertStream(raw);
  return {
    id: raw.id.toString(),
    sender: raw.sender,
    recipient: raw.recipient,
    token: raw.token,
    totalAmount: raw.total_amount.toString(),
    withdrawn: raw.withdrawn.toString(),
    startTime: Number(raw.start_time),
    endTime: Number(raw.end_time),
    cliffTime: Number(raw.cliff_time),
    label: raw.label,
    reference: raw.reference,
    cancelled: raw.cancelled,
    pausedAt: raw.paused_at != null ? Number(raw.paused_at) : null,
    totalPaused: raw.total_paused != null ? Number(raw.total_paused) : 0,
  };
}

/** Protocol configuration, mirroring the contract's `Config` struct. */
export interface StreamConfig {
  admin: string;
  treasury: string;
  feeBps: number;
}

/** Raw values returned by the Soroban `get_config` method. */
export interface RawConfig {
  admin: string;
  treasury: string;
  fee_bps: number;
}

/** Check the runtime shape returned by the stream contract's config method. */
export function isStreamConfig(value: unknown): value is RawConfig {
  return (
    isRecord(value) &&
    typeof value.admin === 'string' &&
    typeof value.treasury === 'string' &&
    isInteger(value.fee_bps)
  );
}

/** Alias for {@link isStreamConfig} kept for backwards compatibility. */
export const isConfig = isStreamConfig;

/** Convert a raw config response into its domain shape after validating it. */
export function normalizeConfig(raw: unknown): StreamConfig {
  if (!isRecord(raw)) throw new ContractResponseError('config', '<response>', 'an object');
  if (typeof raw.admin !== 'string') throw new ContractResponseError('config', 'admin', 'a string');
  if (typeof raw.treasury !== 'string')
    throw new ContractResponseError('config', 'treasury', 'a string');
  if (!isInteger(raw.fee_bps)) throw new ContractResponseError('config', 'fee_bps', 'an integer');
  return { admin: raw.admin, treasury: raw.treasury, feeBps: raw.fee_bps };
}

/**
 * Inputs for `create_stream`. `token` is any token contract id (C...), and
 * `amount` is in that token's smallest unit — scale it by the token's own
 * `decimals()`, which is 7 for XLM and SACs but not for every token.
 */
export interface CreateStreamParams {
  sender: string;
  recipient: string;
  /** Token contract id (C...): the XLM SAC, an issued asset's SAC, or a custom token. */
  token: ContractId;
  /**
   * Amount in the token's smallest unit, as a decimal string or a `bigint`.
   *
   * A `bigint` is accepted so a caller holding one — for example the value
   * returned by a claimable/vested read — can pass it straight through instead
   * of converting it back to text first. The SDK stringifies it before
   * validation, so both forms are held to the same rules: a positive integer
   * that fits in an `i128`.
   */
  amount: string | bigint;
  startTime: number;
  endTime: number;
  cliffTime: number;
  /** Short human-readable label. At most 64 bytes; defaults to no label. */
  label?: string;
  /** External reference such as an invoice or grant id. At most 128 bytes. */
  reference?: string;
}
export type StreamStatus = 'scheduled' | 'streaming' | 'completed' | 'cancelled';

/** A split configuration, mirroring the `Split` Soroban contract struct. */
export interface SplitConfig {
  admin: string;
  totalShares: number;
}

/** A single split configuration: a set of recipients with proportional shares. */
export interface Split {
  id: string;
  creator: string;
  recipients: string[];
  shares: number[];
  totalShares: number;
}

/** Raw values returned by the Soroban `splits` contract. */
export interface RawSplit {
  id: bigint;
  creator: string;
  recipients: string[];
  shares: number[];
  total_shares: number;
}

/** Check the runtime shape returned by the splits contract. */
export function isSplit(value: unknown): value is RawSplit {
  return (
    isRecord(value) &&
    typeof value.id === 'bigint' &&
    typeof value.creator === 'string' &&
    Array.isArray(value.recipients) &&
    value.recipients.every((recipient) => typeof recipient === 'string') &&
    Array.isArray(value.shares) &&
    value.shares.every(isInteger) &&
    isInteger(value.total_shares)
  );
}

function assertSplit(value: unknown): asserts value is RawSplit {
  if (!isRecord(value)) throw new ContractResponseError('split', '<response>', 'an object');
  const fields: Array<[string, (v: unknown) => boolean, string]> = [
    ['id', (v) => typeof v === 'bigint', 'a bigint'],
    ['creator', (v) => typeof v === 'string', 'a string'],
    [
      'recipients',
      (v) => Array.isArray(v) && v.every((recipient) => typeof recipient === 'string'),
      'an array of strings',
    ],
    ['shares', (v) => Array.isArray(v) && v.every(isInteger), 'an array of integers'],
    ['total_shares', isInteger, 'an integer'],
  ];
  for (const [field, check, expected] of fields) {
    if (!check(value[field])) throw new ContractResponseError('split', field, expected);
  }
}

/** Convert a generated snake_case split result into the domain shape after validating it. */
export function normalizeSplit(raw: unknown): Split {
  assertSplit(raw);
  return {
    id: raw.id.toString(),
    creator: raw.creator,
    recipients: raw.recipients,
    shares: raw.shares,
    totalShares: raw.total_shares,
  };
}

/** Derives a human-facing status for a stream at a given timestamp. */
export interface StreamMetrics {
  status: StreamStatus;
  progressBps: number;
  claimable: bigint;
  remainingSeconds: number;
}

/** Derive all time-dependent stream values from the same schedule and timestamp. */
export function getStreamMetrics(stream: Stream, now: number): StreamMetrics {
  const totalAmount = BigInt(stream.totalAmount);
  const vested = computeVestedAmount(
    {
      totalAmount,
      startTime: stream.startTime,
      endTime: stream.endTime,
      cliffTime: stream.cliffTime,
    },
    now,
  );
  const withdrawn = BigInt(stream.withdrawn);
  const claimable = vested > withdrawn ? vested - withdrawn : 0n;
  const status = stream.cancelled
    ? 'cancelled'
    : now < stream.startTime || now < stream.cliffTime
      ? 'scheduled'
      : now >= stream.endTime
        ? 'completed'
        : 'streaming';

  return {
    status,
    progressBps: totalAmount > 0n ? Number((vested * 10_000n) / totalAmount) : 0,
    claimable,
    remainingSeconds: Math.max(0, stream.endTime - now),
  };
}

/** Derives a human-facing status for a stream at a given timestamp. */
export function getStreamStatus(stream: Stream, now: number): StreamStatus {
  return getStreamMetrics(stream, now).status;
}

/**
 * The statuses of the escrow contract's `EscrowStatus`, as readable names
 * (the `EscrowClient` maps the contract's numeric discriminants onto these).
 */
export type EscrowStatus = 'created' | 'funded' | 'released' | 'refunded' | 'cancelled';

/**
 * An escrow agreement, mirroring the `escrow` Soroban contract. `u64` / `i128`
 * fields are carried as decimal strings because they exceed JavaScript's safe
 * integer range.
 */
export interface Escrow {
  id: string;
  payer: string;
  payee: string;
  arbiter: string;
  token: string;
  amount: string;
  deadline: string;
  status: EscrowStatus;
}

/** Raw values returned by the Soroban `escrow` contract. */
export interface RawEscrow {
  id: bigint;
  payer: string;
  payee: string;
  arbiter: string;
  token: string;
  amount: bigint;
  deadline: bigint;
  status: number;
}

/** Check the runtime shape returned by the escrow contract. */
export function isEscrow(value: unknown): value is RawEscrow {
  return (
    isRecord(value) &&
    typeof value.id === 'bigint' &&
    typeof value.payer === 'string' &&
    typeof value.payee === 'string' &&
    typeof value.arbiter === 'string' &&
    typeof value.token === 'string' &&
    typeof value.amount === 'bigint' &&
    typeof value.deadline === 'bigint' &&
    isInteger(value.status)
  );
}

function assertEscrow(value: unknown): asserts value is RawEscrow {
  if (!isRecord(value)) throw new ContractResponseError('escrow', '<response>', 'an object');
  const fields: Array<[string, (v: unknown) => boolean, string]> = [
    ['id', (v) => typeof v === 'bigint', 'a bigint'],
    ['payer', (v) => typeof v === 'string', 'a string'],
    ['payee', (v) => typeof v === 'string', 'a string'],
    ['arbiter', (v) => typeof v === 'string', 'a string'],
    ['token', (v) => typeof v === 'string', 'a string'],
    ['amount', (v) => typeof v === 'bigint', 'a bigint'],
    ['deadline', (v) => typeof v === 'bigint', 'a bigint'],
    ['status', isInteger, 'an integer'],
  ];
  for (const [field, check, expected] of fields) {
    if (!check(value[field])) throw new ContractResponseError('escrow', field, expected);
  }
}

/** Convert a generated snake_case escrow result into the domain shape. */
export function normalizeEscrow(raw: unknown): Escrow {
  assertEscrow(raw);
  const status = ESCROW_STATUSES[Number(raw.status)];
  if (!status) throw new Error(`Unknown escrow status index: ${raw.status}`);
  return {
    id: raw.id.toString(),
    payer: raw.payer,
    payee: raw.payee,
    arbiter: raw.arbiter,
    token: raw.token,
    amount: raw.amount.toString(),
    deadline: raw.deadline.toString(),
    status,
  };
}

const ESCROW_STATUSES: readonly EscrowStatus[] = [
  'created',
  'funded',
  'released',
  'refunded',
  'cancelled',
];

/** A single tranche of an escrow's milestone schedule. */
export interface EscrowMilestone {
  index: number;
  /** Milestone amount in the token's smallest unit. */
  amount: bigint;
  released: boolean;
}

/** The full milestone schedule attached to an escrow. */
export interface EscrowSchedule {
  milestones: EscrowMilestone[];
  /** Sum of the amounts already released. */
  releasedAmount: bigint;
}

/**
 * Check that the `get_milestones` amounts and the `is_milestone_released` flags
 * describe the same schedule.
 */
export function isEscrowSchedule(amounts: unknown, released: unknown): boolean {
  return (
    Array.isArray(amounts) &&
    amounts.every((amount) => typeof amount === 'bigint') &&
    Array.isArray(released) &&
    released.every((flag) => typeof flag === 'boolean') &&
    amounts.length === released.length
  );
}

/**
 * Assert that the milestone amounts and released flags line up, so a partial
 * response never produces a silently inconsistent domain schedule.
 */
export function assertEscrowSchedule(
  amounts: unknown,
  released: unknown,
): asserts amounts is readonly bigint[] {
  if (!Array.isArray(amounts) || !amounts.every((amount) => typeof amount === 'bigint')) {
    throw new ContractResponseError('escrow', 'milestones', 'an array of bigint amounts');
  }
  if (!Array.isArray(released) || !released.every((flag) => typeof flag === 'boolean')) {
    throw new ContractResponseError('escrow', 'released', 'an array of booleans');
  }
  if (amounts.length !== released.length) {
    throw new ContractResponseError(
      'escrow',
      'milestones',
      'the same number of amounts and released flags',
    );
  }
}

/** Convert raw milestone amounts and released flags into the domain schedule. */
export function normalizeEscrowSchedule(amounts: unknown, released: unknown): EscrowSchedule {
  assertEscrowSchedule(amounts, released);
  const flags = released as boolean[];
  const milestones: EscrowMilestone[] = amounts.map((amount, index) => ({
    index,
    amount,
    released: flags[index],
  }));
  const releasedAmount = milestones.reduce(
    (total, milestone) => (milestone.released ? total + milestone.amount : total),
    0n,
  );
  return { milestones, releasedAmount };
}

/**
 * Live totals for an escrow, derived from its milestone schedule.
 *
 * Every amount stays in the token's smallest unit as a `bigint`:
 * - `remainingAmount` is what the contract still holds for the payee, i.e. the
 *   sum of every unreleased milestone (the full amount without a schedule).
 * - `refundableAmount` is what the payer can recover through a refund or a
 *   post-deadline cancel, i.e. the amount minus everything already released.
 * - `releasedAmount` is the part of the escrow already paid to the payee.
 *
 * For a milestone escrow `remainingAmount` and `refundableAmount` are equal;
 * they diverge only for a non-milestone escrow, where nothing is released
 * until the single payout and both equal the full amount.
 */
export interface EscrowTotals {
  remainingAmount: bigint;
  refundableAmount: bigint;
  releasedAmount: bigint;
}

/**
 * Compute the remaining and refundable amounts of an escrow from its schedule.
 *
 * This is a pure projection of the values the contract derives in
 * `remaining_amount` and `refundable_amount`, so a dashboard can update the
 * numbers as soon as an arbiter releases a milestone instead of waiting for a
 * refetch. A partially inconsistent schedule (one that releases more than the
 * escrow amount) clamps both totals at zero rather than reporting a negative
 * amount.
 */
export function getEscrowTotals(
  escrow: Pick<Escrow, 'amount'>,
  schedule: EscrowSchedule | null,
): EscrowTotals {
  const amount = BigInt(escrow.amount);
  if (!schedule) {
    return { remainingAmount: amount, refundableAmount: amount, releasedAmount: 0n };
  }

  const releasedAmount = schedule.milestones.reduce(
    (total, milestone) => (milestone.released ? total + milestone.amount : total),
    0n,
  );
  const pendingAmount = schedule.milestones.reduce(
    (total, milestone) => (milestone.released ? total : total + milestone.amount),
    0n,
  );
  const unreleased = amount - releasedAmount;
  return {
    remainingAmount: pendingAmount,
    refundableAmount: unreleased > 0n ? unreleased : 0n,
    releasedAmount,
  };
}

/**
 * Inputs for `create_escrow`. The contract assigns the escrow id and returns
 * it, and `amount` is a decimal string in the token's smallest unit — scale it
 * by the token's own `decimals()`, which is 7 for XLM and SACs but not for
 * every token.
 */
export interface CreateEscrowParams {
  payer: string;
  payee: string;
  arbiter: string;
  token: ContractId;
  amount: string;
  deadline: string;
}
