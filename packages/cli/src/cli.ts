/* eslint-disable no-console -- stdout/stderr are this executable's user interface. */
import { parseArgs } from 'node:util';
import { Keypair, StrKey, TransactionBuilder } from '@stellar/stellar-sdk';
import {
  EscrowClient,
  SplitsClient,
  StreamsClient,
  assetContractId,
  type CreateEscrowResult,
  type SimulationResult,
  type StreamsClientOptions,
  type WriteResult,
} from '@stellar-starter-kit/sdk';
import type { ContractId } from '@stellar-starter-kit/types';
import {
  resolveContractId,
  resolveNetwork,
  resolveNetworkName,
  resolveOptionalContractId,
  resolveSecretKey,
  UsageError,
} from './config.js';
import {
  assertAccountAddress,
  assertContractAddress,
  assertFutureDeadline,
  assertSchedule,
  formatResolvedConfig,
  jsonReplacer,
  parseAmount,
  parseShare,
  parseTimestamp,
  streamStatus,
} from './format.js';
const USAGE = `Usage: streams <command> [options]

Commands:
  config [--json] [options]
  create --recipient <G...> --amount <base units> --end <time> [options]
  list <address> [options]
  show <stream-id> [options]
  withdraw <stream-id> [options]
  cancel <stream-id> [options]
  splits create --recipient <G...> --share <n> [--recipient ... --share ...] [options]
  escrow create --payee <G...> --arbiter <G...> --token <C...> \\
    --amount <base units> --deadline <time> [options]

Options:
  --network <local|testnet|mainnet>  Network to use (default: testnet)
  --contract-id <C...>               Stream or escrow contract id (default: $STREAMS_CONTRACT_ID)
  --secret-key <S...>                Signing key (default: $STREAMS_SECRET_KEY)
  --dry-run                          Simulate and print the transaction without submitting
  --json                             Print machine-readable JSON (config and list commands)
  -h, --help                         Show this help

create options:
  --recipient <G...>    Recipient address (required)
  --amount <number>     Amount in the token's smallest unit (required)
  --end <time>          End time as unix seconds or ISO 8601 (required)
  --start <time>        Start time (default: now)
  --cliff <time>        Cliff time (default: start)
  --token <C...>        Token contract id (default: the network's native XLM SAC)
  --label <text>        Optional stream label
  --reference <text>    Optional external reference

list options:
  --json                Emit machine-readable JSON

splits create options:
  --recipient <G...>    Recipient address; repeat once per recipient (required)
  --share <n>           Positive share weight; repeat once per recipient (required)

escrow create options:
  --payee <G...>      Payee account address (required)
  --arbiter <G...>    Arbiter account address (required)
  --token <C...>      Token contract id (required)
  --amount <number>   Amount in the token's smallest unit (required)
  --deadline <time>   Deadline as unix seconds or ISO 8601 in the future (required)

Examples:
  streams config
  streams config --json
  STREAMS_CONTRACT_ID=C... STREAMS_SECRET_KEY=S... streams create \\
    --recipient G... --amount 10000000 --end 2026-12-31T00:00:00Z
  streams list G... --network testnet
  streams list G... --json
  streams show 1 --network testnet
  streams withdraw 1 --dry-run
  streams cancel 1 --dry-run
  streams splits create --recipient G... --share 1 --recipient G... --share 1
  STREAMS_CONTRACT_ID=C... STREAMS_SECRET_KEY=S... streams escrow create \\
    --payee G... --arbiter G... --token C... \\
    --amount 10000000 --deadline 2026-12-31T00:00:00Z
`;

const OPTIONS = {
  help: { type: 'boolean', short: 'h' },
  network: { type: 'string' },
  'contract-id': { type: 'string' },
  'secret-key': { type: 'string' },
  'dry-run': { type: 'boolean' },
  json: { type: 'boolean' },
  recipient: { type: 'string', multiple: true },
  share: { type: 'string', multiple: true },
  amount: { type: 'string' },
  start: { type: 'string' },
  end: { type: 'string' },
  cliff: { type: 'string' },
  token: { type: 'string' },
  label: { type: 'string' },
  reference: { type: 'string' },
  payee: { type: 'string' },
  arbiter: { type: 'string' },
  deadline: { type: 'string' },
} as const;

