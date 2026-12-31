# `streams` CLI Command Reference

`packages/cli` ships the `streams` executable for scripting the `stream` and
`escrow` contracts without the dashboard. It is a plain Node 22+ program: argument
parsing uses `node:util`'s `parseArgs` in strict mode, and all chain access goes
through `@stellar-starter-kit/sdk`, so the CLI adds no framework dependency of
its own.

## Build and run

```bash
pnpm install
pnpm --filter @stellar-starter-kit/cli build

# Run the built bin, or link it globally
node packages/cli/dist/bin.js --help
pnpm --filter @stellar-starter-kit/cli link --global
streams --help
```

During development, `pnpm --filter @stellar-starter-kit/cli dev -- --help` runs
the TypeScript entry point with `tsx` (build `@stellar-starter-kit/sdk` first if
its `dist/` is stale).

## Synopsis

```bash
streams <command> [arguments] [options]
```

Supported commands:

- `config` — print the resolved network and contract settings
- `create` — lock tokens in a new payment stream
- `escrow create` — create a new escrow agreement
- `show <stream-id>` — fetch and print a stream record
- `withdraw <stream-id>` — withdraw all currently claimable tokens
- `cancel <stream-id>` — cancel a stream and return its unvested balance

Running `streams` with no command or with `-h` / `--help` prints usage and exits
with code `0`.

## Configuration and global options

Every command shares the following options. CLI flags take precedence over
environment variables.

| Flag            | Short | Value                     | Default / Environment variable               | Description                                                    |
| :-------------- | :---- | :------------------------ | :------------------------------------------- | :------------------------------------------------------------- |
| `--network`     | —     | `local\|testnet\|mainnet` | `testnet`                                    | Target Stellar network (RPC URL and passphrase from config).   |
| `--contract-id` | —     | `C...`                    | `$STREAMS_CONTRACT_ID`                       | Deployed stream or escrow contract StrKey ID.                  |
| `--secret-key`  | —     | `S...`                    | `$STREAMS_SECRET_KEY`, `$STELLAR_SECRET_KEY` | Ed25519 secret seed used to derive the sender and sign writes. |
| `--dry-run`     | —     | boolean                   | `false`                                      | Simulate write commands and print the assembled XDR as JSON.   |
| `--help`        | `-h`  | boolean                   | `false`                                      | Print command usage and exit `0`.                              |

The network name must be one of `local`, `testnet`, or `mainnet`, and its RPC
URL and passphrase come from `KNOWN_NETWORKS` in `@stellar-starter-kit/config`
— the same registry the SDK and dashboard use. Prefer environment variables for
`--secret-key` so the signing seed does not land in shell history.

The signer is a Stellar secret seed (`S...`). The CLI derives the public account
address from it and signs locally; it never prints the secret key.

### Global option examples

```bash
# Show help
streams --help
streams -h

# Select a network explicitly
streams show 12 --network mainnet

# Pass contract ID and signing key as flags (prefer env vars in interactive shells)
streams show 12 \
  --network testnet \
  --contract-id CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4 \
  --secret-key S...

# Inspect resolved public settings without loading a signing key
streams config
streams config --json

# Simulate a write without signing or submitting
streams withdraw 12 --dry-run
```

### `streams config`

Prints the network, network passphrase, RPC URL, stream contract ID, and token
contract ID that the CLI resolves from its options and environment. `--network`
overrides `STREAMS_NETWORK`, and `--contract-id` overrides
`STREAMS_CONTRACT_ID`. The token ID comes from `--token` when supplied, or from
the network's native XLM SAC default. An unset stream contract ID is shown as
`(not configured)` in human-readable output and `null` in JSON; this command
still succeeds so it can help diagnose incomplete setup.

Use `--json` for a single JSON object on stdout. The command is read-only and
does not require or print a signing key. RPC URL user information, sensitive
query parameters, and URL fragments are redacted if present.

```bash
streams config
streams config --network local --json
streams config --token C...
```

## Commands

### `streams create`

Creates a new payment stream funded by the signing account.

```bash
streams create --recipient <G...> --amount <base units> --end <time> [options]
```

#### Options

