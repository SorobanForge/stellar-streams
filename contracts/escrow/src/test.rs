#![cfg(test)]
#![allow(elided_lifetimes_in_paths, mismatched_lifetime_syntaxes)]
use super::*;
use soroban_sdk::{
    testutils::{
        storage::{Instance as _, Persistent as _},
        Events as _, Ledger, MockAuth, MockAuthInvoke,
    },
    vec, Env, Event, IntoVal, TryIntoVal, Val,
};

#[path = "../../test-support/test_support.rs"]
mod support;
use support::{
    account, advance_time, events_with_topics, reentry_rejected, HostileToken, TestToken,
};

fn register(env: &Env) -> EscrowContractClient<'_> {
    EscrowContractClient::new(env, &env.register(EscrowContract, ()))
}

fn escrow_ttl(env: &Env, client: &EscrowContractClient, id: u64) -> u32 {
    env.as_contract(&client.address, || env.storage().persistent().get_ttl(&DataKey::Escrow(id)))
}

#[test]
fn test_get_escrows_preserves_order_handles_missing_and_empty_ids_and_bumps_found_ttls() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &100, &1000);
    client.create_escrow(&payer, &payee, &arbiter, &token.id, &200, &1000);

    let sequence = env.ledger().sequence();
    env.ledger().set_sequence_number(sequence + BUMP_LIMIT - BUMP_THRESHOLD + 1);
    let first_ttl_before = escrow_ttl(&env, &client, 1);
    let second_ttl_before = escrow_ttl(&env, &client, 2);
    assert!(first_ttl_before <= BUMP_THRESHOLD);
    assert!(second_ttl_before <= BUMP_THRESHOLD);

    let results = client.get_escrows(&Vec::from_array(&env, [2, 999, 1]));
    assert_eq!(results.len(), 3);
    assert_eq!(results.get(0).unwrap().unwrap().id, 2);
    assert!(results.get(1).unwrap().is_none());
    assert_eq!(results.get(2).unwrap().unwrap().id, 1);
    assert!(escrow_ttl(&env, &client, 1) > first_ttl_before);
    assert!(escrow_ttl(&env, &client, 2) > second_ttl_before);

    assert!(client.get_escrows(&Vec::new(&env)).is_empty());
}

#[test]
fn test_escrow_lifecycle_release_by_payer() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    // Create
    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    let escrow = client.get_escrow(&1).unwrap();
    assert_eq!(escrow.status, EscrowStatus::Created);

    // Fund
    client.fund_escrow(&1);
    let escrow = client.get_escrow(&1).unwrap();
    assert_eq!(escrow.status, EscrowStatus::Funded);
    assert_eq!(token.balance(&payer), 500);
    assert_eq!(token.balance(&client.address), 500);

    // Release by payer
    client.release_escrow(&1, &payer);
    let escrow = client.get_escrow(&1).unwrap();
    assert_eq!(escrow.status, EscrowStatus::Released);
    assert_eq!(token.balance(&payee), 500);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
fn test_escrow_lifecycle_release_by_arbiter() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    client.fund_escrow(&1);

    // Release by arbiter
    client.release_escrow(&1, &arbiter);
    let escrow = client.get_escrow(&1).unwrap();
    assert_eq!(escrow.status, EscrowStatus::Released);
    assert_eq!(token.balance(&payee), 500);
}

#[test]
fn test_escrow_lifecycle_refund_by_payee() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    client.fund_escrow(&1);

    // Refund by payee
    client.refund_escrow(&1, &payee);
    let escrow = client.get_escrow(&1).unwrap();
    assert_eq!(escrow.status, EscrowStatus::Refunded);
    assert_eq!(token.balance(&payer), 1000);
}

#[test]
fn test_escrow_lifecycle_refund_by_arbiter() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    client.fund_escrow(&1);

    // Refund by arbiter
    client.refund_escrow(&1, &arbiter);
    let escrow = client.get_escrow(&1).unwrap();
    assert_eq!(escrow.status, EscrowStatus::Refunded);
    assert_eq!(token.balance(&payer), 1000);
}

#[test]
fn test_escrow_cancel_before_funding() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);

    // Cancel by payer when Created (unfunded)
    client.cancel_escrow(&1, &payer);
    let escrow = client.get_escrow(&1).unwrap();
    assert_eq!(escrow.status, EscrowStatus::Cancelled);
}

#[test]
fn test_escrow_cancel_after_deadline() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    client.fund_escrow(&1);

    // Move the ledger past the deadline
    advance_time(&env, 1001);

    // Cancel by payer should work now
    client.cancel_escrow(&1, &payer);
    let escrow = client.get_escrow(&1).unwrap();
    assert_eq!(escrow.status, EscrowStatus::Cancelled);
    assert_eq!(token.balance(&payer), 1000);
}

#[test]
fn test_escrow_cancel_at_exactly_deadline_succeeds() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    client.fund_escrow(&1);

    advance_time(&env, 1000);

    client.cancel_escrow(&1, &payer);
    let escrow = client.get_escrow(&1).unwrap();
    assert_eq!(escrow.status, EscrowStatus::Cancelled);
    assert_eq!(token.balance(&payer), 1000);
}

#[test]
fn test_escrow_cancel_before_deadline_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    client.fund_escrow(&1);

    // Still before the deadline
    advance_time(&env, 500);

    // Cancel by payer should fail
    let result = client.try_cancel_escrow(&1, &payer);
    assert_eq!(result, Err(Ok(EscrowError::DeadlineNotReached)));
}

