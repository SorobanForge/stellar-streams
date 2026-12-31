#![cfg(test)]
#![allow(elided_lifetimes_in_paths, mismatched_lifetime_syntaxes)]
use super::*;
use soroban_sdk::{
    testutils::{
        storage::{Instance as _, Persistent as _},
        Ledger,
    },
    vec, Env, Event, IntoVal,
};

#[path = "../../test-support/test_support.rs"]
mod support;
use support::{account, events_with_topics, reentry_rejected, HostileToken, TestToken};

fn register(env: &Env) -> SplitsContractClient<'_> {
    SplitsContractClient::new(env, &env.register(SplitsContract, ()))
}

#[test]
fn test_create_and_distribute() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    let creator = account(&env);
    let a = account(&env);
    let b = account(&env);

    // 75 / 25 split.
    let id =
        client.create_split(&creator, &vec![&env, a.clone(), b.clone()], &vec![&env, 3u32, 1u32]);
    assert_eq!(id, 1);

    client.distribute(&id, &payer, &token.id, &1000);
    assert_eq!(token.balance(&a), 750);
    assert_eq!(token.balance(&b), 250);
    assert_eq!(token.balance(&payer), 0);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
fn test_rounding_dust_goes_to_last_recipient() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    token.mint(&payer, 100);
    let client = register(&env);

    let creator = account(&env);
    let a = account(&env);
    let b = account(&env);
    let c = account(&env);

    // Equal thirds of 100 -> 33, 33, 34.
    let id = client.create_split(
        &creator,
        &vec![&env, a.clone(), b.clone(), c.clone()],
        &vec![&env, 1u32, 1u32, 1u32],
    );
    client.distribute(&id, &payer, &token.id, &100);

    assert_eq!(token.balance(&a), 33);
    assert_eq!(token.balance(&b), 33);
    assert_eq!(token.balance(&c), 34);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
fn test_recipient_share_matches_rounding_and_last_recipient_dust() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register(&env);
    let creator = account(&env);
    let a = account(&env);
    let b = account(&env);
    let c = account(&env);
    let id = client.create_split(&creator, &vec![&env, a, b, c], &vec![&env, 1u32, 1u32, 1u32]);

    // For amount 2 the first two recipients round down to zero. The final
    // recipient receives the full remainder, matching distribute's rule.
    assert_eq!(client.recipient_share(&id, &0, &2), 0);
    assert_eq!(client.recipient_share(&id, &1, &2), 0);
    assert_eq!(client.recipient_share(&id, &2, &2), 2);

    // For amount 100, the final recipient receives the extra unit of dust.
    assert_eq!(client.recipient_share(&id, &0, &100), 33);
    assert_eq!(client.recipient_share(&id, &1, &100), 33);
    assert_eq!(client.recipient_share(&id, &2, &100), 34);
}

#[test]
fn test_recipient_share_validations() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register(&env);
    let recipient = account(&env);
    let id = client.create_split(&account(&env), &vec![&env, recipient], &vec![&env, 1u32]);

    assert_eq!(
        client.try_recipient_share(&id, &1, &10),
        Err(Ok(SplitError::RecipientIndexOutOfBounds)),
    );
    assert_eq!(client.try_recipient_share(&id, &0, &0), Err(Ok(SplitError::InvalidAmount)),);
    assert_eq!(client.try_recipient_share(&99, &0, &10), Err(Ok(SplitError::SplitNotFound)),);
}

