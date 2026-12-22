/** Replaces bigint values so stream records serialize as decimal strings. */
export function jsonReplacer(_key: string, value: unknown): unknown {
  return typeof value === 'bigint' ? value.toString() : value;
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
    throw new Error('Invalid amount "0": a stream must lock a positive amount.');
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