#[test]
fn test_escrow_cancel_one_second_before_deadline_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    client.fund_escrow(&1);

    advance_time(&env, 999);

    let result = client.try_cancel_escrow(&1, &payer);
    assert_eq!(result, Err(Ok(EscrowError::DeadlineNotReached)));
    assert_eq!(client.get_escrow(&1).unwrap().status, EscrowStatus::Funded);
    assert_eq!(token.balance(&payer), 500);
}

#[test]
fn test_escrow_refund_after_deadline_then_finalization_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    client.fund_escrow(&1);

    advance_time(&env, 1001);

    client.refund_escrow(&1, &payee);
    let escrow = client.get_escrow(&1).unwrap();
    assert_eq!(escrow.status, EscrowStatus::Refunded);
    assert_eq!(token.balance(&payer), 1000);

    let result = client.try_refund_escrow(&1, &payee);
    assert_eq!(result, Err(Ok(EscrowError::AlreadyFinalized)));
    let result = client.try_cancel_escrow(&1, &payer);
    assert_eq!(result, Err(Ok(EscrowError::AlreadyFinalized)));
}

#[test]
fn test_escrow_create_with_past_deadline_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    let client = register(&env);

    // Move the ledger past the deadline offered below.
    advance_time(&env, 1000);

    let res = client.try_create_escrow(&payer, &payee, &arbiter, &token.id, &500, &500);
    assert_eq!(res, Err(Ok(EscrowError::InvalidDeadline)));
    assert!(client.get_escrow(&1).is_none());
}

#[test]
fn test_escrow_create_with_deadline_equal_to_now_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    let client = register(&env);

    // The fresh Env starts with a ledger timestamp of 0; a deadline of 0 is
    // equal to the current ledger time and must be rejected.
    let res = client.try_create_escrow(&payer, &payee, &arbiter, &token.id, &500, &0);
    assert_eq!(res, Err(Ok(EscrowError::InvalidDeadline)));

    // Same rule holds at any non-zero timestamp.
    advance_time(&env, 1000);
    let res2 = client.try_create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    assert_eq!(res2, Err(Ok(EscrowError::InvalidDeadline)));

    // One second later the same deadline is in the past, also rejected...
    advance_time(&env, 1);
    let res3 = client.try_create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    assert_eq!(res3, Err(Ok(EscrowError::InvalidDeadline)));

    // ...and a strictly future deadline is accepted.
    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1002);
    assert_eq!(client.get_escrow(&1).unwrap().deadline, 1002);
}

#[test]
fn test_escrow_invalid_state_transitions() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);

    // Try to release unfunded escrow -> should fail
    let res = client.try_release_escrow(&1, &payer);
    assert_eq!(res, Err(Ok(EscrowError::InvalidStateTransition)));

    // Fund it
    client.fund_escrow(&1);

    // Try to fund again -> should fail
    let res2 = client.try_fund_escrow(&1);
    assert_eq!(res2, Err(Ok(EscrowError::InvalidStateTransition)));

    // Release it
    client.release_escrow(&1, &payer);

    // Try to refund already released escrow -> should fail
    let res3 = client.try_refund_escrow(&1, &arbiter);
    assert_eq!(res3, Err(Ok(EscrowError::AlreadyFinalized)));
    assert_eq!(token.balance(&payer), 500);
    assert_eq!(token.balance(&payee), 500);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
fn test_release_after_refund_is_rejected_without_moving_tokens() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    client.fund_escrow(&1);
    client.refund_escrow(&1, &payee);

    assert_eq!(client.get_escrow(&1).unwrap().status, EscrowStatus::Refunded);
    assert_eq!(token.balance(&payer), 1000);
    assert_eq!(token.balance(&payee), 0);
    assert_eq!(token.balance(&client.address), 0);

    assert_eq!(client.try_release_escrow(&1, &payer), Err(Ok(EscrowError::AlreadyFinalized)),);
    assert_eq!(token.balance(&payer), 1000);
    assert_eq!(token.balance(&payee), 0);
    assert_eq!(token.balance(&client.address), 0);
    assert_eq!(client.get_escrow(&1).unwrap().status, EscrowStatus::Refunded);
}

#[test]
fn test_escrow_unauthorized_operations() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    client.fund_escrow(&1);

    // Unauthorized release (payee calls it) -> should fail
    let res = client.try_release_escrow(&1, &payee);
    assert_eq!(res, Err(Ok(EscrowError::UnauthorizedOperation)));

    // Unauthorized refund (payer calls it) -> should fail
    let res2 = client.try_refund_escrow(&1, &payer);
    assert_eq!(res2, Err(Ok(EscrowError::UnauthorizedOperation)));

    // Unauthorized cancel (arbiter calls it) -> should fail
    let res3 = client.try_cancel_escrow(&1, &arbiter);
    assert_eq!(res3, Err(Ok(EscrowError::UnauthorizedOperation)));
}

#[test]
fn test_escrow_validation_failures() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    let client = register(&env);

    // Invalid amount
    let res = client.try_create_escrow(&payer, &payee, &arbiter, &token.id, &0, &1000);
    assert_eq!(res, Err(Ok(EscrowError::InvalidAmount)));

    // Negative amount
    let res = client.try_create_escrow(&payer, &payee, &arbiter, &token.id, &-1, &1000);
    assert_eq!(res, Err(Ok(EscrowError::InvalidAmount)));

    // A valid amount succeeds and receives the first contract-assigned id.
    assert_eq!(client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000), 1);
}

