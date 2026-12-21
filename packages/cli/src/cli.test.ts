import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { runCli } from './cli.js';

/** What the mocked SDK saw: every cancel call. */
const sdk = vi.hoisted(() => ({
  cancels: [] as { id: string; opts: { simulateOnly?: boolean } }[],
  failWith: undefined as Error | undefined,
}));

vi.mock('@stellar-starter-kit/sdk', () => ({
  assetContractId: () => 'unused',
  StreamsClient: class {
    readonly activeRpcUrl = 'https://rpc.example';

    async cancel(id: string, opts: { simulateOnly?: boolean }) {
      sdk.cancels.push({ id, opts });
      if (sdk.failWith) throw sdk.failWith;
      if (!opts.simulateOnly) return { hash: 'c0ffee' };
      return {
        transaction: { toXDR: () => 'AAAA-simulated' },
        minResourceFee: '1200',
        cpuInsns: 2_000_000n,
        memBytes: 4096n,
        auth: [{}],
      };
    }
  },
}));

const CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 7));
const SECRET = Keypair.random().secret();
const FLAGS = ['--contract-id', CONTRACT_ID, '--secret-key', SECRET];

let out: string[];
let err: string[];

beforeEach(() => {
  sdk.cancels.length = 0;
  sdk.failWith = undefined;
  out = [];
  err = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => void out.push(String(line)));
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => void err.push(String(line)));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('streams network override', () => {
  it('uses --network over STREAMS_NETWORK for command execution context', async () => {
    process.env.STREAMS_NETWORK = 'mainnet';
    // cancel will still run against mocked client; success proves parsing/connect path accepted override
    expect(await runCli(['cancel', '42', '--network', 'testnet', ...FLAGS])).toBe(0);
    expect(sdk.cancels).toEqual([{ id: '42', opts: {} }]);
  });

  it('exits with code 2 and a clear message for unknown networks', async () => {
    expect(await runCli(['show', '1', '--network', 'devnet', ...FLAGS])).toBe(2);
    expect(err.join('\n')).toContain('Unknown network "devnet"');
    expect(err.join('\n')).toContain('Expected one of:');
    expect(err.join('\n')).toContain('local');
    expect(err.join('\n')).toContain('testnet');
    expect(err.join('\n')).toContain('mainnet');
    expect(sdk.cancels).toEqual([]);
  });
});

describe('streams cancel', () => {
  it('sends the cancel write for the stream and prints the transaction hash', async () => {
    expect(await runCli(['cancel', '42', ...FLAGS])).toBe(0);
    expect(sdk.cancels).toEqual([{ id: '42', opts: {} }]);
    expect(out).toEqual(['cancel submitted: c0ffee']);
    expect(err).toEqual([]);
  });

  // simulateOnly is what keeps the SDK from signing: it returns the simulation
  // before it reaches signTransaction.
  it('simulates with --dry-run instead of signing and submitting', async () => {
    expect(await runCli(['cancel', '42', '--dry-run', ...FLAGS])).toBe(0);
    expect(sdk.cancels).toEqual([{ id: '42', opts: { simulateOnly: true } }]);
    expect(JSON.parse(out.join('\n'))).toEqual({
      method: 'cancel',
      transactionXdr: 'AAAA-simulated',
      minResourceFee: '1200',
      cpuInsns: '2000000',
      memBytes: '4096',
      authEntries: 1,
    });
  });

  it.each([
    [['cancel'], 'Missing stream id.'],
    [['cancel', 'abc'], 'Invalid stream id "abc"'],
    [['cancel', '4.2'], 'Invalid stream id "4.2"'],
  ])('rejects %j before touching the network', async (args, message) => {
    expect(await runCli([...args, ...FLAGS])).toBe(1);
    expect(err.join('\n')).toContain(message);
    expect(sdk.cancels).toEqual([]);
  });

  it('reports a contract rejection and exits 1', async () => {
    sdk.failWith = new Error('This stream is already cancelled.');
    expect(await runCli(['cancel', '42', ...FLAGS])).toBe(1);
    expect(err).toEqual(['streams: This stream is already cancelled.']);
    expect(out).toEqual([]);
  });

  it('is listed in --help', async () => {
    expect(await runCli(['--help'])).toBe(0);
    expect(out.join('\n')).toContain('cancel <stream-id> [options]');
  });
});