#[test]
fn test_update_shares_before_first_distribution() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);

    let creator = account(&env);
    let a = account(&env);
    let b = account(&env);
    let c = account(&env);

    // Start as 75 / 25, then fix the configuration before any money moves.
    let id =
        client.create_split(&creator, &vec![&env, a.clone(), b.clone()], &vec![&env, 3u32, 1u32]);
    client.update_shares(
        &id,
        &creator,
        &vec![&env, a.clone(), b.clone(), c.clone()],
        &vec![&env, 1u32, 1u32, 1u32],
    );

    let split = client.get_split(&id).unwrap();
    assert_eq!(split.recipients, vec![&env, a.clone(), b.clone(), c.clone()]);
    assert_eq!(split.shares, vec![&env, 1u32, 1u32, 1u32]);
    assert_eq!(split.total_shares, 3);
    assert!(!split.distributed);

    // The updated weights are the ones a distribution uses: 100 -> 33, 33, 34.
    client.distribute(&id, &payer, &token.id, &100);
    assert_eq!(token.balance(&a), 33);
    assert_eq!(token.balance(&b), 33);
    assert_eq!(token.balance(&c), 34);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
fn test_update_shares_validation_errors() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register(&env);
    let creator = account(&env);
    let other = account(&env);
    let a = account(&env);
    let b = account(&env);

    let id =
        client.create_split(&creator, &vec![&env, a.clone(), b.clone()], &vec![&env, 1u32, 1u32]);

    // Unknown split.
    assert_eq!(
        client.try_update_shares(&99, &creator, &vec![&env, a.clone()], &vec![&env, 1u32]),
        Err(Ok(SplitError::SplitNotFound)),
    );

    // Only the creator may rewrite the configuration.
    assert_eq!(
        client.try_update_shares(&id, &other, &vec![&env, a.clone()], &vec![&env, 1u32]),
        Err(Ok(SplitError::Unauthorized)),
    );

    // Empty recipients.
    assert_eq!(
        client.try_update_shares(&id, &creator, &vec![&env], &vec![&env]),
        Err(Ok(SplitError::EmptyRecipients)),
    );

    // Length mismatch.
    assert_eq!(
        client.try_update_shares(
            &id,
            &creator,
            &vec![&env, a.clone(), b.clone()],
            &vec![&env, 1u32]
        ),
        Err(Ok(SplitError::LengthMismatch)),
    );

    // Zero share.
    assert_eq!(
        client.try_update_shares(&id, &creator, &vec![&env, a.clone()], &vec![&env, 0u32]),
        Err(Ok(SplitError::InvalidShares)),
    );

    // Duplicate recipient.
    assert_eq!(
        client.try_update_shares(
            &id,
            &creator,
            &vec![&env, a.clone(), a.clone()],
            &vec![&env, 1u32, 1u32]
        ),
        Err(Ok(SplitError::DuplicateRecipient)),
    );

    // Share sum overflow.
    assert_eq!(
        client.try_update_shares(
            &id,
            &creator,
            &vec![&env, a.clone(), b.clone()],
            &vec![&env, u32::MAX, 1u32]
        ),
        Err(Ok(SplitError::ShareOverflow)),
    );

    // Every rejected update left the original configuration untouched.
    let split = client.get_split(&id).unwrap();
    assert_eq!(split.recipients, vec![&env, a, b]);
    assert_eq!(split.shares, vec![&env, 1u32, 1u32]);
    assert_eq!(split.total_shares, 2);
}

#[test]
fn test_update_shares_after_distribution_rejected() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    token.mint(&payer, 300);
    let client = register(&env);

    let creator = account(&env);
    let a = account(&env);
    let b = account(&env);
    let id =
        client.create_split(&creator, &vec![&env, a.clone(), b.clone()], &vec![&env, 3u32, 1u32]);

    client.distribute(&id, &payer, &token.id, &100);
    assert!(client.get_split(&id).unwrap().distributed);

    // The first distribution froze the configuration.
    assert_eq!(
        client.try_update_shares(&id, &creator, &vec![&env, a.clone()], &vec![&env, 1u32]),
        Err(Ok(SplitError::InvalidStateTransition)),
    );
    // Even a no-op rewrite of the same vectors is refused once distributed.
    assert_eq!(
        client.try_update_shares(&id, &creator, &vec![&env, a, b], &vec![&env, 3u32, 1u32]),
        Err(Ok(SplitError::InvalidStateTransition)),
    );
}

