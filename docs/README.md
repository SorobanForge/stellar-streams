# Stellar Streams Documentation Index

Welcome to the Stellar Streams protocol documentation. Use this index to navigate the technical guides, specifications, and migration instructions.

---

## Documentation Directory

| Document                                                       | Description                                                                                                                                                                        |
| :------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **[Migration Guide](migration.md)**                            | Step-by-step guide for migrating from `@stellar-starter-kit/*` to `@stellar-streams/*`, including an import mapping table, copy-pasteable codemods, and behaviour changes.         |
| **[Contract Reference](contracts.md)**                         | Comprehensive specification for all Soroban smart contracts (`stream`, `splits`, `escrow`), detailing functions, arguments, return types, numeric error codes, and event payloads. |
| **[Contract Versioning and Upgrades](contract-versioning.md)** | Interface version checks, SDK compatibility, deployment and state migration steps, and the current contracts' upgrade limitation.                                                  |
| **[Storage Rent and TTL](storage-ttl.md)**                     | Per-contract storage TTL settings, checking live-until ledgers, and the effects of an expired entry.                                                                               |
| **[Local Development Guide](development-guide.md)**            | Instructions for setting up local development with Docker, Stellar Quickstart, Soroban CLI, testing, and snapshot verification.                                                    |
| **[CI Checks Reference](ci-checks.md)**                        | Every workflow job that gates a pull request, what it runs, how to reproduce it locally, and the known false positives.                                                            |
| **[Wallet Adapters](wallet-adapters.md)**                      | Implementing `WalletAdapter` from scratch, registering a wallet, the rejection vs. cancellation error contract, and testing with the shared wallet mock.                           |
| **[Deployments](deployments.md)**                              | Testnet and Mainnet contract IDs, deployment ledger sequences, and explorer links.                                                                                                 |
| **[Good First Issues](good-first-issues.md)**                  | Curated roadmap of beginner and contributor tasks across contracts, SDK, and web dashboard.                                                                                        |
| **[CLI (`streams`)](cli.md)**                                  | Creating, inspecting, withdrawing, and cancelling streams from the terminal, including network selection and dry runs.                                                             |
| **[Contract Error Codes](error-codes.md)**                     | Every stream, splits and escrow error code with its number, SDK `code`, the calls that raise it and the cause, including the codes that are never returned.                        |

---

## Package References

- **SDK (`packages/sdk`)**: Typed client for simulation, wallet signing, and Soroban interaction ([SDK README](../packages/sdk/README.md)).
- **Types (`packages/types`)**: Core protocol interfaces and domain models.
- **Utils (`packages/utils`)**: Stroop/token formatting, BigInt math, and vesting curve chart generator (`vestingCurve`).
- **Contracts (`packages/contracts`)**: Pre-generated TypeScript contract client bindings for `stream`, `splits`, and `escrow`.
- **Wallets (`packages/wallets`)**: Multi-wallet connector integration supporting Freighter, Albedo, Rabet, and Hana.
- **Testing (`packages/testing`)**: In-memory Soroban RPC transport, failure injection hooks, fixtures, and test client harness ([Testing Harness API](testing-harness.md)).
- **Web App (`apps/web`)**: Next.js 15 dashboard for stream creation, management, and escrow operations.
