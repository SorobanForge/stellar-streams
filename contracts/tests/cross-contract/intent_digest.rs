//! Cross-contract intent digest binding — integration tests.
//!
//! # Coverage
//! * **Positive** – happy-path bind → verify → consume round-trip on stream,
//!   escrow and splits contracts.
//! * **Negative / mismatch** – every individual field mismatch (caller, callee,
//!   operation, payload_hash, network_id) is rejected with the correct typed
//!   error; the intent is not consumed on failure.
//! * **Authorization** – binding requires the caller to authorize; an
//!   unauthorized bind is rejected.
//! * **Expiry / stale state** – expired intents are rejected; exact boundary
//!   (timestamp == expiry) is rejected; timestamp == expiry - 1 is accepted.
//! * **Replay prevention** – a second `consume_intent` on an already-consumed
//!   id fails with `IntentNotFound`.
//! * **Concurrency / double-bind** – binding the same id twice returns
//!   `IntentAlreadyExists`; consuming one bind does not affect an independent
//!   bind under a different id.
//! * **Invalid expiry** – expiry ≤ now and expiry > now + MAX_INTENT_WINDOW_SECS
//!   are both rejected.
//! * **Regression** – existing contract entry points are unaffected by the new
//!   error variants.
//!
//! # Synthetic fixtures
//! All addresses and byte arrays are generated inside the test harness; no
//! secrets, wallet material, proof data or production credentials are used.

#![cfg(test)]
#![allow(clippy::too_many_arguments)]

use escrow::{EscrowContract, EscrowContractClient, EscrowError};
use intent::{IntentDigest, IntentError, MAX_INTENT_WINDOW_SECS};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    Address, BytesN, Env, Symbol,
};
use splits::{SplitError, SplitsContract, SplitsContractClient};
use stream::{StreamContract, StreamContractClient, StreamError};

// ── Fixture helpers ───────────────────────────────────────────────────────────

/// A fixed 32-byte payload hash used as the canonical test payload commitment.
fn payload_hash(env: &Env) -> BytesN<32> {
    BytesN::from_array(env, &[0xAB_u8; 32])
}

/// A fixed 32-byte network id (SHA-256 of "Test SDF Network ; September 2015").
fn network_id(env: &Env) -> BytesN<32> {
    // Actual SHA-256 value for reproducibility; no secrets involved.
    BytesN::from_array(
        env,
        &[
            0xcf, 0x9b, 0x52, 0x85, 0xd9, 0x26, 0xc7, 0x9e, 0x97, 0xc5, 0x27, 0xd3, 0xf6, 0x5b,
            0x8e, 0x49, 0x05, 0xf1, 0x05, 0x1f, 0x81, 0x0c, 0x17, 0xbe, 0xf7, 0xc6, 0x17, 0x5e,
            0x2d, 0x49, 0xd2, 0x85,
        ],
    )
}

/// A different network id used to test cross-network rejection.
fn other_network_id(env: &Env) -> BytesN<32> {
    BytesN::from_array(env, &[0x01_u8; 32])
}

/// A different payload hash to test payload-mismatch rejection.
fn other_payload_hash(env: &Env) -> BytesN<32> {
    BytesN::from_array(env, &[0x99_u8; 32])
}

/// Register a stream contract, initialize it (zero fee, throwaway treasury).
fn register_stream(env: &Env) -> StreamContractClient<'_> {
    let client = StreamContractClient::new(env, &env.register(StreamContract, ()));
    let admin = Address::generate(env);
    let treasury = Address::generate(env);
    client.initialize(&admin, &treasury, &0).unwrap();
    client
}

fn register_escrow(env: &Env) -> EscrowContractClient<'_> {
    EscrowContractClient::new(env, &env.register(EscrowContract, ()))
}

fn register_splits(env: &Env) -> SplitsContractClient<'_> {
    SplitsContractClient::new(env, &env.register(SplitsContract, ()))
}

