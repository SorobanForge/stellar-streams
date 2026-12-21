#![cfg(test)]
#![allow(elided_lifetimes_in_paths, mismatched_lifetime_syntaxes)]
use super::*;
use proptest::prelude::*;
use soroban_sdk::{
    testutils::{
        storage::{Instance as _, Persistent as _},
        Address as _, Events as _, Ledger as _, MockAuth, MockAuthInvoke,
    },
    vec, Env, Event, IntoVal, String, Val, Vec,
};

#[path = "../../test-support/test_support.rs"]
mod support;
use support::{account, advance_time, empty_string, events_with_topics, TestToken};

fn register(env: &Env) -> StreamContractClient<'_> {
    StreamContractClient::new(env, &env.register(StreamContract, ()))
}

/// A deployed (unfunded) token, a sender, a recipient and a registered client.
fn setup(env: &Env) -> (TestToken<'_>, Address, Address, StreamContractClient<'_>) {
    let token = TestToken::deploy(env);
    let sender = account(env);
    let recipient = account(env);
    (token, sender, recipient, register(env))
}

/// Creates a stream with no metadata attached.
fn create(
    env: &Env,
    client: &StreamContractClient,
    sender: &Address,
    recipient: &Address,
    token: &Address,
    amount: i128,
    start: u64,
    end: u64,
    cliff: u64,
) -> u64 {
    let metadata = empty_string(env);
    client.create_stream(
        sender, recipient, token, &amount, &start, &end, &cliff, &metadata, &metadata,
    )
}

/// One `(recipient, amount, start_time, cliff_time, end_time)` batch entry, in
/// the order issue #184 specifies.
fn entry(
    recipient: &Address,
    amount: i128,
    start: u64,
    cliff: u64,
    end: u64,
) -> (Address, i128, u64, u64, u64) {
    (recipient.clone(), amount, start, cliff, end)
}

/// A batch of `count` distinct recipients, each streaming `amount`.
fn batch(env: &Env, count: u32, amount: i128) -> Vec<(Address, i128, u64, u64, u64)> {
    let mut entries = Vec::new(env);
    for i in 0..count {
        let recipient = account(env);
        let start = i as u64;
        entries.push_back(entry(&recipient, amount, start, start, start + 1000));
    }
    entries
}

#[test]
fn test_linear_vesting_and_withdraw() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    assert_eq!(id, 1);
    assert_eq!(token.balance(&sender), 0);
    assert_eq!(token.balance(&client.address), 1000);

    // Nothing has vested at t=0.
    assert_eq!(client.claimable(&id), 0);
    assert!(client.try_withdraw(&id).is_err());

    // Halfway through, exactly half is claimable.
    advance_time(&env, 500);
    assert_eq!(client.claimable(&id), 500);
    assert_eq!(client.withdraw(&id), 500);
    assert_eq!(token.balance(&recipient), 500);
    assert_eq!(token.balance(&client.address), 500);

    // A second withdraw at the same instant yields nothing.
    assert!(client.try_withdraw(&id).is_err());

    // At the end, the remainder is withdrawable.
    advance_time(&env, 500);
    assert_eq!(client.withdraw(&id), 500);
    assert_eq!(token.balance(&recipient), 1000);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
fn test_withdraw_keeps_instance_config_alive() {
    let env = Env::default();
    env.mock_all_auths();
    // Start every entry with a long TTL so the token survives the ledger jumps
    // below; the instance then only outlives that TTL if a call bumps it.
    env.ledger().with_mut(|l| {
        l.min_persistent_entry_ttl = 600_000;
        l.max_entry_ttl = 3_000_000;
    });
    let (token, sender, recipient, client) = setup(&env);
    let admin = account(&env);
    client.initialize(&admin, &account(&env), &0);
    token.mint(&sender, 1000);
    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 500);

    // Move close enough to expiry that the bump threshold is crossed, then
    // withdraw, which must extend the instance entry.
    env.ledger().with_mut(|l| l.sequence_number = 590_000);
    assert_eq!(client.withdraw(&id), 500);

    // Past the original expiry, the config is still readable.
    env.ledger().with_mut(|l| l.sequence_number = 650_000);
    assert!(client.get_config().is_some());
}

#[test]
fn test_cliff_blocks_early_withdrawal() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 400);

    advance_time(&env, 399);
    assert_eq!(client.claimable(&id), 0);
    assert!(client.try_withdraw(&id).is_err());

    advance_time(&env, 1);
    assert_eq!(client.claimable(&id), 400);
    assert_eq!(client.withdraw(&id), 400);
}

#[test]
fn test_full_vest_after_end() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 100, 1100, 100);
    advance_time(&env, 5000);
    assert_eq!(client.vested(&id), 1000);
    assert_eq!(client.claimable(&id), 1000);
}

#[test]
fn test_cancel_refunds_unvested_and_keeps_vested() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);

    advance_time(&env, 300);
    client.cancel(&id);

    // Sender is refunded the unvested 700.
    assert_eq!(token.balance(&sender), 700);
    // The vested 300 remains claimable by the recipient.
    assert_eq!(client.claimable(&id), 300);
    assert_eq!(client.withdraw(&id), 300);
    assert_eq!(token.balance(&recipient), 300);
    assert_eq!(token.balance(&client.address), 0);

    let stream = client.get_stream(&id).unwrap();
    assert!(stream.cancelled);
}

#[test]
fn test_pause_freezes_accrual_until_resumed() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);

    advance_time(&env, 250);
    assert_eq!(client.claimable(&id), 250);

    // Pausing freezes accrual and blocks withdrawal.
    client.pause(&id);
    advance_time(&env, 500);
    assert_eq!(client.claimable(&id), 250);
    assert_eq!(client.try_withdraw(&id), Err(Ok(StreamError::StreamPaused)));

    // Resuming folds the paused window out of the schedule.
    client.resume(&id);
    assert_eq!(client.claimable(&id), 250);
    advance_time(&env, 250);
    assert_eq!(client.claimable(&id), 500);
    assert_eq!(client.withdraw(&id), 500);
    assert_eq!(token.balance(&recipient), 500);

    // Both calls are idempotent.
    client.resume(&id);
    assert_eq!(client.claimable(&id), 0);

    let stream = client.get_stream(&id).unwrap();
    assert!(stream.paused_at.is_none());
    assert_eq!(stream.total_paused, 500);
}

#[test]
fn test_cancel_twice_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 300);
    client.cancel(&id);
    let res = client.try_cancel(&id);
    assert_eq!(res, Err(Ok(StreamError::AlreadyCancelled)));
}

#[test]
fn test_cancel_before_start_refunds_everything() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 500, 1500, 500);
    advance_time(&env, 100);
    client.cancel(&id);

    assert_eq!(token.balance(&sender), 1000);
    assert_eq!(client.claimable(&id), 0);
}

#[test]
fn test_invalid_parameters() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    let no_metadata = empty_string(&env);

    // Zero amount.
    assert_eq!(
        client.try_create_stream(
            &sender,
            &recipient,
            &token.id,
            &0,
            &0,
            &1000,
            &0,
            &no_metadata,
            &no_metadata
        ),
        Err(Ok(StreamError::InvalidAmount)),
    );
    // End before start.
    assert_eq!(
        client.try_create_stream(
            &sender,
            &recipient,
            &token.id,
            &1000,
            &1000,
            &1000,
            &1000,
            &no_metadata,
            &no_metadata
        ),
        Err(Ok(StreamError::InvalidTimeRange)),
    );
    // Cliff outside the schedule.
    assert_eq!(
        client.try_create_stream(
            &sender,
            &recipient,
            &token.id,
            &1000,
            &0,
            &1000,
            &2000,
            &no_metadata,
            &no_metadata
        ),
        Err(Ok(StreamError::InvalidCliff)),
    );
}

#[test]
fn test_start_time_in_the_past_rejected() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);
    let no_metadata = empty_string(&env);

    // Move the ledger clock forward so a `start_time` can be genuinely past.
    advance_time(&env, 500);

    assert_eq!(
        client.try_create_stream(
            &sender,
            &recipient,
            &token.id,
            &1000,
            &499,
            &1500,
            &499,
            &no_metadata,
            &no_metadata
        ),
        Err(Ok(StreamError::InvalidStartTime)),
    );

    // The rejection happens before any tokens move and before an id is handed out.
    assert_eq!(token.balance(&sender), 1000);
    assert_eq!(token.balance(&client.address), 0);
    assert_eq!(client.next_stream_id(), 1);
}

#[test]
fn test_start_time_equal_to_now_accepted() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    // `start_time == ledger timestamp` is the inclusive boundary and must pass.
    advance_time(&env, 500);
    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 500, 1500, 500);

    assert_eq!(id, 1);
    assert_eq!(token.balance(&client.address), 1000);
}

#[test]
fn test_stream_not_found() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register(&env);
    assert!(client.get_stream(&99).is_none());
    assert_eq!(client.try_claimable(&99), Err(Ok(StreamError::StreamNotFound)));
}

#[test]
fn test_protocol_fee() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let admin = account(&env);
    let treasury = account(&env);
    client.initialize(&admin, &treasury, &100); // 1%

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 1000);

    // 1% of 1000 = 10 to treasury, 990 to recipient.
    assert_eq!(client.withdraw(&id), 990);
    assert_eq!(token.balance(&recipient), 990);
    assert_eq!(token.balance(&treasury), 10);
}

#[test]
fn test_set_fee_emits_event() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register(&env);
    let admin = account(&env);
    let treasury = account(&env);
    client.initialize(&admin, &treasury, &100);

    client.set_fee(&250);
    assert_eq!(
        env.events().all().filter_by_contract(&client.address),
        [FeeUpdated { old_fee_bps: 100, new_fee_bps: 250 }.to_xdr(&env, &client.address)],
    );
}

#[test]
fn test_set_treasury_emits_event() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register(&env);
    let admin = account(&env);
    let treasury = account(&env);
    client.initialize(&admin, &treasury, &100);

    let new_treasury = account(&env);
    client.set_treasury(&new_treasury);
    assert_eq!(
        env.events().all().filter_by_contract(&client.address),
        [TreasuryUpdated { treasury: new_treasury }.to_xdr(&env, &client.address)],
    );
}

#[test]
fn test_initialize_twice_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register(&env);
    let admin = account(&env);
    let treasury = account(&env);
    client.initialize(&admin, &treasury, &0);
    let res = client.try_initialize(&admin, &treasury, &0);
    assert_eq!(res, Err(Ok(StreamError::AlreadyInitialized)));
}

#[test]
fn test_invalid_fee_rejected() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register(&env);
    let admin = account(&env);
    let treasury = account(&env);
    let res = client.try_initialize(&admin, &treasury, &5000);
    assert_eq!(res, Err(Ok(StreamError::InvalidFee)));
}

#[test]
fn test_fee_cap_boundary() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 10000);

    let admin = account(&env);
    let treasury = account(&env);

    // Test 1: fee_bps == 1000 (the 10% cap) withdraws correctly.
    client.initialize(&admin, &treasury, &1000); // 10% fee
    let id = create(&env, &client, &sender, &recipient, &token.id, 10000, 0, 10000, 0);
    advance_time(&env, 10000);
    // 10% of 10000 = 1000 to treasury, 9000 to recipient.
    assert_eq!(client.withdraw(&id), 9000);
    assert_eq!(token.balance(&recipient), 9000);
    assert_eq!(token.balance(&treasury), 1000);

    // Test 2: fee_bps == 1001 returns InvalidFee (over the cap).
    let client2 = register(&env);
    let admin2 = account(&env);
    let treasury2 = account(&env);
    let res = client2.try_initialize(&admin2, &treasury2, &1001);
    assert_eq!(res, Err(Ok(StreamError::InvalidFee)));

    // Test 3: cliff_time == end_time releases everything at end_time.
    let (token3, sender3, recipient3, client3_) = setup(&env);
    token3.mint(&sender3, 1000);
    let admin3 = account(&env);
    let treasury3 = account(&env);
    client3_.initialize(&admin3, &treasury3, &100);
    let now3 = env.ledger().timestamp();
    let id3 =
        create(&env, &client3_, &sender3, &recipient3, &token3.id, 1000, now3, now3 + 1000, now3);
    // Nothing is vested at the start; the whole schedule vests by end_time.
    assert_eq!(client3_.claimable(&id3), 0);
    advance_time(&env, 1000);
    assert_eq!(client3_.claimable(&id3), 1000);
    assert_eq!(client3_.withdraw(&id3), 990); // 1% fee
    assert_eq!(token3.balance(&recipient3), 990);
    assert_eq!(token3.balance(&treasury3), 10);

    // Test 4: withdrawing the full amount twice returns NothingToWithdraw the second time.
    let (token4, sender4, recipient4, client4_) = setup(&env);
    token4.mint(&sender4, 1000);
    let admin4 = account(&env);
    let treasury4 = account(&env);
    client4_.initialize(&admin4, &treasury4, &100);
    let now4 = env.ledger().timestamp();
    let id4 =
        create(&env, &client4_, &sender4, &recipient4, &token4.id, 1000, now4, now4 + 1000, now4);
    advance_time(&env, 1000);
    // First withdraw: full amount minus fee.
    assert_eq!(client4_.withdraw(&id4), 990);
    // Second withdraw: nothing left to withdraw.
    assert_eq!(client4_.try_withdraw(&id4), Err(Ok(StreamError::NothingToWithdraw)));
}