type CliValues = {
  help?: boolean;
  network?: string;
  'contract-id'?: string;
  'secret-key'?: string;
  'dry-run'?: boolean;
  json?: boolean;
  recipient?: string[];
  share?: string[];
  amount?: string;
  start?: string;
  end?: string;
  cliff?: string;
  token?: string;
  label?: string;
  reference?: string;
  payee?: string;
  arbiter?: string;
  deadline?: string;
};

/** Runs the CLI and returns a process exit code instead of calling `process.exit`. */
export async function runCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (error) {
    console.error(`streams: ${error instanceof Error ? error.message : String(error)}`);
    console.error('Run "streams --help" for usage.');
    return 2;
  }

  const values = parsed.values as unknown as CliValues;
  if (values.help || parsed.positionals.length === 0) {
    console.log(USAGE);
    return 0;
  }

  try {
    const [command, ...args] = parsed.positionals;
    if (values.json && command !== 'config' && command !== 'list') {
      throw new UsageError('--json is only supported by the config and list commands.');
    }
    if (command === 'config') return config(values, args);
    if (command === 'create') return await create(values);
    if (command === 'list') return await list(values, requireAddress(args));
    if (command === 'show') return await show(values, requireStreamId(args));
    if (command === 'withdraw') return await withdraw(values, requireStreamId(args));
    if (command === 'cancel') return await cancel(values, requireStreamId(args));
    if (command === 'splits') return await splits(values, args);
    if (command === 'escrow') return await escrow(values, args);
    throw new UsageError(`Unknown command "${command}". Run "streams --help" for usage.`);
  } catch (error) {
    console.error(`streams: ${error instanceof Error ? error.message : String(error)}`);
    return error instanceof UsageError ? 2 : 1;
  }
}

function config(values: CliValues, args: string[]): number {
  if (args.length > 0) {
    throw new UsageError('The config command does not accept positional arguments.');
  }

  const network = resolveNetwork(resolveNetworkName(values.network));
  const resolved = {
    network: network.network,
    networkPassphrase: network.networkPassphrase,
    rpcUrl: network.sorobanRpcUrl,
    contractIds: {
      stream: resolveOptionalContractId(values['contract-id']) ?? null,
      token: resolveContractId(
        values.token ?? assetContractId('native', network.networkPassphrase),
      ),
    },
  };

  console.log(formatResolvedConfig(resolved, values.json === true));
  return 0;
}

async function create(values: CliValues): Promise<number> {
  const { client, keypair, networkPassphrase, dryRun } = connect(values);
  const startTime = values.start ? parseTimestamp(values.start) : Math.floor(Date.now() / 1000);
  const endTime = parseTimestamp(requireOption(values.end, '--end'));
  const cliffTime = values.cliff ? parseTimestamp(values.cliff) : startTime;
  assertSchedule(startTime, endTime, cliffTime);

  const recipient = requireOption(values.recipient?.[0], '--recipient');
  if (!StrKey.isValidEd25519PublicKey(recipient)) {
    throw new Error(`Invalid recipient "${recipient}": expected a G... account address.`);
  }

  const result = await client.createStream(
    {
      sender: keypair.publicKey(),
      recipient,
      token: resolveContractId(values.token ?? assetContractId('native', networkPassphrase)),
      amount: parseAmount(requireOption(values.amount, '--amount')),
      startTime,
      endTime,
      cliffTime,
      label: values.label,
      reference: values.reference,
    },
    dryRun ? { simulateOnly: true } : {},
  );
  printWriteResult('create_stream', result, dryRun);
  return 0;
}

interface ListedStream {
  id: string;
  totalAmount: string;
  cancelled: boolean;
  startTime: number;
  cliffTime: number;
  endTime: number;
}

