//// Agent Shield — the Save checks, as pure functions over the transaction.
////
//// The vault and each rule script are thin wrappers around these. Every rule
//// independently locates the single vault input, decodes its datum and its
//// `Save` redeemer, and reads the user's policy and the global settings from
//// reference inputs.

use aiken/collection/list
use aiken/collection/pairs
use aiken/crypto.{ScriptHash}
use aiken/interval.{Finite}
use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, PolicyId, has_nft_strict, lovelace_of}
use cardano/transaction.{InlineDatum, Input, Output, Spend, Transaction}
use contracts_library/authorization.{is_authorized}
use protocol_settings.{read_global, read_policy}
use shield/math
use shield/types.{
  Actor, AgentActor, KeeperActor, LendingLoan, LoanDatum, OracleDatum,
  ReturnToOwner, Save, SaveAction, ShieldGlobalParams, ShieldPolicy, TopUp,
  VaultDatum, VaultRedeemer,
}

pub const day_ms = 86_400_000

/// A save's validity range may span at most this long.
pub const max_range_ms = 3_600_000

pub type SaveCtx {
  vault_in: Input,
  datum: VaultDatum,
  action: SaveAction,
  actor: Actor,
  cont_ix: Int,
  fee_ix: Int,
  treasury_ix: Int,
  policy: ShieldPolicy,
  global: ShieldGlobalParams,
  lower: Int,
  upper: Int,
}

// --------------------------------- loading -----------------------------------

pub fn is_at_script(output: Output, hash: ScriptHash) -> Bool {
  output.address.payment_credential == Script(hash)
}

/// The one and only vault input. Fails on zero or several (double-satisfaction
/// guard).
pub fn single_vault_input(tx: Transaction, vault_hash: ScriptHash) -> Input {
  expect [vault_in] =
    list.filter(tx.inputs, fn(i) { is_at_script(i.output, vault_hash) })
  vault_in
}

pub fn vault_datum(input: Input) -> VaultDatum {
  expect InlineDatum(raw) = input.output.datum
  expect d: VaultDatum = raw
  d
}

/// Finite validity bounds, at most `max_range_ms` apart.
pub fn bounds(tx: Transaction) -> (Int, Int) {
  expect Finite(lower) = tx.validity_range.lower_bound.bound_type
  expect Finite(upper) = tx.validity_range.upper_bound.bound_type
  expect upper - lower <= max_range_ms
  (lower, upper)
}

/// Load the context of a `Save` from a rule script's point of view.
pub fn load(
  tx: Transaction,
  vault_hash: ScriptHash,
  global_policy: PolicyId,
  global_name: AssetName,
) -> SaveCtx {
  let vault_in = single_vault_input(tx, vault_hash)
  expect Some(raw) =
    pairs.get_first(tx.redeemers, Spend(vault_in.output_reference))
  expect rdmr: VaultRedeemer = raw
  load_with(tx, vault_in, rdmr, global_policy, global_name)
}

pub fn load_with(
  tx: Transaction,
  vault_in: Input,
  rdmr: VaultRedeemer,
  global_policy: PolicyId,
  global_name: AssetName,
) -> SaveCtx {
  expect Save { action, actor, cont_ix, fee_ix, treasury_ix, .. } = rdmr
  let datum = vault_datum(vault_in)
  let policy =
    read_policy(tx, datum.policy_settings_policy, datum.policy_settings_name)
  let global = read_global(tx, global_policy, global_name)
  let (lower, upper) = bounds(tx)
  SaveCtx {
    vault_in,
    datum,
    action,
    actor,
    cont_ix,
    fee_ix,
    treasury_ix,
    policy,
    global,
    lower,
    upper,
  }
}

pub fn read_oracle(tx: Transaction, global: ShieldGlobalParams) -> OracleDatum {
  oracle_from(tx, global.oracle_policy, global.oracle_name)
}

pub fn oracle_from(
  tx: Transaction,
  oracle_policy: PolicyId,
  oracle_name: AssetName,
) -> OracleDatum {
  let input =
    list.expect_find(
      tx.reference_inputs,
      fn(i) { has_nft_strict(i.output.value, oracle_policy, oracle_name) },
    )
  expect InlineDatum(raw) = input.output.datum
  expect o: OracleDatum = raw
  o
}