#[test]
fn test_escrow_events() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    // In v27 `env.events().all()` holds only the most recent invocation's
    // events, so each emission is asserted right after the call that produced
    // it. Filtering by the escrow contract drops the token contract's own
    // transfer events.

    // Create
    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    assert_eq!(
        env.events().all().filter_by_contract(&client.address),
        [EscrowCreated { id: 1, payer: payer.clone(), amount: 500 }.to_xdr(&env, &client.address)],
    );

    // Fund
    client.fund_escrow(&1);
    assert_eq!(
        env.events().all().filter_by_contract(&client.address),
        [EscrowFunded { id: 1, amount: 500 }.to_xdr(&env, &client.address)],
    );

    // Release
    client.release_escrow(&1, &payer);
    assert_eq!(
        env.events().all().filter_by_contract(&client.address),
        [EscrowReleased { id: 1, caller: payer.clone(), payee: payee.clone(), amount: 500 }
            .to_xdr(&env, &client.address)],
    );

    // Refund
    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    client.fund_escrow(&2);
    client.refund_escrow(&2, &payee);
    assert_eq!(
        env.events().all().filter_by_contract(&client.address),
        [EscrowRefunded { id: 2, caller: payee.clone(), payer: payer.clone(), amount: 500 }
            .to_xdr(&env, &client.address)],
    );

    // Cancel (unfunded)
    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    client.cancel_escrow(&3, &payer);
    assert_eq!(
        env.events().all().filter_by_contract(&client.address),
        [EscrowCancelled { id: 3, payer: payer.clone() }.to_xdr(&env, &client.address)],
    );
}

/// Escrow #1 for 500 [`HostileToken`]s with a deadline of 1000, created but
/// not yet funded. The payer holds 1000.
///
/// Non-root auth is allowed so a reentrant call would clear `require_auth`:
/// the host's reentry check is the only thing left standing in its way.
fn hostile_escrow(
    env: &Env,
) -> (HostileToken<'_>, Address, Address, Address, EscrowContractClient<'_>) {
    env.mock_all_auths_allowing_non_root_auth();
    let token = HostileToken::deploy(env);
    let payer = account(env);
    let payee = account(env);
    let arbiter = account(env);
    token.mint(&payer, 1000);
    let client = register(env);
    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    (token, payer, payee, arbiter, client)
}

#[test]
fn test_fund_rejects_reentrant_fund() {
    let env = Env::default();
    let (token, payer, _, _, client) = hostile_escrow(&env);

    token.arm(&client.address, "fund_escrow", vec![&env, 1u64.into_val(&env)], true);
    client.fund_escrow(&1);

    // The payer is charged once, not twice.
    assert_eq!(token.last_reentry(), Some(reentry_rejected()));
    assert_eq!(token.balance(&payer), 500);
    assert_eq!(token.balance(&client.address), 500);
    assert_eq!(client.get_escrow(&1).unwrap().status, EscrowStatus::Funded);
}

#[test]
fn test_release_rejects_reentrant_refund() {
    let env = Env::default();
    let (token, payer, payee, arbiter, client) = hostile_escrow(&env);
    client.fund_escrow(&1);

    // Paying the payee and refunding the payer from the same 500 would be the
    // double spend.
    let args = vec![&env, 1u64.into_val(&env), arbiter.into_val(&env)];
    token.arm(&client.address, "refund_escrow", args, true);
    client.release_escrow(&1, &payer);

    assert_eq!(token.last_reentry(), Some(reentry_rejected()));
    assert_eq!(token.balance(&payee), 500);
    assert_eq!(token.balance(&payer), 500);
    assert_eq!(token.balance(&client.address), 0);
    assert_eq!(client.get_escrow(&1).unwrap().status, EscrowStatus::Released);
}