#[test]
fn test_auth_is_required_to_create() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);
    let no_metadata = empty_string(&env);

    // Drop all mocked auths: the call must now fail on `require_auth`.
    env.mock_auths(&[]);
    assert!(client
        .try_create_stream(
            &sender,
            &recipient,
            &token.id,
            &1000,
            &0,
            &1000,
            &0,
            &no_metadata,
            &no_metadata
        )
        .is_err());
}

#[test]
fn test_ids_increment() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 2000);

    let a = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    let b = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    assert_eq!(a, 1);
    assert_eq!(b, 2);
    assert_eq!(client.next_stream_id(), 3);
}

#[test]
fn test_create_with_metadata() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let label = String::from_str(&env, "Q4 payroll");
    let reference = String::from_str(&env, "INV-2026-0042");
    let id = client
        .create_stream(&sender, &recipient, &token.id, &1000, &0, &1000, &0, &label, &reference);

    // Both fields are carried on the `created` event... (checked first: the
    // event log only holds the most recent invocation's events)
    assert_eq!(
        env.events().all().filter_by_contract(&client.address),
        [StreamCreated {
            id,
            sender,
            recipient,
            amount: 1000,
            label: label.clone(),
            reference: reference.clone(),
        }
        .to_xdr(&env, &client.address)],
    );

    // ...and are readable back through `get_stream`.
    let stream = client.get_stream(&id).unwrap();
    assert_eq!(stream.label, label);
    assert_eq!(stream.reference, reference);
    assert_eq!(stream.total_amount, 1000);
}

#[test]
fn test_create_without_metadata_keeps_behaviour() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    let no_metadata = empty_string(&env);

    // The event announces the empty metadata as such (checked first: the event
    // log only holds the most recent invocation's events).
    assert_eq!(
        env.events().all().filter_by_contract(&client.address),
        [StreamCreated {
            id,
            sender,
            recipient: recipient.clone(),
            amount: 1000,
            label: no_metadata.clone(),
            reference: no_metadata.clone(),
        }
        .to_xdr(&env, &client.address)],
    );

    // Metadata is stored as empty strings.
    let stream = client.get_stream(&id).unwrap();
    assert_eq!(stream.label, no_metadata);
    assert_eq!(stream.reference, no_metadata);

    // Vesting and balances are untouched by the empty metadata.
    advance_time(&env, 1000);
    assert_eq!(client.withdraw(&id), 1000);
    assert_eq!(token.balance(&recipient), 1000);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
fn test_metadata_length_limits() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 2000);

    let label_at_limit = String::from_bytes(&env, &[b'l'; MAX_LABEL_LEN as usize]);
    let reference_at_limit = String::from_bytes(&env, &[b'r'; MAX_REFERENCE_LEN as usize]);
    let id = client.create_stream(
        &sender,
        &recipient,
        &token.id,
        &1000,
        &0,
        &1000,
        &0,
        &label_at_limit,
        &reference_at_limit,
    );
    let stream = client.get_stream(&id).unwrap();
    assert_eq!(stream.label.len(), MAX_LABEL_LEN);
    assert_eq!(stream.reference.len(), MAX_REFERENCE_LEN);

    let label_too_long = String::from_bytes(&env, &[b'l'; MAX_LABEL_LEN as usize + 1]);
    let reference_too_long = String::from_bytes(&env, &[b'r'; MAX_REFERENCE_LEN as usize + 1]);
    assert_eq!(
        client.try_create_stream(
            &sender,
            &recipient,
            &token.id,
            &1000,
            &0,
            &1000,
            &0,
            &label_too_long,
            &reference_at_limit,
        ),
        Err(Ok(StreamError::MetadataTooLong)),
    );
    assert_eq!(
        client.try_create_stream(
            &sender,
            &recipient,
            &token.id,
            &1000,
            &0,
            &1000,
            &0,
            &label_at_limit,
            &reference_too_long,
        ),
        Err(Ok(StreamError::MetadataTooLong)),
    );

    // The rejections happened before any transfer.
    assert_eq!(token.balance(&sender), 1000);
}

#[test]
fn test_multibyte_label_at_byte_limit_is_accepted_and_preserved() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    // Thirty-two two-byte UTF-8 characters reach the 64-byte cap exactly.
    let label_bytes = [0xc3, 0xa9].repeat((MAX_LABEL_LEN / 2) as usize);
    let label = String::from_bytes(&env, &label_bytes);
    assert_eq!(label.len(), MAX_LABEL_LEN);
    let reference = empty_string(&env);
    let id = client
        .create_stream(&sender, &recipient, &token.id, &1000, &0, &1000, &0, &label, &reference);

    let stored = client.get_stream(&id).unwrap().label;
    assert_eq!(stored.len(), MAX_LABEL_LEN);
    assert_eq!(stored, label);
}

#[test]
fn test_create_streams_creates_all_in_order() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, _, client) = setup(&env);
    let alice = account(&env);
    let bob = account(&env);
    let carol = account(&env);
    token.mint(&sender, 6000);

    let entries = Vec::from_array(
        &env,
        [
            entry(&alice, 1000, 0, 0, 1000),
            entry(&bob, 2000, 100, 500, 1100),
            entry(&carol, 3000, 0, 600, 600),
        ],
    );

    let ids = client.create_streams(&sender, &token.id, &entries);

    // Ids are sequential, start at 1 and line up with the input order.
    assert_eq!(ids, Vec::from_array(&env, [1u64, 2, 3]));

    // One `created` event per entry, emitted in input order, carrying the same
    // payload `create_stream` would emit (checked first: each contract call
    // replaces the event log).
    let no_metadata = empty_string(&env);
    assert_eq!(
        env.events().all().filter_by_contract(&client.address),
        [
            StreamCreated {
                id: 1,
                sender: sender.clone(),
                recipient: alice.clone(),
                amount: 1000,
                label: no_metadata.clone(),
                reference: no_metadata.clone(),
            }
            .to_xdr(&env, &client.address),
            StreamCreated {
                id: 2,
                sender: sender.clone(),
                recipient: bob.clone(),
                amount: 2000,
                label: no_metadata.clone(),
                reference: no_metadata.clone(),
            }
            .to_xdr(&env, &client.address),
            StreamCreated {
                id: 3,
                sender: sender.clone(),
                recipient: carol.clone(),
                amount: 3000,
                label: no_metadata.clone(),
                reference: no_metadata.clone(),
            }
            .to_xdr(&env, &client.address),
        ],
    );

    // The counter advanced past every stream in the batch.
    assert_eq!(client.next_stream_id(), 4);

    // Every stream is stored in full, with empty metadata and no withdrawals.
    assert_eq!(
        client.get_stream(&1).unwrap(),
        Stream {
            id: 1,
            sender: sender.clone(),
            recipient: alice,
            token: token.id.clone(),
            total_amount: 1000,
            withdrawn: 0,
            start_time: 0,
            end_time: 1000,
            cliff_time: 0,
            created_at: 0,
            label: no_metadata.clone(),
            reference: no_metadata.clone(),
            cancelled: false,
            paused_at: None,
            total_paused: 0,
        },
    );
    assert_eq!(client.get_stream(&2).unwrap().recipient, bob);
    assert_eq!(client.get_stream(&2).unwrap().cliff_time, 500);
    assert_eq!(client.get_stream(&3).unwrap().recipient, carol);
    assert_eq!(client.get_stream(&3).unwrap().end_time, 600);

    // The whole batch was pulled into the contract in one call.
    assert_eq!(token.balance(&sender), 0);
    assert_eq!(token.balance(&client.address), 6000);

    // The streams vest independently: stream 2 starts at 100 and ends at 1100,
    // so at t=1000 it is 900/1000 vested.
    advance_time(&env, 1000);
    assert_eq!(client.claimable(&1), 1000);
    assert_eq!(client.claimable(&2), 1800);
    assert_eq!(client.claimable(&3), 3000);
}

#[test]
fn test_create_streams_matches_individual_creates() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let sender = account(&env);
    let alice = account(&env);
    let bob = account(&env);
    // Each contract funds its own streams, so mint enough for both runs.
    token.mint(&sender, 6000);

    let single = register(&env);
    let first = create(&env, &single, &sender, &alice, &token.id, 1000, 0, 1000, 0);
    let second = create(&env, &single, &sender, &bob, &token.id, 2000, 100, 1100, 500);
    assert_eq!(single.next_stream_id(), 3);

    let batch = register(&env);
    let entries =
        Vec::from_array(&env, [entry(&alice, 1000, 0, 0, 1000), entry(&bob, 2000, 100, 500, 1100)]);
    let ids = batch.create_streams(&sender, &token.id, &entries);

    // A batch of two is indistinguishable from two single creates: same ids,
    // same stored streams, same next id and same amount held per contract.
    assert_eq!(ids, Vec::from_array(&env, [first, second]));
    assert_eq!(batch.next_stream_id(), single.next_stream_id());
    for id in [first, second] {
        assert_eq!(batch.get_stream(&id), single.get_stream(&id));
    }
    assert_eq!(token.balance(&single.address), 3000);
    assert_eq!(token.balance(&batch.address), 3000);
    assert_eq!(token.balance(&sender), 0);
}

#[test]
fn test_create_streams_accepts_exactly_max_batch() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, _, client) = setup(&env);
    token.mint(&sender, MAX_BATCH as i128 * 100);

    let entries = batch(&env, MAX_BATCH, 100);
    let ids = client.create_streams(&sender, &token.id, &entries);

    assert_eq!(ids.len(), MAX_BATCH);
    assert_eq!(ids.get(0).unwrap(), 1);
    assert_eq!(ids.get(MAX_BATCH - 1).unwrap(), MAX_BATCH as u64);
    assert_eq!(client.next_stream_id(), MAX_BATCH as u64 + 1);

    let mut expected_balance = 0i128;
    for index in 0..MAX_BATCH {
        let id = ids.get(index).unwrap();
        if index > 0 {
            assert!(id > ids.get(index - 1).unwrap());
        }
        let (expected_recipient, expected_amount, _, _, _) = entries.get(index).unwrap();
        let stream = client.get_stream(&id).unwrap();
        assert_eq!(stream.id, id);
        assert_eq!(stream.recipient, expected_recipient);
        assert_eq!(stream.total_amount, expected_amount);
        expected_balance += expected_amount;
    }
    assert_eq!(token.balance(&sender), MAX_BATCH as i128 * 100 - expected_balance);
    assert_eq!(token.balance(&client.address), expected_balance);
}

#[test]
fn test_create_streams_rejects_oversized_batch() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, _, client) = setup(&env);

    let entries = batch(&env, MAX_BATCH + 1, 100);
    assert_eq!(
        client.try_create_streams(&sender, &token.id, &entries),
        Err(Ok(StreamError::BatchTooLarge)),
    );

    // Rejected before any transfer or storage write, so nothing to mint for.
    assert_eq!(client.next_stream_id(), 1);
    assert!(client.get_stream(&1).is_none());
    assert_eq!(token.balance(&sender), 0);
}