#[test]
fn test_preview_distribution_matches_distribute() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    token.mint(&payer, 200);
    let client = register(&env);

    let a = account(&env);
    let b = account(&env);
    let c = account(&env);
    let id = client.create_split(
        &account(&env),
        &vec![&env, a.clone(), b.clone(), c.clone()],
        &vec![&env, 1u32, 1u32, 1u32],
    );

    // The preview is aligned with `recipients` and matches the dust rule.
    assert_eq!(client.preview_distribution(&id, &100), vec![&env, 33i128, 33i128, 34i128]);
    let preview = client.preview_distribution(&id, &2);
    assert_eq!(preview, vec![&env, 0i128, 0i128, 2i128]);

    // The preview adds up to exactly the distributed amount.
    let preview = client.preview_distribution(&id, &7);
    let mut sum = 0;
    for portion in preview.iter() {
        sum += portion;
    }
    assert_eq!(sum, 7);

    // And every entry equals what a real distribution actually pays out.
    let preview = client.preview_distribution(&id, &100);
    client.distribute(&id, &payer, &token.id, &100);
    assert_eq!(preview.get(0).unwrap(), token.balance(&a));
    assert_eq!(preview.get(1).unwrap(), token.balance(&b));
    assert_eq!(preview.get(2).unwrap(), token.balance(&c));
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
fn test_preview_distribution_uses_updated_shares_and_validations() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register(&env);
    let creator = account(&env);
    let a = account(&env);
    let b = account(&env);
    let id =
        client.create_split(&creator, &vec![&env, a.clone(), b.clone()], &vec![&env, 3u32, 1u32]);
    assert_eq!(client.preview_distribution(&id, &1000), vec![&env, 750i128, 250i128]);

    // An update is reflected by the preview immediately.
    client.update_shares(&id, &creator, &vec![&env, a, b], &vec![&env, 1u32, 1u32]);
    assert_eq!(client.preview_distribution(&id, &1000), vec![&env, 500i128, 500i128]);

    assert_eq!(client.try_preview_distribution(&id, &0), Err(Ok(SplitError::InvalidAmount)),);
    assert_eq!(client.try_preview_distribution(&99, &10), Err(Ok(SplitError::SplitNotFound)),);
}

#[test]
fn test_invalid_splits() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register(&env);
    let creator = account(&env);
    let a = account(&env);
    let b = account(&env);

    // Empty recipients.
    assert_eq!(
        client.try_create_split(&creator, &vec![&env], &vec![&env]),
        Err(Ok(SplitError::EmptyRecipients)),
    );

    // Length mismatch (two recipients, one share).
    assert_eq!(
        client.try_create_split(&creator, &vec![&env, a.clone(), b.clone()], &vec![&env, 1u32]),
        Err(Ok(SplitError::LengthMismatch)),
    );

    // Zero share.
    assert_eq!(
        client.try_create_split(&creator, &vec![&env, a.clone()], &vec![&env, 0u32]),
        Err(Ok(SplitError::InvalidShares)),
    );

    // Duplicate recipient.
    assert_eq!(
        client.try_create_split(
            &creator,
            &vec![&env, a.clone(), a.clone()],
            &vec![&env, 1u32, 1u32]
        ),
        Err(Ok(SplitError::DuplicateRecipient)),
    );
}

#[test]
fn test_share_sum_overflow() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register(&env);
    let creator = account(&env);
    let a = account(&env);
    let b = account(&env);

    assert_eq!(
        client.try_create_split(
            &creator,
            &vec![&env, a.clone(), b.clone()],
            &vec![&env, u32::MAX, 1u32]
        ),
        Err(Ok(SplitError::ShareOverflow)),
    );

    // A sum of exactly u32::MAX is still supported.
    assert!(client
        .try_create_split(&creator, &vec![&env, a, b], &vec![&env, u32::MAX - 1, 1u32])
        .is_ok());
}