/// Advance the ledger clock by `secs` seconds.
fn advance(env: &Env, secs: u64) {
    let mut ledger = env.ledger().get();
    ledger.timestamp += secs;
    env.ledger().set(ledger);
}

// ── Helper: bind and immediately consume an intent, asserting round-trip ─────

fn bind_and_consume_stream(
    env: &Env,
    client: &StreamContractClient<'_>,
    id: u64,
    caller: &Address,
    expiry: u64,
) {
    let callee = client.address.clone();
    let op = Symbol::new(env, "withdraw");
    let ph = payload_hash(env);
    let nid = network_id(env);

    client
        .bind_intent(id, caller, &callee, &op, &ph, &nid, &expiry)
        .expect("bind should succeed");

    // verify (non-consuming) must pass
    client
        .verify_intent(id, caller, &callee, &op, &ph, &nid)
        .expect("verify should succeed");

    // consume
    let consumed = client
        .consume_intent(id, caller, &callee, &op, &ph, &nid)
        .expect("consume should succeed");

    assert_eq!(consumed.id, id);
    assert_eq!(consumed.caller, *caller);
    assert_eq!(consumed.callee, callee);
    assert_eq!(consumed.operation, op);
    assert_eq!(consumed.payload_hash, ph);
    assert_eq!(consumed.network_id, nid);
    assert_eq!(consumed.expiry, expiry);

    // After consume, intent must be gone
    assert!(client.get_intent(id).is_none(), "intent must be removed after consume");
}

// ═══════════════════════════════════════════════════════════════════════════════
// POSITIVE TESTS
// ═══════════════════════════════════════════════════════════════════════════════

/// Happy-path round-trip on the stream contract.
#[test]
fn test_stream_intent_happy_path() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_stream(&env);
    let caller = Address::generate(&env);
    let now = env.ledger().timestamp();
    let expiry = now + 3_600;

    bind_and_consume_stream(&env, &client, 1, &caller, expiry);
}

/// Happy-path round-trip on the escrow contract.
#[test]
fn test_escrow_intent_happy_path() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_escrow(&env);
    let caller = Address::generate(&env);
    let callee = client.address.clone();
    let op = Symbol::new(&env, "release_escrow");
    let ph = payload_hash(&env);
    let nid = network_id(&env);
    let expiry = env.ledger().timestamp() + 3_600;

    client.bind_intent(&1, &caller, &callee, &op, &ph, &nid, &expiry).unwrap();

    let consumed = client.consume_intent(&1, &caller, &callee, &op, &ph, &nid).unwrap();
    assert_eq!(consumed.id, 1);

    assert!(client.get_intent(&1).is_none());
}

/// Happy-path round-trip on the splits contract.
#[test]
fn test_splits_intent_happy_path() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_splits(&env);
    let caller = Address::generate(&env);
    let callee = client.address.clone();
    let op = Symbol::new(&env, "distribute");
    let ph = payload_hash(&env);
    let nid = network_id(&env);
    let expiry = env.ledger().timestamp() + 3_600;

    client.bind_intent(&1, &caller, &callee, &op, &ph, &nid, &expiry).unwrap();
    let consumed = client.consume_intent(&1, &caller, &callee, &op, &ph, &nid).unwrap();
    assert_eq!(consumed.id, 1);
}

/// Multiple independent intents can coexist and be consumed independently.
#[test]
fn test_multiple_independent_intents() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_stream(&env);
    let caller_a = Address::generate(&env);
    let caller_b = Address::generate(&env);
    let callee = client.address.clone();
    let op = Symbol::new(&env, "withdraw");
    let ph = payload_hash(&env);
    let nid = network_id(&env);
    let expiry = env.ledger().timestamp() + 3_600;

    client.bind_intent(&10, &caller_a, &callee, &op, &ph, &nid, &expiry).unwrap();
    client.bind_intent(&20, &caller_b, &callee, &op, &ph, &nid, &expiry).unwrap();

    // Consume id 10 — id 20 must still exist.
    client.consume_intent(&10, &caller_a, &callee, &op, &ph, &nid).unwrap();
    assert!(client.get_intent(&10).is_none());
    assert!(client.get_intent(&20).is_some());

    // Consume id 20 — both are now gone.
    client.consume_intent(&20, &caller_b, &callee, &op, &ph, &nid).unwrap();
    assert!(client.get_intent(&20).is_none());
}