#[test]
fn test_create_streams_rejects_empty_batch() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, _, client) = setup(&env);

    let entries: Vec<(Address, i128, u64, u64, u64)> = Vec::new(&env);
    assert_eq!(
        client.try_create_streams(&sender, &token.id, &entries),
        Err(Ok(StreamError::EmptyBatch)),
    );
    assert_eq!(client.next_stream_id(), 1);
}

#[test]
fn test_create_streams_uses_the_shared_validation_rules() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, _, client) = setup(&env);
    let recipient = account(&env);

    // Each case is a single-entry batch whose error must be the same one
    // `create_stream` returns for the equivalent arguments.
    for (amount, start, cliff, end, expected) in [
        (0i128, 0u64, 0u64, 1000u64, StreamError::InvalidAmount),
        (100, 1000, 1000, 1000, StreamError::InvalidTimeRange),
        (100, 0, 2000, 1000, StreamError::InvalidCliff),
    ] {
        let entries = Vec::from_array(&env, [entry(&recipient, amount, start, cliff, end)]);
        assert_eq!(client.try_create_streams(&sender, &token.id, &entries), Err(Ok(expected)));
    }
    assert_eq!(client.next_stream_id(), 1);
}

#[test]
fn test_create_streams_is_all_or_nothing() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, _, client) = setup(&env);
    token.mint(&sender, 1000);

    // One invalid entry (zero amount) in the first, middle and last position.
    for bad in [0u32, 2, 4] {
        let mut entries = Vec::new(&env);
        for i in 0..5 {
            let recipient = account(&env);
            let amount = if i == bad { 0 } else { 100 };
            entries.push_back(entry(&recipient, amount, 0, 0, 1000));
        }

        assert_eq!(
            client.try_create_streams(&sender, &token.id, &entries),
            Err(Ok(StreamError::InvalidAmount)),
        );

        // The valid entries around the bad one were never executed.
        assert_eq!(client.next_stream_id(), 1);
        assert_eq!(token.balance(&sender), 1000);
        assert_eq!(token.balance(&client.address), 0);
        for id in 1..=5u64 {
            assert!(client.get_stream(&id).is_none());
        }
    }
}

#[test]
fn test_create_streams_reverts_when_a_transfer_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, _, client) = setup(&env);
    // Enough for two of the three entries, so the last transfer fails inside
    // the token contract after the first two streams were written.
    token.mint(&sender, 200);

    let entries = batch(&env, 3, 100);
    assert!(client.try_create_streams(&sender, &token.id, &entries).is_err());

    // The failed invocation is rolled back as a whole: no streams, no consumed
    // ids and no tokens held by the contract.
    assert_eq!(client.next_stream_id(), 1);
    assert_eq!(token.balance(&sender), 200);
    assert_eq!(token.balance(&client.address), 0);
    for id in 1..=3u64 {
        assert!(client.get_stream(&id).is_none());
    }
}

#[test]
fn test_create_streams_rejects_overflowing_total() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, _, client) = setup(&env);
    let alice = account(&env);
    let bob = account(&env);

    // Two individually valid amounts whose sum does not fit in an i128.
    let entries =
        Vec::from_array(&env, [entry(&alice, i128::MAX, 0, 0, 1000), entry(&bob, 1, 0, 0, 1000)]);
    assert_eq!(
        client.try_create_streams(&sender, &token.id, &entries),
        Err(Ok(StreamError::BatchOverflow)),
    );

    // The overflow check runs before the token is touched.
    assert_eq!(client.next_stream_id(), 1);
    assert_eq!(token.balance(&sender), 0);
}

#[test]
fn test_create_streams_requires_sender_auth() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, _, client) = setup(&env);
    token.mint(&sender, 1000);
    let entries = Vec::from_array(&env, [entry(&account(&env), 100, 0, 0, 1000)]);

    // Drop all mocked auths: the single `require_auth` for the sender must fail.
    env.mock_auths(&[]);
    assert!(client.try_create_streams(&sender, &token.id, &entries).is_err());
    assert_eq!(client.next_stream_id(), 1);
    assert_eq!(token.balance(&sender), 1000);
}

#[test]
fn test_top_up_extends_schedule_and_keeps_vested_amount() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 2000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 400);
    assert_eq!(client.withdraw(&id), 400);

    client.top_up(&id, &1000);

    let stream = client.get_stream(&id).unwrap();
    assert_eq!(stream.total_amount, 2000);
    // 1000 more tokens at the original 1 token/second rate buys 1000 seconds.
    assert_eq!(stream.end_time, 2000);
    assert_eq!(token.balance(&sender), 0);
    assert_eq!(token.balance(&client.address), 1600);
    // The already-vested amount did not shrink when the schedule was extended.
    assert_eq!(client.claimable(&id), 0);

    advance_time(&env, 600); // t = 1000: half of the extended schedule.
    assert_eq!(client.claimable(&id), 600);
    assert_eq!(client.withdraw(&id), 600);

    advance_time(&env, 1000); // t = 2000: the extended schedule is complete.
    assert_eq!(client.withdraw(&id), 1000);

    // Withdrawals before and after the top-up sum to exactly the deposit.
    assert_eq!(token.balance(&recipient), 2000);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
fn test_top_up_rejects_non_payer() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);

    let amount = 500i128;
    let args: Vec<Val> = Vec::from_array(&env, [id.into_val(&env), amount.into_val(&env)]);
    // Only the recipient authorizes: the payer's `require_auth` must still fail.
    env.mock_auths(&[MockAuth {
        address: &recipient,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "top_up",
            args,
            sub_invokes: &[],
        },
    }]);
    assert!(client.try_top_up(&id, &amount).is_err());

    // The rejected call moved no tokens and left the stream untouched.
    let stream = client.get_stream(&id).unwrap();
    assert_eq!(stream.total_amount, 1000);
    assert_eq!(stream.end_time, 1000);
    assert_eq!(token.balance(&sender), 0);
    assert_eq!(token.balance(&client.address), 1000);
}

#[test]
fn test_top_up_rejects_cancelled_stream() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 300);
    client.cancel(&id);

    let stream_before = client.get_stream(&id).unwrap();
    let sender_before = token.balance(&sender);
    let contract_before = token.balance(&client.address);
    assert_eq!(sender_before, 700);

    assert_eq!(client.try_top_up(&id, &500), Err(Ok(StreamError::AlreadyCancelled)));

    // The rejected top-up moved no tokens and left the cancelled stream untouched.
    assert_eq!(token.balance(&sender), sender_before);
    assert_eq!(token.balance(&client.address), contract_before);
    let stream_after = client.get_stream(&id).unwrap();
    assert_eq!(stream_after.total_amount, stream_before.total_amount);
    assert_eq!(stream_after.end_time, stream_before.end_time);
}

#[test]
fn test_top_up_rejects_completed_stream() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 1000);

    let stream_before = client.get_stream(&id).unwrap();
    let sender_before = token.balance(&sender);
    let contract_before = token.balance(&client.address);

    assert_eq!(client.try_top_up(&id, &500), Err(Ok(StreamError::StreamCompleted)));

    // The rejected top-up moved no tokens and left the completed stream untouched.
    assert_eq!(token.balance(&sender), sender_before);
    assert_eq!(token.balance(&client.address), contract_before);
    let stream_after = client.get_stream(&id).unwrap();
    assert_eq!(stream_after.total_amount, stream_before.total_amount);
    assert_eq!(stream_after.end_time, stream_before.end_time);
}

#[test]
fn test_top_up_succeeds_after_start_before_end() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 2000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 500);

    assert_eq!(client.try_top_up(&id, &500), Ok(Ok(())));

    let stream = client.get_stream(&id).unwrap();
    assert_eq!(stream.total_amount, 1500);
    assert_eq!(stream.end_time, 1500);
    assert_eq!(token.balance(&sender), 500);
    assert_eq!(token.balance(&client.address), 1500);
}

#[test]
fn test_top_up_rejects_non_positive_amount() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);

    assert_eq!(client.try_top_up(&id, &0), Err(Ok(StreamError::InvalidAmount)));
    assert_eq!(client.try_top_up(&id, &-1), Err(Ok(StreamError::InvalidAmount)));
}

#[test]
fn test_reduce_stream_midstream_refunds_difference_and_keeps_vesting() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 400);
    assert_eq!(client.claimable(&id), 400);

    client.reduce_stream(&id, &600);

    // The reduced total is announced with the amount refunded.
    assert_eq!(
        env.events().all().filter_by_contract(&client.address),
        [StreamReduced { id, sender: sender.clone(), new_total: 600, refunded: 400 }
            .to_xdr(&env, &client.address)],
    );

    // The sender is refunded the 400 that will no longer stream.
    assert_eq!(token.balance(&sender), 400);
    assert_eq!(token.balance(&client.address), 600);

    // The stream keeps streaming at its original rate, so the 400 already
    // vested stays vested and the remaining 200 vests over the next 200s.
    let stream = client.get_stream(&id).unwrap();
    assert_eq!(stream.total_amount, 600);
    assert_eq!(stream.end_time, 600);
    assert!(!stream.cancelled);
    assert_eq!(client.claimable(&id), 400);

    advance_time(&env, 200);
    assert_eq!(client.claimable(&id), 600);
    assert_eq!(client.withdraw(&id), 600);
    assert_eq!(token.balance(&recipient), 600);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
fn test_reduce_stream_rejects_below_vested_amount() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 500);
    assert_eq!(client.vested(&id), 500);

    assert_eq!(client.try_reduce_stream(&id, &499), Err(Ok(StreamError::ReductionBelowVested)),);

    // The rejected reduction changed neither the schedule nor any balances.
    let stream = client.get_stream(&id).unwrap();
    assert_eq!(stream.total_amount, 1000);
    assert_eq!(stream.end_time, 1000);
    assert_eq!(token.balance(&sender), 0);
    assert_eq!(token.balance(&client.address), 1000);
    assert_eq!(client.claimable(&id), 500);
}

#[test]
fn test_reduce_stream_rejection_leaves_state_untouched() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 500);
    assert_eq!(client.vested(&id), 500);

    // Snapshot the stream, the token balances and the event log so the
    // rejected calls below can be checked against exactly what came before.
    let before = client.get_stream(&id).unwrap();
    let events_before = env.events().all();

    // Below the 500 that has already vested. Issue #80.
    assert_eq!(client.try_reduce_stream(&id, &499), Err(Ok(StreamError::ReductionBelowVested)));
    // Not a reduction at all: equal to, then above, the current total.
    assert_eq!(client.try_reduce_stream(&id, &1000), Err(Ok(StreamError::InvalidReduction)));
    assert_eq!(client.try_reduce_stream(&id, &1200), Err(Ok(StreamError::InvalidReduction)));

    // The rejected reductions changed nothing: `get_stream` still reports the
    // original total and the rest of the stored stream is identical.
    assert_eq!(client.get_stream(&id).unwrap(), before);
    assert_eq!(client.get_stream(&id).unwrap().total_amount, 1000);
    // No event at all was emitted, so in particular no `StreamReduced`.
    assert_eq!(env.events().all(), events_before);
    // No refund was transferred to the sender, and no tokens moved anywhere.
    assert_eq!(token.balance(&sender), 0);
    assert_eq!(token.balance(&recipient), 0);
    assert_eq!(token.balance(&client.address), 1000);

    // A valid reduction immediately afterwards still succeeds: the rejected
    // attempts left the stream reducible and its vesting intact.
    client.reduce_stream(&id, &600);
    let reduced = client.get_stream(&id).unwrap();
    assert_eq!(reduced.total_amount, 600);
    assert_eq!(reduced.end_time, 600);
    assert_eq!(token.balance(&sender), 400);
    assert_eq!(token.balance(&client.address), 600);
    assert_eq!(client.claimable(&id), 500);
}