| Flag          | Required | Value               | Default                  | Description                                                                   |
| :------------ | :------- | :------------------ | :----------------------- | :---------------------------------------------------------------------------- |
| `--recipient` | Yes      | `G...`              | —                        | Valid Ed25519 public key of the stream recipient.                             |
| `--amount`    | Yes      | positive integer    | —                        | Total stream amount in the token's smallest unit (underscores allowed).       |
| `--end`       | Yes      | unix seconds or ISO | —                        | Stream end time; must be strictly later than `--start`.                       |
| `--start`     | No       | unix seconds or ISO | current unix time (now)  | Stream start time.                                                            |
| `--cliff`     | No       | unix seconds or ISO | `--start`                | Cliff time; must satisfy `start <= cliff <= end`.                             |
| `--token`     | No       | `C...`              | network's native XLM SAC | Token contract ID to stream.                                                  |
| `--label`     | No       | string              | omitted                  | Optional human-readable stream label (up to 64 bytes on-chain).               |
| `--reference` | No       | string              | omitted                  | Optional external reference such as an invoice or grant ID (up to 128 bytes). |

#### Validation rules

- `--amount` must be a positive whole number of base units (decimals such as
  `1.5` and `0` are rejected; underscores such as `10_000_000` are stripped).
- `--start`, `--end`, and `--cliff` accept integer unix seconds or any ISO 8601
  timestamp accepted by `Date.parse` (floored to whole seconds).
- `--end` must be strictly greater than `--start`, and `--cliff` must fall
  between `--start` and `--end` inclusive.
- `--recipient` must pass `StrKey.isValidEd25519PublicKey`.

#### Examples

```bash
export STREAMS_CONTRACT_ID=C...
export STREAMS_SECRET_KEY=S...

# Minimal create (starts now, no cliff, native XLM SAC)
streams create \
  --recipient G... \
  --amount 10_000_000 \
  --end 2026-12-31T00:00:00Z

# Full create with custom token, schedule, label, and reference
streams create \
  --network testnet \
  --recipient G... \
  --token CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC \
  --amount 10000000 \
  --start 1767225600 \
  --cliff 1775001600 \
  --end 1798761600 \
  --label "Payroll Q1" \
  --reference "INV-2026-07"

# Dry-run create to inspect the assembled transaction XDR and resource estimates
streams create \
  --recipient G... \
  --amount 10000000 \
  --end 2026-12-31T00:00:00Z \
  --dry-run
```

### `streams escrow create`

Creates an unfunded escrow agreement with the signing account as payer. Set
`STREAMS_CONTRACT_ID` (or pass `--contract-id`) to the escrow contract ID.

```bash
streams escrow create --payee <G...> --arbiter <G...> --token <C...> \
  --amount <base units> --deadline <time> [options]
```

#### Options

| Flag         | Required | Value               | Default | Description                                                       |
| :----------- | :------- | :------------------ | :------ | :---------------------------------------------------------------- |
| `--payee`    | Yes      | `G...`              | —       | Valid Ed25519 public key of the payee.                            |
| `--arbiter`  | Yes      | `G...`              | —       | Valid Ed25519 public key of the arbiter.                          |
| `--token`    | Yes      | `C...`              | —       | Token contract ID the escrow will hold.                           |
| `--amount`   | Yes      | positive integer    | —       | Escrow amount in the token's smallest unit (underscores allowed). |
| `--deadline` | Yes      | unix seconds or ISO | —       | Deadline; must be strictly in the future.                         |

#### Validation rules

- All five required options are validated before the CLI resolves the network
  or signing key, so invalid input makes no RPC call and opens no wallet prompt.
- `--payee` and `--arbiter` must pass `StrKey.isValidEd25519PublicKey`.
- `--token` must pass `StrKey.isValidContract`.
- `--amount` follows the same positive whole-number rule as `streams create`.
- `--deadline` accepts unix seconds or ISO 8601 and must be strictly later than
  the current time. The contract applies the same rule against the ledger
  timestamp and returns `INVALID_DEADLINE` otherwise.

#### Output

On success the command prints the escrow ID assigned by the contract, followed
by the transaction hash:

```text
escrow id: 7
create_escrow submitted: c0ffee...
```

With `--dry-run` it prints the simulation JSON instead, with
`"method": "create_escrow"`.

#### Examples

