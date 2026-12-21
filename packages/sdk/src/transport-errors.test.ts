import { afterEach, describe, expect, it, vi } from 'vitest';
import { nativeToScVal } from '@stellar/stellar-sdk';
import { RpcTimeoutError, RpcTransportError } from './index.js';
import { fakeTransport, makeClient, simulationSuccess } from './test-helpers';

const claimable42 = () => simulationSuccess(nativeToScVal(42n, { type: 'i128' }));

const PRIMARY = 'https://primary.example';
const SECONDARY = 'https://secondary.example';
const TERTIARY = 'https://tertiary.example';

function connectionRefused(): Error {
  return Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), {
    code: 'ECONNREFUSED',
  });
}

function httpError(status: number): Error {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status },
  });
}

/** A request that never answers, so only the client's timeout can end it. */
const never = <T>() => new Promise<T>(() => undefined);

function hosts(...urls: string[]) {
  const transports = new Map(urls.map((url) => [url, fakeTransport()]));
  return {
    transports,
    of: (url: string) => transports.get(url)!,
    factory: (url: string) => transports.get(url)!,
  };
}

describe('transport errors name the RPC host that produced them (#555)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('wraps a single host failure with that host in the message', async () => {
    const { of, factory } = hosts(PRIMARY);
    of(PRIMARY).simulateTransaction.mockRejectedValue(connectionRefused());
    const client = makeClient({ rpcUrl: PRIMARY, transportFactory: factory });

    const error = await client.claimable(1).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(RpcTransportError);
    expect((error as RpcTransportError).url).toBe(PRIMARY);
    expect((error as Error).message).toBe(`connect ECONNREFUSED 127.0.0.1:443 (${PRIMARY})`);
    expect((error as Error).cause).toMatchObject({ code: 'ECONNREFUSED' });
  });

  it('reports the first host on the failover event when it fails and the next serves', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { of, factory } = hosts(PRIMARY, SECONDARY);
    of(PRIMARY).simulateTransaction.mockRejectedValue(connectionRefused());
    of(SECONDARY).simulateTransaction.mockResolvedValue(claimable42());
    const onRpcFailover = vi.fn();
    const client = makeClient({
      rpcUrl: undefined,
      rpcUrls: [PRIMARY, SECONDARY],
      transportFactory: factory,
      onRpcFailover,
    });

    await expect(client.claimable(1)).resolves.toBe(42n);
    expect(onRpcFailover).toHaveBeenCalledWith(
      expect.objectContaining({ from: PRIMARY, to: SECONDARY }),
    );
  });

  it('names every host in order when the last one fails too', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { of, factory } = hosts(PRIMARY, SECONDARY, TERTIARY);
    of(PRIMARY).simulateTransaction.mockRejectedValue(connectionRefused());
    of(SECONDARY).simulateTransaction.mockRejectedValue(httpError(503));
    of(TERTIARY).simulateTransaction.mockRejectedValue(httpError(502));
    const client = makeClient({
      rpcUrl: undefined,
      rpcUrls: [PRIMARY, SECONDARY, TERTIARY],
      transportFactory: factory,
    });

    const error = (await client.claimable(1).catch((caught: unknown) => caught)) as
      RpcTransportError | undefined;

    expect(error).toBeInstanceOf(RpcTransportError);
    expect(error!.urls).toEqual([PRIMARY, SECONDARY, TERTIARY]);
    expect(error!.url).toBe(TERTIARY);
    expect(error!.message).toBe(
      `connect ECONNREFUSED 127.0.0.1:443 (${PRIMARY}); then ` +
        `Request failed with status code 503 (${SECONDARY}); then ` +
        `Request failed with status code 502 (${TERTIARY})`,
    );
    // The last host's status is kept, so retry logic still sees a 5xx.
    expect(error!.status).toBe(502);
  });

  it('leaves an application error from a host unwrapped', async () => {
    const { of, factory } = hosts(PRIMARY, SECONDARY);
    of(PRIMARY).simulateTransaction.mockRejectedValue(new Error('invalid request'));
    const client = makeClient({
      rpcUrl: undefined,
      rpcUrls: [PRIMARY, SECONDARY],
      transportFactory: factory,
    });

    const error = await client.claimable(1).catch((caught: unknown) => caught);

    expect(error).not.toBeInstanceOf(RpcTransportError);
    expect((error as Error).message).toBe('invalid request');
    expect(of(SECONDARY).simulateTransaction).not.toHaveBeenCalled();
  });
});

describe('failover when the first host times out (#562)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('serves the request from the second host and reports the timed-out one', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { of, factory } = hosts(PRIMARY, SECONDARY);
    of(PRIMARY).simulateTransaction.mockImplementation(() => never());
    of(SECONDARY).simulateTransaction.mockResolvedValue(claimable42());
    const onRpcFailover = vi.fn();
    const client = makeClient({
      rpcUrl: undefined,
      rpcUrls: [PRIMARY, SECONDARY],
      transportFactory: factory,
      requestTimeoutMs: 1_000,
      onRpcFailover,
    });

    const read = client.claimable(1);
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(read).resolves.toBe(42n);
    expect(of(SECONDARY).simulateTransaction).toHaveBeenCalledTimes(1);
    expect(onRpcFailover).toHaveBeenCalledTimes(1);
    const [event] = onRpcFailover.mock.calls[0]!;
    expect(event).toMatchObject({ from: PRIMARY, to: SECONDARY });
    expect(event.error).toBeInstanceOf(RpcTimeoutError);
    expect(event.error.url).toBe(PRIMARY);
  });

  it('throws one aggregated error when every host times out', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { of, factory } = hosts(PRIMARY, SECONDARY);
    of(PRIMARY).simulateTransaction.mockImplementation(() => never());
    of(SECONDARY).simulateTransaction.mockImplementation(() => never());
    const client = makeClient({
      rpcUrl: undefined,
      rpcUrls: [PRIMARY, SECONDARY],
      transportFactory: factory,
      requestTimeoutMs: 1_000,
    });

    const read = client.claimable(1).catch((caught: unknown) => caught);
    await vi.advanceTimersByTimeAsync(2_000);
    const error = (await read) as RpcTransportError;

    expect(error).toBeInstanceOf(RpcTransportError);
    expect(error.urls).toEqual([PRIMARY, SECONDARY]);
    expect(error.failures.map((failure) => failure.error)).toEqual([
      expect.any(RpcTimeoutError),
      expect.any(RpcTimeoutError),
    ]);
    expect(error.message).toBe(
      `Soroban RPC simulateTransaction timed out after 1000ms (${PRIMARY}); then ` +
        `Soroban RPC simulateTransaction timed out after 1000ms (${SECONDARY})`,
    );
  });

  it('still throws a lone timeout unchanged with one host', async () => {
    vi.useFakeTimers();
    const { of, factory } = hosts(PRIMARY);
    of(PRIMARY).simulateTransaction.mockImplementation(() => never());
    const client = makeClient({
      rpcUrl: PRIMARY,
      transportFactory: factory,
      requestTimeoutMs: 1_000,
    });

    const read = client.claimable(1).catch((caught: unknown) => caught);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await read).toBeInstanceOf(RpcTimeoutError);
  });
});