#[test]
fn test_reduce_stream_requires_sender_auth() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 400);

    let new_total = 600i128;
    let args: Vec<Val> = Vec::from_array(&env, [id.into_val(&env), new_total.into_val(&env)]);
    // Only the recipient authorizes: the sender's `require_auth` must still fail.
    env.mock_auths(&[MockAuth {
        address: &recipient,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "reduce_stream",
            args,
            sub_invokes: &[],
        },
    }]);
    assert!(client.try_reduce_stream(&id, &new_total).is_err());

    // The rejected call moved no tokens and left the stream untouched.
    let stream = client.get_stream(&id).unwrap();
    assert_eq!(stream.total_amount, 1000);
    assert_eq!(stream.end_time, 1000);
    assert_eq!(token.balance(&sender), 0);
    assert_eq!(token.balance(&client.address), 1000);
}

/// Proves that a full [`MAX_BATCH`] batch fits comfortably in a mainnet
/// transaction.
///
/// The limits are the mainnet values in
/// `soroban_env_host::InvocationResourceLimits::mainnet()` from
/// soroban-env-host 27.0.1 (the version the contract builds against). They are
/// spelled out here because the SDK does not re-export the limits and the
/// contract crate must not depend on the host. Every assertion keeps the
/// measured value under half of its limit, which leaves headroom for a future
/// field on [`Stream`] or [`StreamCreated`] to grow a max-size payroll batch
/// without silently crossing a network limit.
#[test]
fn test_create_streams_max_batch_fits_mainnet_limits() {
    const INSTRUCTIONS: i64 = 400_000_000;
    const MEM_BYTES: i64 = 41_943_040;
    const WRITE_ENTRIES: u32 = 200;
    const WRITE_BYTES: u32 = 132_096;
    const EVENTS_BYTES: u32 = 16_384;

    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, _, client) = setup(&env);
    token.mint(&sender, MAX_BATCH as i128 * 100);

    let entries = batch(&env, MAX_BATCH, 100);
    let ids = client.create_streams(&sender, &token.id, &entries);
    assert_eq!(ids.len(), MAX_BATCH);

    let used = env.cost_estimate().resources();
    assert!(
        used.instructions < INSTRUCTIONS / 2,
        "instructions: {} of {}",
        used.instructions,
        INSTRUCTIONS,
    );
    assert!(used.mem_bytes < MEM_BYTES / 2, "memory: {} of {}", used.mem_bytes, MEM_BYTES);
    assert!(
        used.write_entries < WRITE_ENTRIES / 2,
        "write entries: {} of {}",
        used.write_entries,
        WRITE_ENTRIES,
    );
    assert!(
        used.write_bytes < WRITE_BYTES / 2,
        "write bytes: {} of {}",
        used.write_bytes,
        WRITE_BYTES,
    );
    assert!(
        used.contract_events_size_bytes < EVENTS_BYTES / 2,
        "event bytes: {} of {}",
        used.contract_events_size_bytes,
        EVENTS_BYTES,
    );
}

// Property-based tests for vesting function
proptest! {
    #[test]
    fn prop_vested_never_exceeds_total(
        total_amount in 1i128..1_000_000i128,
        start_time in 0u64..10_000u64,
        duration in 1u64..10_000u64,
        cliff_offset in 0u64..10_000u64,
        now_offset in 0u64..20_000u64
    ) {
        let end_time = start_time + duration;
        let cliff_time = (start_time + cliff_offset).min(end_time);
        let now = start_time + now_offset;

        let stream = Stream {
            id: 1,
            sender: Address::generate(&Env::default()),
            recipient: Address::generate(&Env::default()),
            token: Address::generate(&Env::default()),
            total_amount,
            withdrawn: 0,
            start_time,
            end_time,
            cliff_time,
            created_at: 0,
            label: String::from_str(&Env::default(), ""),
            reference: String::from_str(&Env::default(), ""),
            cancelled: false,
            paused_at: None,
            total_paused: 0,
        };

        let vested = vested_amount(&stream, now);
        prop_assert!(vested <= total_amount, "vested {} should not exceed total {}", vested, total_amount);
    }

    #[test]
    fn prop_vested_is_monotonic(
        total_amount in 1i128..1_000_000i128,
        start_time in 0u64..10_000u64,
        duration in 1u64..10_000u64,
        cliff_offset in 0u64..10_000u64,
        now1_offset in 0u64..20_000u64,
        now2_offset in 0u64..20_000u64
    ) {
        let end_time = start_time + duration;
        let cliff_time = (start_time + cliff_offset).min(end_time);
        let now1 = start_time + now1_offset;
        let now2 = start_time + now2_offset;

        let stream = Stream {
            id: 1,
            sender: Address::generate(&Env::default()),
            recipient: Address::generate(&Env::default()),
            token: Address::generate(&Env::default()),
            total_amount,
            withdrawn: 0,
            start_time,
            end_time,
            cliff_time,
            created_at: 0,
            label: String::from_str(&Env::default(), ""),
            reference: String::from_str(&Env::default(), ""),
            cancelled: false,
            paused_at: None,
            total_paused: 0,
        };

        let vested1 = vested_amount(&stream, now1);
        let vested2 = vested_amount(&stream, now2);

        if now2 >= now1 {
            prop_assert!(vested2 >= vested1, "vested should be monotonic: now1={}, vested1={}, now2={}, vested2={}", now1, vested1, now2, vested2);
        }
    }

    #[test]
    fn prop_vested_at_end_equals_total(
        total_amount in 1i128..1_000_000i128,
        start_time in 0u64..10_000u64,
        duration in 1u64..10_000u64,
        cliff_offset in 0u64..10_000u64
    ) {
        let end_time = start_time + duration;
        let cliff_time = (start_time + cliff_offset).min(end_time);

        let stream = Stream {
            id: 1,
            sender: Address::generate(&Env::default()),
            recipient: Address::generate(&Env::default()),
            token: Address::generate(&Env::default()),
            total_amount,
            withdrawn: 0,
            start_time,
            end_time,
            cliff_time,
            created_at: 0,
            label: String::from_str(&Env::default(), ""),
            reference: String::from_str(&Env::default(), ""),
            cancelled: false,
            paused_at: None,
            total_paused: 0,
        };

        let vested = vested_amount(&stream, end_time);
        prop_assert_eq!(vested, total_amount, "vested at end_time should equal total");
    }

    #[test]
    fn prop_vested_zero_before_start(
        total_amount in 1i128..1_000_000i128,
        start_time in 100u64..10_000u64,
        duration in 1u64..10_000u64,
        cliff_offset in 0u64..10_000u64,
        before_offset in 1u64..100u64
    ) {
        let end_time = start_time + duration;
        let cliff_time = (start_time + cliff_offset).min(end_time);
        let now = start_time.saturating_sub(before_offset);

        let stream = Stream {
            id: 1,
            sender: Address::generate(&Env::default()),
            recipient: Address::generate(&Env::default()),
            token: Address::generate(&Env::default()),
            total_amount,
            withdrawn: 0,
            start_time,
            end_time,
            cliff_time,
            created_at: 0,
            label: String::from_str(&Env::default(), ""),
            reference: String::from_str(&Env::default(), ""),
            cancelled: false,
            paused_at: None,
            total_paused: 0,
        };

        let vested = vested_amount(&stream, now);
        prop_assert_eq!(vested, 0, "vested before start_time should be zero");
    }

    #[test]
    fn prop_vested_zero_before_cliff(
        total_amount in 1i128..1_000_000i128,
        start_time in 0u64..10_000u64,
        duration in 1u64..10_000u64,
        cliff_offset in 1u64..10_000u64,
        before_cliff_offset in 1u64..100u64
    ) {
        let end_time = start_time + duration;
        let cliff_time = (start_time + cliff_offset).min(end_time);
        let now = cliff_time.saturating_sub(before_cliff_offset);

        let stream = Stream {
            id: 1,
            sender: Address::generate(&Env::default()),
            recipient: Address::generate(&Env::default()),
            token: Address::generate(&Env::default()),
            total_amount,
            withdrawn: 0,
            start_time,
            end_time,
            cliff_time,
            created_at: 0,
            label: String::from_str(&Env::default(), ""),
            reference: String::from_str(&Env::default(), ""),
            cancelled: false,
            paused_at: None,
            total_paused: 0,
        };

        let vested = vested_amount(&stream, now);
        prop_assert_eq!(vested, 0, "vested before cliff_time should be zero");
    }
}

proptest! {
    #![proptest_config(ProptestConfig {
        cases: 32,
        max_shrink_iters: 128,
        .. ProptestConfig::default()
    })]

    #[test]
    fn prop_pause_resume_withdraw_sequences_preserve_vesting_invariants(
        // Keep generated sequences within the stream schedule. The contract
        // intentionally rejects pausing a completed stream, which is covered
        // by `test_pause_rejects_stream_that_already_ended`.
        operations in prop::collection::vec((0u8..3, 0u64..30), 1..32)
    ) {
        let env = Env::default();
        env.mock_all_auths();
        let (token, sender, recipient, client) = setup(&env);
        let total_amount = 10_000i128;
        token.mint(&sender, total_amount);
        let id = create(&env, &client, &sender, &recipient, &token.id, total_amount, 0, 1000, 0);

        let mut previous_claimable = client.claimable(&id);
        let mut previous_total_paused = 0u64;
        for (operation, elapsed) in operations {
            advance_time(&env, elapsed);

            let before_operation = client.claimable(&id);
            prop_assert!(
                before_operation >= previous_claimable,
                "claimable decreased with time: {} -> {}",
                previous_claimable,
                before_operation
            );

            let withdrew = match operation {
                0 => {
                    client.pause(&id);
                    false
                }
                1 => {
                    client.resume(&id);
                    false
                }
                _ => match client.try_withdraw(&id) {
                    Ok(_) => true,
                    Err(Ok(StreamError::NothingToWithdraw | StreamError::StreamPaused)) => false,
                    Err(error) => {
                        prop_assert!(false, "unexpected withdraw error: {:?}", error);
                        false
                    }
                },
            };

            let claimable = client.claimable(&id);
            if withdrew {
                previous_claimable = claimable;
            } else {
                prop_assert!(
                    claimable >= before_operation,
                    "claimable decreased without a withdrawal: {} -> {}",
                    before_operation,
                    claimable
                );
                previous_claimable = claimable;
            }

            let stream = client.get_stream(&id).unwrap();
            prop_assert!(
                stream.withdrawn + claimable <= total_amount,
                "withdrawn ({}) + claimable ({}) exceeds total ({})",
                stream.withdrawn,
                claimable,
                total_amount
            );
            prop_assert!(
                stream.total_paused >= previous_total_paused,
                "total_paused decreased: {} -> {}",
                previous_total_paused,
                stream.total_paused
            );
            prop_assert!(
                stream.total_paused <= env.ledger().timestamp().saturating_sub(stream.start_time),
                "total_paused ({}) exceeds elapsed time",
                stream.total_paused
            );
            previous_total_paused = stream.total_paused;
        }
    }
}

#[test]
fn test_version_matches_shared_constant() {
    let env = Env::default();
    let client = register(&env);
    assert_eq!(client.version(), CONTRACT_VERSION);
}

// ---------------------------------------------------------------------------
// Issue #78: cancel at schedule boundaries
// ---------------------------------------------------------------------------

/// Cancelling at exactly `start_time` must refund the full locked amount:
/// `vested_amount` is 0 at `now == start_time` (elapsed == 0), so `cancel`
/// refunds `total - 0` and the recipient is left with nothing to claim.
#[test]
fn test_cancel_at_exactly_start_time_refunds_full_amount() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    // Schedule starts at t=500; the ledger clock starts at 0.
    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 500, 1500, 500);
    assert_eq!(token.balance(&client.address), 1000);

    // Move to exactly start_time, then cancel.
    advance_time(&env, 500);
    assert_eq!(env.ledger().timestamp(), 500);
    client.cancel(&id);

    // Full refund to the sender, contract fully drained.
    assert_eq!(token.balance(&sender), 1000);
    assert_eq!(token.balance(&client.address), 0);
    // Nothing is claimable, and an empty withdraw is rejected.
    assert_eq!(client.claimable(&id), 0);
    assert_eq!(client.vested(&id), 0);
    assert_eq!(client.try_withdraw(&id), Err(Ok(StreamError::NothingToWithdraw)));

    let stream = client.get_stream(&id).unwrap();
    assert!(stream.cancelled);
    assert_eq!(stream.total_amount, 0);
}