/// Oracle price published no longer than `max_age` before the latest possible
/// execution time.
pub fn fresh(o: OracleDatum, upper: Int, max_age: Int) -> Bool {
  upper - o.updated_at <= max_age && o.price_e6 > 0
}

pub fn loan_datum(output: Output) -> LoanDatum {
  expect InlineDatum(raw) = output.datum
  expect d: LoanDatum = raw
  d
}

/// The position input spent at `ix` (must be at the market script).
pub fn position_input(tx: Transaction, market: ScriptHash, ix: Int) -> Output {
  expect Some(input) = list.at(tx.inputs, ix)
  expect is_at_script(input.output, market)
  input.output
}

pub fn output_at(tx: Transaction, ix: Int) -> Output {
  expect Some(o) = list.at(tx.outputs, ix)
  o
}

pub fn actor_credential(ctx: SaveCtx) -> Credential {
  when ctx.actor is {
    AgentActor -> ctx.policy.agent
    KeeperActor { keeper } -> keeper
  }
}

/// Spent today, after a possible day rollover at `lower`.
pub fn effective_spent(d: VaultDatum, lower: Int) -> (Int, Int) {
  if lower >= d.day_start + day_ms {
    (0, lower)
  } else {
    (d.spent_today, d.day_start)
  }
}

/// (agent/keeper fee, protocol fee, total leaving the vault)
pub fn moved(ctx: SaveCtx) -> (Int, Int, Int) {
  when ctx.action is {
    TopUp { amount, .. } -> {
      let fee = math.fee_of(amount, ctx.policy.save_fee_bps)
      let pfee = math.fee_of(amount, ctx.global.protocol_fee_bps)
      (fee, pfee, amount + fee + pfee)
    }
    // Returning funds to the owner never pays a fee (otherwise repeated
    // returns would be a fee siphon).
    ReturnToOwner { amount, .. } -> (0, 0, amount)
  }
}

// ------------------------------- vault checks ---------------------------------

/// Continuation at the vault's own address, same policy binding, and exactly
/// `total` lovelace less than the input (every other asset untouched).
pub fn check_vault_save(tx: Transaction, ctx: SaveCtx) -> Bool {
  let SaveCtx { vault_in, datum, global, policy, .. } = ctx
  let cont = output_at(tx, ctx.cont_ix)
  expect InlineDatum(raw) = cont.datum
  expect cd: VaultDatum = raw
  let (fee, pfee, total) = moved(ctx)
  let fee_ok =
    fee == 0 || {
      let o = output_at(tx, ctx.fee_ix)
      o.address.payment_credential == actor_credential(ctx) && lovelace_of(
        o.value,
      ) >= fee
    }
  let pfee_ok =
    pfee == 0 || {
      let o = output_at(tx, ctx.treasury_ix)
      o.address == global.treasury && lovelace_of(o.value) >= pfee
    }
  and {
    !global.pause_agent_actions,
    // every rule script must run (withdraw-0)
    list.all(
      global.rules,
      fn(h) { is_authorized(Script(h), [], tx.withdrawals) },
    ),
    list.length(global.rules) == 4,
    cont.address == vault_in.output.address,
    cont.reference_script == None,
    cd.policy_settings_policy == datum.policy_settings_policy,
    cd.policy_settings_name == datum.policy_settings_name,
    assets.match(
      vault_in.output.value,
      cont.value,
      fn(a, b) { a - b == total },
    ),
    total > 0,
    fee_ok,
    pfee_ok,
    policy.save_fee_bps >= 0,
  }
}

// ------------------------------- rule: direction ------------------------------

/// Funds go only into the owner's own, approved positions, or back to the owner.
pub fn check_direction(tx: Transaction, ctx: SaveCtx) -> Bool {
  let SaveCtx { policy, global, .. } = ctx
  when ctx.action is {
    TopUp { position, amount, pos_in_ix, pos_out_ix } -> {
      let pin = position_input(tx, position.market, pos_in_ix)
      let pout = output_at(tx, pos_out_ix)
      let din = loan_datum(pin)
      let dout = loan_datum(pout)
      and {
        amount > 0,
        list.has(policy.positions, position),
        list.has(global.approved_markets, position.market),
        position.kind == LendingLoan,
        din.owner == policy.owner,
        din.loan_id == position.position_id,
        pout.address == pin.address,
        dout == LoanDatum {
          ..din,
          collateral_lovelace: din.collateral_lovelace + amount,
        },
        assets.match(pout.value, pin.value, fn(a, b) { a - b == amount }),
      }
    }
    ReturnToOwner { amount, out_ix } -> {
      let o = output_at(tx, out_ix)
      and {
        amount > 0,
        o.address == policy.owner_addr,
        lovelace_of(o.value) >= amount,
      }
    }
  }
}

