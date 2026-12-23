import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { runCli } from './cli.js';

/** What the mocked SDK saw: every cancel, list and split call. */
const sdk = vi.hoisted(() => ({
  cancels: [] as { id: string; opts: { simulateOnly?: boolean } }[],
  splitCreates: [] as {
    params: { creator: string; recipients: string[]; shares: number[] };
    opts: { simulateOnly?: boolean };
  }[],
  listed: [] as string[],
  streams: [] as Array<{
    id: string;
    totalAmount: string;
    cancelled: boolean;
    startTime: number;
    cliffTime: number;
    endTime: number;
  }>,
  failWith: undefined as Error | undefined,
}));

vi.mock('@stellar-starter-kit/sdk', () => {
  function simulated(dryRun: boolean, hash: string) {
    if (!dryRun) return { hash };
    return {
      transaction: { toXDR: () => 'AAAA-simulated' },
      minResourceFee: '1200',
      cpuInsns: 2_000_000n,
      memBytes: 4096n,
      auth: [{}],
    };
  }
  return {
    assetContractId: () => 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
    StreamsClient: class {
      readonly activeRpcUrl = 'https://rpc.example';

      async cancel(id: string, opts: { simulateOnly?: boolean }) {
        sdk.cancels.push({ id, opts });
        if (sdk.failWith) throw sdk.failWith;
        return simulated(Boolean(opts.simulateOnly), 'c0ffee');
      }

      async *iterateStreams({ address }: { address: string }) {
        sdk.listed.push(address);
        yield* sdk.streams;
      }
    },
    SplitsClient: class {
      async createSplit(
        params: { creator: string; recipients: string[]; shares: number[] },
        opts: { simulateOnly?: boolean } = {},
      ) {
        sdk.splitCreates.push({ params, opts });
        if (sdk.failWith) throw sdk.failWith;
        if (!opts.simulateOnly) return { hash: '5c0ffee', id: 9n };
        return simulated(true, '5c0ffee');
      }
    },
  };
});

const CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 7));
const TOKEN_ID = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const SECRET = Keypair.random().secret();
const FLAGS = ['--contract-id', CONTRACT_ID, '--secret-key', SECRET];

let out: string[];
let err: string[];
let originalEnv: NodeJS.ProcessEnv;

beforeEach(() => {
  originalEnv = { ...process.env };
  delete process.env.STREAMS_NETWORK;
  delete process.env.STREAMS_CONTRACT_ID;
  delete process.env.STREAMS_SECRET_KEY;
  delete process.env.STELLAR_SECRET_KEY;
  sdk.cancels.length = 0;
  sdk.splitCreates.length = 0;
  sdk.listed.length = 0;
  sdk.streams = [];
  sdk.failWith = undefined;
  out = [];
  err = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => void out.push(String(line)));
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => void err.push(String(line)));
});

afterEach(() => {
  process.env = originalEnv;
  vi.restoreAllMocks();
});

describe('streams config', () => {
  it('prints the resolved network, passphrase, RPC URL, and contract IDs in human-readable form', async () => {
    process.env.STREAMS_NETWORK = 'testnet';
    process.env.STREAMS_CONTRACT_ID = CONTRACT_ID;

    expect(await runCli(['config'])).toBe(0);
    expect(out).toEqual([
      [
        'Network: testnet',
        'Network passphrase: Test SDF Network ; September 2015',
        'RPC URL: https://soroban-testnet.stellar.org',
        'Contract IDs:',
        `  Stream: ${CONTRACT_ID}`,
        `  Token: ${TOKEN_ID}`,
      ].join('\n'),
    ]);
    expect(err).toEqual([]);
  });

  it('prints the same resolved configuration as parseable JSON', async () => {
    expect(await runCli(['config', '--json'])).toBe(0);
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0])).toEqual({
      network: 'testnet',
      networkPassphrase: 'Test SDF Network ; September 2015',
      rpcUrl: 'https://soroban-testnet.stellar.org',
      contractIds: { stream: null, token: TOKEN_ID },
    });
    expect(err).toEqual([]);
  });

  it('applies CLI precedence over environment values for network and contract IDs', async () => {
    process.env.STREAMS_NETWORK = 'mainnet';
    process.env.STREAMS_CONTRACT_ID = CONTRACT_ID;
    const override = StrKey.encodeContract(Buffer.alloc(32, 8));
    const tokenOverride = StrKey.encodeContract(Buffer.alloc(32, 9));

    expect(
      await runCli([
        'config',
        '--json',
        '--network',
        'local',
        '--contract-id',
        override,
        '--token',
        tokenOverride,
      ]),
    ).toBe(0);
    expect(JSON.parse(out[0])).toEqual({
      network: 'local',
      networkPassphrase: 'Standalone Network ; February 2017',
      rpcUrl: 'http://localhost:8000/soroban/rpc',
      contractIds: { stream: override, token: tokenOverride },
    });
  });

  it('does not print signing keys, tokens, passwords, or other credential inputs', async () => {
    const credentialValues = [
      SECRET,
      Keypair.random().secret(),
      Keypair.random().secret(),
      'api-token-canary',
      'database-password-canary',
    ];
    process.env.STREAMS_SECRET_KEY = credentialValues[0];
    process.env.STELLAR_SECRET_KEY = credentialValues[1];
    process.env.API_TOKEN = credentialValues[3];
    process.env.DATABASE_PASSWORD = credentialValues[4];

    for (const args of [[], ['--json'], ['--secret-key', credentialValues[2]]]) {
      out = [];
      err = [];
      expect(await runCli(['config', ...args])).toBe(0);
      expect(err).toEqual([]);
      for (const credential of credentialValues) {
        expect(out.join('\n')).not.toContain(credential);
        expect(err.join('\n')).not.toContain(credential);
      }
    }
  });

  it('handles an unset stream contract ID as optional configuration', async () => {
    expect(await runCli(['config', '--json'])).toBe(0);
    expect(JSON.parse(out[0]).contractIds.stream).toBeNull();

    out = [];
    expect(await runCli(['config'])).toBe(0);
    expect(out.join('\n')).toContain('Stream: (not configured)');
  });

  it('reports invalid network and contract configuration without echoing the values', async () => {
    const networkCanary = 'network-secret-canary';
    expect(await runCli(['config', '--network', networkCanary])).toBe(2);
    expect(err.join('\n')).toContain('Unknown network');
    expect(err.join('\n')).not.toContain(networkCanary);
    expect(out).toEqual([]);

    err = [];
    const contractCanary = 'contract-secret-canary';
    process.env.STREAMS_CONTRACT_ID = contractCanary;
    expect(await runCli(['config'])).toBe(1);
    expect(err.join('\n')).toContain('Invalid contract id');
    expect(err.join('\n')).not.toContain(contractCanary);
    expect(out).toEqual([]);
  });

  it('rejects extra positionals without changing application state', async () => {
    expect(await runCli(['config', 'unexpected'])).toBe(2);
    expect(err.join('\n')).toContain('does not accept positional arguments');
    expect(sdk.cancels).toEqual([]);
  });

  it('rejects JSON mode for commands that do not implement it', async () => {
    expect(await runCli(['cancel', '42', '--json', ...FLAGS])).toBe(2);
    expect(err.join('\n')).toContain('--json is only supported by the config and list commands');
    expect(sdk.cancels).toEqual([]);
  });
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
    expect(err.join('\n')).toContain('Unknown network');
    expect(err.join('\n')).not.toContain('devnet');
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

