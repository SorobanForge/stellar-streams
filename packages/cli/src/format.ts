import { StrKey } from '@stellar/stellar-sdk';

/** Replaces bigint values so stream records serialize as decimal strings. */
export function jsonReplacer(_key: string, value: unknown): unknown {
  return typeof value === 'bigint' ? value.toString() : value;
}

export interface ResolvedCliConfig {
  network: string;
  networkPassphrase: string;
  rpcUrl: string;
  contractIds: {
    stream: string | null;
    token: string;
  };
}

/** Formats the public, resolved CLI settings without exposing URL credentials. */
export function formatResolvedConfig(config: ResolvedCliConfig, asJson: boolean): string {
  const safeConfig: ResolvedCliConfig = {
    ...config,
    rpcUrl: redactRpcUrl(config.rpcUrl),
  };

  if (asJson) return JSON.stringify(safeConfig, null, 2);

  return [
    `Network: ${safeConfig.network}`,
    `Network passphrase: ${safeConfig.networkPassphrase}`,
    `RPC URL: ${safeConfig.rpcUrl}`,
    'Contract IDs:',
    `  Stream: ${safeConfig.contractIds.stream ?? '(not configured)'}`,
    `  Token: ${safeConfig.contractIds.token}`,
  ].join('\n');
}

function redactRpcUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return '[invalid RPC URL omitted]';
  }

  let changed = false;
  if (url.username || url.password) {
    url.username = '';
    url.password = '';
    changed = true;
  }

  for (const key of url.searchParams.keys()) {
    if (isSensitiveUrlParameter(key)) {
      url.searchParams.set(key, '[REDACTED]');
      changed = true;
    }
  }

  if (url.hash) {
    url.hash = '';
    changed = true;
  }

  return changed ? url.toString() : value;
}

function isSensitiveUrlParameter(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  return (
    normalized === 'key' ||
    /(?:token|secret|password|passwd|passphrase|seed|mnemonic|credential|authorization|auth|apikey|accesskey|privatekey|recoveryphrase|bearer|jwt|cookie|username|signature)/.test(
      normalized,
    )
  );
}

/**
 * Parses an amount in the token's smallest unit. Streams store integer
 * amounts, so a decimal like `1.5` is rejected instead of silently rounded.
 */
export function parseAmount(value: string): string {
  const normalized = value.replace(/_/g, '');
  if (!/^\d+$/.test(normalized)) {
    throw new TypeError(
      `Invalid amount "${value}": expected a positive whole number of base units.`,
    );
  }
  const amount = normalized.replace(/^0+(?=\d)/, '');
  if (amount === '0') {
    throw new Error('Invalid amount "0": the amount must be positive.');
  }
  return amount;
}

/**
 * Parses a timestamp from unix seconds or an ISO 8601 date. Unix seconds keep
 * the CLI's output deterministic and match the contract's `u64` fields.
 */
export function parseTimestamp(value: string): number {
  if (/^\d+$/.test(value)) {
    return Number(value);
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    throw new Error(`Invalid timestamp "${value}": use unix seconds or an ISO 8601 date.`);
  }
  return Math.floor(parsed / 1000);
}

/** Parses a split share weight: a positive whole number that fits in a u32. */
export function parseShare(value: string): number {
  const normalized = value.replace(/_/g, '');
  if (!/^\d+$/.test(normalized)) {
    throw new TypeError(`Invalid share "${value}": expected a positive whole number.`);
  }
  const share = Number(normalized);
  if (!Number.isSafeInteger(share) || share <= 0 || share > 0xffffffff) {
    throw new Error(`Invalid share "${value}": expected a whole number from 1 to 4294967295.`);
  }
  return share;
}

/** Derives the stream status used in `streams list`, matching the shared types package. */
export function streamStatus(
  stream: { cancelled: boolean; startTime: number; cliffTime: number; endTime: number },
  now: number,
): 'scheduled' | 'streaming' | 'completed' | 'cancelled' {
  if (stream.cancelled) return 'cancelled';
  if (now < stream.startTime || now < stream.cliffTime) return 'scheduled';
  if (now >= stream.endTime) return 'completed';
  return 'streaming';
}

/** Validates a stream schedule before the SDK simulates it. */
export function assertSchedule(startTime: number, endTime: number, cliffTime: number): void {
  if (endTime <= startTime) {
    throw new Error('The stream end time must be later than its start time.');
  }
  if (cliffTime < startTime || cliffTime > endTime) {
    throw new Error('The cliff time must fall between the start and end times.');
  }
}

/** Rejects an address that is not a Stellar Ed25519 account (G...). */
export function assertAccountAddress(value: string, field: string): void {
  if (!StrKey.isValidEd25519PublicKey(value)) {
    throw new Error(`Invalid ${field} "${value}": expected a G... account address.`);
  }
}

/** Rejects a value that is not a Stellar contract id (C...). */
export function assertContractAddress(value: string, field: string): void {
  if (!StrKey.isValidContract(value)) {
    throw new Error(`Invalid ${field} "${value}": expected a C... contract address.`);
  }
}

/**
 * Rejects an escrow deadline that is not strictly in the future. The contract
 * compares the deadline with the ledger timestamp and treats `<= now` as
 * invalid, so the CLI enforces the same rule locally.
 */
export function assertFutureDeadline(
  deadline: number,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): void {
  if (!Number.isSafeInteger(deadline)) {
    throw new Error('Invalid deadline: expected whole unix seconds.');
  }
  if (deadline <= nowSeconds) {
    throw new Error('Invalid deadline: the escrow deadline must be in the future.');
  }
}
