#![no_std]
#![allow(clippy::too_many_arguments)]

#[cfg(test)]
extern crate std;

use contract_version::CONTRACT_VERSION;
use intent::{bind as intent_bind, consume as intent_consume, get_intent, verify as intent_verify};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN,
    Env, Symbol, Vec,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum EscrowError {
    EscrowNotFound = 1,
    // 2 was `EscrowAlreadyExists`, returned by `create_escrow` while ids were
    // caller-supplied. The contract now assigns ids, so a creation can no
    // longer collide and the variant is unreachable. The discriminant is
    // retired rather than reused so every other on-chain error code keeps its
    // value.
    InvalidAmount = 3,
    UnauthorizedOperation = 4,
    InvalidStateTransition = 5,
    DeadlineNotReached = 6,
    DeadlineExpired = 7,
    AlreadyFinalized = 8,
    InvalidDeadline = 9,
    MilestoneScheduleNotFound = 10,
    MilestoneIndexOutOfRange = 11,
    MilestoneAlreadyReleased = 12,
    MilestoneScheduleInvalid = 13,
    InvalidArbiter = 14,
    // ── Intent digest errors (15-23) ─────────────────────────────────────────
    /// No pending intent with the given id exists.
    IntentNotFound = 15,
    /// The caller field of the intent does not match the supplied caller.
    IntentCallerMismatch = 16,
    /// The callee field of the intent does not match the supplied callee.
    IntentCalleeMismatch = 17,
    /// The operation field of the intent does not match the supplied operation.
    IntentOperationMismatch = 18,
    /// The payload commitment does not match the supplied payload hash.
    IntentPayloadMismatch = 19,
    /// The network id does not match the network recorded in the intent.
    IntentNetworkMismatch = 20,
    /// The intent's expiry timestamp has passed.
    IntentExpired = 21,
    /// The expiry is in the past or exceeds the maximum allowed window.
    IntentInvalidExpiry = 22,
    /// An intent with the same id is already pending.
    IntentAlreadyExists = 23,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum EscrowStatus {
    Created = 0,
    Funded = 1,
    Released = 2,
    Refunded = 3,
    Cancelled = 4,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Escrow {
    pub id: u64,
    pub payer: Address,
    pub payee: Address,
    pub arbiter: Address,
    pub token: Address,
    pub amount: i128,
    pub deadline: u64,
    pub status: EscrowStatus,
    /// The caller that finalized the escrow through release, refund or cancel.
    /// `None` while the escrow is still `Created` or `Funded`.
    pub finalized_by: Option<Address>,
}

#[contracttype]
pub enum DataKey {
    Escrow(u64),
    NextId,
    Milestones(u64),
    MilestoneReleased(u64),
}

const BUMP_THRESHOLD: u32 = 17_280; // ~1 day of ledgers
const BUMP_LIMIT: u32 = 518_400; // ~30 days of ledgers

/// Emitted when an escrow agreement is created.
#[contractevent(topics = ["escrow", "created"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowCreated {
    #[topic]
    pub id: u64,
    pub payer: Address,
    pub amount: i128,
}

/// Emitted when an escrow is funded.
#[contractevent(topics = ["escrow", "funded"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowFunded {
    #[topic]
    pub id: u64,
    pub amount: i128,
}

/// Emitted when escrowed funds are released to the payee.
#[contractevent(topics = ["escrow", "released"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowReleased {
    #[topic]
    pub id: u64,
    pub caller: Address,
    pub payee: Address,
    pub amount: i128,
}

/// Emitted when escrowed funds are refunded to the payer.
#[contractevent(topics = ["escrow", "refunded"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowRefunded {
    #[topic]
    pub id: u64,
    pub caller: Address,
    pub payer: Address,
    pub amount: i128,
}

/// Emitted when the payer replaces the arbiter of an unfunded escrow.
#[contractevent(topics = ["escrow", "arbiter_changed"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArbiterChanged {
    #[topic]
    pub id: u64,
    pub old_arbiter: Address,
    pub new_arbiter: Address,
}

/// Emitted when an escrow is cancelled.
#[contractevent(topics = ["escrow", "cancelled"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowCancelled {
    #[topic]
    pub id: u64,
    pub payer: Address,
}

/// Emitted when the payer and payee agree to move an escrow deadline later.
#[contractevent(topics = ["escrow", "deadline_extended"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowDeadlineExtended {
    #[topic]
    pub id: u64,
    pub old_deadline: u64,
    pub new_deadline: u64,
}