```bash
export STREAMS_CONTRACT_ID=C... # escrow contract id
export STREAMS_SECRET_KEY=S...

streams escrow create \
  --payee G... \
  --arbiter G... \
  --token CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC \
  --amount 10_000_000 \
  --deadline 2026-12-31T00:00:00Z
```

### `streams show <stream-id>`

Reads a stream by its non-negative integer ID and prints the normalized stream
record as pretty-printed JSON.

```bash
streams show <stream-id> [options]
```

#### Arguments

| Argument      | Required | Value                | Description                              |
| :------------ | :------- | :------------------- | :--------------------------------------- |
| `<stream-id>` | Yes      | non-negative integer | Numeric stream ID (e.g. `0`, `1`, `12`). |

#### Example

```bash
streams show 12 --network testnet
```

If the stream does not exist on the active RPC endpoint, the CLI prints an error
to `stderr` and exits with code `1`.

### `streams withdraw <stream-id>`

Withdraws everything currently claimable from the given stream. Only the stream
recipient's signing key can authorize the withdrawal.

```bash
streams withdraw <stream-id> [options]
```

#### Arguments

### Cancel

```bash
streams cancel 12
```

Cancels the stream and prints the transaction hash. The unvested balance goes back to the sender,
and the recipient can still withdraw what had vested. Only the sender can authorize it, and
cancelling a stream that is already cancelled fails with `ALREADY_CANCELLED` rather than doing
nothing.

## Dry run

Add `--dry-run` to `create`, `escrow create`, `withdraw` or `cancel` to simulate against the selected
network without signing or submitting. The CLI prints the assembled transaction
XDR plus the minimum resource fee and simulated CPU/memory cost, which is
exactly what the SDK returns from `simulateOnly`.

```bash
# Submit a live withdrawal
streams withdraw 12

# Simulate a withdrawal against a local Quickstart node
streams withdraw 12 --network local --dry-run
```

## `--dry-run` and JSON output (`--json`)

### `--dry-run`

Passing `--dry-run` to a write command (`create`, `escrow create` or `withdraw`) invokes the SDK
with `{ simulateOnly: true }`:

1. The CLI builds and simulates the transaction against the selected network's
   Soroban RPC endpoint.
2. It does **not** sign or submit the transaction.
3. It prints a formatted JSON object to `stdout` containing the simulation
   details:

```json
{
  "method": "withdraw",
  "transactionXdr": "AAAAAgAAA...",
  "minResourceFee": "104200",
  "cpuInsns": "1824500",
  "memBytes": "65536",
  "authEntries": 1
}
```

To verify a dry run against a local node, start one with `pnpm node:local` and
pass `--network local`; the RPC URL resolves to
`http://localhost:8000/soroban/rpc`.

`--dry-run` has no effect on `show`, which is already read-only.

### JSON output

`--json` is supported by `streams config`. Other command output is determined by
the command and `--dry-run`:

- **`show`** always writes pretty-printed JSON to `stdout`.
- **`config --json`** writes the resolved configuration object to `stdout`.
- **`create --dry-run`**, **`escrow create --dry-run`** and **`withdraw --dry-run`**
  always write pretty-printed JSON to `stdout`.
- **`create`** and **`withdraw`** (without `--dry-run`) write a single
  human-readable line to `stdout`: `<method> submitted: <tx-hash>`.
- **`escrow create`** (without `--dry-run`) writes two lines to `stdout`:
  `escrow id: <id>` and `create_escrow submitted: <tx-hash>`.
- Whenever the CLI serializes JSON, all `bigint` fields are encoded as base-10
  strings (via `jsonReplacer`) so output is always valid JSON and safe to pipe
  into `jq`.

```bash
# Pipe `show`, `config --json` or `--dry-run` directly into jq
streams show 12 --network testnet | jq '{id, totalAmount, withdrawn, cancelled}'
streams config --json | jq '.rpcUrl'
streams withdraw 12 --dry-run | jq -r '.minResourceFee'
```

## Exit codes

| Code | Meaning                                                                                          |
| :--- | :----------------------------------------------------------------------------------------------- |
| `0`  | Command succeeded (or `--help` / no arguments was passed).                                       |
| `1`  | Runtime, validation, configuration, or RPC/contract error (details printed to `stderr`).         |
| `2`  | Unknown CLI flag or invalid option syntax reported by `parseArgs` (details printed to `stderr`). |
