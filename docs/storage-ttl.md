# Storage Rent and TTL

Soroban storage entries have a time-to-live (TTL) measured in ledgers. The
contracts extend active entries when they are accessed or updated. TTL settings
are in ledger counts, not seconds; the time estimates below assume roughly
five seconds per ledger and are approximate.

## Contract settings

| Contract |               Threshold |            Extension limit | Storage entries extended                                                                                                 |
| :------- | ----------------------: | -------------------------: | :----------------------------------------------------------------------------------------------------------------------- |
| `stream` | 17,280 ledgers (~1 day) | 518,400 ledgers (~30 days) | Stream records in persistent storage; contract instance on calls that maintain instance state.                           |
| `splits` | 17,280 ledgers (~1 day) | 518,400 ledgers (~30 days) | Split records in persistent storage; contract instance on create and distribution operations.                            |
| `escrow` | 17,280 ledgers (~1 day) | 518,400 ledgers (~30 days) | Escrow, milestone, and released-milestone records in persistent storage; contract instance on state-changing operations. |

The threshold is the remaining TTL below which `extend_ttl` renews an entry.
The limit is the target maximum remaining TTL after that extension; it does not
mean every call adds 518,400 ledgers. For example, a persistent record with
fewer than 17,280 ledgers remaining is extended to the 518,400-ledger limit
when the contract's code calls `extend_ttl` for that key. An untouched entry
can still expire if it is not accessed or renewed before its TTL reaches zero.

`stream` and `splits` define the constants as `LEDGER_BUMP_THRESHOLD` and
`LEDGER_BUMP_LIMIT`. `escrow` uses `BUMP_THRESHOLD` and `BUMP_LIMIT` with the
same values. Contract instance storage, including configuration and ID
counters, has a separate TTL from each persistent record. Check the specific
entry you care about; seeing a live instance does not prove that a particular
stream, split, or escrow record is still live.

## Read an entry's live-until ledger

Use a Soroban RPC `getLedgerEntries` request for the contract's ledger key.
The response includes the ledger entry and its `liveUntilLedgerSeq`, the
sequence number through which it is live. The ledger key must be constructed
with the contract ID and the correct storage key (for example, the `Stream`
key plus its stream ID); persistent records and the contract instance use
different keys. Consult the Soroban RPC and SDK documentation for the
key-encoding API used by your client.

With the Stellar CLI, inspect contract data using the `contract read` command
for the target network and contract ID. That is useful for checking whether a
key currently resolves, but a successful value read alone should not be
treated as the numeric live-until ledger. To obtain that sequence, inspect the
underlying RPC ledger-entry response (or use an SDK method that exposes
`liveUntilLedgerSeq`).

For a local contract test, Soroban's test environment exposes remaining TTL
directly. For example, inside the contract context,
`env.storage().persistent().get_ttl(&DataKey::Stream(id))` returns the
remaining ledgers for that key; add it to the current ledger sequence to get
the corresponding live-until sequence. The production RPC response already
reports `liveUntilLedgerSeq` directly.

## What happens when an entry expires

When a persistent entry's TTL expires, Soroban removes the expired ledger
entry. A contract read for that key then behaves as though the record is
missing; it does not automatically recreate the old value. For these
contracts, a lookup may therefore report that the stream, split, or escrow
does not exist, and associated milestones or other per-record data may no
longer be available either. Extending the contract instance does not revive an
expired persistent record.

The contract's instance storage has its own TTL. If it expires, instance data
such as configuration and ID counters is unavailable too. Do not rely on an
expired entry being recoverable. In particular, TTL expiry is not a settlement,
refund, or migration operation; token balances held in token contracts are
separate ledger entries and expiry does not automatically transfer them to a
new contract. Monitor live-until ledgers and renew records through the
contract's supported operations before expiry.