/** Lists every stream an address sends or receives, as text or JSON. */
async function list(values: CliValues, address: string): Promise<number> {
  const { client } = connect(values);
  const streams: ListedStream[] = [];
  for await (const stream of client.iterateStreams({ address })) {
    streams.push(stream);
  }
  const now = Math.floor(Date.now() / 1000);
  if (values.json === true) {
    console.log(
      JSON.stringify(
        streams.map((stream) => ({ ...stream, status: streamStatus(stream, now) })),
        jsonReplacer,
        2,
      ),
    );
    return 0;
  }
  if (streams.length === 0) {
    console.log(`No streams found for ${address}.`);
    return 0;
  }
  console.log('ID  AMOUNT  STATUS  END TIME');
  for (const stream of streams) {
    const status = streamStatus(stream, now);
    const endTime = new Date(stream.endTime * 1000).toISOString();
    console.log(`${stream.id}  ${stream.totalAmount}  ${status}  ${endTime}`);
  }
  return 0;
}

/** Dispatches `splits` subcommands. */
async function splits(values: CliValues, args: string[]): Promise<number> {
  const [subcommand] = args;
  if (subcommand === 'create') return await createSplit(values);
  throw new UsageError(
    `Unknown splits command "${subcommand ?? ''}". Run "streams --help" for usage.`,
  );
}

/** Creates a split from repeated `--recipient` and `--share` flags. */
async function createSplit(values: CliValues): Promise<number> {
  const recipients = values.recipient ?? [];
  const shareFlags = values.share ?? [];
  if (recipients.length === 0) throw new UsageError('Missing required option --recipient.');
  if (shareFlags.length === 0) throw new UsageError('Missing required option --share.');
  if (recipients.length !== shareFlags.length) {
    throw new UsageError(
      `Mismatched lists: ${recipients.length} --recipient flags and ${shareFlags.length} --share flags. Provide one --share for each --recipient.`,
    );
  }
  for (const recipient of recipients) {
    if (!StrKey.isValidEd25519PublicKey(recipient)) {
      throw new Error(`Invalid recipient "${recipient}": expected a G... account address.`);
    }
  }
  const shares = shareFlags.map((share) => parseShare(share));

  const { client, keypair, dryRun } = connectSplits(values);
  const result = await client.createSplit(
    { creator: keypair.publicKey(), recipients, shares },
    dryRun ? { simulateOnly: true } : {},
  );
  if (dryRun) {
    printWriteResult('create_split', result, true);
    return 0;
  }
  const created = result as { hash: string; id: bigint };
  console.log(`split id: ${created.id}`);
  console.log(`create_split submitted: ${created.hash}`);
  return 0;
}

/** Dispatches `escrow` subcommands. */
async function escrow(values: CliValues, args: string[]): Promise<number> {
  const [subcommand] = args;
  if (subcommand === 'create') return await escrowCreate(values);
  throw new UsageError(
    `Unknown escrow command "${subcommand ?? ''}". Run "streams --help" for usage.`,
  );
}

async function escrowCreate(values: CliValues): Promise<number> {
  // Validate every input before resolving the network or signing key, so a bad
  // argument never reaches the RPC or opens a wallet prompt.
  const payee = requireOption(values.payee, '--payee');
  const arbiter = requireOption(values.arbiter, '--arbiter');
  const token = requireOption(values.token, '--token');
  const amount = parseAmount(requireOption(values.amount, '--amount'));
  const deadline = parseTimestamp(requireOption(values.deadline, '--deadline'));

  assertAccountAddress(payee, 'payee');
  assertAccountAddress(arbiter, 'arbiter');
  assertContractAddress(token, 'token');
  assertFutureDeadline(deadline);

  const { client, keypair, dryRun } = connectEscrow(values);
  const result = await client.createEscrow(
    {
      payer: keypair.publicKey(),
      payee,
      arbiter,
      token: token as ContractId,
      amount,
      deadline: deadline.toString(),
    },
    dryRun ? { simulateOnly: true } : {},
  );
  if (dryRun) {
    printWriteResult('create_escrow', result, true);
    return 0;
  }
  const created = result as CreateEscrowResult;
  console.log(`escrow id: ${created.id}`);
  printWriteResult('create_escrow', created, false);
  return 0;
}