// ═══════════════════════════════════════════════════════════════════════════════
// NEGATIVE / MISMATCH TESTS
// ═══════════════════════════════════════════════════════════════════════════════

/// Supplying a different caller is rejected with CallerMismatch.
#[test]
fn test_consume_caller_mismatch() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_stream(&env);
    let caller = Address::generate(&env);
    let wrong_caller = Address::generate(&env);
    let callee = client.address.clone();
    let op = Symbol::new(&env, "withdraw");
    let ph = payload_hash(&env);
    let nid = network_id(&env);
    let expiry = env.ledger().timestamp() + 3_600;

    client.bind_intent(&1, &caller, &callee, &op, &ph, &nid, &expiry).unwrap();

    let err = client.try_consume_intent(&1, &wrong_caller, &callee, &op, &ph, &nid).unwrap_err();
    assert_eq!(err, Ok(StreamError::IntentCallerMismatch));

    // Intent must still be in storage after a failed consume.
    assert!(client.get_intent(&1).is_some());
}

/// Supplying a different callee is rejected with CalleeMismatch.
#[test]
fn test_consume_callee_mismatch() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_stream(&env);
    let caller = Address::generate(&env);
    let callee = client.address.clone();
    let wrong_callee = Address::generate(&env);
    let op = Symbol::new(&env, "withdraw");
    let ph = payload_hash(&env);
    let nid = network_id(&env);
    let expiry = env.ledger().timestamp() + 3_600;

    client.bind_intent(&1, &caller, &callee, &op, &ph, &nid, &expiry).unwrap();

    let err = client.try_consume_intent(&1, &caller, &wrong_callee, &op, &ph, &nid).unwrap_err();
    assert_eq!(err, Ok(StreamError::IntentCalleeMismatch));

    assert!(client.get_intent(&1).is_some());
}

/// Supplying a different operation is rejected with OperationMismatch.
#[test]
fn test_consume_operation_mismatch() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_stream(&env);
    let caller = Address::generate(&env);
    let callee = client.address.clone();
    let op = Symbol::new(&env, "withdraw");
    let wrong_op = Symbol::new(&env, "cancel");
    let ph = payload_hash(&env);
    let nid = network_id(&env);
    let expiry = env.ledger().timestamp() + 3_600;

    client.bind_intent(&1, &caller, &callee, &op, &ph, &nid, &expiry).unwrap();

    let err =
        client.try_consume_intent(&1, &caller, &callee, &wrong_op, &ph, &nid).unwrap_err();
    assert_eq!(err, Ok(StreamError::IntentOperationMismatch));

    assert!(client.get_intent(&1).is_some());
}

/// Supplying a different payload hash is rejected with PayloadMismatch.
#[test]
fn test_consume_payload_mismatch() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_stream(&env);
    let caller = Address::generate(&env);
    let callee = client.address.clone();
    let op = Symbol::new(&env, "withdraw");
    let ph = payload_hash(&env);
    let wrong_ph = other_payload_hash(&env);
    let nid = network_id(&env);
    let expiry = env.ledger().timestamp() + 3_600;

    client.bind_intent(&1, &caller, &callee, &op, &ph, &nid, &expiry).unwrap();

    let err =
        client.try_consume_intent(&1, &caller, &callee, &op, &wrong_ph, &nid).unwrap_err();
    assert_eq!(err, Ok(StreamError::IntentPayloadMismatch));

    assert!(client.get_intent(&1).is_some());
}