/// Emitted when a milestone schedule is attached to an escrow.
#[contractevent(topics = ["escrow", "milestones_configured"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MilestonesConfigured {
    #[topic]
    pub id: u64,
    pub payer: Address,
    pub amounts: Vec<i128>,
}

/// Emitted when one milestone is released to the payee.
#[contractevent(topics = ["escrow", "milestone_released"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MilestoneReleased {
    #[topic]
    pub id: u64,
    pub index: u32,
    pub caller: Address,
    pub payee: Address,
    pub amount: i128,
}

#[contract]
pub struct EscrowContract;

#[contractimpl]
impl EscrowContract {
    /// Create a new escrow agreement. The contract assigns the id — the first
    /// escrow is `1` and every successful creation increments the counter — and
    /// returns it. Initial status is Created (unfunded).
    pub fn create_escrow(
        env: Env,
        payer: Address,
        payee: Address,
        arbiter: Address,
        token: Address,
        amount: i128,
        deadline: u64,
    ) -> Result<u64, EscrowError> {
        if amount <= 0 {
            return Err(EscrowError::InvalidAmount);
        }

        // A deadline at or before the current ledger time would let the payer
        // cancel a funded escrow immediately, robbing the payee of the window
        // the deadline is supposed to guarantee.
        if deadline <= env.ledger().timestamp() {
            return Err(EscrowError::InvalidDeadline);
        }

        payer.require_auth();

        // Everything that can reject the call has run, so the counter is only
        // incremented by a creation that will be stored.
        let id = next_id(&env);
        let escrow = Escrow {
            id,
            payer: payer.clone(),
            payee,
            arbiter,
            token,
            amount,
            deadline,
            status: EscrowStatus::Created,
            finalized_by: None,
        };

        let key = DataKey::Escrow(id);
        env.storage().persistent().set(&key, &escrow);
        env.storage().persistent().extend_ttl(&key, BUMP_THRESHOLD, BUMP_LIMIT);
        env.storage().instance().extend_ttl(BUMP_THRESHOLD, BUMP_LIMIT);

        EscrowCreated { id, payer, amount }.publish(&env);

        Ok(id)
    }

    /// Attach a milestone schedule to an unfunded escrow.
    ///
    /// `amounts` must contain at least two positive entries and sum to the
    /// escrow amount. Only the payer may configure the schedule, and only
    /// before the escrow is funded.
    pub fn set_milestones(
        env: Env,
        id: u64,
        caller: Address,
        amounts: Vec<i128>,
    ) -> Result<(), EscrowError> {
        let key = DataKey::Escrow(id);
        let escrow: Escrow =
            env.storage().persistent().get(&key).ok_or(EscrowError::EscrowNotFound)?;

        if escrow.status != EscrowStatus::Created {
            return Err(EscrowError::InvalidStateTransition);
        }

        caller.require_auth();
        if caller != escrow.payer {
            return Err(EscrowError::UnauthorizedOperation);
        }

        if amounts.len() < 2 {
            return Err(EscrowError::MilestoneScheduleInvalid);
        }

        let mut total: i128 = 0;
        for amount in amounts.iter() {
            if amount <= 0 {
                return Err(EscrowError::MilestoneScheduleInvalid);
            }
            total = total.checked_add(amount).ok_or(EscrowError::MilestoneScheduleInvalid)?;
        }
        if total != escrow.amount {
            return Err(EscrowError::MilestoneScheduleInvalid);
        }

        let released = released_flags(&env, amounts.len());
        let milestones_key = DataKey::Milestones(id);
        let released_key = DataKey::MilestoneReleased(id);
        env.storage().persistent().set(&milestones_key, &amounts);
        env.storage().persistent().set(&released_key, &released);
        env.storage().persistent().extend_ttl(&milestones_key, BUMP_THRESHOLD, BUMP_LIMIT);
        env.storage().persistent().extend_ttl(&released_key, BUMP_THRESHOLD, BUMP_LIMIT);

        // Published only once the schedule and its release flags are stored.
        MilestonesConfigured { id, payer: escrow.payer, amounts }.publish(&env);

        Ok(())
    }

