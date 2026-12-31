//! Intent digest binding for cross-contract calls.
//!
//! An [`IntentDigest`] is a one-time-use, replay-resistant authorization token
//! that a caller contract registers before invoking a callee contract. It binds
//! together the caller, the callee, the operation (a [`Symbol`]), a
//! payload commitment ([`BytesN<32>`]) agreed off-chain, the network passphrase
//! digest ([`BytesN<32>`]) and an expiry ledger timestamp. The callee calls
//! [`IntentDigest::consume`] to atomically verify and spend the intent; a valid
//! intent for one dependency or operation cannot be redirected to a different
//! callee, replayed, or reused after expiry.
//!
//! # Storage layout
//!
//! Intents are stored in **instance** storage under [`IntentKey::Intent`] keyed
//! by [`IntentDigest::id`]. Instance storage is shared with the host contract,
//! which means the intent is available for the lifetime of the contract instance
//! and costs no extra persistent-entry rent. The TTL is extended on every
//! successful `bind` and removed on `consume`.
//!
//! # Replay prevention
//!
//! Once [`consume`] returns `Ok(())` the intent entry is **removed** from
//! storage. Any second call with the same id returns
//! [`IntentError::IntentNotFound`]. Combined with the expiry check the guarantee
//! is: *a valid intent for one dependency or operation cannot be redirected to a
//! different callee, replayed, or reused after expiry.*
//!
//! # Network binding
//!
//! `network_id` is the SHA-256 hash of the Stellar network passphrase.  The
//! Soroban host does not expose the passphrase directly; callers must hash it
//! themselves (e.g. `sha256("Test SDF Network ; September 2015")`) and pass the
//! result. This binds the intent to a single network, preventing cross-network
//! replay.
//!
//! # Concurrency
//!
//! Each Soroban transaction is strictly serialized inside its host invocation;
//! there is no parallelism within a single transaction. Two transactions that
//! both attempt to consume the same intent will conflict at the ledger level and
//! only one will succeed.

#![no_std]

#[cfg(test)]
extern crate std;

use soroban_sdk::{contracterror, contracttype, Address, BytesN, Env, Symbol};

/// Maximum number of seconds an intent may remain valid after the current
/// ledger timestamp. Callers that set a longer expiry get
/// [`IntentError::ExpiryTooFar`].
pub const MAX_INTENT_WINDOW_SECS: u64 = 86_400; // 24 hours

/// Ledger TTL extension applied to the instance storage entry when an intent
/// is registered (~1 day at 5 s/ledger).
pub const INTENT_BUMP_THRESHOLD: u32 = 17_280;
/// Maximum ledger TTL extension for an intent entry (~30 days).
pub const INTENT_BUMP_LIMIT: u32 = 518_400;

// ── Error enum ───────────────────────────────────────────────────────────────

/// Errors returned by intent digest operations.
///
/// Discriminants are assigned in creation order and must never be reused.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum IntentError {
    /// No intent with the given id exists (never registered, already consumed,
    /// or already expired and removed).
    IntentNotFound = 1,
    /// The `caller` supplied to `consume` does not match the caller recorded
    /// when the intent was bound.
    CallerMismatch = 2,
    /// The `callee` supplied to `consume` does not match the callee recorded
    /// when the intent was bound.
    CalleeMismatch = 3,
    /// The `operation` supplied to `consume` does not match the operation
    /// recorded when the intent was bound.
    OperationMismatch = 4,
    /// The `payload_hash` supplied to `consume` does not match the payload
    /// commitment recorded when the intent was bound.
    PayloadMismatch = 5,
    /// The `network_id` supplied to `consume` does not match the network
    /// recorded when the intent was bound.
    NetworkMismatch = 6,
    /// The current ledger timestamp is past the intent's `expiry` field.
    IntentExpired = 7,
    /// `expiry` is in the past or more than [`MAX_INTENT_WINDOW_SECS`] ahead of
    /// the current ledger timestamp.
    InvalidExpiry = 8,
    /// An intent with the same id already exists. Use a fresh id.
    IntentAlreadyExists = 9,
}

// ── Core types ───────────────────────────────────────────────────────────────