/// Supplying a different network id is rejected with NetworkMismatch.
#[test]
fn test_consume_network_mismatch() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_stream(&env);
    let caller = Address::generate(&env);
    let callee = client.address.clone();
    let op = Symbol::new(&env, "withdraw");
    let ph = payload_hash(&env);
    let nid = network_id(&env);
    let wrong_nid = other_network_id(&env);
    let expiry = env.ledger().timestamp() + 3_600;

    client.bind_intent(&1, &caller, &callee, &op, &ph, &nid, &expiry).unwrap();

    let err =
        client.try_consume_intent(&1, &caller, &callee, &op, &ph, &wrong_nid).unwrap_err();
    assert_eq!(err, Ok(StreamError::IntentNetworkMismatch));

    assert!(client.get_intent(&1).is_some());
}

/// Consuming an id that was never registered returns IntentNotFound.
#[test]
fn test_consume_nonexistent_id() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_stream(&env);
    let caller = Address::generate(&env);
    let callee = client.address.clone();
    let op = Symbol::new(&env, "withdraw");
    let ph = payload_hash(&env);
    let nid = network_id(&env);

    let err =
        client.try_consume_intent(&999, &caller, &callee, &op, &ph, &nid).unwrap_err();
    assert_eq!(err, Ok(StreamError::IntentNotFound));
}

// ═══════════════════════════════════════════════════════════════════════════════
// AUTHORIZATION TESTS
// ═══════════════════════════════════════════════════════════════════════════════

/// bind_intent requires the caller to authorize. Without mock_all_auths the
/// SDK raises an auth trap; here we verify that an un-authed caller is
/// rejected at the host level using the escrow contract (which has no
/// initialize step and thus doesn't need auth just to register).
#[test]
fn test_bind_requires_auth() {
    let env = Env::default();
    // Do NOT call mock_all_auths — the bind should fail with an auth error.
    let client = register_escrow(&env);
    let caller = Address::generate(&env);
    let callee = client.address.clone();
    let op = Symbol::new(&env, "release_escrow");
    let ph = payload_hash(&env);
    let nid = network_id(&env);
    let expiry = env.ledger().timestamp() + 3_600;

    // Without mock_all_auths the host-level auth check fails; the SDK surfaces
    // this as an Err(Err(_)) (host/WASM error) rather than Ok(Err(typed)).
    let result = client.try_bind_intent(&1, &caller, &callee, &op, &ph, &nid, &expiry);
    assert!(result.is_err(), "bind without auth must fail");
}

// ═══════════════════════════════════════════════════════════════════════════════
// EXPIRY / STALE-STATE TESTS
// ═══════════════════════════════════════════════════════════════════════════════

/// An intent consumed after its expiry timestamp returns IntentExpired.
#[test]
fn test_consume_expired_intent() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_stream(&env);
    let caller = Address::generate(&env);
    let callee = client.address.clone();
    let op = Symbol::new(&env, "withdraw");
    let ph = payload_hash(&env);
    let nid = network_id(&env);
    let now = env.ledger().timestamp();
    let expiry = now + 1_000;

    client.bind_intent(&1, &caller, &callee, &op, &ph, &nid, &expiry).unwrap();

    // Jump past the expiry.
    advance(&env, 1_001);

    let err = client.try_consume_intent(&1, &caller, &callee, &op, &ph, &nid).unwrap_err();
    assert_eq!(err, Ok(StreamError::IntentExpired));
}

/// Exact boundary: timestamp == expiry is considered expired.
#[test]
fn test_consume_at_exact_expiry_boundary() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_stream(&env);
    let caller = Address::generate(&env);
    let callee = client.address.clone();
    let op = Symbol::new(&env, "withdraw");
    let ph = payload_hash(&env);
    let nid = network_id(&env);
    let now = env.ledger().timestamp();
    let expiry = now + 500;

    client.bind_intent(&1, &caller, &callee, &op, &ph, &nid, &expiry).unwrap();

    // Advance to exactly the expiry timestamp.
    advance(&env, 500);
    assert_eq!(env.ledger().timestamp(), expiry);

    let err = client.try_consume_intent(&1, &caller, &callee, &op, &ph, &nid).unwrap_err();
    assert_eq!(err, Ok(StreamError::IntentExpired));
}