// ------------------------------ rule: need bound ------------------------------

/// The agent cannot over-react: act only below trigger, move at most the
/// oracle-computed need (+2%), within per-save cap; leave the position at
/// target unless a cap made that impossible.
pub fn check_need(tx: Transaction, ctx: SaveCtx) -> Bool {
  let SaveCtx { policy, global, datum, lower, upper, .. } = ctx
  when ctx.action is {
    TopUp { position, amount, pos_in_ix, .. } -> {
      let oracle = read_oracle(tx, global)
      let din = loan_datum(position_input(tx, position.market, pos_in_ix))
      let h =
        math.health_bps(
          din.collateral_lovelace,
          din.debt_usdm,
          din.liq_threshold_bps,
          oracle.price_e6,
        )
      let need =
        math.need_lovelace(
          din.collateral_lovelace,
          din.debt_usdm,
          din.liq_threshold_bps,
          oracle.price_e6,
          policy.target_health_bps,
        )
      let h_after =
        math.health_bps(
          din.collateral_lovelace + amount,
          din.debt_usdm,
          din.liq_threshold_bps,
          oracle.price_e6,
        )
      let (spent, _) = effective_spent(datum, lower)
      let capped =
        amount == policy.max_per_save || spent + amount == policy.max_per_day
      and {
        fresh(oracle, upper, global.max_oracle_age_ms),
        h < policy.trigger_health_bps,
        math.within_need(amount, need),
        amount <= policy.max_per_save,
        h_after >= policy.target_health_bps || capped,
      }
    }
    ReturnToOwner { .. } -> True
  }
}

// ------------------------------ rule: rate limit ------------------------------

/// Cooldown between saves and a daily cap; the continuation datum must record
/// the new state. Returning funds to the owner is exempt but must not touch
/// the state.
pub fn check_rate(tx: Transaction, ctx: SaveCtx) -> Bool {
  let SaveCtx { policy, datum, lower, upper, .. } = ctx
  let cont = output_at(tx, ctx.cont_ix)
  expect InlineDatum(raw) = cont.datum
  expect cd: VaultDatum = raw
  when ctx.action is {
    TopUp { amount, .. } -> {
      let (spent, day_start) = effective_spent(datum, lower)
      and {
        datum.last_save_at == 0 || lower >= datum.last_save_at + policy.cooldown_ms,
        spent + amount <= policy.max_per_day,
        cd.last_save_at == upper,
        cd.spent_today == spent + amount,
        cd.day_start == day_start,
      }
    }
    ReturnToOwner { .. } -> and {
        cd.last_save_at == datum.last_save_at,
        cd.spent_today == datum.spent_today,
        cd.day_start == datum.day_start,
      }
  }
}

// -------------------------------- rule: session -------------------------------

/// Who may act: the agent's unexpired session key; or, once the agent has
/// stayed silent for the grace period, a keeper (top-ups only).
pub fn check_session(tx: Transaction, ctx: SaveCtx) -> Bool {
  let SaveCtx { policy, global, datum, lower, upper, .. } = ctx
  when ctx.actor is {
    AgentActor ->
      is_authorized(policy.agent, tx.extra_signatories, tx.withdrawals) && upper < policy.agent_expires_at
    KeeperActor { keeper } -> {
      expect TopUp { .. } = ctx.action
      let oracle = read_oracle(tx, global)
      // The current price has been public for `keeper_grace_ms` and nobody
      // saved since: the agent is offline (or chose not to act).
      let since =
        if datum.last_save_at > oracle.updated_at {
          datum.last_save_at
        } else {
          oracle.updated_at
        }
      and {
        list.is_empty(policy.keepers) || list.has(policy.keepers, keeper),
        is_authorized(keeper, tx.extra_signatories, tx.withdrawals),
        fresh(oracle, upper, global.max_oracle_age_ms),
        lower >= since + policy.keeper_grace_ms,
      }
    }
  }
}