#[test]
fn test_release_rejects_reentrant_release() {
    let env = Env::default();
    let (token, payer, payee, arbiter, client) = hostile_escrow(&env);
    client.fund_escrow(&1);

    let args = vec![&env, 1u64.into_val(&env), arbiter.into_val(&env)];
    token.arm(&client.address, "release_escrow", args, true);
    client.release_escrow(&1, &payer);

    assert_eq!(token.last_reentry(), Some(reentry_rejected()));
    assert_eq!(token.balance(&payee), 500);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
fn test_refund_rejects_reentrant_release() {
    let env = Env::default();
    let (token, payer, payee, _, client) = hostile_escrow(&env);
    client.fund_escrow(&1);

    let args = vec![&env, 1u64.into_val(&env), payer.into_val(&env)];
    token.arm(&client.address, "release_escrow", args, true);
    client.refund_escrow(&1, &payee);

    assert_eq!(token.last_reentry(), Some(reentry_rejected()));
    assert_eq!(token.balance(&payer), 1000);
    assert_eq!(token.balance(&payee), 0);
    assert_eq!(client.get_escrow(&1).unwrap().status, EscrowStatus::Refunded);
}

#[test]
fn test_cancel_rejects_reentrant_release() {
    let env = Env::default();
    let (token, payer, payee, arbiter, client) = hostile_escrow(&env);
    client.fund_escrow(&1);
    advance_time(&env, 1000);

    let args = vec![&env, 1u64.into_val(&env), arbiter.into_val(&env)];
    token.arm(&client.address, "release_escrow", args, true);
    client.cancel_escrow(&1, &payer);

    assert_eq!(token.last_reentry(), Some(reentry_rejected()));
    assert_eq!(token.balance(&payer), 1000);
    assert_eq!(token.balance(&payee), 0);
    assert_eq!(client.get_escrow(&1).unwrap().status, EscrowStatus::Cancelled);
}

#[test]
fn test_propagated_reentry_rolls_back_the_whole_release() {
    let env = Env::default();
    let (token, payer, payee, arbiter, client) = hostile_escrow(&env);
    client.fund_escrow(&1);

    let args = vec![&env, 1u64.into_val(&env), arbiter.into_val(&env)];
    token.arm(&client.address, "refund_escrow", args, false);
    assert!(client.try_release_escrow(&1, &payer).is_err());

    // The early `Released` write was rolled back along with the transfer.
    assert_eq!(client.get_escrow(&1).unwrap().status, EscrowStatus::Funded);
    assert_eq!(token.balance(&payer), 500);
    assert_eq!(token.balance(&payee), 0);
    assert_eq!(token.balance(&client.address), 500);
    assert_eq!(token.last_reentry(), None);
}

#[test]
fn test_create_escrow_assigns_consecutive_ids() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    let client = register(&env);

    // A fresh contract hands out id 1.
    assert_eq!(client.next_escrow_id(), 1);

    assert_eq!(client.create_escrow(&payer, &payee, &arbiter, &token.id, &100, &1000), 1);
    assert_eq!(client.next_escrow_id(), 2);
    assert_eq!(client.get_escrow(&1).unwrap().amount, 100);

    assert_eq!(client.create_escrow(&payer, &payee, &arbiter, &token.id, &200, &1000), 2);
    assert_eq!(client.next_escrow_id(), 3);
    assert_eq!(client.get_escrow(&2).unwrap().amount, 200);

    assert_eq!(client.create_escrow(&payer, &payee, &arbiter, &token.id, &300, &1000), 3);
    assert_eq!(client.next_escrow_id(), 4);
    assert_eq!(client.get_escrow(&3).unwrap().amount, 300);

    // The returned id is the key the escrow is stored under.
    for id in 1..=3u64 {
        assert_eq!(client.get_escrow(&id).unwrap().id, id);
    }

    // The `created` event carries the id the contract assigned.
    assert_eq!(client.create_escrow(&payer, &payee, &arbiter, &token.id, &400, &1000), 4);
    assert_eq!(
        env.events().all().filter_by_contract(&client.address),
        [EscrowCreated { id: 4, payer: payer.clone(), amount: 400 }.to_xdr(&env, &client.address)],
    );
}

#[test]
fn test_create_escrow_identical_arguments_get_distinct_ids() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    let client = register(&env);

    // With caller-supplied ids the second of these returned code 2
    // (`EscrowAlreadyExists`). Creation can no longer collide, so both calls
    // succeed and only the id differs.
    let first_id = client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    let second_id = client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);

    assert_eq!(first_id, 1);
    assert_eq!(second_id, 2);
    assert_ne!(first_id, second_id);

    let first = client.get_escrow(&first_id).unwrap();
    let second = client.get_escrow(&second_id).unwrap();
    assert_eq!(first.payer, second.payer);
    assert_eq!(first.payee, second.payee);
    assert_eq!(first.amount, second.amount);
    assert_eq!(second.status, EscrowStatus::Created);
}

#[test]
fn test_next_escrow_id_is_a_pure_view() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    let client = register(&env);

    // Repeated reads return the same value and consume nothing.
    assert_eq!(client.next_escrow_id(), 1);
    assert_eq!(client.next_escrow_id(), 1);
    assert_eq!(client.next_escrow_id(), 1);
    assert_eq!(client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000), 1);

    // Reading after a creation reports the stored counter and does not move it.
    assert_eq!(client.next_escrow_id(), 2);
    assert_eq!(client.next_escrow_id(), 2);
    let stored: u64 = env
        .as_contract(&client.address, || env.storage().instance().get(&DataKey::NextId).unwrap());
    assert_eq!(stored, 2);

    assert_eq!(client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000), 2);
}

#[test]
fn test_failed_create_escrow_does_not_consume_id() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    let client = register(&env);

    // A rejected creation leaves both the counter and storage untouched.
    let res = client.try_create_escrow(&payer, &payee, &arbiter, &token.id, &0, &1000);
    assert_eq!(res, Err(Ok(EscrowError::InvalidAmount)));
    assert_eq!(client.next_escrow_id(), 1);
    assert!(client.get_escrow(&1).is_none());

    // The next successful creation receives the id the failed one would have.
    assert_eq!(client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000), 1);
    assert_eq!(client.next_escrow_id(), 2);
}

#[test]
fn test_create_escrow_bumps_next_id_ttl() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    let client = register(&env);

    assert_eq!(client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000), 1);

    // Creation extends the instance entry that holds `DataKey::NextId` to
    // `BUMP_LIMIT` ledgers.
    let ttl_after_create = env.as_contract(&client.address, || env.storage().instance().get_ttl());
    assert_eq!(ttl_after_create, BUMP_LIMIT);

    // Leave almost the whole window behind: the entry drops below
    // `BUMP_THRESHOLD`, so the next creation has to bump it, but it is still
    // live and the counter still readable.
    env.ledger().set_sequence_number(env.ledger().sequence() + BUMP_LIMIT - BUMP_THRESHOLD + 1);
    let ttl_after_advance = env.as_contract(&client.address, || env.storage().instance().get_ttl());
    assert!(ttl_after_advance < BUMP_THRESHOLD);
    assert!(ttl_after_advance > 0);
    assert_eq!(client.next_escrow_id(), 2);

    // The next creation re-extends the same entry.
    assert_eq!(client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000), 2);
    let ttl_after_second_create =
        env.as_contract(&client.address, || env.storage().instance().get_ttl());
    assert_eq!(ttl_after_second_create, BUMP_LIMIT);
    assert_eq!(client.next_escrow_id(), 3);
}