/// One second before expiry is still valid.
#[test]
fn test_consume_one_second_before_expiry_succeeds() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_stream(&env);
    let caller = Address::generate(&env);
    let callee = client.address.clone();
    let op = Symbol::new(&env, "withdraw");
    let ph = payload_hash(&env);
    let nid = network_id(&env);
    let now = env.ledger().timestamp();
    let expiry = now + 500;

    client.bind_intent(&1, &caller, &callee, &op, &ph, &nid, &expiry).unwrap();

    // Advance to one second before expiry (timestamp < expiry).
    advance(&env, 499);
    assert_eq!(env.ledger().timestamp(), expiry - 1);

    client.consume_intent(&1, &caller, &callee, &op, &ph, &nid).unwrap();
}

/// Binding with expiry ≤ now fails with InvalidExpiry.
#[test]
fn test_bind_expiry_in_past_rejected() {
    let env = Env::default();
    env.mock_all_auths();
    // Advance ledger so "now" is non-zero.
    advance(&env, 10_000);
    let client = register_stream(&env);
    let caller = Address::generate(&env);
    let callee = client.address.clone();
    let op = Symbol::new(&env, "withdraw");
    let ph = payload_hash(&env);
    let nid = network_id(&env);

    // expiry == now
    let now = env.ledger().timestamp();
    let err =
        client.try_bind_intent(&1, &caller, &callee, &op, &ph, &nid, &now).unwrap_err();
    assert_eq!(err, Ok(StreamError::IntentInvalidExpiry));

    // expiry < now
    let err =
        client.try_bind_intent(&2, &caller, &callee, &op, &ph, &nid, &(now - 1)).unwrap_err();
    assert_eq!(err, Ok(StreamError::IntentInvalidExpiry));
}

/// Binding with expiry > now + MAX_INTENT_WINDOW_SECS fails with InvalidExpiry.
#[test]
fn test_bind_expiry_too_far_rejected() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_stream(&env);
    let caller = Address::generate(&env);
    let callee = client.address.clone();
    let op = Symbol::new(&env, "withdraw");
    let ph = payload_hash(&env);
    let nid = network_id(&env);
    let now = env.ledger().timestamp();

    // expiry = now + MAX_INTENT_WINDOW_SECS + 1
    let too_far = now + MAX_INTENT_WINDOW_SECS + 1;
    let err =
        client.try_bind_intent(&1, &caller, &callee, &op, &ph, &nid, &too_far).unwrap_err();
    assert_eq!(err, Ok(StreamError::IntentInvalidExpiry));
}

/// Exact boundary: expiry == now + MAX_INTENT_WINDOW_SECS is accepted.
#[test]
fn test_bind_expiry_at_max_window_boundary_accepted() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_stream(&env);
    let caller = Address::generate(&env);
    let callee = client.address.clone();
    let op = Symbol::new(&env, "withdraw");
    let ph = payload_hash(&env);
    let nid = network_id(&env);
    let now = env.ledger().timestamp();

    let max_expiry = now + MAX_INTENT_WINDOW_SECS;
    client.bind_intent(&1, &caller, &callee, &op, &ph, &nid, &max_expiry).unwrap();
}

// ═══════════════════════════════════════════════════════════════════════════════
// REPLAY PREVENTION TESTS
// ═══════════════════════════════════════════════════════════════════════════════

/// A consumed intent cannot be replayed: a second consume on the same id
/// returns IntentNotFound.
#[test]
fn test_replay_prevention_after_consume() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_stream(&env);
    let caller = Address::generate(&env);
    let callee = client.address.clone();
    let op = Symbol::new(&env, "withdraw");
    let ph = payload_hash(&env);
    let nid = network_id(&env);
    let expiry = env.ledger().timestamp() + 3_600;

    client.bind_intent(&1, &caller, &callee, &op, &ph, &nid, &expiry).unwrap();
    client.consume_intent(&1, &caller, &callee, &op, &ph, &nid).unwrap();

    // Second consume with identical parameters is rejected.
    let err = client.try_consume_intent(&1, &caller, &callee, &op, &ph, &nid).unwrap_err();
    assert_eq!(err, Ok(StreamError::IntentNotFound));
}