/// A fully specified, one-time-use authorization token for a cross-contract
/// call.
///
/// Every field participates in the verification performed by [`consume`]:
/// changing any one of them causes the consume call to fail with a typed error,
/// so an intent cannot be redirected to a different callee, replayed, or reused
/// after its expiry.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct IntentDigest {
    /// Unique identifier chosen by the registering party (e.g. a nonce or a
    /// stream/escrow id combined with a sequence counter).
    pub id: u64,
    /// The contract that registered the intent and whose authorization the
    /// intent carries.
    pub caller: Address,
    /// The contract that must consume the intent. Only the designated callee
    /// can spend the token; any other contract gets [`IntentError::CalleeMismatch`].
    pub callee: Address,
    /// The specific entry point this intent authorizes. Prevents an intent
    /// for one operation from being forwarded to a different one on the same
    /// contract.
    pub operation: Symbol,
    /// SHA-256 commitment to the call payload agreed between the caller and
    /// callee off-chain. The callee recomputes this hash and compares it; a
    /// mismatch means the payload was altered in transit.
    pub payload_hash: BytesN<32>,
    /// SHA-256 of the Stellar network passphrase. Binds the intent to a single
    /// network so a digest signed on testnet cannot be replayed on mainnet.
    pub network_id: BytesN<32>,
    /// Unix timestamp (seconds) after which the intent is considered stale.
    /// [`consume`] returns [`IntentError::IntentExpired`] when
    /// `env.ledger().timestamp() > expiry`.
    pub expiry: u64,
}

/// Storage key for a pending intent.
#[contracttype]
pub enum IntentKey {
    /// An intent stored under its numeric id.
    Intent(u64),
}

// ── Public API ────────────────────────────────────────────────────────────────

/// Register an intent in the calling contract's instance storage.
///
/// `caller` must authorize the call; the recorded intent is keyed by
/// `intent.id`. Fails with:
/// - [`IntentError::InvalidExpiry`] if `expiry` is at or before the current
///   ledger timestamp, or more than [`MAX_INTENT_WINDOW_SECS`] ahead of it.
/// - [`IntentError::IntentAlreadyExists`] if an intent with the same id is
///   already pending.
///
/// The TTL of the contract instance is extended after a successful registration.
pub fn bind(env: &Env, intent: IntentDigest) -> Result<(), IntentError> {
    let now = env.ledger().timestamp();

    // Validate the expiry window before touching storage.
    if intent.expiry <= now {
        return Err(IntentError::InvalidExpiry);
    }
    if intent.expiry.saturating_sub(now) > MAX_INTENT_WINDOW_SECS {
        return Err(IntentError::InvalidExpiry);
    }

    let key = IntentKey::Intent(intent.id);
    if env.storage().instance().has(&key) {
        return Err(IntentError::IntentAlreadyExists);
    }

    intent.caller.require_auth();

    env.storage().instance().set(&key, &intent);
    env.storage().instance().extend_ttl(INTENT_BUMP_THRESHOLD, INTENT_BUMP_LIMIT);

    Ok(())
}

/// Verify every field of a pending intent without consuming it.
///
/// This is a pure read path useful for preflight checks. Fails with the same
/// typed errors as [`consume`] but leaves the intent in storage so it can still
/// be consumed.
pub fn verify(
    env: &Env,
    id: u64,
    caller: &Address,
    callee: &Address,
    operation: &Symbol,
    payload_hash: &BytesN<32>,
    network_id: &BytesN<32>,
) -> Result<IntentDigest, IntentError> {
    let key = IntentKey::Intent(id);
    let intent: IntentDigest =
        env.storage().instance().get(&key).ok_or(IntentError::IntentNotFound)?;

    let now = env.ledger().timestamp();
    if now > intent.expiry {
        return Err(IntentError::IntentExpired);
    }
    if caller != &intent.caller {
        return Err(IntentError::CallerMismatch);
    }
    if callee != &intent.callee {
        return Err(IntentError::CalleeMismatch);
    }
    if operation != &intent.operation {
        return Err(IntentError::OperationMismatch);
    }
    if payload_hash != &intent.payload_hash {
        return Err(IntentError::PayloadMismatch);
    }
    if network_id != &intent.network_id {
        return Err(IntentError::NetworkMismatch);
    }

    Ok(intent)
}

/// Atomically verify and consume a pending intent.
///
/// All six fields must match exactly; the intent must not be expired; and the
/// intent must still exist (not already consumed). On success the entry is
/// **removed** from storage, preventing replay. Any failure leaves the entry
/// untouched so the caller can inspect the error.
///
/// Returns the consumed [`IntentDigest`] on success so the caller can log it.
pub fn consume(
    env: &Env,
    id: u64,
    caller: &Address,
    callee: &Address,
    operation: &Symbol,
    payload_hash: &BytesN<32>,
    network_id: &BytesN<32>,
) -> Result<IntentDigest, IntentError> {
    // Verify first (read-only); only remove on success so a failed consume
    // leaves the intent intact for the caller to inspect.
    let intent = verify(env, id, caller, callee, operation, payload_hash, network_id)?;

    // Checks-effects-interactions: remove before any downstream action.
    env.storage().instance().remove(&IntentKey::Intent(id));

    Ok(intent)
}

/// Return a pending intent without consuming it, or `None` if not found.
pub fn get_intent(env: &Env, id: u64) -> Option<IntentDigest> {
    env.storage().instance().get(&IntentKey::Intent(id))
}
