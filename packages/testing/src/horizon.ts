import { vi } from 'vitest';
import { PUBLIC_KEY, RECIPIENT } from './fixtures';
import { DEFAULT_TX_HASH } from './transport';

/** The `created_at` timestamp fake operations report unless overridden. */
export const DEFAULT_HORIZON_CREATED_AT = '2026-01-01T00:00:00Z';
/** The page size Horizon applies when a request omits `limit`. */
export const DEFAULT_HORIZON_PAGE_LIMIT = 10;
/** The largest page Horizon serves for a single collection request. */
export const MAX_HORIZON_PAGE_LIMIT = 200;

/** A Horizon operation record; every field the fake does not own is pass-through. */
export type FakeHorizonOperation = Record<string, unknown>;

export interface FakeHorizonAccountOptions {
  /** Fields merged into the `GET /accounts/:id` record over the defaults. */
  record?: Record<string, unknown>;
  /**
   * Account history in ascending ledger order (oldest first) — the order
   * `order=asc` returns. The fake reverses it for `order=desc`.
   */
  operations?: FakeHorizonOperation[];
}

export interface FakeHorizonOptions {
  /** Accounts to seed, keyed by address. Omitting one makes it answer 404. */
  accounts?: Record<string, FakeHorizonAccountOptions>;
}

/** Operation types Horizon reports on an account's payments page. */
const PAYMENT_TYPES = new Set([
  'payment',
  'path_payment_strict_receive',
  'path_payment_strict_send',
  'create_account',
  'account_merge',
]);

/** A `payment` operation record with plausible defaults, for account history. */
export function horizonPayment(overrides: FakeHorizonOperation = {}): FakeHorizonOperation {
  return {
    type: 'payment',
    from: PUBLIC_KEY,
    to: RECIPIENT,
    amount: '10.0000000',
    asset_type: 'native',
    ...overrides,
  };
}

/** A `GET /accounts/:id` record with plausible defaults, for account detail. */
export function horizonAccount(
  address: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: address,
    account_id: address,
    sequence: '100',
    sequence_ledger: 1,
    sequence_time: '0',
    subentry_count: 0,
    last_modified_ledger: 1,
    last_modified_time: DEFAULT_HORIZON_CREATED_AT,
    thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
    flags: {
      auth_required: false,
      auth_revocable: false,
      auth_immutable: false,
      auth_clawback_enabled: false,
    },
    balances: [
      {
        balance: '0.0000000',
        buying_liabilities: '0.0000000',
        selling_liabilities: '0.0000000',
        asset_type: 'native',
      },
    ],
    signers: [{ weight: 1, key: address, type: 'ed25519_public_key' }],
    data: {},
    num_sponsoring: 0,
    num_sponsored: 0,
    paging_token: address,
    ...overrides,
  };
}

interface NormalizedOperation extends Record<string, unknown> {
  id: string;
  paging_token: string;
  type: string;
}

function normalizeOperation(
  operation: FakeHorizonOperation,
  index: number,
  address: string,
): NormalizedOperation {
  const token = String(operation.paging_token ?? index + 1);
  const merged: Record<string, unknown> = {
    type: 'payment',
    created_at: DEFAULT_HORIZON_CREATED_AT,
    transaction_hash: DEFAULT_TX_HASH,
    transaction_successful: true,
    source_account: address,
    ...operation,
  };
  return {
    ...merged,
    id: String(merged.id ?? token),
    paging_token: token,
    type: String(merged.type),
  };
}

function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  });
}

/** A Horizon problem-details response (https://stellar.org/horizon-errors). */
function problem(status: 400 | 404, detail: string): Response {
  const title = status === 400 ? 'Bad Request' : 'Resource Missing';
  return json(
    {
      type: `https://stellar.org/horizon-errors/${status === 400 ? 'bad_request' : 'not_found'}`,
      title,
      status,
      detail,
    },
    { status, statusText: title },
  );
}