/// Rebinding the same id after consumption is allowed (the slot is free).
#[test]
fn test_rebind_after_consume_succeeds() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_stream(&env);
    let caller = Address::generate(&env);
    let callee = client.address.clone();
    let op = Symbol::new(&env, "withdraw");
    let ph = payload_hash(&env);
    let nid = network_id(&env);
    let expiry = env.ledger().timestamp() + 3_600;

    client.bind_intent(&42, &caller, &callee, &op, &ph, &nid, &expiry).unwrap();
    client.consume_intent(&42, &caller, &callee, &op, &ph, &nid).unwrap();

    // Re-bind the same id with a fresh expiry — slot is free so this succeeds.
    client.bind_intent(&42, &caller, &callee, &op, &ph, &nid, &expiry).unwrap();
    client.consume_intent(&42, &caller, &callee, &op, &ph, &nid).unwrap();
}

// ═══════════════════════════════════════════════════════════════════════════════
// CONCURRENCY / DOUBLE-BIND TESTS
// ═══════════════════════════════════════════════════════════════════════════════

/// Binding the same id twice while the first is still pending returns
/// IntentAlreadyExists. The original intent is left intact.
#[test]
fn test_double_bind_same_id_rejected() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_stream(&env);
    let caller = Address::generate(&env);
    let callee = client.address.clone();
    let op = Symbol::new(&env, "withdraw");
    let ph = payload_hash(&env);
    let nid = network_id(&env);
    let expiry = env.ledger().timestamp() + 3_600;

    client.bind_intent(&5, &caller, &callee, &op, &ph, &nid, &expiry).unwrap();

    let err =
        client.try_bind_intent(&5, &caller, &callee, &op, &ph, &nid, &expiry).unwrap_err();
    assert_eq!(err, Ok(StreamError::IntentAlreadyExists));

    // Original intent is still there.
    let stored = client.get_intent(&5).expect("intent must still be in storage");
    assert_eq!(stored.id, 5);
}

/// Consuming intent A does not destroy intent B registered under a different id.
#[test]
fn test_independent_intent_isolation() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_escrow(&env);
    let caller_a = Address::generate(&env);
    let caller_b = Address::generate(&env);
    let callee = client.address.clone();
    let op = Symbol::new(&env, "release_escrow");
    let ph = payload_hash(&env);
    let nid = network_id(&env);
    let expiry = env.ledger().timestamp() + 3_600;

    client.bind_intent(&100, &caller_a, &callee, &op, &ph, &nid, &expiry).unwrap();
    client.bind_intent(&200, &caller_b, &callee, &op, &ph, &nid, &expiry).unwrap();

    // Consume id 100; id 200 must be untouched.
    client.consume_intent(&100, &caller_a, &callee, &op, &ph, &nid).unwrap();
    assert!(client.get_intent(&100).is_none());
    let intent_200 = client.get_intent(&200).expect("intent 200 must still be pending");
    assert_eq!(intent_200.caller, caller_b);
}

// ═══════════════════════════════════════════════════════════════════════════════
// VERIFY (NON-CONSUMING) TESTS
// ═══════════════════════════════════════════════════════════════════════════════

/// verify_intent is non-destructive: calling it multiple times succeeds and
/// leaves the intent in storage.
#[test]
fn test_verify_is_non_destructive() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_splits(&env);
    let caller = Address::generate(&env);
    let callee = client.address.clone();
    let op = Symbol::new(&env, "distribute");
    let ph = payload_hash(&env);
    let nid = network_id(&env);
    let expiry = env.ledger().timestamp() + 3_600;

    client.bind_intent(&7, &caller, &callee, &op, &ph, &nid, &expiry).unwrap();

    for _ in 0..3 {
        client.verify_intent(&7, &caller, &callee, &op, &ph, &nid).unwrap();
    }

    assert!(client.get_intent(&7).is_some(), "intent must survive multiple verifies");
}