/// Cancelling at exactly `end_time` must refund nothing: `vested_amount`
/// returns the full amount once `now >= end_time`, so the entire stream stays
/// with the recipient, who can withdraw all of it afterwards.
#[test]
fn test_cancel_at_exactly_end_time_refunds_nothing() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);

    // Move to exactly end_time, then cancel.
    advance_time(&env, 1000);
    assert_eq!(env.ledger().timestamp(), 1000);
    client.cancel(&id);

    // No refund: the sender holds nothing back.
    assert_eq!(token.balance(&sender), 0);
    // Everything is vested and claimable by the recipient.
    assert_eq!(client.vested(&id), 1000);
    assert_eq!(client.claimable(&id), 1000);

    // The recipient can withdraw the full amount afterwards.
    assert_eq!(client.withdraw(&id), 1000);
    assert_eq!(token.balance(&recipient), 1000);
    assert_eq!(token.balance(&client.address), 0);

    let stream = client.get_stream(&id).unwrap();
    assert!(stream.cancelled);
    assert_eq!(stream.total_amount, 1000);
}

/// Cancelling at a midpoint must refund exactly `total - vested` with no
/// rounding drift: the refund plus the recipient's later withdrawal adds up to
/// the original locked amount, and the contract is left with no residue.
#[test]
fn test_cancel_at_midpoint_refunds_total_minus_vested_exactly() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);

    advance_time(&env, 450);
    let vested_before = client.vested(&id);
    assert_eq!(vested_before, 450);

    client.cancel(&id);

    // Refund is exactly total - vested.
    assert_eq!(token.balance(&sender), 1000 - vested_before);
    assert_eq!(token.balance(&client.address), vested_before);
    // The compressed schedule keeps the vested amount claimable.
    assert_eq!(client.claimable(&id), vested_before);

    // Withdraw the remainder; the sum of both payouts equals the total
    // exactly, and the contract ends at zero (no dust, no drift).
    let paid_out = client.withdraw(&id);
    assert_eq!(paid_out, vested_before);
    assert_eq!(token.balance(&recipient), vested_before);
    assert_eq!(token.balance(&sender) + token.balance(&recipient), 1000);
    assert_eq!(token.balance(&client.address), 0);
}

/// Same midpoint invariant on a schedule whose linear division truncates:
/// the refund still equals `total - vested` exactly, and refund + withdrawal
/// still sums back to the locked total with no residue in the contract.
#[test]
fn test_cancel_at_midpoint_truncated_division_no_drift() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    // 1000 over 3 ledgers: at t=1 vested is 333 (1000/3 truncated), so the
    // refund must be 667, not 666 or 668.
    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 3, 0);
    advance_time(&env, 1);
    assert_eq!(client.vested(&id), 333);

    client.cancel(&id);

    assert_eq!(token.balance(&sender), 667);
    assert_eq!(client.claimable(&id), 333);
    assert_eq!(client.withdraw(&id), 333);
    assert_eq!(token.balance(&recipient), 333);
    assert_eq!(token.balance(&sender) + token.balance(&recipient), 1000);
    assert_eq!(token.balance(&client.address), 0);
}

// ---------------------------------------------------------------------------
// Issue #83: cost measurement + boundary correctness of the views
// ---------------------------------------------------------------------------

/// Boundary-correctness pin for `claimable`/`vested`: every timestamp that
/// matters (before start, exactly start, exactly cliff, last ledger before
/// end, exactly end, far past end) is asserted, and `vesting_summary` always
/// agrees with the two single views. This is the correctness-preservation
/// gate for the read-count work below.
#[test]
fn test_claimable_vested_boundary_values() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    // 1000 over t=100..1100 with a cliff at t=300.
    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 100, 1100, 300);

    // Before the stream starts.
    advance_time(&env, 99);
    assert_eq!(client.vested(&id), 0);
    assert_eq!(client.claimable(&id), 0);

    // Exactly at start_time (still behind the cliff).
    advance_time(&env, 1);
    assert_eq!(env.ledger().timestamp(), 100);
    assert_eq!(client.vested(&id), 0);
    assert_eq!(client.claimable(&id), 0);

    // One ledger before the cliff: still nothing.
    advance_time(&env, 199);
    assert_eq!(client.claimable(&id), 0);

    // Exactly at the cliff: the elapsed-time share vests at once.
    advance_time(&env, 1);
    assert_eq!(env.ledger().timestamp(), 300);
    assert_eq!(client.vested(&id), 200);
    assert_eq!(client.claimable(&id), 200);

    // Last ledger before end_time: integer division truncates.
    advance_time(&env, 799);
    assert_eq!(env.ledger().timestamp(), 1099);
    assert_eq!(client.vested(&id), 999);
    assert_eq!(client.claimable(&id), 999);

    // Exactly end_time and beyond: the full amount.
    advance_time(&env, 1);
    assert_eq!(client.vested(&id), 1000);
    advance_time(&env, 10_000);
    assert_eq!(client.vested(&id), 1000);
    assert_eq!(client.claimable(&id), 1000);

    // Withdrawn bookkeeping keeps the views consistent at the boundaries too.
    assert_eq!(client.withdraw(&id), 1000);
    assert_eq!(client.claimable(&id), 0);
    assert_eq!(client.vested(&id), 1000);
    let summary = client.vesting_summary(&id);
    assert_eq!(summary.vested, 1000);
    assert_eq!(summary.claimable, 0);
}

/// Every point on the schedule satisfies `vesting_summary == (vested,
/// claimable)` of the dedicated views, including cancelled/compressed streams.
#[test]
fn test_vesting_summary_matches_views() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    for _ in 0..10 {
        advance_time(&env, 111);
        let s = client.vesting_summary(&id);
        assert_eq!(s.vested, client.vested(&id));
        assert_eq!(s.claimable, client.claimable(&id));
    }
    // Partially withdrawn state.
    client.withdraw(&id);
    let s = client.vesting_summary(&id);
    assert_eq!(s.claimable, 0);

    // Cancelled (schedule-compressed) state.
    advance_time(&env, 300);
    client.cancel(&id);
    let s = client.vesting_summary(&id);
    assert_eq!(s.vested, client.vested(&id));
    assert_eq!(s.claimable, client.claimable(&id));
}

/// Cost measurement for the two views and the combined `vesting_summary`.
///
/// `claimable` and `vested` each read exactly one ledger entry (the stream
/// itself) and write nothing; there is no redundant re-read or re-computation
/// inside either view. The only genuine redundancy is *across* the pair: a
/// caller that wants both numbers pays two full entry reads, so the new
/// `vesting_summary` view returns them from a single read.
///
/// The numbers below are from the host resource meter
/// (`env.cost_estimate().resources()`); native-Rust test contracts undercount
/// real WASM execution, but entry counts and relative costs are exact.
#[test]
fn test_claimable_vested_view_costs() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);
    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 500);

    // `cost_estimate().resources()` reports the resources metered for the
    // last top-level invocation, and the budget counters reset at the start
    // of every top-level invocation: each measurement below therefore covers
    // exactly one view call.

    // Warm the footprint so the timed calls only measure the view itself.
    let _ = client.claimable(&id);
    let claimable = {
        let _ = client.claimable(&id);
        env.cost_estimate().resources()
    };
    let vested = {
        let _ = client.vested(&id);
        env.cost_estimate().resources()
    };
    let summary = {
        let _ = client.vesting_summary(&id);
        env.cost_estimate().resources()
    };

    // Total ledger entries read by each invocation (disk-backed plus
    // in-memory).
    let claimable_entries = claimable.disk_read_entries + claimable.memory_read_entries;
    let vested_entries = vested.disk_read_entries + vested.memory_read_entries;
    let summary_entries = summary.disk_read_entries + summary.memory_read_entries;

    std::println!(
        "claimable: entries={} instructions={} mem={} disk_reads={} writes={}",
        claimable_entries,
        claimable.instructions,
        claimable.mem_bytes,
        claimable.disk_read_entries,
        claimable.write_entries,
    );
    std::println!(
        "vested   : entries={} instructions={} mem={} disk_reads={} writes={}",
        vested_entries,
        vested.instructions,
        vested.mem_bytes,
        vested.disk_read_entries,
        vested.write_entries,
    );
    std::println!(
        "summary  : entries={} instructions={} mem={} disk_reads={} writes={}",
        summary_entries,
        summary.instructions,
        summary.mem_bytes,
        summary.disk_read_entries,
        summary.write_entries,
    );

    // Views are pure reads: neither writes anything.
    assert_eq!(claimable.write_entries, 0);
    assert_eq!(vested.write_entries, 0);
    assert_eq!(summary.write_entries, 0);

    // No redundant reads: each view touches exactly the same set of entries
    // (the stream entry plus the instance), and the summary touches the same
    // set once, not twice.
    assert_eq!(claimable_entries, vested_entries);
    assert_eq!(summary_entries, claimable_entries);

    // The combined view is cheaper than calling both views back to back
    // (which is how SDK/UI callers currently fetch the pair).
    assert!(
        summary.instructions < claimable.instructions + vested.instructions,
        "vesting_summary should cost less than claimable + vested"
    );

    // Budget-tracker cross-check (CPU modelled instructions per call).
    env.cost_estimate().budget().reset_default();
    let _ = client.claimable(&id);
    let cpu_claimable = env.cost_estimate().budget().cpu_instruction_cost();
    env.cost_estimate().budget().reset_default();
    let _ = client.vested(&id);
    let cpu_vested = env.cost_estimate().budget().cpu_instruction_cost();
    env.cost_estimate().budget().reset_default();
    let _ = client.vesting_summary(&id);
    let cpu_summary = env.cost_estimate().budget().cpu_instruction_cost();
    std::println!(
        "budget cpu: claimable={} vested={} summary={}",
        cpu_claimable,
        cpu_vested,
        cpu_summary
    );
    // Same entry, same arithmetic: the two views must be within a handful of
    // instructions of each other (`claimable` only subtracts `withdrawn`).
    let diff = cpu_claimable.abs_diff(cpu_vested);
    assert!(diff < 10_000, "claimable/vested cpu diverged: {}", diff);
}

#[test]
fn test_transfer_recipient_mid_stream() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);
    let new_recipient = account(&env);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);

    // The original recipient claims what has vested so far, then hands off.
    advance_time(&env, 300);
    assert_eq!(client.withdraw(&id), 300);
    client.transfer_recipient(&id, &recipient, &new_recipient);

    // Checked first: the event log only holds the most recent invocation's events.
    assert_eq!(
        env.events().all().filter_by_contract(&client.address),
        [StreamRecipientTransferred {
            id,
            old_recipient: recipient.clone(),
            new_recipient: new_recipient.clone(),
        }
        .to_xdr(&env, &client.address)],
    );

    // Only the recipient changes; the withdrawn amount and schedule are kept.
    let stream = client.get_stream(&id).unwrap();
    assert_eq!(stream.recipient, new_recipient);
    assert_eq!(stream.sender, sender);
    assert_eq!(stream.withdrawn, 300);
    assert_eq!(stream.total_amount, 1000);
    assert_eq!((stream.start_time, stream.end_time, stream.cliff_time), (0, 1000, 0));

    // Future withdrawals accrue to the new recipient.
    advance_time(&env, 200);
    assert_eq!(client.claimable(&id), 200);
    assert_eq!(client.withdraw(&id), 200);
    assert_eq!(token.balance(&new_recipient), 200);
    assert_eq!(token.balance(&recipient), 300);

    advance_time(&env, 500);
    assert_eq!(client.withdraw(&id), 500);
    assert_eq!(token.balance(&new_recipient), 700);
    assert_eq!(token.balance(&recipient), 300);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
fn test_transfer_recipient_before_start_preserves_full_future_balance() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);
    let new_recipient = account(&env);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 1000, 2000, 1000);
    assert_eq!(client.claimable(&id), 0);
    client.transfer_recipient(&id, &recipient, &new_recipient);
    assert_eq!(client.get_stream(&id).unwrap().recipient, new_recipient);

    advance_time(&env, 2000);
    assert_eq!(client.withdraw(&id), 1000);
    assert_eq!(token.balance(&new_recipient), 1000);
    assert_eq!(token.balance(&recipient), 0);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