    /// Fund the escrow by transferring the specified amount of tokens from payer to this contract.
    pub fn fund_escrow(env: Env, id: u64) -> Result<(), EscrowError> {
        let key = DataKey::Escrow(id);
        let mut escrow: Escrow =
            env.storage().persistent().get(&key).ok_or(EscrowError::EscrowNotFound)?;

        if escrow.status != EscrowStatus::Created {
            return Err(EscrowError::InvalidStateTransition);
        }

        escrow.payer.require_auth();

        // Perform token transfer
        let token_client = token::Client::new(&env, &escrow.token);
        token_client.transfer(&escrow.payer, env.current_contract_address(), &escrow.amount);

        escrow.status = EscrowStatus::Funded;
        env.storage().persistent().set(&key, &escrow);
        env.storage().persistent().extend_ttl(&key, BUMP_THRESHOLD, BUMP_LIMIT);

        EscrowFunded { id, amount: escrow.amount }.publish(&env);

        Ok(())
    }

    /// Release funds to the payee. Authorized by either the payer or the arbiter.
    pub fn release_escrow(env: Env, id: u64, caller: Address) -> Result<(), EscrowError> {
        let key = DataKey::Escrow(id);
        let mut escrow: Escrow =
            env.storage().persistent().get(&key).ok_or(EscrowError::EscrowNotFound)?;

        if escrow.status != EscrowStatus::Funded {
            if escrow.status == EscrowStatus::Created {
                return Err(EscrowError::InvalidStateTransition);
            } else {
                return Err(EscrowError::AlreadyFinalized);
            }
        }

        caller.require_auth();
        if caller != escrow.payer && caller != escrow.arbiter {
            return Err(EscrowError::UnauthorizedOperation);
        }

        // A milestone escrow must be released through `release_milestone`, so a
        // single full release can never bypass the schedule.
        if env.storage().persistent().has(&DataKey::Milestones(id)) {
            return Err(EscrowError::InvalidStateTransition);
        }

        // Finalize before paying out, so the escrow is already closed to
        // `refund_escrow` and `cancel_escrow` while the token holds control.
        escrow.status = EscrowStatus::Released;
        escrow.finalized_by = Some(caller.clone());
        env.storage().persistent().set(&key, &escrow);
        env.storage().persistent().extend_ttl(&key, BUMP_THRESHOLD, BUMP_LIMIT);

        let token_client = token::Client::new(&env, &escrow.token);
        token_client.transfer(&env.current_contract_address(), &escrow.payee, &escrow.amount);

        EscrowReleased { id, caller, payee: escrow.payee.clone(), amount: escrow.amount }
            .publish(&env);

        Ok(())
    }

    /// Release a single milestone to the payee.
    ///
    /// The payer or arbiter may release milestones while the escrow is funded
    /// and the deadline has not passed. A milestone can only be released once;
    /// releasing the final milestone marks the escrow as `Released`.
    pub fn release_milestone(
        env: Env,
        id: u64,
        milestone_index: u32,
        caller: Address,
    ) -> Result<(), EscrowError> {
        let key = DataKey::Escrow(id);
        let mut escrow: Escrow =
            env.storage().persistent().get(&key).ok_or(EscrowError::EscrowNotFound)?;

        if escrow.status != EscrowStatus::Funded {
            return if escrow.status == EscrowStatus::Created {
                Err(EscrowError::InvalidStateTransition)
            } else {
                Err(EscrowError::AlreadyFinalized)
            };
        }

        caller.require_auth();
        if caller != escrow.payer && caller != escrow.arbiter {
            return Err(EscrowError::UnauthorizedOperation);
        }

        if env.ledger().timestamp() > escrow.deadline {
            return Err(EscrowError::DeadlineExpired);
        }

        let milestones_key = DataKey::Milestones(id);
        let amounts: Vec<i128> = env
            .storage()
            .persistent()
            .get(&milestones_key)
            .ok_or(EscrowError::MilestoneScheduleNotFound)?;
        if milestone_index >= amounts.len() {
            return Err(EscrowError::MilestoneIndexOutOfRange);
        }

        let released_key = DataKey::MilestoneReleased(id);
        let mut released: Vec<u32> = env
            .storage()
            .persistent()
            .get(&released_key)
            .ok_or(EscrowError::MilestoneScheduleNotFound)?;
        if released.get(milestone_index).unwrap_or(0) != 0 {
            return Err(EscrowError::MilestoneAlreadyReleased);
        }

        let amount = amounts.get(milestone_index).ok_or(EscrowError::MilestoneIndexOutOfRange)?;
        released.set(milestone_index, 1);

        let all_released = released.iter().all(|flag| flag != 0);
        if all_released {
            escrow.status = EscrowStatus::Released;
            escrow.finalized_by = Some(caller.clone());
            env.storage().persistent().set(&key, &escrow);
            env.storage().persistent().extend_ttl(&key, BUMP_THRESHOLD, BUMP_LIMIT);
        }

        env.storage().persistent().set(&released_key, &released);
        env.storage().persistent().extend_ttl(&released_key, BUMP_THRESHOLD, BUMP_LIMIT);

        let token_client = token::Client::new(&env, &escrow.token);
        token_client.transfer(&env.current_contract_address(), &escrow.payee, &amount);

        MilestoneReleased {
            id,
            index: milestone_index,
            caller,
            payee: escrow.payee.clone(),
            amount,
        }
        .publish(&env);

        Ok(())
    }

