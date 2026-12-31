import { StreamsClient } from '@stellar-starter-kit/sdk';
import { environmentConfig } from './environment';

/** Read the deployed stream contract version once during the server render. */
export async function getContractVersion(): Promise<number | 'unknown'> {
  const config = environmentConfig;
  if (!config?.streamContractId) {
    return 'unknown';
  }

  try {
    const client = new StreamsClient({
      contractId: config.streamContractId,
      rpcUrl: config.sorobanRpcUrl,
      networkPassphrase: config.networkPassphrase,
      requestTimeoutMs: 5_000,
    });
    return await client.getVersion();
  } catch {
    return 'unknown';
  }
}
