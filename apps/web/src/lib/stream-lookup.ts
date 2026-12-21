/**
 * Parsing for the stream lookup id, shared by the lookup form and the
 * `?id=` URL parameter a shared link carries (`/streams?id=123`).
 */

/** Stream ids are `u64` on chain, so anything larger cannot exist. */
const MAX_STREAM_ID = 18_446_744_073_709_551_615n;

export type StreamLookupParse = { ok: true; id: string } | { ok: false; error: string };

/**
 * Validates a raw lookup id. A valid id is a non-negative decimal integer
 * within the contract's `u64` range; surrounding whitespace is ignored and
 * leading zeros collapse (`" 007 "` looks up stream `7`). Anything else is
 * a validation error the page shows instead of querying the contract.
 */
export function parseStreamLookupId(raw: string): StreamLookupParse {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return {
      ok: false,
      error: `Invalid stream id "${raw}": expected a non-negative whole number, e.g. /streams?id=123.`,
    };
  }
  const value = BigInt(trimmed);
  if (value > MAX_STREAM_ID) {
    return {
      ok: false,
      error: `Invalid stream id "${raw}": stream ids fit in a 64-bit unsigned integer.`,
    };
  }
  return { ok: true, id: value.toString() };
}