    /// Refund funds to the payer. Authorized by either the payee or the arbiter.
    pub fn refund_escrow(env: Env, id: u64, caller: Address) -> Result<(), EscrowError> {
        let key = DataKey::Escrow(id);
        let mut escrow: Escrow =
            env.storage().persistent().get(&key).ok_or(EscrowError::EscrowNotFound)?;

        if escrow.status != EscrowStatus::Funded {
            if escrow.status == EscrowStatus::Created {
                return Err(EscrowError::InvalidStateTransition);
            } else {
                return Err(EscrowError::AlreadyFinalized);
            }
        }

        caller.require_auth();
        if caller != escrow.payee && caller != escrow.arbiter {
            return Err(EscrowError::UnauthorizedOperation);
        }

        let refundable = refundable_amount(&env, id, escrow.amount);

        // Finalize before refunding (see `release_escrow`).
        escrow.status = EscrowStatus::Refunded;
        escrow.finalized_by = Some(caller.clone());
        env.storage().persistent().set(&key, &escrow);
        env.storage().persistent().extend_ttl(&key, BUMP_THRESHOLD, BUMP_LIMIT);

        let token_client = token::Client::new(&env, &escrow.token);
        token_client.transfer(&env.current_contract_address(), &escrow.payer, &refundable);

        EscrowRefunded { id, caller, payer: escrow.payer.clone(), amount: refundable }
            .publish(&env);

        Ok(())
    }

    /// Cancel the escrow. Can be cancelled by payer immediately if unfunded (Created),
    /// or after the deadline has passed if funded (Funded).
    pub fn cancel_escrow(env: Env, id: u64, caller: Address) -> Result<(), EscrowError> {
        let key = DataKey::Escrow(id);
        let mut escrow: Escrow =
            env.storage().persistent().get(&key).ok_or(EscrowError::EscrowNotFound)?;

        caller.require_auth();
        if caller != escrow.payer {
            return Err(EscrowError::UnauthorizedOperation);
        }

        let refund_payer = match escrow.status {
            // Unfunded, so there is nothing to send back.
            EscrowStatus::Created => false,
            EscrowStatus::Funded => {
                // Payer can only cancel if deadline has passed
                if env.ledger().timestamp() < escrow.deadline {
                    return Err(EscrowError::DeadlineNotReached);
                }
                true
            }
            EscrowStatus::Released | EscrowStatus::Refunded | EscrowStatus::Cancelled => {
                return Err(EscrowError::AlreadyFinalized);
            }
        };

        // Finalize before refunding (see `release_escrow`).
        escrow.status = EscrowStatus::Cancelled;
        escrow.finalized_by = Some(caller.clone());
        env.storage().persistent().set(&key, &escrow);
        env.storage().persistent().extend_ttl(&key, BUMP_THRESHOLD, BUMP_LIMIT);

        if refund_payer {
            let refundable = refundable_amount(&env, id, escrow.amount);
            let token_client = token::Client::new(&env, &escrow.token);
            token_client.transfer(&env.current_contract_address(), &escrow.payer, &refundable);
        }

        EscrowCancelled { id, payer: escrow.payer.clone() }.publish(&env);

        Ok(())
    }

    /// Replace the arbiter of an unfunded escrow. Only the payer may call this,
    /// and only while the escrow is still `Created`.
    ///
    /// The new arbiter must differ from both the payer and the payee, so the
    /// role cannot be silently merged into one of the other parties.
    pub fn set_arbiter(
        env: Env,
        id: u64,
        caller: Address,
        new_arbiter: Address,
    ) -> Result<(), EscrowError> {
        let key = DataKey::Escrow(id);
        let mut escrow: Escrow =
            env.storage().persistent().get(&key).ok_or(EscrowError::EscrowNotFound)?;

        if escrow.status != EscrowStatus::Created {
            return Err(EscrowError::InvalidStateTransition);
        }

        caller.require_auth();
        if caller != escrow.payer {
            return Err(EscrowError::UnauthorizedOperation);
        }

        if new_arbiter == escrow.payer || new_arbiter == escrow.payee {
            return Err(EscrowError::InvalidArbiter);
        }

        let old_arbiter = escrow.arbiter.clone();
        escrow.arbiter = new_arbiter.clone();
        env.storage().persistent().set(&key, &escrow);
        env.storage().persistent().extend_ttl(&key, BUMP_THRESHOLD, BUMP_LIMIT);

        ArbiterChanged { id, old_arbiter, new_arbiter }.publish(&env);

        Ok(())
    }