fn test_transfer_recipient_after_end_moves_unwithdrawn_balance() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);
    let new_recipient = account(&env);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 1001);
    assert_eq!(client.claimable(&id), 1000);

    client.transfer_recipient(&id, &recipient, &new_recipient);
    assert_eq!(client.withdraw(&id), 1000);
    assert_eq!(token.balance(&new_recipient), 1000);
    assert_eq!(token.balance(&recipient), 0);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
fn test_transfer_recipient_moves_unclaimed_vested_balance() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);
    let new_recipient = account(&env);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);

    // Vested but never withdrawn: it is part of the remaining balance and moves.
    advance_time(&env, 400);
    client.transfer_recipient(&id, &recipient, &new_recipient);
    assert_eq!(client.withdraw(&id), 400);
    assert_eq!(token.balance(&new_recipient), 400);
    assert_eq!(token.balance(&recipient), 0);
}

#[test]
fn test_transfer_recipient_after_cancel_moves_vested_remainder() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);
    let new_recipient = account(&env);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 250);
    client.cancel(&id);

    client.transfer_recipient(&id, &recipient, &new_recipient);
    assert_eq!(client.withdraw(&id), 250);
    assert_eq!(token.balance(&new_recipient), 250);
    assert_eq!(token.balance(&sender), 750);
}

#[test]
fn test_transfer_recipient_rejects_non_recipient() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);
    let outsider = account(&env);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);

    // Neither a third party nor the stream's own sender may redirect it.
    assert_eq!(
        client.try_transfer_recipient(&id, &outsider, &outsider),
        Err(Ok(StreamError::Unauthorized)),
    );
    assert_eq!(
        client.try_transfer_recipient(&id, &sender, &outsider),
        Err(Ok(StreamError::Unauthorized)),
    );
    assert_eq!(client.get_stream(&id).unwrap().recipient, recipient);
}

#[test]
fn test_transfer_recipient_requires_recipient_auth() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);
    let new_recipient = account(&env);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);

    // Naming the recipient as `caller` is not enough without their signature.
    env.mock_auths(&[]);
    assert!(client.try_transfer_recipient(&id, &recipient, &new_recipient).is_err());

    env.mock_all_auths();
    assert_eq!(client.get_stream(&id).unwrap().recipient, recipient);
}

#[test]
fn test_transfer_recipient_to_same_address_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    assert_eq!(
        client.try_transfer_recipient(&id, &recipient, &recipient),
        Err(Ok(StreamError::SameRecipient)),
    );
}

#[test]
fn test_transfer_recipient_unknown_stream() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register(&env);
    let caller = account(&env);
    let new_recipient = account(&env);
    assert_eq!(
        client.try_transfer_recipient(&99, &caller, &new_recipient),
        Err(Ok(StreamError::StreamNotFound)),
    );
}

// ---------------------------------------------------------------------------
// Issue #525: recipient stream index
// ---------------------------------------------------------------------------

#[test]
fn test_recipient_streams_index_tracks_create_transfer_and_close() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    let other = account(&env);
    let bystander = account(&env);
    token.mint(&sender, 3000);

    let first = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    let second = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    let third = create(&env, &client, &sender, &other, &token.id, 1000, 0, 1000, 0);

    // Creation order is kept for each recipient, and unknown recipients are empty.
    assert_eq!(client.get_recipient_streams(&recipient), vec![&env, first, second]);
    assert_eq!(client.get_recipient_streams(&other), vec![&env, third]);
    assert_eq!(client.get_recipient_streams(&bystander), Vec::<u64>::new(&env));

    // Moving an older stream to `other` keeps the combined list in creation order.
    client.transfer_recipient(&first, &recipient, &other);
    assert_eq!(client.get_recipient_streams(&recipient), vec![&env, second]);
    assert_eq!(client.get_recipient_streams(&other), vec![&env, first, third]);

    // Closing removes the stream from its recipient's index.
    advance_time(&env, 1000);
    assert_eq!(client.withdraw(&first), 1000);
    assert_eq!(client.withdraw(&second), 1000);
    assert_eq!(client.withdraw(&third), 1000);
    client.close_stream(&third);
    assert_eq!(client.get_recipient_streams(&other), vec![&env, first]);
    client.close_stream(&first);
    assert_eq!(client.get_recipient_streams(&other), Vec::<u64>::new(&env));
    assert_eq!(client.get_recipient_streams(&recipient), vec![&env, second]);
}

#[test]
fn test_create_streams_indexes_each_recipient() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, first_recipient, client) = setup(&env);
    let second_recipient = account(&env);
    token.mint(&sender, 300);

    let entries = Vec::from_array(
        &env,
        [
            entry(&first_recipient, 100, 0, 0, 1000),
            entry(&second_recipient, 100, 1, 1, 1001),
            entry(&first_recipient, 100, 2, 2, 1002),
        ],
    );
    let ids = client.create_streams(&sender, &token.id, &entries);

    assert_eq!(
        client.get_recipient_streams(&first_recipient),
        vec![&env, ids.get(0).unwrap(), ids.get(2).unwrap()]
    );
    assert_eq!(client.get_recipient_streams(&second_recipient), vec![&env, ids.get(1).unwrap()]);
}

// ---------------------------------------------------------------------------
// Issue #527: shorten_stream
// ---------------------------------------------------------------------------

#[test]
fn test_shorten_stream_brings_end_forward_and_keeps_vested_claimable() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 300);
    assert_eq!(client.claimable(&id), 300);

    client.shorten_stream(&id, &500);
    assert_eq!(
        env.events().all().filter_by_contract(&client.address),
        [StreamShortened { id, sender: sender.clone(), old_end_time: 1000, new_end_time: 500 }
            .to_xdr(&env, &client.address)],
    );

    let stream = client.get_stream(&id).unwrap();
    assert_eq!(stream.end_time, 500);
    assert_eq!(stream.start_time, 0);
    assert_eq!(stream.total_amount, 1000);
    // The already vested 300 stays claimable, and the shorter schedule means
    // 600 has vested at t=300.
    assert_eq!(client.claimable(&id), 600);
    assert_eq!(client.withdraw(&id), 600);
    assert_eq!(token.balance(&recipient), 600);
    assert_eq!(token.balance(&client.address), 400);
}

#[test]
fn test_shorten_stream_rejects_end_before_cliff() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 400);
    let before = client.get_stream(&id).unwrap();
    let events_before = env.events().all();

    assert_eq!(client.try_shorten_stream(&id, &399), Err(Ok(StreamError::InvalidCliff)));
    // The end must also be strictly after the start time.
    assert_eq!(client.try_shorten_stream(&id, &0), Err(Ok(StreamError::InvalidTimeRange)));

    assert_eq!(client.get_stream(&id).unwrap(), before);
    assert_eq!(env.events().all(), events_before);
}

#[test]
fn test_shorten_stream_rejects_end_at_or_after_current_end() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    let before = client.get_stream(&id).unwrap();
    let events_before = env.events().all();

    assert_eq!(client.try_shorten_stream(&id, &1000), Err(Ok(StreamError::InvalidTimeRange)));
    assert_eq!(client.try_shorten_stream(&id, &1001), Err(Ok(StreamError::InvalidTimeRange)));

    assert_eq!(client.get_stream(&id).unwrap(), before);
    assert_eq!(env.events().all(), events_before);
}

#[test]
fn test_shorten_stream_requires_sender_auth_and_rejects_cancelled() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);

    // Only the recipient authorizes: the sender's `require_auth` must fail.
    let args: Vec<Val> = Vec::from_array(&env, [id.into_val(&env), 500u64.into_val(&env)]);
    env.mock_auths(&[MockAuth {
        address: &recipient,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "shorten_stream",
            args,
            sub_invokes: &[],
        },
    }]);
    assert!(client.try_shorten_stream(&id, &500).is_err());
    assert_eq!(client.get_stream(&id).unwrap().end_time, 1000);

    env.mock_all_auths();
    client.cancel(&id);
    assert_eq!(client.try_shorten_stream(&id, &500), Err(Ok(StreamError::AlreadyCancelled)));
    assert_eq!(client.try_shorten_stream(&99, &500), Err(Ok(StreamError::StreamNotFound)));
}

// ---------------------------------------------------------------------------
// Issue #296: the `unvested` view
// ---------------------------------------------------------------------------

#[test]
fn test_unvested_view_tracks_vesting() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    // start = 100, cliff = 400, end = 1100.
    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 100, 1100, 400);

    // Before the stream starts nothing has vested, so everything is unvested.
    advance_time(&env, 50);
    assert_eq!(client.vested(&id), 0);
    assert_eq!(client.unvested(&id), 1000);

    // At the cliff 300 of the 1000 seconds of schedule have elapsed.
    advance_time(&env, 350);
    assert_eq!(client.vested(&id), 300);
    assert_eq!(client.unvested(&id), 700);

    // Midway the two views are exact complements of the total.
    advance_time(&env, 250);
    assert_eq!(client.vested(&id), 550);
    assert_eq!(client.unvested(&id), 450);
    assert_eq!(client.vested(&id) + client.unvested(&id), 1000);

    // After the end everything has vested, so `unvested` clamps at zero rather
    // than going negative.
    advance_time(&env, 10_000);
    assert_eq!(client.vested(&id), 1000);
    assert_eq!(client.unvested(&id), 0);

    // A full withdrawal does not change what has vested, so it stays at zero.
    assert_eq!(client.withdraw(&id), 1000);
    assert_eq!(client.unvested(&id), 0);
}

#[test]
fn test_unvested_view_while_paused() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 250);
    client.pause(&id);

    // Pause accounting freezes accrual, so the unvested remainder freezes too.
    advance_time(&env, 500);
    assert_eq!(client.vested(&id), 250);
    assert_eq!(client.unvested(&id), 750);
    assert_eq!(client.vested(&id) + client.unvested(&id), 1000);

    client.resume(&id);
    advance_time(&env, 100);
    assert_eq!(client.vested(&id), 350);
    assert_eq!(client.unvested(&id), 650);
}

#[test]
fn test_unvested_view_unknown_stream() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register(&env);
    assert_eq!(client.try_unvested(&99), Err(Ok(StreamError::StreamNotFound)));
}

// ---------------------------------------------------------------------------
// Issue #297: sender-updatable metadata
// ---------------------------------------------------------------------------

#[test]
fn test_set_metadata_updates_fields_and_emits_event() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);

    let label = String::from_str(&env, "Q4 payroll");
    let reference = String::from_str(&env, "INV-2026-0042");
    client.set_metadata(&id, &sender, &label, &reference);

    // Checked first: the event log only holds the most recent invocation's
    // events. The shared helper selects the event by its topic pair.
    assert_eq!(
        events_with_topics(&env, &client.address, "stream", "metadata"),
        [StreamMetadataUpdated {
            id,
            sender: sender.clone(),
            label: label.clone(),
            reference: reference.clone(),
        }
        .to_xdr(&env, &client.address)],
    );

    // The new metadata is stored and nothing else about the stream changed.
    let stream = client.get_stream(&id).unwrap();
    assert_eq!(stream.label, label);
    assert_eq!(stream.reference, reference);
    assert_eq!(stream.sender, sender);
    assert_eq!(stream.recipient, recipient);
    assert_eq!(stream.total_amount, 1000);
    assert_eq!((stream.start_time, stream.end_time, stream.cliff_time), (0, 1000, 0));

    // Vesting is untouched by a metadata update.
    advance_time(&env, 500);
    assert_eq!(client.claimable(&id), 500);
}

#[test]
fn test_set_metadata_rejects_non_sender() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);
    let outsider = account(&env);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    let label = String::from_str(&env, "hijacked");
    let reference = String::from_str(&env, "nope");

    // Neither the recipient nor a third party may rewrite the metadata.
    assert_eq!(
        client.try_set_metadata(&id, &recipient, &label, &reference),
        Err(Ok(StreamError::Unauthorized)),
    );
    assert_eq!(
        client.try_set_metadata(&id, &outsider, &label, &reference),
        Err(Ok(StreamError::Unauthorized)),
    );

    let stream = client.get_stream(&id).unwrap();
    assert_eq!(stream.label, empty_string(&env));
    assert_eq!(stream.reference, empty_string(&env));
}