function collectionPage(url: URL, operations: NormalizedOperation[]): Response {
  const order = url.searchParams.get('order') === 'desc' ? 'desc' : 'asc';
  const rawLimit = Number(url.searchParams.get('limit') ?? DEFAULT_HORIZON_PAGE_LIMIT);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.trunc(rawLimit), 1), MAX_HORIZON_PAGE_LIMIT)
    : DEFAULT_HORIZON_PAGE_LIMIT;
  const cursor = url.searchParams.get('cursor');

  const ordered = order === 'asc' ? operations : [...operations].reverse();
  let start = 0;
  if (cursor) {
    const index = ordered.findIndex((operation) => operation.paging_token === cursor);
    if (index < 0) return problem(400, `Invalid cursor "${cursor}".`);
    start = index + 1;
  }

  const records = ordered.slice(start, start + limit);
  const next = new URL(url);
  if (records.length > 0)
    next.searchParams.set('cursor', records[records.length - 1]!.paging_token);

  return json({
    _links: {
      self: { href: url.toString() },
      next: { href: next.toString() },
    },
    _embedded: { records },
  });
}

export type FakeHorizon = ReturnType<typeof createFakeHorizon>;

/**
 * An in-memory Horizon server for tests.
 *
 * The fake is a `fetch`-compatible `vi.fn`: pass it anywhere an injectable
 * `fetch` is accepted (the activity page's `fetchActivityPage` takes one), or
 * call `install()` to replace `globalThis.fetch` for code that reads the global
 * — then `restore()` puts the real one back.
 *
 * It routes the endpoints the dashboard reads:
 *
 * - `GET /accounts/:id` — the seeded account record, or a Horizon 404 for an
 *   address that was never added.
 * - `GET /accounts/:id/operations` — every seeded operation, paginated by
 *   `cursor`/`limit`/`order` the way Horizon pages.
 * - `GET /accounts/:id/payments` — the same history filtered to payment ops.
 *
 * An account added with no `operations` answers with an empty page, so tests
 * can cover the no-history state without simulating a 404.
 */
export function createFakeHorizon(options: FakeHorizonOptions = {}) {
  const accounts = new Map<
    string,
    { record: Record<string, unknown>; operations: NormalizedOperation[] }
  >();

  const addAccount = (address: string, account: FakeHorizonAccountOptions = {}) => {
    accounts.set(address, {
      record: account.record ?? {},
      operations: (account.operations ?? []).map((operation, index) =>
        normalizeOperation(operation, index, address),
      ),
    });
  };

  for (const [address, account] of Object.entries(options.accounts ?? {})) {
    addAccount(address, account);
  }

  const fetch = vi.fn(
    async (
      input: Parameters<typeof globalThis.fetch>[0],
      init?: Parameters<typeof globalThis.fetch>[1],
    ): Promise<Response> => {
      const signal = init?.signal ?? (input instanceof Request ? input.signal : null);
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
      }

      const href = input instanceof Request ? input.url : String(input);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      const url = new URL(href);
      const match = /^\/accounts\/([^/]+)(?:\/(operations|payments))?$/.exec(url.pathname);
      if (!match || method !== 'GET') {
        return problem(404, `No route for ${method} ${url.pathname}.`);
      }

      const [, address, kind] = match;
      const account = accounts.get(address!);
      if (!account) return problem(404, `The resource at the url requested was not found.`);

      if (!kind) return json(horizonAccount(address!, account.record));

      const operations =
        kind === 'payments'
          ? account.operations.filter((operation) => PAYMENT_TYPES.has(operation.type))
          : account.operations;
      return collectionPage(url, operations);
    },
  );

  let installedFetch: typeof globalThis.fetch | undefined;

  return {
    /** `fetch`-compatible handler; stays a `vi.fn` for call assertions. */
    fetch,
    /** Seeds or replaces an account; no `operations` means an empty history. */
    addAccount,
    /** Replaces `globalThis.fetch` with the fake until `restore()` runs. */
    install: () => {
      installedFetch = globalThis.fetch;
      vi.stubGlobal('fetch', fetch);
    },
    /** Puts the `fetch` captured by `install()` back. */
    restore: () => {
      if (installedFetch) {
        globalThis.fetch = installedFetch;
        installedFetch = undefined;
      }
    },
    /** Total requests recorded since the fake was created or reset. */
    calls: () => fetch.mock.calls.length,
    /** The URLs the fake has been asked for, in request order. */
    urls: () =>
      fetch.mock.calls.map(([input]) => (input instanceof Request ? input.url : String(input))),
    /** Clears recorded calls without changing the seeded accounts. */
    reset: () => fetch.mockClear(),
  };
}