describe('streams list', () => {
  const ADDRESS = Keypair.random().publicKey();

  it('prints id, amount, status and end time for each stream', async () => {
    sdk.streams = [
      {
        id: '7',
        totalAmount: '1000000',
        cancelled: false,
        startTime: 1,
        cliffTime: 1,
        endTime: 4_000_000_000,
      },
    ];
    expect(await runCli(['list', ADDRESS, ...FLAGS])).toBe(0);
    expect(sdk.listed).toEqual([ADDRESS]);
    const text = out.join('\n');
    expect(text).toContain('7');
    expect(text).toContain('1000000');
    expect(text).toContain('streaming');
    expect(text).toContain('2096-10-02T07:06:40.000Z');
  });

  it('emits machine-readable JSON with --json', async () => {
    sdk.streams = [
      {
        id: '7',
        totalAmount: '1000000',
        cancelled: true,
        startTime: 1,
        cliffTime: 1,
        endTime: 4_000_000_000,
      },
    ];
    expect(await runCli(['list', ADDRESS, '--json', ...FLAGS])).toBe(0);
    const parsed = JSON.parse(out.join('\n')) as Array<Record<string, unknown>>;
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      id: '7',
      totalAmount: '1000000',
      status: 'cancelled',
      endTime: 4_000_000_000,
    });
  });

  it('exits 0 when the address has no streams', async () => {
    expect(await runCli(['list', ADDRESS, ...FLAGS])).toBe(0);
    expect(out.join('\n')).toContain('No streams found');
    expect(err).toEqual([]);
  });

  it('rejects an invalid address before touching the network', async () => {
    expect(await runCli(['list', 'not-an-address', ...FLAGS])).toBe(1);
    expect(err.join('\n')).toContain('Invalid address');
    expect(sdk.listed).toEqual([]);
  });
});

describe('streams splits create', () => {
  const A = Keypair.random().publicKey();
  const B = Keypair.random().publicKey();

  it('accepts repeated --recipient and --share flags and prints the event id', async () => {
    expect(
      await runCli([
        'splits',
        'create',
        '--recipient',
        A,
        '--share',
        '3',
        '--recipient',
        B,
        '--share',
        '1',
        ...FLAGS,
      ]),
    ).toBe(0);
    expect(sdk.splitCreates).toHaveLength(1);
    expect(sdk.splitCreates[0]!.params.recipients).toEqual([A, B]);
    expect(sdk.splitCreates[0]!.params.shares).toEqual([3, 1]);
    expect(out).toEqual(['split id: 9', 'create_split submitted: 5c0ffee']);
  });

  it('rejects mismatched --recipient and --share counts before connecting', async () => {
    expect(
      await runCli(['splits', 'create', '--recipient', A, '--recipient', B, '--share', '1']),
    ).toBe(2);
    expect(err.join('\n')).toContain('2 --recipient flags and 1 --share flags');
    expect(sdk.splitCreates).toEqual([]);
  });

  it('simulates with --dry-run instead of submitting', async () => {
    expect(
      await runCli(['splits', 'create', '--recipient', A, '--share', '1', '--dry-run', ...FLAGS]),
    ).toBe(0);
    expect(sdk.splitCreates[0]!.opts).toEqual({ simulateOnly: true });
    const parsed = JSON.parse(out.join('\n')) as Record<string, unknown>;
    expect(parsed.method).toBe('create_split');
  });
});