async function show(values: CliValues, streamId: string): Promise<number> {
  const { client } = connect(values);
  const stream = await client.getStream(streamId);
  if (stream === null) {
    throw new Error(`Stream ${streamId} was not found on ${client.activeRpcUrl}.`);
  }
  console.log(JSON.stringify(stream, jsonReplacer, 2));
  return 0;
}

async function withdraw(values: CliValues, streamId: string): Promise<number> {
  const { client, dryRun } = connect(values);
  const result = await client.withdraw(streamId, dryRun ? { simulateOnly: true } : {});
  printWriteResult('withdraw', result, dryRun);
  return 0;
}

/**
 * Cancels a stream: the unvested balance goes back to the sender, and the
 * recipient keeps what has already vested. Only the sender can authorize it.
 * With `--dry-run` the SDK simulates the call and returns before it signs.
 */
async function cancel(values: CliValues, streamId: string): Promise<number> {
  const { client, dryRun } = connect(values);
  const result = await client.cancel(streamId, dryRun ? { simulateOnly: true } : {});
  printWriteResult('cancel', result, dryRun);
  return 0;
}

interface Connection {
  keypair: Keypair;
  networkPassphrase: string;
  dryRun: boolean;
  options: StreamsClientOptions;
}

function connectionOptions(values: CliValues): Connection {
  const network = resolveNetwork(resolveNetworkName(values.network));
  const keypair = Keypair.fromSecret(resolveSecretKey(values['secret-key']));
  return {
    keypair,
    networkPassphrase: network.networkPassphrase,
    dryRun: values['dry-run'] === true,
    options: {
      contractId: resolveContractId(values['contract-id']),
      rpcUrl: network.sorobanRpcUrl,
      networkPassphrase: network.networkPassphrase,
      publicKey: keypair.publicKey(),
      signTransaction: async (xdr, signingOptions) => {
        const transaction = TransactionBuilder.fromXDR(xdr, signingOptions.networkPassphrase);
        transaction.sign(keypair);
        return transaction.toXDR();
      },
    },
  };
}

function connect(values: CliValues): {
  client: StreamsClient;
  keypair: Keypair;
  networkPassphrase: string;
  dryRun: boolean;
} {
  const { options, ...connection } = connectionOptions(values);
  return { client: new StreamsClient(options), ...connection };
}

function connectSplits(values: CliValues): {
  client: SplitsClient;
  keypair: Keypair;
  networkPassphrase: string;
  dryRun: boolean;
} {
  const { options, ...connection } = connectionOptions(values);
  return { client: new SplitsClient(options), ...connection };
}

function connectEscrow(values: CliValues): {
  client: EscrowClient;
  keypair: Keypair;
  networkPassphrase: string;
  dryRun: boolean;
} {
  const { options, ...connection } = connectionOptions(values);
  return { client: new EscrowClient(options), ...connection };
}

function printWriteResult(
  method: string,
  result: WriteResult | SimulationResult,
  dryRun: boolean,
): void {
  if (!dryRun) {
    console.log(`${method} submitted: ${(result as WriteResult).hash}`);
    return;
  }
  const simulation = result as SimulationResult;
  console.log(
    JSON.stringify(
      {
        method,
        transactionXdr: simulation.transaction.toXDR(),
        minResourceFee: simulation.minResourceFee,
        cpuInsns: simulation.cpuInsns,
        memBytes: simulation.memBytes,
        authEntries: simulation.auth.length,
      },
      jsonReplacer,
      2,
    ),
  );
}

function requireOption(value: string | undefined, flag: string): string {
  if (!value) throw new Error(`Missing required option ${flag}.`);
  return value;
}

function requireAddress(args: string[]): string {
  const [address] = args;
  if (!address) throw new Error('Missing address.');
  if (!StrKey.isValidEd25519PublicKey(address)) {
    throw new Error(`Invalid address "${address}": expected a G... account address.`);
  }
  return address;
}

function requireStreamId(args: string[]): string {
  const [streamId] = args;
  if (!streamId) throw new Error('Missing stream id.');
  if (!/^\d+$/.test(streamId)) {
    throw new Error(`Invalid stream id "${streamId}": expected a non-negative integer.`);
  }
  return streamId;
}