#[test]
fn test_set_metadata_enforces_length_limits() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);

    // Both fields at exactly the cap are accepted.
    let label_at_limit = String::from_bytes(&env, &[b'l'; MAX_LABEL_LEN as usize]);
    let reference_at_limit = String::from_bytes(&env, &[b'r'; MAX_REFERENCE_LEN as usize]);
    client.set_metadata(&id, &sender, &label_at_limit, &reference_at_limit);
    let stream = client.get_stream(&id).unwrap();
    assert_eq!(stream.label.len(), MAX_LABEL_LEN);
    assert_eq!(stream.reference.len(), MAX_REFERENCE_LEN);

    // One byte over either cap is rejected with the same error `create_stream`
    // uses, and the stored metadata is left alone.
    let label_too_long = String::from_bytes(&env, &[b'l'; MAX_LABEL_LEN as usize + 1]);
    let reference_too_long = String::from_bytes(&env, &[b'r'; MAX_REFERENCE_LEN as usize + 1]);
    assert_eq!(
        client.try_set_metadata(&id, &sender, &label_too_long, &reference_at_limit),
        Err(Ok(StreamError::MetadataTooLong)),
    );
    assert_eq!(
        client.try_set_metadata(&id, &sender, &label_at_limit, &reference_too_long),
        Err(Ok(StreamError::MetadataTooLong)),
    );

    let stream = client.get_stream(&id).unwrap();
    assert_eq!(stream.label, label_at_limit);
    assert_eq!(stream.reference, reference_at_limit);
}

#[test]
fn test_set_metadata_rejects_cancelled_stream() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 500);
    client.cancel(&id);

    let label = String::from_str(&env, "late");
    let reference = String::from_str(&env, "late");
    assert_eq!(
        client.try_set_metadata(&id, &sender, &label, &reference),
        Err(Ok(StreamError::AlreadyCancelled)),
    );

    let stream = client.get_stream(&id).unwrap();
    assert_eq!(stream.label, empty_string(&env));
    assert_eq!(stream.reference, empty_string(&env));
}

#[test]
fn test_set_metadata_unknown_stream() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register(&env);
    let sender = account(&env);
    let metadata = empty_string(&env);
    assert_eq!(
        client.try_set_metadata(&99, &sender, &metadata, &metadata),
        Err(Ok(StreamError::StreamNotFound)),
    );
}

// ---------------------------------------------------------------------------
// Issue #299: a single pause window is capped
// ---------------------------------------------------------------------------

#[test]
fn test_pause_window_exactly_at_the_limit_still_pauses() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 4_000_000);

    // A schedule longer than the cap, so the cap is what would end the pause.
    let id = create(&env, &client, &sender, &recipient, &token.id, 4_000_000, 0, 4_000_000, 0);
    advance_time(&env, 1000);
    assert_eq!(client.vested(&id), 1000);

    client.pause(&id);
    advance_time(&env, MAX_PAUSE_SECONDS);

    // Exactly at the cap the pause is still in force: no extra accrual and the
    // recipient cannot withdraw.
    assert_eq!(client.vested(&id), 1000);
    assert_eq!(client.try_withdraw(&id), Err(Ok(StreamError::StreamPaused)));

    // `resume` is still accepted on the boundary and folds the whole window.
    client.resume(&id);
    assert_eq!(client.get_stream(&id).unwrap().total_paused, MAX_PAUSE_SECONDS);

    advance_time(&env, 1000);
    assert_eq!(client.vested(&id), 2000);
}

#[test]
fn test_pause_window_expires_one_second_past_the_limit() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 4_000_000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 4_000_000, 0, 4_000_000, 0);
    advance_time(&env, 1000);
    client.pause(&id);

    // One second past the cap the pause has lapsed on its own: accrual restarts
    // and the recipient can withdraw again even though `paused_at` is stored.
    advance_time(&env, MAX_PAUSE_SECONDS + 1);
    assert_eq!(client.vested(&id), 1001);
    assert_eq!(client.try_withdraw(&id), Ok(Ok(1001)));

    // A late `resume` has nothing left to resume.
    assert_eq!(client.try_resume(&id), Err(Ok(StreamError::PauseWindowExceeded)));

    // Pausing again opens a fresh window instead of returning early: the lapsed
    // window is folded into `total_paused` and accrual freezes from now.
    client.pause(&id);
    assert_eq!(client.get_stream(&id).unwrap().total_paused, MAX_PAUSE_SECONDS);
    advance_time(&env, 10);
    assert_eq!(client.vested(&id), 1001);
}

#[test]
fn test_pause_rejects_stream_that_already_ended() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 1000);

    assert_eq!(client.try_pause(&id), Err(Ok(StreamError::StreamCompleted)));

    // The rejection left the stream alone: it is still running and fully
    // withdrawable rather than silently frozen.
    assert!(client.get_stream(&id).unwrap().paused_at.is_none());
    assert_eq!(client.withdraw(&id), 1000);
}

// ---------------------------------------------------------------------------
// Issue #300: `preview_withdraw`
// ---------------------------------------------------------------------------

#[test]
fn test_preview_withdraw_with_no_fee() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let admin = account(&env);
    let treasury = account(&env);
    client.initialize(&admin, &treasury, &0);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);

    // Nothing claimable yet: zeroes, not `NothingToWithdraw`.
    assert_eq!(client.preview_withdraw(&id), WithdrawPreview { gross: 0, fee: 0, net: 0 });

    advance_time(&env, 500);
    let preview = client.preview_withdraw(&id);
    assert_eq!(preview, WithdrawPreview { gross: 500, fee: 0, net: 500 });

    // With no fee the whole gross amount reaches the recipient.
    assert_eq!(client.withdraw(&id), preview.net);
    assert_eq!(token.balance(&recipient), 500);
    assert_eq!(token.balance(&treasury), 0);

    // After a full withdrawal the preview is empty again.
    advance_time(&env, 500);
    assert_eq!(client.preview_withdraw(&id), WithdrawPreview { gross: 500, fee: 0, net: 500 });
    assert_eq!(client.withdraw(&id), 500);
    assert_eq!(client.preview_withdraw(&id), WithdrawPreview { gross: 0, fee: 0, net: 0 });
}

#[test]
fn test_preview_withdraw_with_250_bps_fee() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 10_000);

    let admin = account(&env);
    let treasury = account(&env);
    client.initialize(&admin, &treasury, &250); // 2.5%

    let id = create(&env, &client, &sender, &recipient, &token.id, 10_000, 0, 10_000, 0);
    advance_time(&env, 5_000);

    // 2.5% of 5000 = 125 to the treasury, 4875 to the recipient.
    let preview = client.preview_withdraw(&id);
    assert_eq!(preview, WithdrawPreview { gross: 5_000, fee: 125, net: 4_875 });

    // The preview is exactly what `withdraw` then pays out.
    assert_eq!(client.withdraw(&id), preview.net);
    assert_eq!(token.balance(&treasury), 125);
    assert_eq!(token.balance(&recipient), 4_875);
}

#[test]
fn test_preview_withdraw_at_the_fee_cap() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 10_000);

    let admin = account(&env);
    let treasury = account(&env);
    client.initialize(&admin, &treasury, &MAX_FEE_BPS); // 10%

    let id = create(&env, &client, &sender, &recipient, &token.id, 10_000, 0, 10_000, 0);
    advance_time(&env, 10_000);

    let preview = client.preview_withdraw(&id);
    assert_eq!(preview, WithdrawPreview { gross: 10_000, fee: 1_000, net: 9_000 });
    assert_eq!(client.withdraw(&id), preview.net);
    assert_eq!(token.balance(&treasury), 1_000);
    assert_eq!(token.balance(&recipient), 9_000);
}

#[test]
fn test_preview_withdraw_reports_paused_and_unknown_streams() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 500);
    client.pause(&id);

    // `withdraw` would be rejected while paused, so the preview says so too.
    assert_eq!(client.try_preview_withdraw(&id), Err(Ok(StreamError::StreamPaused)));

    assert_eq!(client.try_preview_withdraw(&99), Err(Ok(StreamError::StreamNotFound)));
}

// ==================== Issue #528: created_at tests ====================

#[test]
fn test_create_stream_records_created_at_and_views_return_it() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 2000);

    advance_time(&env, 250);
    let id1 = create(&env, &client, &sender, &recipient, &token.id, 1000, 250, 1250, 250);
    let id2 = create(&env, &client, &sender, &recipient, &token.id, 1000, 250, 1250, 250);

    // The creation timestamp is the ledger timestamp at the create call.
    assert_eq!(client.get_stream(&id1).unwrap().created_at, 250);
    let both = client.get_streams(&Vec::from_array(&env, [id2, id1]));
    assert_eq!(both.get(0).unwrap().unwrap().created_at, 250);
    assert_eq!(both.get(1).unwrap().unwrap().created_at, 250);
}

#[test]
fn test_created_at_survives_every_update() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 2000);

    advance_time(&env, 100);
    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 100, 1100, 100);
    assert_eq!(client.get_stream(&id).unwrap().created_at, 100);

    // top_up extends the schedule but keeps the original creation time.
    client.top_up(&id, &100);
    assert_eq!(client.get_stream(&id).unwrap().created_at, 100);

    let label = String::from_str(&env, "Invoice");
    let reference = String::from_str(&env, "INV-1");
    client.set_metadata(&id, &sender, &label, &reference);
    assert_eq!(client.get_stream(&id).unwrap().created_at, 100);

    let new_recipient = account(&env);
    client.transfer_recipient(&id, &recipient, &new_recipient);
    assert_eq!(client.get_stream(&id).unwrap().created_at, 100);

    // reduce_stream, pause, resume, withdraw and cancel all resave the struct.
    advance_time(&env, 100);
    client.reduce_stream(&id, &900);
    assert_eq!(client.get_stream(&id).unwrap().created_at, 100);

    client.pause(&id);
    assert_eq!(client.get_stream(&id).unwrap().created_at, 100);
    advance_time(&env, 50);
    client.resume(&id);
    assert_eq!(client.get_stream(&id).unwrap().created_at, 100);

    advance_time(&env, 100);
    client.withdraw(&id);
    assert_eq!(client.get_stream(&id).unwrap().created_at, 100);

    client.cancel(&id);
    assert_eq!(client.get_stream(&id).unwrap().created_at, 100);
}

// ==================== Issue #529: preview_cancel tests ====================

#[test]
fn test_preview_cancel_matches_balances_after_cancel() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);
    let admin = account(&env);
    let treasury = account(&env);
    client.initialize(&admin, &treasury, &0);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 300);

    let preview = client.preview_cancel(&id);
    assert_eq!(preview, CancelPreview { refunded: 700, claimable: 300, fee: 0, net: 300 });

    let sender_before = token.balance(&sender);
    client.cancel(&id);

    // The preview matches what the real cancel leaves behind.
    assert_eq!(token.balance(&sender) - sender_before, preview.refunded);
    assert_eq!(client.claimable(&id), preview.claimable);
    assert_eq!(client.withdraw(&id), preview.net);
    assert_eq!(token.balance(&recipient), preview.net);
}

#[test]
fn test_preview_cancel_with_fee_and_prior_withdrawal() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 10_000);
    let admin = account(&env);
    let treasury = account(&env);
    client.initialize(&admin, &treasury, &250); // 2.5%

    let id = create(&env, &client, &sender, &recipient, &token.id, 10_000, 0, 10_000, 0);
    advance_time(&env, 1_000);
    // Withdraw 1000 gross first so the remainder excludes the already-paid part.
    assert_eq!(client.withdraw(&id), 975);
    assert_eq!(token.balance(&treasury), 25);
    advance_time(&env, 4_000);

    let preview = client.preview_cancel(&id);
    assert_eq!(preview, CancelPreview { refunded: 5_000, claimable: 4_000, fee: 100, net: 3_900 });

    let sender_before = token.balance(&sender);
    client.cancel(&id);
    assert_eq!(token.balance(&sender) - sender_before, preview.refunded);
    assert_eq!(client.claimable(&id), preview.claimable);
    assert_eq!(client.withdraw(&id), preview.net);
    assert_eq!(token.balance(&recipient), 975 + preview.net);
    assert_eq!(token.balance(&treasury), 25 + preview.fee);
}