    /// Move the deadline of an escrow later with the consent of both parties.
    ///
    /// The caller must be the payer or the payee, and both the payer and the
    /// payee must authorize the call even though only one of them submits it.
    /// Only escrows that are still `Created` or `Funded` can be extended, and
    /// `new_deadline` must be strictly later than the stored deadline.
    pub fn extend_deadline(
        env: Env,
        id: u64,
        caller: Address,
        new_deadline: u64,
    ) -> Result<(), EscrowError> {
        let key = DataKey::Escrow(id);
        let mut escrow: Escrow =
            env.storage().persistent().get(&key).ok_or(EscrowError::EscrowNotFound)?;

        match escrow.status {
            EscrowStatus::Created | EscrowStatus::Funded => {}
            _ => return Err(EscrowError::InvalidStateTransition),
        }

        caller.require_auth();
        if caller != escrow.payer && caller != escrow.payee {
            return Err(EscrowError::UnauthorizedOperation);
        }

        // One caller submits the transaction, but both parties must consent to
        // the new deadline.
        escrow.payer.require_auth();
        escrow.payee.require_auth();

        if new_deadline <= escrow.deadline {
            return Err(EscrowError::InvalidDeadline);
        }

        let old_deadline = escrow.deadline;
        escrow.deadline = new_deadline;
        env.storage().persistent().set(&key, &escrow);
        env.storage().persistent().extend_ttl(&key, BUMP_THRESHOLD, BUMP_LIMIT);

        EscrowDeadlineExtended { id, old_deadline, new_deadline }.publish(&env);

        Ok(())
    }

    /// Get escrow details by ID.
    pub fn get_escrow(env: Env, id: u64) -> Option<Escrow> {
        let key = DataKey::Escrow(id);
        env.storage().persistent().get(&key)
    }

    /// Read several escrow records in request order. Missing ids map to `None`.
    /// Every found record gets the same TTL maintenance as `get_escrow`.
    pub fn get_escrows(env: Env, ids: Vec<u64>) -> Vec<Option<Escrow>> {
        let mut escrows = Vec::new(&env);
        for id in ids.iter() {
            let key = DataKey::Escrow(id);
            let escrow = env.storage().persistent().get(&key);
            if escrow.is_some() {
                env.storage().persistent().extend_ttl(&key, BUMP_THRESHOLD, BUMP_LIMIT);
            }
            escrows.push_back(escrow);
        }
        escrows
    }

    /// The id that will be assigned to the next escrow.
    pub fn next_escrow_id(env: Env) -> u64 {
        env.storage().instance().get(&DataKey::NextId).unwrap_or(1)
    }

    /// The milestone schedule attached to an escrow, if any.
    pub fn get_milestones(env: Env, id: u64) -> Option<Vec<i128>> {
        env.storage().persistent().get(&DataKey::Milestones(id))
    }

    /// The amount of the escrow that has not yet been released to the payee.
    ///
    /// For a milestone escrow this is the sum of every unreleased milestone, so
    /// it reaches zero once the final milestone is released. An escrow without
    /// a milestone schedule always reports its full amount. Fails with
    /// `MilestoneScheduleNotFound` only when a schedule is attached but its
    /// release flags are missing.
    pub fn remaining_amount(env: Env, id: u64) -> Result<i128, EscrowError> {
        let escrow: Escrow = env
            .storage()
            .persistent()
            .get(&DataKey::Escrow(id))
            .ok_or(EscrowError::EscrowNotFound)?;

        let amounts: Option<Vec<i128>> = env.storage().persistent().get(&DataKey::Milestones(id));
        let Some(amounts) = amounts else {
            return Ok(escrow.amount);
        };
        let released: Vec<u32> = env
            .storage()
            .persistent()
            .get(&DataKey::MilestoneReleased(id))
            .ok_or(EscrowError::MilestoneScheduleNotFound)?;

        let mut remaining: i128 = 0;
        for (index, amount) in amounts.iter().enumerate() {
            if released.get(index as u32).unwrap_or(0) == 0 {
                remaining = remaining.saturating_add(amount);
            }
        }
        Ok(remaining)
    }