#[test]
fn test_distribute_validations() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    let client = register(&env);
    let creator = account(&env);
    let a = account(&env);

    let id = client.create_split(&creator, &vec![&env, a.clone()], &vec![&env, 1u32]);

    // Unknown split.
    assert_eq!(
        client.try_distribute(&99, &payer, &token.id, &10),
        Err(Ok(SplitError::SplitNotFound)),
    );

    // Negative amounts remain invalid; zero is a valid distribution that
    // freezes the split configuration without making a token transfer.
    assert_eq!(
        client.try_distribute(&id, &payer, &token.id, &-1),
        Err(Ok(SplitError::InvalidAmount)),
    );
}

#[test]
fn test_zero_distribution_freezes_original_configuration_without_moving_tokens() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);
    let creator = account(&env);
    let a = account(&env);
    let b = account(&env);
    let replacement = account(&env);
    let id =
        client.create_split(&creator, &vec![&env, a.clone(), b.clone()], &vec![&env, 3u32, 1u32]);

    client.distribute(&id, &payer, &token.id, &0);
    assert!(client.get_split(&id).unwrap().distributed);
    assert_eq!(token.balance(&payer), 1000);
    assert_eq!(token.balance(&a), 0);
    assert_eq!(token.balance(&b), 0);
    assert_eq!(token.balance(&replacement), 0);
    assert_eq!(token.balance(&client.address), 0);

    assert_eq!(
        client.try_update_shares(&id, &creator, &vec![&env, replacement.clone()], &vec![&env, 1]),
        Err(Ok(SplitError::InvalidStateTransition)),
    );
    let unchanged = client.get_split(&id).unwrap();
    assert_eq!(unchanged.recipients, vec![&env, a.clone(), b.clone()]);
    assert_eq!(unchanged.shares, vec![&env, 3u32, 1u32]);

    client.distribute(&id, &payer, &token.id, &1000);
    assert_eq!(token.balance(&a), 750);
    assert_eq!(token.balance(&b), 250);
    assert_eq!(token.balance(&replacement), 0);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
fn test_single_recipient_gets_everything() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    token.mint(&payer, 101);
    let client = register(&env);

    let creator = account(&env);
    let a = account(&env);
    let id = client.create_split(&creator, &vec![&env, a.clone()], &vec![&env, 7u32]);

    assert_eq!(client.recipient_share(&id, &0, &101), 101);
    client.distribute(&id, &payer, &token.id, &101);
    assert_eq!(token.balance(&a), 101);
    assert_eq!(token.balance(&payer), 0);
    assert_eq!(token.balance(&client.address), 0);

    let split = client.get_split(&id).unwrap();
    assert_eq!(split.total_shares, 7);
    assert_eq!(client.next_split_id(), 2);
}

#[test]
fn test_distribute_extends_split_ttl() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.max_entry_ttl = 6_000_000);
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    token.mint(&payer, 300);
    let client = register(&env);

    let a = account(&env);
    let id = client.create_split(&account(&env), &vec![&env, a.clone()], &vec![&env, 1u32]);

    // Close to the original expiry (created at ledger 0, limit 518_400),
    // distribute so the split and instance entries get bumped.
    env.ledger().with_mut(|l| l.sequence_number = 510_000);
    client.distribute(&id, &payer, &token.id, &100);

    // Past the original limit the split is still readable and distributable.
    env.ledger().with_mut(|l| l.sequence_number = 600_000);
    assert!(client.get_split(&id).is_some());
    client.distribute(&id, &payer, &token.id, &100);
    assert_eq!(token.balance(&a), 200);
}