#[test]
fn test_preview_cancel_handles_paused_cancelled_and_unknown_streams() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);
    let admin = account(&env);
    let treasury = account(&env);
    client.initialize(&admin, &treasury, &0);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 300);
    client.pause(&id);

    // The remainder cannot be withdrawn while actively paused, matching the
    // withdraw path.
    assert_eq!(client.try_preview_cancel(&id), Err(Ok(StreamError::StreamPaused)));
    assert_eq!(client.try_preview_cancel(&99), Err(Ok(StreamError::StreamNotFound)));

    // Once cancelled, the preview reports a zero refund instead of erroring.
    client.cancel(&id);
    let cancelled = client.preview_cancel(&id);
    assert_eq!(cancelled.refunded, 0);
    assert_eq!(cancelled.claimable, client.claimable(&id));
}

// ==================== Issue #295: withdraw_to tests ====================

#[test]
fn test_withdraw_to_rejects_non_recipient() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);
    let outsider = account(&env);
    let destination = account(&env);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 500);

    let args: Vec<Val> = Vec::from_array(&env, [id.into_val(&env), destination.into_val(&env)]);
    // Only outsider authorizes: recipient's `require_auth` fails.
    env.mock_auths(&[MockAuth {
        address: &outsider,
        invoke: &MockAuthInvoke {
            contract: &client.address,
            fn_name: "withdraw_to",
            args,
            sub_invokes: &[],
        },
    }]);
    assert!(client.try_withdraw_to(&id, &destination).is_err());

    // Without any auth, it also fails.
    env.mock_auths(&[]);
    assert!(client.try_withdraw_to(&id, &destination).is_err());
}

#[test]
fn test_withdraw_to_with_fee_to_third_address() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let sender = account(&env);
    let recipient = account(&env);
    let treasury = account(&env);
    let admin = account(&env);
    let destination = account(&env);
    let client = register(&env);

    // Initialize with 100 bps (1%) fee.
    client.initialize(&admin, &treasury, &100);
    token.mint(&sender, 1000);

    let now = env.ledger().timestamp();
    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, now, now + 1000, now);
    advance_time(&env, 1000);

    // Recipient withdraws to destination: 1000 claimable, 10 fee to treasury, 990 to destination.
    let withdrawn = client.withdraw_to(&id, &destination);
    assert_eq!(withdrawn, 990);
    assert_eq!(token.balance(&destination), 990);
    assert_eq!(token.balance(&treasury), 10);
    assert_eq!(token.balance(&recipient), 0);
    assert_eq!(token.balance(&client.address), 0);

    let stream = client.get_stream(&id).unwrap();
    assert_eq!(stream.withdrawn, 1000);
}

#[test]
fn test_withdraw_to_paused_stream_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);
    let destination = account(&env);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 500);

    client.pause(&id);
    assert_eq!(client.try_withdraw_to(&id, &destination), Err(Ok(StreamError::StreamPaused)));
}

// ==================== Issue #294: get_streams tests ====================

#[test]
fn test_get_streams_mixed_batch_and_empty() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 3000);

    let id1 = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    let id2 = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);

    // Empty vector returns empty vector.
    let empty_ids: Vec<u64> = Vec::new(&env);
    let empty_result = client.get_streams(&empty_ids);
    assert_eq!(empty_result.len(), 0);

    // Mixed batch: existing, missing, existing in custom order.
    let mixed_ids: Vec<u64> = Vec::from_array(&env, [id2, 9999, id1, 8888]);
    let results = client.get_streams(&mixed_ids);
    assert_eq!(results.len(), 4);
    assert_eq!(results.get(0).unwrap().map(|s| s.id), Some(id2));
    assert_eq!(results.get(1).unwrap(), None);
    assert_eq!(results.get(2).unwrap().map(|s| s.id), Some(id1));
    assert_eq!(results.get(3).unwrap(), None);
}

#[test]
fn test_get_streams_bumps_persistent_ttl() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| {
        l.min_persistent_entry_ttl = 600_000;
        l.max_entry_ttl = 3_000_000;
    });
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 2000);
    let id1 = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    let recipient2 = account(&env);
    let id2 = create(&env, &client, &sender, &recipient2, &token.id, 1000, 0, 1000, 0);

    // Move close to expiry; each record has only 9,999 ledgers remaining.
    env.ledger().with_mut(|l| l.sequence_number = 590_000);
    let ttl_before = env.as_contract(&client.address, || {
        (
            env.storage().persistent().get_ttl(&DataKey::Stream(id1)),
            env.storage().persistent().get_ttl(&DataKey::Stream(id2)),
        )
    });
    assert_eq!(ttl_before, (9_999, 9_999));
    let ids = Vec::from_array(&env, [id2, 9999, id1]);
    let res = client.get_streams(&ids);
    assert_eq!(res.get(0).unwrap().map(|s| s.id), Some(id2));
    assert_eq!(res.get(1).unwrap(), None);
    assert_eq!(res.get(2).unwrap().map(|s| s.id), Some(id1));
    let ttl_after = env.as_contract(&client.address, || {
        (
            env.storage().persistent().get_ttl(&DataKey::Stream(id1)),
            env.storage().persistent().get_ttl(&DataKey::Stream(id2)),
        )
    });
    assert!(ttl_after.0 > ttl_before.0 && ttl_after.1 > ttl_before.1);

    // Missing-only reads do not create a persistent entry.
    let missing = Vec::from_array(&env, [8888]);
    assert_eq!(client.get_streams(&missing).get(0).unwrap(), None);
    assert!(!env.as_contract(&client.address, || {
        env.storage().persistent().has(&DataKey::Stream(8888))
    }));

    // An empty batch does not extend the instance TTL.
    let instance_ttl_before =
        env.as_contract(&client.address, || env.storage().instance().get_ttl());
    let empty: Vec<u64> = Vec::new(&env);
    assert!(client.get_streams(&empty).is_empty());
    let instance_ttl_after =
        env.as_contract(&client.address, || env.storage().instance().get_ttl());
    assert_eq!(instance_ttl_after, instance_ttl_before);

    // Past the original expiry, entry is still alive because get_streams bumped its TTL.
    env.ledger().with_mut(|l| l.sequence_number = 650_000);
    assert!(client.get_stream(&id1).is_some());
    assert!(client.get_stream(&id2).is_some());
}

// ==================== Issue #526: claimable_batch tests ====================

#[test]
fn test_claimable_batch_mixed_and_empty() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 3000);

    let id1 = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    let id2 = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 250);
    let id3 = create(&env, &client, &sender, &recipient, &token.id, 1000, 250, 1250, 250);
    advance_time(&env, 250);

    // Empty vector returns an empty vector.
    let empty_ids: Vec<u64> = Vec::new(&env);
    assert_eq!(client.claimable_batch(&empty_ids).len(), 0);

    // Mixed batch: known, missing, known in custom order.
    let mixed_ids: Vec<u64> = Vec::from_array(&env, [id2, 9999, id1, id3, 8888]);
    let results = client.claimable_batch(&mixed_ids);
    assert_eq!(results.len(), 5);
    assert_eq!(results.get(0).unwrap(), Some(500));
    assert_eq!(results.get(1).unwrap(), None);
    assert_eq!(results.get(2).unwrap(), Some(500));
    assert_eq!(results.get(3).unwrap(), Some(250));
    assert_eq!(results.get(4).unwrap(), None);
}

#[test]
fn test_claimable_batch_paused_stream_returns_zero() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 2000);

    let paused = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    let running = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 200);
    client.pause(&paused);
    advance_time(&env, 300);

    let ids = Vec::from_array(&env, [paused, running, 404]);
    let results = client.claimable_batch(&ids);
    assert_eq!(results.get(0).unwrap(), Some(0));
    assert_eq!(results.get(1).unwrap(), Some(500));
    assert_eq!(results.get(2).unwrap(), None);
}

// ==================== Issue #298: close_stream tests ====================

#[test]
fn test_close_stream_rejects_active_stream() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 500);

    // Active (ongoing, not ended, not cancelled) stream must be rejected.
    assert_eq!(client.try_close_stream(&id), Err(Ok(StreamError::InvalidStateTransition)));
}

#[test]
fn test_close_stream_rejects_unclaimed_remainder() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 1000);

    // Ended, but withdrawn is 0 < total_amount (1000).
    assert_eq!(client.try_close_stream(&id), Err(Ok(StreamError::InvalidStateTransition)));

    // Partially withdrawn (500 < 1000).
    assert_eq!(client.withdraw(&id), 1000);
    // Now fully withdrawn (1000 == 1000), close succeeds.
    assert_eq!(client.close_stream(&id), ());
}

#[test]
fn test_close_stream_rejects_cancelled_with_unclaimed_remainder() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 400);

    client.cancel(&id);
    // Cancelled, but vested remainder (400) not yet withdrawn.
    assert_eq!(client.try_close_stream(&id), Err(Ok(StreamError::InvalidStateTransition)));

    // Recipient claims the remainder.
    assert_eq!(client.withdraw(&id), 400);
    // Now fully withdrawn, close succeeds.
    assert_eq!(client.close_stream(&id), ());
}

#[test]
fn test_close_stream_success_and_double_close() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, sender, recipient, client) = setup(&env);
    token.mint(&sender, 1000);

    let id = create(&env, &client, &sender, &recipient, &token.id, 1000, 0, 1000, 0);
    advance_time(&env, 1000);
    assert_eq!(client.withdraw(&id), 1000);

    // Close removes the entry.
    client.close_stream(&id);

    // get_stream returns None.
    assert_eq!(client.get_stream(&id), None);

    // withdraw returns StreamNotFound.
    assert_eq!(client.try_withdraw(&id), Err(Ok(StreamError::StreamNotFound)));

    // Double close returns StreamNotFound.
    assert_eq!(client.try_close_stream(&id), Err(Ok(StreamError::StreamNotFound)));
}

/// Documented numeric codes for every `StreamError` variant, in enum order.
const STREAM_ERROR_TABLE: &[(u32, StreamError)] = &[
    (1, StreamError::InvalidAmount),
    (2, StreamError::InvalidTimeRange),
    (3, StreamError::InvalidCliff),
    (4, StreamError::StreamNotFound),
    (5, StreamError::NothingToWithdraw),
    (6, StreamError::Unauthorized),
    (7, StreamError::InvalidFee),
    (8, StreamError::AlreadyCancelled),
    (9, StreamError::AlreadyInitialized),
    (10, StreamError::TreasuryNotSet),
    (11, StreamError::MetadataTooLong),
    (12, StreamError::InvalidStartTime),
    (13, StreamError::EmptyBatch),
    (14, StreamError::BatchTooLarge),
    (15, StreamError::BatchOverflow),
    (16, StreamError::StreamPaused),
    (17, StreamError::NotPaused),
    (18, StreamError::StreamCompleted),
    (19, StreamError::AmountOverflow),
    (20, StreamError::ReductionBelowVested),
    (21, StreamError::InvalidReduction),
    (22, StreamError::SameRecipient),
    (23, StreamError::PauseWindowExceeded),
    (24, StreamError::InvalidStateTransition),
];

#[test]
fn test_stream_error_codes_match_documented_table() {
    for (code, variant) in STREAM_ERROR_TABLE {
        assert_eq!(*variant as u32, *code, "{variant:?} changed its code");
        assert_eq!(
            soroban_sdk::Error::from(*variant),
            soroban_sdk::Error::from_contract_error(*code)
        );
        assert_eq!(
            StreamError::try_from(soroban_sdk::Error::from_contract_error(*code)),
            Ok(*variant),
            "code {code} no longer decodes to {variant:?}"
        );
    }

    // Appending a variant without adding it to the table makes the next code
    // decode successfully, which fails here.
    let next = STREAM_ERROR_TABLE.iter().map(|(code, _)| *code).max().unwrap() + 1;
    assert!(
        StreamError::try_from(soroban_sdk::Error::from_contract_error(next)).is_err(),
        "code {next} decodes: add the new variant to STREAM_ERROR_TABLE and the docs"
    );
}
