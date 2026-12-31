import { afterEach, describe, expect, it } from 'vitest';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import {
  UsageError,
  resolveContractId,
  resolveNetwork,
  resolveNetworkName,
  resolveOptionalContractId,
  resolveSecretKey,
} from './config.js';
import {
  assertAccountAddress,
  assertContractAddress,
  assertFutureDeadline,
  assertSchedule,
  formatResolvedConfig,
  jsonReplacer,
  parseAmount,
  parseTimestamp,
} from './format.js';

describe('parseAmount', () => {
  it('keeps base units as a normalized string', () => {
    expect(parseAmount('0001250')).toBe('1250');
    expect(parseAmount('1_000_000')).toBe('1000000');
  });

  it('rejects decimals and zero', () => {
    expect(() => parseAmount('1.5')).toThrow(/whole number/);
    expect(() => parseAmount('0')).toThrow(/positive/);
  });
});

describe('parseTimestamp', () => {
  it('accepts unix seconds and ISO dates', () => {
    expect(parseTimestamp('1790000000')).toBe(1790000000);
    expect(parseTimestamp('2026-12-31T00:00:00Z')).toBe(1798675200);
  });

  it('rejects unparseable input', () => {
    expect(() => parseTimestamp('tomorrow')).toThrow(/ISO 8601/);
  });
});

describe('assertSchedule', () => {
  it('accepts a valid schedule and rejects inverted or out-of-range cliffs', () => {
    expect(() => assertSchedule(10, 20, 10)).not.toThrow();
    expect(() => assertSchedule(10, 10, 10)).toThrow(/end time/);
    expect(() => assertSchedule(10, 20, 21)).toThrow(/cliff/);
  });
});

describe('escrow input validation helpers', () => {
  it('accepts G... accounts and C... contracts and rejects the wrong kind', () => {
    const account = Keypair.random().publicKey();
    const contract = StrKey.encodeContract(Buffer.alloc(32, 1));

    expect(() => assertAccountAddress(account, 'payee')).not.toThrow();
    expect(() => assertAccountAddress(contract, 'payee')).toThrow(
      /Invalid payee.*expected a G... account address/,
    );
    expect(() => assertContractAddress(contract, 'token')).not.toThrow();
    expect(() => assertContractAddress(account, 'token')).toThrow(
      /Invalid token.*expected a C... contract address/,
    );
  });

  it('accepts future deadlines and rejects past or malformed ones', () => {
    expect(() => assertFutureDeadline(1_001, 1_000)).not.toThrow();
    expect(() => assertFutureDeadline(1_000, 1_000)).toThrow(/must be in the future/);
    expect(() => assertFutureDeadline(999, 1_000)).toThrow(/must be in the future/);
    expect(() => assertFutureDeadline(Number.NaN, 1_000)).toThrow(/whole unix seconds/);
  });
});

describe('network and signing configuration', () => {
  const saved = { ...process.env };

  afterEach(() => {
    process.env = { ...saved };
  });

  it('resolves networks from the shared constants', () => {
    expect(resolveNetwork('testnet').sorobanRpcUrl).toBe('https://soroban-testnet.stellar.org');
    expect(() => resolveNetwork('devnet')).toThrow(/Unknown network/);
    expect(() => resolveNetwork('toString')).toThrow(/Unknown network/);
  });

  it('rejects unknown networks as a usage error with exit code 2 semantics', () => {
    try {
      resolveNetwork('devnet');
      throw new Error('expected resolveNetwork to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(UsageError);
      expect((error as Error).message).toMatch(/Unknown network/);
      expect((error as Error).message).not.toContain('devnet');
      expect((error as Error).message).toMatch(/Expected one of:/);
      expect((error as Error).message).toMatch(/local/);
      expect((error as Error).message).toMatch(/testnet/);
      expect((error as Error).message).toMatch(/mainnet/);
    }
  });

  it('prefers --network over STREAMS_NETWORK and falls back to testnet', () => {
    process.env.STREAMS_NETWORK = 'mainnet';
    expect(resolveNetworkName('local')).toBe('local');
    expect(resolveNetwork(resolveNetworkName('local')).sorobanRpcUrl).toBe(
      'http://localhost:8000/soroban/rpc',
    );

    expect(resolveNetworkName(undefined)).toBe('mainnet');

    delete process.env.STREAMS_NETWORK;
    expect(resolveNetworkName(undefined)).toBe('testnet');
  });

  it('reads the contract id from the environment and validates it', () => {
    process.env.STREAMS_CONTRACT_ID = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
    expect(resolveContractId(undefined)).toMatch(/^C/);
    expect(() => resolveContractId('not-a-contract')).toThrow(/valid contract id/);
  });

  it('returns an unset optional contract id without changing required contract behavior', () => {
    delete process.env.STREAMS_CONTRACT_ID;
    expect(resolveOptionalContractId(undefined)).toBeUndefined();
    expect(() => resolveContractId(undefined)).toThrow(/Missing stream contract id/);
  });

  it('reads the secret key from the environment', () => {
    const secret = Keypair.random().secret();
    process.env.STREAMS_SECRET_KEY = secret;
    expect(resolveSecretKey(undefined)).toBe(secret);
    expect(() => resolveSecretKey('SINVALID')).toThrow(/secret seed/);
  });
});

describe('formatResolvedConfig', () => {
  const config = {
    network: 'testnet',
    networkPassphrase: 'Test SDF Network ; September 2015',
    rpcUrl: 'https://soroban-testnet.stellar.org',
    contractIds: { stream: null, token: 'C_TOKEN' },
  };

  it('prints the resolved settings in a readable format and marks optional values', () => {
    expect(formatResolvedConfig(config, false)).toBe(
      [
        'Network: testnet',
        'Network passphrase: Test SDF Network ; September 2015',
        'RPC URL: https://soroban-testnet.stellar.org',
        'Contract IDs:',
        '  Stream: (not configured)',
        '  Token: C_TOKEN',
      ].join('\n'),
    );
  });

  it('emits valid JSON with the same resolved configuration fields', () => {
    expect(JSON.parse(formatResolvedConfig(config, true))).toEqual(config);
  });

  it('redacts URL credentials, sensitive query parameters, and fragments in both formats', () => {
    const credential = {
      ...config,
      rpcUrl:
        'https://rpc-user:rpc-password@rpc.example/soroban?token=query-token&seed=rpc-seed&region=test#url-secret',
    };
    const json = formatResolvedConfig(credential, true);
    const human = formatResolvedConfig(credential, false);

    expect(JSON.parse(json).rpcUrl).toContain(
      'rpc.example/soroban?token=%5BREDACTED%5D&seed=%5BREDACTED%5D&region=test',
    );
    for (const output of [json, human]) {
      expect(output).not.toContain('rpc-user');
      expect(output).not.toContain('rpc-password');
      expect(output).not.toContain('query-token');
      expect(output).not.toContain('rpc-seed');
      expect(output).not.toContain('url-secret');
    }
  });

  it('omits an invalid URL rather than returning its contents', () => {
    const invalid = { ...config, rpcUrl: 'not a url containing password-canary' };
    expect(JSON.parse(formatResolvedConfig(invalid, true)).rpcUrl).toBe(
      '[invalid RPC URL omitted]',
    );
  });
});

describe('jsonReplacer', () => {
  it('serializes bigint values as decimal strings', () => {
    expect(JSON.stringify({ total: 10n }, jsonReplacer)).toBe('{"total":"10"}');
  });
});