    /// Whether a specific milestone has been released.
    pub fn is_milestone_released(env: Env, id: u64, milestone_index: u32) -> bool {
        env.storage()
            .persistent()
            .get::<_, Vec<u32>>(&DataKey::MilestoneReleased(id))
            .and_then(|flags| flags.get(milestone_index))
            .unwrap_or(0)
            != 0
    }

    /// The contract interface version, shared by every contract in the
    /// workspace.
    pub fn version(_env: Env) -> u32 {
        CONTRACT_VERSION
    }

    // ── Intent digest binding ──────────────────────────────────────────────────

    /// Register a one-time-use intent authorizing a cross-contract call against
    /// this escrow contract.
    pub fn bind_intent(
        env: Env,
        id: u64,
        caller: Address,
        callee: Address,
        operation: Symbol,
        payload_hash: BytesN<32>,
        network_id: BytesN<32>,
        expiry: u64,
    ) -> Result<(), EscrowError> {
        intent_bind(
            &env,
            intent::IntentDigest { id, caller, callee, operation, payload_hash, network_id, expiry },
        )
        .map_err(EscrowError::from)
    }

    /// Verify a pending intent without consuming it.
    pub fn verify_intent(
        env: Env,
        id: u64,
        caller: Address,
        callee: Address,
        operation: Symbol,
        payload_hash: BytesN<32>,
        network_id: BytesN<32>,
    ) -> Result<intent::IntentDigest, EscrowError> {
        intent_verify(&env, id, &caller, &callee, &operation, &payload_hash, &network_id)
            .map_err(EscrowError::from)
    }

    /// Atomically verify and consume a pending intent, preventing replay.
    pub fn consume_intent(
        env: Env,
        id: u64,
        caller: Address,
        callee: Address,
        operation: Symbol,
        payload_hash: BytesN<32>,
        network_id: BytesN<32>,
    ) -> Result<intent::IntentDigest, EscrowError> {
        intent_consume(&env, id, &caller, &callee, &operation, &payload_hash, &network_id)
            .map_err(EscrowError::from)
    }

    /// Fetch a pending intent by id without verifying any fields.
    pub fn get_intent(env: Env, id: u64) -> Option<intent::IntentDigest> {
        get_intent(&env, id)
    }
}

fn next_id(env: &Env) -> u64 {
    let id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap_or(1);
    env.storage().instance().set(&DataKey::NextId, &(id + 1));
    id
}

fn released_flags(env: &Env, len: u32) -> Vec<u32> {
    let mut flags = Vec::new(env);
    for _ in 0..len {
        flags.push_back(0);
    }
    flags
}

fn refundable_amount(env: &Env, id: u64, total: i128) -> i128 {
    let amounts: Option<Vec<i128>> = env.storage().persistent().get(&DataKey::Milestones(id));
    let Some(amounts) = amounts else {
        return total;
    };
    let released: Vec<u32> = env
        .storage()
        .persistent()
        .get(&DataKey::MilestoneReleased(id))
        .unwrap_or_else(|| released_flags(env, amounts.len()));

    let mut released_total: i128 = 0;
    for (index, flag) in released.iter().enumerate() {
        if flag != 0 {
            released_total = released_total.saturating_add(amounts.get(index as u32).unwrap_or(0));
        }
    }
    total.saturating_sub(released_total)
}

// Re-export so test code can reach intent types through the escrow crate.
pub use intent::{IntentDigest, IntentError};

impl From<IntentError> for EscrowError {
    fn from(err: IntentError) -> Self {
        match err {
            IntentError::IntentNotFound => EscrowError::IntentNotFound,
            IntentError::CallerMismatch => EscrowError::IntentCallerMismatch,
            IntentError::CalleeMismatch => EscrowError::IntentCalleeMismatch,
            IntentError::OperationMismatch => EscrowError::IntentOperationMismatch,
            IntentError::PayloadMismatch => EscrowError::IntentPayloadMismatch,
            IntentError::NetworkMismatch => EscrowError::IntentNetworkMismatch,
            IntentError::IntentExpired => EscrowError::IntentExpired,
            IntentError::InvalidExpiry => EscrowError::IntentInvalidExpiry,
            IntentError::IntentAlreadyExists => EscrowError::IntentAlreadyExists,
        }
    }
}

mod test;
