import { StrKey } from '@stellar/stellar-sdk';
import { KNOWN_NETWORKS, type Network, type NetworkConfig } from '@stellar-starter-kit/config';
import type { ContractId } from '@stellar-starter-kit/types';

/** Networks the CLI accepts for `--network`, matching the shared constants. */
export const NETWORK_NAMES = Object.keys(KNOWN_NETWORKS) as Network[];

/** Environment variable holding the stream contract id. */
export const CONTRACT_ID_ENV = 'STREAMS_CONTRACT_ID';

/** Environment variable holding the default network name. */
export const NETWORK_ENV = 'STREAMS_NETWORK';

/** Environment variables that may hold the signing secret, in order of precedence. */
export const SECRET_KEY_ENVS = ['STREAMS_SECRET_KEY', 'STELLAR_SECRET_KEY'] as const;

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

/**
 * The network a command runs against. Endpoints and the passphrase come from
 * `@stellar-starter-kit/config`, the same registry the SDK and dashboard use.
 */
export function resolveNetwork(name: string): NetworkConfig {
  const config = Object.prototype.hasOwnProperty.call(KNOWN_NETWORKS, name)
    ? KNOWN_NETWORKS[name as Network]
    : undefined;
  if (!config) {
    throw new UsageError(`Unknown network. Expected one of: ${NETWORK_NAMES.join(', ')}.`);
  }
  return config;
}

/** Resolves the network name: `--network` wins over the environment, then testnet. */
export function resolveNetworkName(flag: string | undefined): string {
  return flag ?? process.env[NETWORK_ENV] ?? 'testnet';
}

/** Reads and validates an optional stream contract id from the CLI or environment. */
export function resolveOptionalContractId(flag: string | undefined): ContractId | undefined {
  const contractId = flag ?? process.env[CONTRACT_ID_ENV];
  if (!contractId) return undefined;
  if (!StrKey.isValidContract(contractId)) {
    throw new Error('Invalid contract id (expected a valid Stellar contract id beginning with C).');
  }
  return contractId as ContractId;
}

/** Reads the required stream contract id from `--contract-id` or the environment. */
export function resolveContractId(flag: string | undefined): ContractId {
  const contractId = resolveOptionalContractId(flag);
  if (!contractId) {
    throw new Error(`Missing stream contract id. Pass --contract-id or set ${CONTRACT_ID_ENV}.`);
  }
  return contractId;
}

/**
 * Reads the signing secret from `--secret-key` or the environment. Passing the
 * key as a flag is supported for scripting, but the environment variable is the
 * documented path because flags show up in shell history.
 */
export function resolveSecretKey(flag: string | undefined): string {
  const secretKey = flag ?? SECRET_KEY_ENVS.map((name) => process.env[name]).find(Boolean);
  if (!secretKey) {
    throw new Error(`Missing signing key. Set ${SECRET_KEY_ENVS[0]} (or pass --secret-key).`);
  }
  if (!StrKey.isValidEd25519SecretSeed(secretKey)) {
    throw new Error('The signing key is not a valid Stellar secret seed (expected S...).');
  }
  return secretKey;
}