#[test]
fn test_version_matches_shared_constant() {
    let env = Env::default();
    let client = register(&env);
    assert_eq!(client.version(), CONTRACT_VERSION);
}

#[test]
fn test_milestones_release_each_once_in_order() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &1000, &1000);
    client.set_milestones(&1, &payer, &vec![&env, 400, 600]);
    client.fund_escrow(&1);

    client.release_milestone(&1, &0, &arbiter);
    assert_eq!(token.balance(&payee), 400);
    assert_eq!(token.balance(&client.address), 600);
    assert_eq!(client.get_escrow(&1).unwrap().status, EscrowStatus::Funded);
    assert!(client.is_milestone_released(&1, &0));
    assert!(!client.is_milestone_released(&1, &1));

    assert_eq!(
        client.try_release_milestone(&1, &0, &arbiter),
        Err(Ok(EscrowError::MilestoneAlreadyReleased))
    );
    assert_eq!(token.balance(&payee), 400);
    assert_eq!(token.balance(&client.address), 600);
    assert_eq!(
        client.try_release_milestone(&1, &2, &arbiter),
        Err(Ok(EscrowError::MilestoneIndexOutOfRange))
    );
    assert_eq!(token.balance(&payee), 400);
    assert_eq!(token.balance(&client.address), 600);
    assert_eq!(
        client.try_release_escrow(&1, &arbiter),
        Err(Ok(EscrowError::InvalidStateTransition))
    );

    client.release_milestone(&1, &1, &arbiter);
    assert_eq!(token.balance(&payee), 1000);
    assert_eq!(client.get_escrow(&1).unwrap().status, EscrowStatus::Released);
    assert_eq!(client.get_milestones(&1).unwrap(), vec![&env, 400, 600]);
}

#[test]
fn test_milestone_refund_returns_only_unreleased_amount() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &1000, &1000);
    client.set_milestones(&1, &payer, &vec![&env, 400, 600]);
    client.fund_escrow(&1);
    client.release_milestone(&1, &0, &payer);
    assert_eq!(token.balance(&payee), 400);

    advance_time(&env, 1000);
    client.refund_escrow(&1, &arbiter);
    assert_eq!(token.balance(&payer), 600);
    assert_eq!(token.balance(&client.address), 0);
    assert_eq!(client.get_escrow(&1).unwrap().status, EscrowStatus::Refunded);
}

#[test]
fn test_milestone_release_after_deadline_rejected() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &1000, &1000);
    client.set_milestones(&1, &payer, &vec![&env, 400, 600]);
    client.fund_escrow(&1);
    advance_time(&env, 1001);

    assert_eq!(
        client.try_release_milestone(&1, &0, &arbiter),
        Err(Ok(EscrowError::DeadlineExpired))
    );
    assert_eq!(token.balance(&payee), 0);
}

#[test]
fn test_milestone_release_at_exactly_deadline_succeeds() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &1000, &1000);
    client.set_milestones(&1, &payer, &vec![&env, 400, 600]);
    client.fund_escrow(&1);

    // The release window is inclusive of the deadline itself.
    advance_time(&env, 1000);
    client.release_milestone(&1, &0, &arbiter);

    assert_eq!(token.balance(&payee), 400);
    assert!(client.is_milestone_released(&1, &0));
    assert_eq!(client.get_escrow(&1).unwrap().status, EscrowStatus::Funded);

    // ...and the boundary is the same for the final milestone, which then
    // finalizes the escrow.
    client.release_milestone(&1, &1, &payer);
    assert_eq!(token.balance(&payee), 1000);
    assert_eq!(client.get_escrow(&1).unwrap().status, EscrowStatus::Released);
}

#[test]
fn test_milestone_release_one_second_after_deadline_rejected() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &1000, &1000);
    client.set_milestones(&1, &payer, &vec![&env, 400, 600]);
    client.fund_escrow(&1);

    // One second past the deadline the remaining balance belongs to the refund
    // path, so no milestone may still be released.
    advance_time(&env, 1001);
    assert_eq!(
        client.try_release_milestone(&1, &0, &arbiter),
        Err(Ok(EscrowError::DeadlineExpired))
    );

    assert_eq!(token.balance(&payee), 0);
    assert!(!client.is_milestone_released(&1, &0));
    assert!(client.get_milestones(&1).is_some());
    assert_eq!(client.get_escrow(&1).unwrap().status, EscrowStatus::Funded);
}

#[test]
fn test_refund_after_deadline_pays_only_unreleased_milestones() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &1000, &1000);
    client.set_milestones(&1, &payer, &vec![&env, 400, 600]);
    client.fund_escrow(&1);

    // Release the first milestone in the last second of the window.
    advance_time(&env, 1000);
    client.release_milestone(&1, &0, &arbiter);
    assert_eq!(token.balance(&payee), 400);

    // After the deadline the payer gets exactly the unreleased milestone back,
    // never the part that already vested and was paid out.
    advance_time(&env, 1);
    client.refund_escrow(&1, &payee);

    // `env.events().all()` only holds the latest invocation's events, so the
    // refund's event has to be read before any token or escrow read call.
    assert_eq!(
        env.events().all().filter_by_contract(&client.address),
        [EscrowRefunded { id: 1, caller: payee.clone(), payer: payer.clone(), amount: 600 }
            .to_xdr(&env, &client.address)],
    );

    assert_eq!(token.balance(&payer), 600);
    assert_eq!(token.balance(&payee), 400);
    assert_eq!(token.balance(&client.address), 0);
    assert_eq!(client.get_escrow(&1).unwrap().status, EscrowStatus::Refunded);
}