#[test]
fn test_get_splits_preserves_order_handles_missing_and_bumps_each_ttl() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| {
        l.min_persistent_entry_ttl = 600_000;
        l.max_entry_ttl = 3_000_000;
    });
    let client = register(&env);
    let creator = account(&env);
    let recipient1 = account(&env);
    let recipient2 = account(&env);
    let id1 = client.create_split(&creator, &vec![&env, recipient1], &vec![&env, 2u32]);
    let id2 = client.create_split(&creator, &vec![&env, recipient2], &vec![&env, 3u32]);

    env.ledger().with_mut(|l| l.sequence_number = 590_000);
    let before = env.as_contract(&client.address, || {
        (
            env.storage().persistent().get_ttl(&DataKey::Split(id1)),
            env.storage().persistent().get_ttl(&DataKey::Split(id2)),
        )
    });
    assert_eq!(before, (9_999, 9_999));

    let empty: Vec<u64> = Vec::new(&env);
    assert!(client.get_splits(&empty).is_empty());
    let after_empty = env.as_contract(&client.address, || {
        (
            env.storage().persistent().get_ttl(&DataKey::Split(id1)),
            env.storage().persistent().get_ttl(&DataKey::Split(id2)),
        )
    });
    assert_eq!(after_empty, before);

    let instance_ttl_before =
        env.as_contract(&client.address, || env.storage().instance().get_ttl());
    let ids = Vec::from_array(&env, [id2, 9999, id1]);
    let results = client.get_splits(&ids);
    assert_eq!(results.get(0).unwrap().map(|split| split.id), Some(id2));
    assert_eq!(results.get(1).unwrap(), None);
    assert_eq!(results.get(2).unwrap().map(|split| split.id), Some(id1));
    let after = env.as_contract(&client.address, || {
        (
            env.storage().persistent().get_ttl(&DataKey::Split(id1)),
            env.storage().persistent().get_ttl(&DataKey::Split(id2)),
        )
    });
    assert!(after.0 > before.0 && after.1 > before.1);
    let instance_ttl_after =
        env.as_contract(&client.address, || env.storage().instance().get_ttl());
    assert_eq!(instance_ttl_after, instance_ttl_before);
}

/// A 75 / 25 split and a payer holding 2000 [`HostileToken`]s.
///
/// Non-root auth is allowed so a reentrant call would clear `require_auth`:
/// the host's reentry check is the only thing left standing in its way.
fn hostile_split(
    env: &Env,
) -> (HostileToken<'_>, Address, Address, Address, SplitsContractClient<'_>, u64) {
    env.mock_all_auths_allowing_non_root_auth();
    let token = HostileToken::deploy(env);
    let payer = account(env);
    token.mint(&payer, 2000);
    let client = register(env);
    let a = account(env);
    let b = account(env);
    let id = client.create_split(
        &account(env),
        &vec![env, a.clone(), b.clone()],
        &vec![env, 3u32, 1u32],
    );
    (token, payer, a, b, client, id)
}

#[test]
fn test_distribute_rejects_reentrant_distribute() {
    let env = Env::default();
    let (token, payer, a, b, client, id) = hostile_split(&env);

    let args = vec![
        &env,
        id.into_val(&env),
        payer.into_val(&env),
        token.id.into_val(&env),
        1000i128.into_val(&env),
    ];
    token.arm(&client.address, "distribute", args, true);
    client.distribute(&id, &payer, &token.id, &1000);

    // One distribution's worth moved; the reentrant second payment never ran.
    assert_eq!(token.last_reentry(), Some(reentry_rejected()));
    assert_eq!(token.balance(&payer), 1000);
    assert_eq!(token.balance(&a), 750);
    assert_eq!(token.balance(&b), 250);
    assert_eq!(token.balance(&client.address), 0);
}

#[test]
fn test_propagated_reentry_rolls_back_the_whole_distribute() {
    let env = Env::default();
    let (token, payer, a, b, client, id) = hostile_split(&env);

    let args = vec![
        &env,
        id.into_val(&env),
        payer.into_val(&env),
        token.id.into_val(&env),
        1000i128.into_val(&env),
    ];
    token.arm(&client.address, "distribute", args, false);
    assert!(client.try_distribute(&id, &payer, &token.id, &1000).is_err());

    assert_eq!(token.balance(&payer), 2000);
    assert_eq!(token.balance(&a), 0);
    assert_eq!(token.balance(&b), 0);
    assert_eq!(token.balance(&client.address), 0);
    assert_eq!(token.last_reentry(), None);
}

