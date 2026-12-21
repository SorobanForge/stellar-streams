import { afterEach, describe, expect, it, vi } from 'vitest';
import { PUBLIC_KEY, RECIPIENT } from './fixtures';
import { createFakeHorizon, horizonAccount, horizonPayment, type FakeHorizon } from './horizon';

const BASE = 'https://horizon.invalid';

interface CollectionBody {
  _embedded: { records: Array<Record<string, unknown>> };
}

async function getJson(horizon: FakeHorizon, path: string) {
  const response = await horizon.fetch(`${BASE}${path}`);
  return { response, body: (await response.json()) as Record<string, unknown> };
}

async function getPage(horizon: FakeHorizon, path: string) {
  const response = await horizon.fetch(`${BASE}${path}`);
  return { response, body: (await response.json()) as CollectionBody };
}

const ids = (body: CollectionBody) => body._embedded.records.map((record) => record.id);

describe('createFakeHorizon', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('serves the seeded account record', async () => {
    const horizon = createFakeHorizon({ accounts: { [PUBLIC_KEY]: {} } });

    const { response, body } = await getJson(horizon, `/accounts/${PUBLIC_KEY}`);

    expect(response.ok).toBe(true);
    expect(body.account_id).toBe(PUBLIC_KEY);
    expect(body.balances).toHaveLength(1);
    expect(horizon.calls()).toBe(1);
  });

  it('merges account record overrides into the detail response', async () => {
    const horizon = createFakeHorizon({
      accounts: { [PUBLIC_KEY]: { record: { sequence: '42' } } },
    });

    const { body } = await getJson(horizon, `/accounts/${PUBLIC_KEY}`);
    expect(body.sequence).toBe('42');
  });

  it('answers 404 for an account that was never added', async () => {
    const horizon = createFakeHorizon();

    const { response, body } = await getJson(horizon, `/accounts/${RECIPIENT}`);

    expect(response.ok).toBe(false);
    expect(response.status).toBe(404);
    expect(response.statusText).toBe('Resource Missing');
    expect(body.type).toBe('https://stellar.org/horizon-errors/not_found');
  });

  it('serves an empty payments page for an account with no history', async () => {
    const horizon = createFakeHorizon({ accounts: { [PUBLIC_KEY]: {} } });

    for (const kind of ['operations', 'payments']) {
      const { response, body } = await getPage(horizon, `/accounts/${PUBLIC_KEY}/${kind}`);
      expect(response.ok).toBe(true);
      expect(body._embedded.records).toEqual([]);
    }
  });

  it('serves operations newest first and payments without non-payment types', async () => {
    const horizon = createFakeHorizon({
      accounts: {
        [PUBLIC_KEY]: {
          operations: [
            horizonPayment({ id: '1', to: PUBLIC_KEY }),
            { type: 'invoke_host_function', id: '2' },
            horizonPayment({ id: '3', from: PUBLIC_KEY }),
          ],
        },
      },
    });

    const operations = await getPage(
      horizon,
      `/accounts/${PUBLIC_KEY}/operations?order=desc&limit=10`,
    );
    expect(ids(operations.body)).toEqual(['3', '2', '1']);

    const payments = await getPage(horizon, `/accounts/${PUBLIC_KEY}/payments?order=desc&limit=10`);
    expect(ids(payments.body)).toEqual(['3', '1']);
  });

  it('pages a collection by cursor and limit', async () => {
    const horizon = createFakeHorizon({
      accounts: {
        [PUBLIC_KEY]: {
          operations: [1, 2, 3, 4, 5].map((id) => horizonPayment({ id: String(id) })),
        },
      },
    });

    const first = await getPage(horizon, `/accounts/${PUBLIC_KEY}/operations?order=desc&limit=2`);
    expect(ids(first.body)).toEqual(['5', '4']);
    const lastToken = String(first.body._embedded.records.at(-1)!.paging_token);

    const second = await getPage(
      horizon,
      `/accounts/${PUBLIC_KEY}/operations?order=desc&limit=2&cursor=${lastToken}`,
    );
    expect(ids(second.body)).toEqual(['3', '2']);

    const third = await getPage(
      horizon,
      `/accounts/${PUBLIC_KEY}/operations?order=desc&limit=2&cursor=${String(
        second.body._embedded.records.at(-1)!.paging_token,
      )}`,
    );
    expect(ids(third.body)).toEqual(['1']);
    expect(horizon.calls()).toBe(3);
  });

  it('rejects a cursor that names no record', async () => {
    const horizon = createFakeHorizon({
      accounts: { [PUBLIC_KEY]: { operations: [horizonPayment()] } },
    });

    const { response } = await getPage(
      horizon,
      `/accounts/${PUBLIC_KEY}/operations?cursor=missing`,
    );
    expect(response.status).toBe(400);
  });

  it('answers 404 for paths it does not serve', async () => {
    const horizon = createFakeHorizon({ accounts: { [PUBLIC_KEY]: {} } });

    const { response } = await getJson(horizon, '/ledgers');
    expect(response.status).toBe(404);
  });

  it('rejects with AbortError when the request signal is already aborted', async () => {
    const horizon = createFakeHorizon({ accounts: { [PUBLIC_KEY]: {} } });
    const controller = new AbortController();
    controller.abort();

    await expect(
      horizon.fetch(`${BASE}/accounts/${PUBLIC_KEY}`, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('installs over the global fetch and restores it', async () => {
    const real = globalThis.fetch;
    const horizon = createFakeHorizon({ accounts: { [PUBLIC_KEY]: {} } });

    horizon.install();
    expect(globalThis.fetch).toBe(horizon.fetch);
    const response = await fetch(`${BASE}/accounts/${PUBLIC_KEY}/operations`);
    expect(response.ok).toBe(true);

    horizon.restore();
    expect(globalThis.fetch).toBe(real);
  });

  it('reports requested urls and resets the call log', async () => {
    const horizon = createFakeHorizon({ accounts: { [PUBLIC_KEY]: {} } });

    await horizon.fetch(`${BASE}/accounts/${PUBLIC_KEY}`);
    await horizon.fetch(`${BASE}/accounts/${PUBLIC_KEY}/operations`);

    expect(horizon.urls()).toEqual([
      `${BASE}/accounts/${PUBLIC_KEY}`,
      `${BASE}/accounts/${PUBLIC_KEY}/operations`,
    ]);

    horizon.reset();
    expect(horizon.calls()).toBe(0);
    expect(horizon.urls()).toEqual([]);
  });

  it('assigns defaults an operation record leaves out', async () => {
    const horizon = createFakeHorizon({
      accounts: { [PUBLIC_KEY]: { operations: [horizonPayment({ to: PUBLIC_KEY })] } },
    });

    const { body } = await getPage(horizon, `/accounts/${PUBLIC_KEY}/operations`);
    expect(body._embedded.records[0]).toMatchObject({
      id: '1',
      paging_token: '1',
      type: 'payment',
      to: PUBLIC_KEY,
      source_account: PUBLIC_KEY,
      transaction_successful: true,
    });
  });
});

describe('horizonAccount', () => {
  it('builds a record for any address with overrides', () => {
    expect(horizonAccount(RECIPIENT, { sequence: '7' })).toMatchObject({
      account_id: RECIPIENT,
      sequence: '7',
    });
  });
});
