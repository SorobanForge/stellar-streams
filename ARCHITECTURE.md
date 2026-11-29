# Architecture

How the Stellar Streams protocol is put together.

---

## Overview

Stellar Streams is a pnpm + Turborepo monorepo containing Soroban smart contracts, a typed
TypeScript SDK, shared utilities, and a Next.js dashboard.

```mermaid
graph TD
    Web["apps/web — Next.js 15 dashboard"]
    SDK["packages/sdk — StreamsClient"]
    Hooks["packages/hooks — React hooks"]
    Types["packages/types — domain types"]
    Utils["packages/utils — vesting & stroop math"]
    Wallets["packages/wallets — multi-wallet provider"]
    RPC["Soroban RPC"]
    Stream["contracts/stream"]
    Splits["contracts/splits"]
    Escrow["contracts/escrow"]

    Web --> SDK
    Web --> Hooks
    Web --> Wallets
    Web --> Utils
    SDK --> Types
    SDK --> RPC
    Hooks --> SDK
    RPC --> Stream
    RPC --> Splits
    RPC --> Escrow
```

---

## On-chain layer (`contracts/`)

Rust workspaces built with [soroban-sdk](https://docs.rs/soroban-sdk) `27.x`.

| Crate    | Responsibility                                                                         |
| :------- | :------------------------------------------------------------------------------------- |
| `stream` | **Flagship.** Linear vesting streams with cliffs, cancellation, and TTL bump.          |
| `splits` | Reusable proportional payment splits with duplicate detection and handling.            |
| `escrow` | Arbiter-based escrow with deadline-driven refunds. [See lifecycle.](#escrow-lifecycle) |

The interfaces behind those crates — entry points with argument and return types, every error
variant with its numeric code, and every event topic with its payload shape — are written out in
[docs/contracts.md](docs/contracts.md). Rules 1, 4 and 5 below are the shape that document
describes in detail, so read the two together.

Design rules:

1. **Auth first.** Every state-changing entry point calls `require_auth()` on the actor.
2. **Validate before mutating.** Amounts, time ranges, and cliffs are checked first.
3. **Bump TTLs.** Persistent and instance entries are extended on every write.
4. **Emit events.** Each lifecycle transition publishes a topic-tagged event.
5. **No panics for user error.** Recoverable problems return `#[contracterror]`.
6. **Auth first.** Every state-changing entry point calls `require_auth()` on the actor it needs.
   A missing or wrong signature is a host-level `Context` error, not one of the contract's own
   codes — see the cross-contract notes in [docs/contracts.md](docs/contracts.md).
7. **Validate before mutating.** Amounts, time ranges, and cliffs are checked up front.
8. **Bump TTLs.** Persistent and instance entries are extended on every write so state never
   unexpectedly expires.
9. **Emit events.** Each lifecycle transition publishes a topic-tagged event for indexers: three
   topics of `(contract tag, action, id)` plus a payload of the remaining fields, declared with
   `#[contractevent]` so the payload is a named map rather than positional slots. The per-event
   shapes are in [docs/contracts.md](docs/contracts.md).
10. **No panics for user error.** Recoverable problems return a typed `#[contracterror]`, with
    numbers that are append-only because the generated TypeScript bindings embed them.

Vesting math is intentionally simple and integer-only. Formula in
`contracts/stream/src/lib.rs` is mirrored in TypeScript.

### Contract versioning

`stream`, `splits`, and `escrow` each expose `version() -> u32`, sourced from the
single `CONTRACT_VERSION` constant in
[`contracts/version/src/lib.rs`](./contracts/version/src/lib.rs). The value
identifies the interface generation, not the deployed WASM: a release that
changes an interface bumps that constant once and every contract reports the
new value. The generated TypeScript bindings expose the same view, and the
dashboard footer shows the version next to the network name.

---

## Client layer (`packages/`)

| Package     | Responsibility                                                                                                                  |
| :---------- | :------------------------------------------------------------------------------------------------------------------------------ |
| `sdk`       | `StreamsClient` — simulates reads and prepares/signs/submits/polls writes.                                                      |
| `types`     | `Stream`, `StreamConfig`, `CreateStreamParams`, status derivation.                                                              |
| `utils`     | BigInt stroop formatting/parsing, duration formatting, vesting math.                                                            |
| `hooks`     | [`useStream` + `useStellarNetworkStatus`](packages/hooks/README.md) — loads a stream + claimable balance with optional polling. |
| `wallets`   | Unified React context over Freighter, Albedo, Rabet, Hana, and Ledger.                                                          |
| `ui`        | Shared UI primitives and the Tailwind class helper.                                                                             |
| `contracts` | Generated Soroban TypeScript bindings plus network constants.                                                                   |
| `testing`   | Test-only in-memory RPC transport, protocol fixtures, client harness.                                                           |

The SDK never assumes a wallet is present: read methods need only `publicKey`, write methods
require injected `signTransaction`.

Every helper exported from `packages/utils` — with examples, truncation/rounding rules, and the
supported maximum amount — is documented in [packages/utils/README.md](packages/utils/README.md).

The `hooks` package wraps those calls for React: `useStream` retries a failed refresh with bounded
exponential backoff, keeps the last successful value on screen, and flags it through `isStale` so a
dashboard can show a "reconnecting" hint instead of blanking the view. Writes go through
`useCreateStream`, `useWithdrawStream`, `useCancelStream`, `usePauseStream`, `useResumeStream`,
and `useTopUpStream`, which each expose `{ mutate, status, error, hash, reset }`, allow one
transaction in flight at a time, and report the confirmed hash through an optional `onSuccess`
callback.

---

## Application layer (`apps/web`)

A Next.js 15 App Router application:

- `/` — product overview.
- `/streams` — create, inspect, withdraw from, and cancel streams.
- `/streams/my` — received-stream inbox for the connected wallet.
- `/activity` — Horizon-backed payment and contract-invocation history.
- `/escrow` — interact with the escrow primitive.
- `/docs` — setup and reference documentation.
- `/ui` — internal component gallery for design review (not linked in the header).

---

## Tooling

- **Turborepo** orchestrates build, lint, typecheck, test across workspace.
- **Changesets** manages versioning and changelogs.
- **Husky + commitlint + lint-staged** enforce Conventional Commits on commit.
- **GitHub Actions** runs JS lint/format, typecheck, tests, build, and contracts job.

---

## Transaction Signing and Submission Lifecycle

The journey from a user action in the dashboard (such as clicking Withdraw or Create Stream) to a confirmed transaction on Stellar passes through the UI layer, React hooks, SDK, wallet adapter, and Soroban RPC.

### Sequence Diagram

```mermaid
sequenceDiagram
    actor User
    participant UI as UI (apps/web)
    participant Hook as React Hook (packages/hooks)
    participant SDK as StreamsClient (packages/sdk)
    participant Wallet as Wallet Adapter (packages/wallets)
    participant Sponsor as Fee Sponsor (Optional)
    participant RPC as Soroban RPC

    User->>UI: Click action (e.g. Withdraw)
    UI->>Hook: trigger action(params)
    Hook->>SDK: execute write method

    Note over SDK,RPC: 1. Simulate Phase
    SDK->>RPC: simulateTransaction(builtTx)
    alt Simulation Failed
        RPC-->>SDK: Simulation failure (restore / footprint / contract error)
        SDK-->>Hook: throw StreamsError (SIMULATION_FAILED)
        Hook-->>UI: Surface simulation error banner
    else Simulation Succeeded
        RPC-->>SDK: Simulation result (auth, resource fees, footprint)
    end

    Note over SDK: 2. Prepare Phase
    SDK->>SDK: assembleTransaction(simulationResult)

    Note over SDK,Wallet: 3. Wallet Sign Phase
    SDK->>Wallet: signTransaction(envelopeXdr)
    alt User Rejection
        Wallet-->>SDK: throw WalletRejectedError (WALLET_REJECTED)
        SDK-->>Hook: propagate WalletRejectedError
        Hook-->>UI: Surface rejection warning / offer retry
    else User Cancel or Dismiss
        Wallet-->>SDK: throw WalletCancelledError (WALLET_CANCELLED)
        SDK-->>Hook: propagate WalletCancelledError
        Hook-->>UI: Dismiss prompt cleanly
    else Unsupported Operation or Device Error
        Wallet-->>SDK: throw NotSupportedError / LedgerConfigurationError
        SDK-->>Hook: propagate error
        Hook-->>UI: Surface hardware or wallet guidance
    else User Approves
        Wallet-->>SDK: Return signed envelope XDR
    end

    alt Fee-Bump Sponsorship Branch (Optional)
        Note over SDK,Sponsor: 4a. Fee-Bump Wrapping
        SDK->>SDK: buildFeeBumpTransaction(innerTx, sponsorAddress)
        SDK->>Sponsor: sponsorSigner(feeBumpEnvelopeXdr)
        alt Sponsor Signing Failed
            Sponsor-->>SDK: throw FeeBumpError
            SDK-->>Hook: abort transaction
            Hook-->>UI: Surface fee-bump sponsor failure
        else Sponsor Approves
            Sponsor-->>SDK: Return sponsored envelope XDR
        end
    end

    Note over SDK,RPC: 4. Submit Phase
    SDK->>RPC: sendTransaction(signedEnvelopeXdr)
    alt Submission Rejected
        RPC-->>SDK: status: ERROR / DUPLICATE / TRY_AGAIN_LATER
        SDK-->>Hook: throw StreamsError (SUBMISSION_FAILED)
        Hook-->>UI: Surface RPC submission error
    else Submission Accepted
        RPC-->>SDK: status: PENDING (txHash)
    end

    Note over SDK,RPC: 5. Poll Phase
    loop Poll until finality or timeout
        SDK->>RPC: getTransaction(txHash)
        alt Transaction Pending
            RPC-->>SDK: status: NOT_FOUND / PENDING
            Note over SDK: Wait exponential backoff interval
        else Transaction Succeeded
            RPC-->>SDK: status: SUCCESS (resultMetaXdr)
            SDK-->>Hook: Return confirmed transaction result
            Hook-->>UI: Update UI state and notify onSuccess
        else Transaction Failed on-chain
            RPC-->>SDK: status: FAILED (errorResultXdr)
            SDK-->>Hook: throw StreamsError (TRANSACTION_FAILED / contract error)
            Hook-->>UI: Surface contract revert error code
        else Polling Timeout
            SDK-->>Hook: throw TimeoutError (POLL_TIMEOUT)
            Hook-->>UI: Surface pending transaction tracker
        end
    end
```

### Lifecycle Phases and Error Handling

1. **Simulate:** `StreamsClient` invokes Soroban RPC's `simulateTransaction` to determine resource consumption, fees, and state footprints. Contract assertion failures or insufficient balances raise `StreamsError` with code `SIMULATION_FAILED`.
2. **Prepare:** The SDK populates resource limits and fees based on simulation output, producing a ready-to-sign transaction envelope.
3. **Wallet Sign:** The envelope is passed to `WalletAdapter.signTransaction`. If the user cancels or closes the prompt, `WalletCancelledError` is raised. If the user explicitly clicks reject, `WalletRejectedError` is raised. Unsupported methods or misconfigured hardware paths throw `NotSupportedError` or `LedgerConfigurationError`.
4. **Fee-Bump Sponsorship (Variant):** When a fee sponsor is configured, the signed inner transaction is wrapped inside a `FeeBumpTransaction` paid for by the sponsor. Failure during sponsor signing aborts before submission.
5. **Submit:** The envelope is submitted to Soroban RPC via `sendTransaction`. Invalid envelopes or duplicate sequence numbers raise `StreamsError` with code `SUBMISSION_FAILED`.
6. **Poll:** The SDK polls `getTransaction` until the transaction is included in a ledger or times out. Reverts on-chain return `StreamsError` with code `TRANSACTION_FAILED` and contract diagnostic details; timeouts raise `TimeoutError`.

---

## Escrow Lifecycle

The `escrow` contract implements a three-party agreement: **payer** (funds), **payee** (receives
if released), and **arbiter** (neutral mediator). State machine in
[`contracts/escrow/src/lib.rs`](./contracts/escrow/src/lib.rs).

### Sequence Diagram

```mermaid
sequenceDiagram
    actor Payer
    actor Payee
    actor Arbiter
    participant Escrow

    Payer->>Escrow: create_escrow(id, payer, payee, arbiter, token, amount, deadline)
    Note over Escrow: status = Created

    Payer->>Escrow: fund_escrow(id)
    Escrow->>Escrow: transfer amount to contract
    Note over Escrow: status = Funded

    alt Release Path
        alt Payer or Arbiter
            Payer->>Escrow: release_escrow(id, caller=Payer)
            Escrow->>Escrow: transfer amount to payee
            Note over Escrow: status = Released
        or
            Arbiter->>Escrow: release_escrow(id, caller=Arbiter)
            Escrow->>Escrow: transfer amount to payee
            Note over Escrow: status = Released
        end
    else Refund Path
        alt Payee or Arbiter
            Payee->>Escrow: refund_escrow(id, caller=Payee)
            Escrow->>Escrow: transfer amount to payer
            Note over Escrow: status = Refunded
        or
            Arbiter->>Escrow: refund_escrow(id, caller=Arbiter)
            Escrow->>Escrow: transfer amount to payer
            Note over Escrow: status = Refunded
        end
    else Cancel Path (Before Deadline)
        Payer->>Escrow: cancel_escrow(id, caller=Payer)
        Note over Escrow: Created → Cancelled (no transfer)
    else Cancel Path (After Deadline)
        Payer->>Escrow: cancel_escrow(id, caller=Payer)
        Escrow->>Escrow: transfer amount to payer
        Note over Escrow: Funded → Cancelled
    end
```

### State Transition Table

| From                                | To          | Authorized Caller(s) | Precondition       | Error Code           | Notes                                        |
| :---------------------------------- | :---------- | :------------------- | :----------------- | :------------------- | :------------------------------------------- |
| —                                   | `Created`   | Payer                | Amount > 0         | `InvalidAmount`      | Initial state after `create_escrow()`        |
| `Created`                           | `Funded`    | Payer                | Balance sufficient | —                    | Token transfer happens in this step          |
| `Created`                           | `Cancelled` | Payer                | Always             | —                    | Cancels unfunded agreement; no refund needed |
| `Funded`                            | `Released`  | Payer or Arbiter     | Any time           | —                    | Payee receives funds                         |
| `Funded`                            | `Refunded`  | Payee or Arbiter     | Any time           | —                    | Payer receives funds back                    |
| `Funded`                            | `Cancelled` | Payer                | Deadline passed    | `DeadlineNotReached` | Payer receives funds back after deadline     |
| `Released`, `Refunded`, `Cancelled` | —           | —                    | —                  | `AlreadyFinalized`   | Terminal states; no further transitions      |

### Error Codes

| Code | Error                    | Meaning                                                 |
| :--- | :----------------------- | :------------------------------------------------------ |
| 1    | `EscrowNotFound`         | Escrow ID does not exist                                |
| 2    | `EscrowAlreadyExists`    | Attempted to create an escrow with a duplicate ID       |
| 3    | `InvalidAmount`          | Amount ≤ 0                                              |
| 4    | `UnauthorizedOperation`  | Caller is not authorized for this transition            |
| 5    | `InvalidStateTransition` | Cannot transition from current state                    |
| 6    | `DeadlineNotReached`     | Attempted cancel before deadline (only in Funded state) |
| 7    | `DeadlineExpired`        | Reserved for future use                                 |
| 8    | `AlreadyFinalized`       | Escrow has reached a terminal state                     |

### Key Design Decisions

1. **Three-party model:** Arbiter mediates payer-payee disputes.
2. **Deadline gating:** Cancellation after funding only after deadline passes.
3. **No funds until funded:** `Created` state holds no tokens; cancelling is free.
4. **Terminal states:** No transitions from `Released`, `Refunded`, or `Cancelled`.
5. **Auth-first:** Every transition requires `require_auth()` on the caller.
