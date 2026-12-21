# Contract Versioning and Upgrades

This guide describes how to check that a deployed contract and the SDK agree,
and how to roll out a new contract interface. The current `stream`, `splits`,
and `escrow` contracts are **not upgradeable**: an uploaded WASM file cannot
replace the code at an existing contract address. A new contract deployment
gets a new address.

## Check the interface version

Each contract exposes a read-only `version()` function. All three currently
return the shared `CONTRACT_VERSION` from `contracts/version/src/lib.rs`.
`packages/sdk` separately publishes `SUPPORTED_CONTRACT_VERSION`, which must
match that shared value. `packages/contracts` also exports
`CONTRACT_VERSION` for consumers that use the generated bindings directly.

Before using a deployment, read its `version()` view and compare it with the
version expected by the SDK you ship. The SDK clients expose this view as
`getVersion()`; for example, `await streamClient.getVersion()` returns the
on-chain number. `describeVersionMismatch(onChainVersion)` returns `null` when
the values match, or a diagnostic string when they differ. Treat a mismatch as
a compatibility issue and check the deployed contract and SDK release before
sending writes: matching numbers are the project's declared interface
compatibility check, while mismatched numbers may indicate incompatible
arguments, results, or errors.

When changing a contract interface, update the shared Rust constant and the
SDK's `SUPPORTED_CONTRACT_VERSION` in the same release. Keep the
`packages/contracts` exported constant in sync as well. Do not bump the
version for a deployment that retains the same interface.

## Deploy a new version

1. Build and review the contract WASM and generated TypeScript bindings for
   the new interface. Publish an SDK release that supports the new version.
2. Deploy the new WASM as a **new contract instance** on the target network.
   Record the new contract IDs and deployment ledger in
   [`deployments.md`](deployments.md).
3. Initialize the new instance and configure its required administration,
   treasury, and other settings. Verify its `version()` view before directing
   clients to it.
4. Update the application or integration configuration to use the new
   contract IDs and compatible SDK. Keep the old IDs available while clients
   and users still rely on them.

Deployment creates code and storage; it does not copy state from the old
contract. Existing streams, splits, and escrows remain at their old addresses.
Plan any state migration explicitly: identify records that can still be read,
map them into the new contract's supported create operations, and arrange any
required user authorizations and token transfers. Verify balances and record
counts before switching traffic. The new contract cannot silently inherit
storage or outstanding token balances from the old instance.

## Operational checklist

- [ ] Confirm the old and new contract IDs and network.
- [ ] Confirm the new `version()` value matches the SDK's
      `SUPPORTED_CONTRACT_VERSION`.
- [ ] Initialize and verify new contract configuration.
- [ ] Decide how each still-active record and associated funds will be handled;
      test any explicit migration path before production use.
- [ ] Update client configuration and publish the compatible SDK.
- [ ] Monitor both deployments until old records are settled or otherwise
      handled, then document the retirement plan.