#[test]
fn test_refund_after_every_milestone_released_is_already_finalized() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &1000, &1000);
    client.set_milestones(&1, &payer, &vec![&env, 400, 600]);
    client.fund_escrow(&1);

    advance_time(&env, 1000);
    client.release_milestone(&1, &0, &arbiter);
    client.release_milestone(&1, &1, &arbiter);
    assert_eq!(client.get_escrow(&1).unwrap().status, EscrowStatus::Released);
    assert_eq!(token.balance(&payee), 1000);

    // Nothing is left to refund, and the finalized escrow cannot be reopened.
    advance_time(&env, 1);
    assert_eq!(client.try_refund_escrow(&1, &payee), Err(Ok(EscrowError::AlreadyFinalized)));
    assert_eq!(token.balance(&payer), 0);
    assert_eq!(token.balance(&payee), 1000);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
fn test_milestone_schedule_must_sum_to_escrow_amount() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &1000, &1000);
    assert_eq!(
        client.try_set_milestones(&1, &payer, &vec![&env, 400, 500]),
        Err(Ok(EscrowError::MilestoneScheduleInvalid))
    );
    assert_eq!(
        client.try_set_milestones(&1, &payer, &vec![&env, 1000]),
        Err(Ok(EscrowError::MilestoneScheduleInvalid))
    );
    assert_eq!(client.get_milestones(&1), None);
}

#[test]
fn test_remaining_amount_without_milestone_schedule_is_full_amount() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &1000, &1000);
    assert_eq!(client.remaining_amount(&1), 1000);

    client.fund_escrow(&1);
    assert_eq!(client.remaining_amount(&1), 1000);
    assert_eq!(client.get_milestones(&1), None);
}

#[test]
fn test_remaining_amount_unknown_escrow_fails() {
    let env = Env::default();
    let client = register(&env);
    assert_eq!(client.try_remaining_amount(&7), Err(Ok(EscrowError::EscrowNotFound)));
}

#[test]
fn test_remaining_amount_partially_released_schedule() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &1000, &1000);
    client.set_milestones(&1, &payer, &vec![&env, 200, 300, 500]);
    assert_eq!(client.remaining_amount(&1), 1000);

    client.fund_escrow(&1);
    client.release_milestone(&1, &1, &arbiter);
    assert_eq!(client.remaining_amount(&1), 700);

    client.release_milestone(&1, &0, &payer);
    assert_eq!(client.remaining_amount(&1), 500);
    assert_eq!(client.get_escrow(&1).unwrap().status, EscrowStatus::Funded);
}

#[test]
fn test_remaining_amount_fully_released_schedule_is_zero() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &1000, &1000);
    client.set_milestones(&1, &payer, &vec![&env, 400, 600]);
    client.fund_escrow(&1);
    client.release_milestone(&1, &0, &arbiter);
    client.release_milestone(&1, &1, &arbiter);

    assert_eq!(client.get_escrow(&1).unwrap().status, EscrowStatus::Released);
    assert_eq!(client.remaining_amount(&1), 0);
}

#[test]
fn test_remaining_amount_schedule_without_release_flags_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &1000, &1000);
    client.set_milestones(&1, &payer, &vec![&env, 400, 600]);

    // A schedule whose release flags are gone cannot be summed.
    env.as_contract(&client.address, || {
        env.storage().persistent().remove(&DataKey::MilestoneReleased(1));
    });
    assert_eq!(client.try_remaining_amount(&1), Err(Ok(EscrowError::MilestoneScheduleNotFound)));
}

#[test]
fn test_set_milestones_emits_milestones_configured() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &1000, &1000);
    let amounts = vec![&env, 250i128, 750];
    client.set_milestones(&1, &payer, &amounts);

    let events = env.events().all().filter_by_contract(&client.address);
    assert_eq!(
        events,
        [MilestonesConfigured { id: 1, payer: payer.clone(), amounts: amounts.clone() }
            .to_xdr(&env, &client.address)]
    );

    // The shared helper returns the event by its topic pair; decode the raw
    // topics and payload from it, as an indexer would.
    let matched = events_with_topics(&env, &client.address, "escrow", "milestones_configured");
    assert_eq!(events, matched);
    let event = &matched[0];
    let soroban_sdk::xdr::ContractEventBody::V0(body) = &event.body;
    let topics: soroban_sdk::Vec<soroban_sdk::Val> = body.topics.try_into_val(&env).unwrap();
    assert_eq!(
        topics,
        vec![
            &env,
            soroban_sdk::Symbol::new(&env, "escrow").into_val(&env),
            soroban_sdk::Symbol::new(&env, "milestones_configured").into_val(&env),
            1u64.into_val(&env),
        ]
    );
    let data: soroban_sdk::Map<soroban_sdk::Symbol, soroban_sdk::Val> =
        body.data.try_into_val(&env).unwrap();
    assert_eq!(data.len(), 2);
    let event_payer: Address =
        data.get(soroban_sdk::Symbol::new(&env, "payer")).unwrap().into_val(&env);
    let event_amounts: soroban_sdk::Vec<i128> =
        data.get(soroban_sdk::Symbol::new(&env, "amounts")).unwrap().into_val(&env);
    assert_eq!(event_payer, payer);
    assert_eq!(event_amounts, amounts);

    // The schedule the event describes is already persisted.
    assert_eq!(client.get_milestones(&1).unwrap(), amounts);
}