/// verify_intent with a wrong operation returns OperationMismatch.
#[test]
fn test_verify_mismatch_errors_match_consume() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_escrow(&env);
    let caller = Address::generate(&env);
    let callee = client.address.clone();
    let op = Symbol::new(&env, "release_escrow");
    let wrong_op = Symbol::new(&env, "refund_escrow");
    let ph = payload_hash(&env);
    let nid = network_id(&env);
    let expiry = env.ledger().timestamp() + 3_600;

    client.bind_intent(&3, &caller, &callee, &op, &ph, &nid, &expiry).unwrap();

    let verify_err =
        client.try_verify_intent(&3, &caller, &callee, &wrong_op, &ph, &nid).unwrap_err();
    let consume_err =
        client.try_consume_intent(&3, &caller, &callee, &wrong_op, &ph, &nid).unwrap_err();

    assert_eq!(verify_err, Ok(EscrowError::IntentOperationMismatch));
    assert_eq!(consume_err, Ok(EscrowError::IntentOperationMismatch));
}

// ═══════════════════════════════════════════════════════════════════════════════
// REGRESSION TESTS
// ═══════════════════════════════════════════════════════════════════════════════

/// Existing stream entry points continue to work correctly after the intent
/// error variants were added. This guards against accidental numbering collisions
/// that would cause the wrong error to surface.
#[test]
fn test_stream_existing_errors_unaffected() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_stream(&env);

    // StreamNotFound (4) — a non-existent stream should still produce this.
    let err = client.try_claimable(&9999).unwrap_err();
    assert_eq!(err, Ok(StreamError::StreamNotFound));
}

/// Existing escrow entry points are unaffected: creating an escrow with an
/// invalid amount still returns InvalidAmount (3).
#[test]
fn test_escrow_existing_errors_unaffected() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_escrow(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let arbiter = Address::generate(&env);
    let token = Address::generate(&env);

    let err =
        client.try_create_escrow(&payer, &payee, &arbiter, &token, &0, &9999).unwrap_err();
    assert_eq!(err, Ok(EscrowError::InvalidAmount));
}

/// Existing splits entry points are unaffected: creating a split with
/// mismatched lengths still returns LengthMismatch (2).
#[test]
fn test_splits_existing_errors_unaffected() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_splits(&env);
    let creator = Address::generate(&env);
    let recipients = soroban_sdk::vec![&env, Address::generate(&env)];
    // Two shares for one recipient — mismatch.
    let shares = soroban_sdk::vec![&env, 1_u32, 2_u32];

    let err = client.try_create_split(&creator, &recipients, &shares).unwrap_err();
    assert_eq!(err, Ok(SplitError::LengthMismatch));
}

/// CONTRACT_VERSION has been bumped to 2 on all three contracts.
#[test]
fn test_contract_version_is_2() {
    let env = Env::default();
    env.mock_all_auths();

    let stream_client = register_stream(&env);
    let escrow_client = register_escrow(&env);
    let splits_client = register_splits(&env);

    assert_eq!(stream_client.version(), 2);
    assert_eq!(escrow_client.version(), 2);
    assert_eq!(splits_client.version(), 2);
}

/// A one-time-use intent returned by IntentDigest::consume exactly matches what
/// was registered. This pins the struct layout as a regression guard.
#[test]
fn test_consumed_digest_fields_match_registered() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register_escrow(&env);

    let caller = Address::generate(&env);
    let callee = client.address.clone();
    let op = Symbol::new(&env, "release_escrow");
    let ph = payload_hash(&env);
    let nid = network_id(&env);
    let expiry = env.ledger().timestamp() + 7_200;
    let id = 777_u64;

    client.bind_intent(&id, &caller, &callee, &op, &ph, &nid, &expiry).unwrap();
    let consumed = client.consume_intent(&id, &caller, &callee, &op, &ph, &nid).unwrap();

    assert_eq!(
        consumed,
        IntentDigest { id, caller, callee, operation: op, payload_hash: ph, network_id: nid, expiry }
    );
}
