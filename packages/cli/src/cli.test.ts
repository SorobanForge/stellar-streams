import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { runCli } from './cli.js';

/** What the mocked SDK saw: every cancel call. */
const sdk = vi.hoisted(() => ({
  cancels: [] as { id: string; opts: { simulateOnly?: boolean } }[],
  failWith: undefined as Error | undefined,
}));

vi.mock('@stellar-starter-kit/sdk', () => ({
  assetContractId: () => 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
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
    expect(err.join('\n')).toContain('--json is only supported by the config command');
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