#[test]
fn test_get_recipient_shares_returns_configured_weights_in_order() {
    let env = Env::default();
    env.mock_all_auths();
    let client = register(&env);
    let creator = account(&env);
    let a = account(&env);
    let b = account(&env);
    let c = account(&env);

    let id = client.create_split(
        &creator,
        &vec![&env, a.clone(), b.clone(), c.clone()],
        &vec![&env, 4u32, 2u32, 1u32],
    );
    assert_eq!(client.get_recipient_shares(&id), Some(vec![&env, 4u32, 2u32, 1u32]));

    // An unknown split has no shares.
    assert_eq!(client.get_recipient_shares(&99), None);

    // After update_shares the view matches the stored configuration, aligned
    // with the new recipient order.
    client.update_shares(
        &id,
        &creator,
        &vec![&env, c.clone(), a.clone(), b.clone()],
        &vec![&env, 1u32, 5u32, 3u32],
    );
    let stored = client.get_split(&id).unwrap();
    assert_eq!(stored.recipients, vec![&env, c, a, b]);
    assert_eq!(stored.shares, vec![&env, 1u32, 5u32, 3u32]);
    assert_eq!(client.get_recipient_shares(&id), Some(stored.shares));
}

#[test]
fn test_events_expose_namespace_and_action_topics() {
    let env = Env::default();
    env.mock_all_auths();
    let token = TestToken::deploy(&env);
    let payer = account(&env);
    token.mint(&payer, 1000);
    let client = register(&env);
    let creator = account(&env);
    let a = account(&env);
    let b = account(&env);

    let id =
        client.create_split(&creator, &vec![&env, a.clone(), b.clone()], &vec![&env, 3u32, 1u32]);
    let created = events_with_topics(&env, &client.address, "splits", "created");
    assert_eq!(
        created,
        [SplitCreated { id, creator: creator.clone(), total_shares: 4 }
            .to_xdr(&env, &client.address)]
    );

    client.distribute(&id, &payer, &token.id, &1000);
    let distributed = events_with_topics(&env, &client.address, "splits", "distrib");
    assert_eq!(
        distributed,
        [SplitDistributed { id, from: payer, token: token.id.clone(), amount: 1000 }
            .to_xdr(&env, &client.address)]
    );
}

#[test]
fn test_version_matches_shared_constant() {
    let env = Env::default();
    let client = register(&env);
    assert_eq!(client.version(), CONTRACT_VERSION);
}

/// Documented numeric codes for every `SplitError` variant, in enum order.
const SPLIT_ERROR_TABLE: &[(u32, SplitError)] = &[
    (1, SplitError::EmptyRecipients),
    (2, SplitError::LengthMismatch),
    (3, SplitError::InvalidShares),
    (4, SplitError::InvalidAmount),
    (5, SplitError::DuplicateRecipient),
    (6, SplitError::SplitNotFound),
    (7, SplitError::Unauthorized),
    (8, SplitError::ShareOverflow),
    (9, SplitError::RecipientIndexOutOfBounds),
    (10, SplitError::InvalidStateTransition),
];

#[test]
fn test_split_error_codes_match_documented_table() {
    for (code, variant) in SPLIT_ERROR_TABLE {
        assert_eq!(*variant as u32, *code, "{variant:?} changed its code");
        assert_eq!(
            soroban_sdk::Error::from(*variant),
            soroban_sdk::Error::from_contract_error(*code)
        );
        assert_eq!(
            SplitError::try_from(soroban_sdk::Error::from_contract_error(*code)),
            Ok(*variant),
            "code {code} no longer decodes to {variant:?}"
        );
    }

    // Appending a variant without adding it to the table makes the next code
    // decode successfully, which fails here.
    let next = SPLIT_ERROR_TABLE.iter().map(|(code, _)| *code).max().unwrap() + 1;
    assert!(
        SplitError::try_from(soroban_sdk::Error::from_contract_error(next)).is_err(),
        "code {next} decodes: add the new variant to SPLIT_ERROR_TABLE and the docs"
    );
}