#[test]
fn test_rejected_set_milestones_emits_no_event() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &1000, &1000);
    assert_eq!(
        client.try_set_milestones(&1, &payer, &vec![&env, 400, 500]),
        Err(Ok(EscrowError::MilestoneScheduleInvalid))
    );
    assert_eq!(env.events().all().filter_by_contract(&client.address).events().len(), 0);
}

/// Documented numeric codes for every `EscrowError` variant. Code 2 is
/// retired (formerly `EscrowAlreadyExists`) and stays unused.
const ESCROW_ERROR_TABLE: &[(u32, EscrowError)] = &[
    (1, EscrowError::EscrowNotFound),
    (3, EscrowError::InvalidAmount),
    (4, EscrowError::UnauthorizedOperation),
    (5, EscrowError::InvalidStateTransition),
    (6, EscrowError::DeadlineNotReached),
    (7, EscrowError::DeadlineExpired),
    (8, EscrowError::AlreadyFinalized),
    (9, EscrowError::InvalidDeadline),
    (10, EscrowError::MilestoneScheduleNotFound),
    (11, EscrowError::MilestoneIndexOutOfRange),
    (12, EscrowError::MilestoneAlreadyReleased),
    (13, EscrowError::MilestoneScheduleInvalid),
    (14, EscrowError::InvalidArbiter),
];

#[test]
fn test_escrow_error_codes_match_documented_table() {
    for (code, variant) in ESCROW_ERROR_TABLE {
        assert_eq!(*variant as u32, *code, "{variant:?} changed its code");
        assert_eq!(
            soroban_sdk::Error::from(*variant),
            soroban_sdk::Error::from_contract_error(*code)
        );
        assert_eq!(
            EscrowError::try_from(soroban_sdk::Error::from_contract_error(*code)),
            Ok(*variant),
            "code {code} no longer decodes to {variant:?}"
        );
    }

    // Code 2 is retired and must stay unused so every other code is stable.
    assert!(
        ESCROW_ERROR_TABLE.iter().all(|(code, _)| *code != 2),
        "retired escrow code 2 must not be assigned"
    );
    assert!(
        EscrowError::try_from(soroban_sdk::Error::from_contract_error(2)).is_err(),
        "retired escrow code 2 must not decode to a variant"
    );

    // Appending a variant without adding it to the table makes the next code
    // decode successfully, which fails here.
    let next = ESCROW_ERROR_TABLE.iter().map(|(code, _)| *code).max().unwrap() + 1;
    assert!(
        EscrowError::try_from(soroban_sdk::Error::from_contract_error(next)).is_err(),
        "code {next} decodes: add the new variant to ESCROW_ERROR_TABLE and the docs"
    );
}
#[test]
fn test_finalized_by_tracks_release_refund_and_cancel() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    // Created and funded escrows have no final caller yet.
    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    assert_eq!(client.get_escrow(&1).unwrap().finalized_by, None);
    client.fund_escrow(&1);
    assert_eq!(client.get_escrow(&1).unwrap().finalized_by, None);

    // Release by the payer.
    client.release_escrow(&1, &payer);
    assert_eq!(client.get_escrow(&1).unwrap().finalized_by, Some(payer.clone()));

    // Refund by the payee.
    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    client.fund_escrow(&2);
    client.refund_escrow(&2, &payee);
    assert_eq!(client.get_escrow(&2).unwrap().finalized_by, Some(payee.clone()));

    // Cancellation by the payer.
    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    client.cancel_escrow(&3, &payer);
    assert_eq!(client.get_escrow(&3).unwrap().finalized_by, Some(payer.clone()));

    // A milestone escrow records the caller that releases the final milestone.
    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    client.set_milestones(&4, &payer, &vec![&env, 200, 300]);
    client.fund_escrow(&4);
    client.release_milestone(&4, &0, &payer);
    assert_eq!(client.get_escrow(&4).unwrap().finalized_by, None);
    client.release_milestone(&4, &1, &arbiter);
    assert_eq!(client.get_escrow(&4).unwrap().finalized_by, Some(arbiter.clone()));
}

#[test]
fn test_set_arbiter_replaces_arbiter_before_funding_only() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    let new_arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);

    // Payer only.
    assert_eq!(
        client.try_set_arbiter(&1, &arbiter, &new_arbiter),
        Err(Ok(EscrowError::UnauthorizedOperation))
    );
    assert_eq!(
        client.try_set_arbiter(&1, &payee, &new_arbiter),
        Err(Ok(EscrowError::UnauthorizedOperation))
    );

    // The new arbiter must be neither the payer nor the payee.
    assert_eq!(client.try_set_arbiter(&1, &payer, &payer), Err(Ok(EscrowError::InvalidArbiter)));
    assert_eq!(client.try_set_arbiter(&1, &payer, &payee), Err(Ok(EscrowError::InvalidArbiter)));
    assert_eq!(client.get_escrow(&1).unwrap().arbiter, arbiter);

    // A valid replacement emits ArbiterChanged and is persisted.
    client.set_arbiter(&1, &payer, &new_arbiter);
    assert_eq!(
        env.events().all().filter_by_contract(&client.address),
        [ArbiterChanged { id: 1, old_arbiter: arbiter.clone(), new_arbiter: new_arbiter.clone() }
            .to_xdr(&env, &client.address)],
    );
    assert_eq!(client.get_escrow(&1).unwrap().arbiter, new_arbiter);

    // Rejected once the escrow is funded.
    client.fund_escrow(&1);
    let third = account(&env);
    assert_eq!(
        client.try_set_arbiter(&1, &payer, &third),
        Err(Ok(EscrowError::InvalidStateTransition))
    );
    assert_eq!(client.get_escrow(&1).unwrap().arbiter, new_arbiter);

    // The replacement can act as arbiter, and a finalized escrow still rejects.
    client.release_escrow(&1, &new_arbiter);
    assert_eq!(
        client.try_set_arbiter(&1, &payer, &third),
        Err(Ok(EscrowError::InvalidStateTransition))
    );
}

#[test]
fn test_fund_escrow_twice_does_not_pull_tokens_again() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    client.fund_escrow(&1);
    let payer_after_first = token.balance(&payer);
    let contract_after_first = token.balance(&client.address);
    let before = client.get_escrow(&1).unwrap();
    assert_eq!(payer_after_first, 500);
    assert_eq!(contract_after_first, 500);
    assert_eq!(before.status, EscrowStatus::Funded);

    assert_eq!(client.try_fund_escrow(&1), Err(Ok(EscrowError::InvalidStateTransition)));

    // The second call pulled nothing and left the record unchanged.
    assert_eq!(token.balance(&payer), payer_after_first);
    assert_eq!(token.balance(&client.address), contract_after_first);
    let after = client.get_escrow(&1).unwrap();
    assert_eq!(after.amount, before.amount);
    assert_eq!(after.status, before.status);
}

// ==================== Issue #306: extend_deadline tests ====================

#[test]
fn test_extend_deadline_requires_both_payer_and_payee_auth() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    let before = client.get_escrow(&1).unwrap();
    let events_before = env.events().all();

    let new_deadline = 2000u64;
    let args: Vec<Val> = Vec::from_array(
        &env,
        [1u64.into_val(&env), payer.clone().into_val(&env), new_deadline.into_val(&env)],
    );

    // Payer alone authorizes the call: the missing payee signature must fail.
    env.mock_auths(&[MockAuth {
        address: &payer,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "extend_deadline",
            args,
            sub_invokes: &[],
        },
    }]);
    assert!(client.try_extend_deadline(&1, &payer, &new_deadline).is_err());

    // Payee alone authorizes the call: the missing payer signature must fail.
    let payee_args: Vec<Val> = Vec::from_array(
        &env,
        [1u64.into_val(&env), payee.clone().into_val(&env), new_deadline.into_val(&env)],
    );
    env.mock_auths(&[MockAuth {
        address: &payee,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "extend_deadline",
            args: payee_args,
            sub_invokes: &[],
        },
    }]);
    assert!(client.try_extend_deadline(&1, &payee, &new_deadline).is_err());

    // Neither failed attempt changed the deadline or emitted an event.
    assert_eq!(client.get_escrow(&1).unwrap(), before);
    assert_eq!(env.events().all(), events_before);
}

#[test]
fn test_extend_deadline_rejects_earlier_or_equal_deadline() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    let client = register(&env);

    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    let before = client.get_escrow(&1).unwrap();
    let events_before = env.events().all();

    assert_eq!(client.try_extend_deadline(&1, &payer, &999), Err(Ok(EscrowError::InvalidDeadline)));
    assert_eq!(
        client.try_extend_deadline(&1, &payer, &1000),
        Err(Ok(EscrowError::InvalidDeadline))
    );
    assert_eq!(client.get_escrow(&1).unwrap(), before);
    assert_eq!(env.events().all(), events_before);
}

#[test]
fn test_extend_deadline_extends_created_and_funded_escrows() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let payee = account(&env);
    let arbiter = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    // A Created escrow can be extended by the payer.
    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    client.extend_deadline(&1, &payer, &2000);
    assert_eq!(
        env.events().all().filter_by_contract(&client.address),
        [EscrowDeadlineExtended { id: 1, old_deadline: 1000, new_deadline: 2000 }
            .to_xdr(&env, &client.address)],
    );
    assert_eq!(client.get_escrow(&1).unwrap().deadline, 2000);

    // A Funded escrow can be extended by the payee.
    client.create_escrow(&payer, &payee, &arbiter, &token.id, &500, &1000);
    client.fund_escrow(&2);
    client.extend_deadline(&2, &payee, &3000);
    assert_eq!(
        env.events().all().filter_by_contract(&client.address),
        [EscrowDeadlineExtended { id: 2, old_deadline: 1000, new_deadline: 3000 }
            .to_xdr(&env, &client.address)],
    );
    assert_eq!(client.get_escrow(&2).unwrap().deadline, 3000);

    // A third party cannot submit an extension even with both parties' auth.
    let outsider = account(&env);
    assert_eq!(
        client.try_extend_deadline(&2, &outsider, &4000),
        Err(Ok(EscrowError::UnauthorizedOperation))
    );

    // Finalized escrows can no longer be extended.
    client.release_escrow(&2, &payer);
    assert_eq!(
        client.try_extend_deadline(&2, &payer, &4000),
        Err(Ok(EscrowError::InvalidStateTransition))
    );
    assert_eq!(client.get_escrow(&2).unwrap().deadline, 3000);
}

#[test]
fn test_extend_deadline_unknown_escrow() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register(&env);
    let caller = account(&env);

    assert_eq!(
        client.try_extend_deadline(&99, &caller, &2000),
        Err(Ok(EscrowError::EscrowNotFound))
    );
}
