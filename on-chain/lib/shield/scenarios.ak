//// Unit and property tests for the Save rules (PRD §10), run against the
//// same pure functions the vault and rule scripts call.

use aiken/fuzz
use cardano/address.{VerificationKey}
use cardano/assets
use cardano/transaction.{NoDatum, Output}
use shield/fixtures.{
  Knobs, ada, agent_key, attacker_key, base, build, global_name, global_policy,
  keeper_key, need, now, owner_addr, vault_hash,
}
use shield/save
use shield/types.{
  AgentActor, KeeperActor, LendingLoan, PositionRef, ShieldGlobalParams,
  ShieldPolicy, VaultDatum,
}

/// Vault + all four rules, as the ledger would run them.
pub fn all_pass(k: Knobs) -> Bool {
  let tx = build(k)
  let ctx = save.load(tx, vault_hash, global_policy, global_name)
  and {
    save.check_vault_save(tx, ctx),
    save.check_direction(tx, ctx),
    save.check_need(tx, ctx),
    save.check_rate(tx, ctx),
    save.check_session(tx, ctx),
  }
}

fn with_policy(k: Knobs, p: ShieldPolicy) -> Knobs {
  Knobs { ..k, policy: p }
}

fn with_global(k: Knobs, g: ShieldGlobalParams) -> Knobs {
  Knobs { ..k, global: g }
}

// ✅ -------------------------------------------------------------------------

test ok_agent_topup_within_need() {
  all_pass(base())
}

test ok_agent_topup_with_slippage() {
  let a = need * 102 / 100
  all_pass(Knobs { ..base(), amount: a, pos_added: a, fee_paid: a / 100 })
}

test ok_return_to_owner() {
  all_pass(Knobs { ..base(), is_return: True, amount: 100 * ada, fee_paid: 0 })
}

test ok_return_to_owner_when_healthy() {
  all_pass(
    Knobs {
      ..base(),
      is_return: True,
      amount: 100 * ada,
      fee_paid: 0,
      price: 900_000,
    },
  )
}

test ok_keeper_after_grace() {
  let b = base()
  all_pass(
    Knobs {
      ..b,
      actor: KeeperActor(VerificationKey(keeper_key)),
      signers: [keeper_key],
      fee_addr: address.from_verification_key(keeper_key),
      oracle_at: now - 300_000,
    },
  )
}

test ok_keeper_anyone_when_list_empty() {
  let b = base()
  all_pass(
    Knobs {
      ..b,
      policy: ShieldPolicy { ..b.policy, keepers: [] },
      actor: KeeperActor(VerificationKey(attacker_key)),
      signers: [attacker_key],
      fee_addr: address.from_verification_key(attacker_key),
      oracle_at: now - 300_000,
    },
  )
}

test ok_capped_partial_save() {
  // need is 406.25 ADA but max_per_save is 300 ADA: a partial save is allowed
  let b = base()
  let a = 300 * ada
  all_pass(
    Knobs {
      ..b,
      policy: ShieldPolicy { ..b.policy, max_per_save: a },
      amount: a,
      pos_added: a,
      fee_paid: a / 100,
    },
  )
}

test ok_protocol_fee_to_treasury() {
  let b = base()
  all_pass(with_global(b, ShieldGlobalParams { ..b.global, protocol_fee_bps: 50 }))
}

test ok_after_cooldown_and_day_rollover() {
  let b = base()
  all_pass(
    Knobs {
      ..b,
      vault: VaultDatum {
        ..b.vault,
        last_save_at: now - 600_000,
        spent_today: 800 * ada,
        day_start: now - 86_400_000,
      },
    },
  )
}

// ❌ direction ----------------------------------------------------------------

test fail_drain_to_attacker() fail {
  // prompt injection: the vault's money goes to an attacker output instead of
  // the position
  let b = base()
  all_pass(Knobs { ..b, pos_added: 0 })
}

test fail_return_to_non_owner() fail {
  all_pass(
    Knobs {
      ..base(),
      is_return: True,
      amount: 100 * ada,
      fee_paid: 0,
      return_addr: address.from_verification_key(attacker_key),
    },
  )
}

test fail_topup_loan_owned_by_someone_else() fail {
  all_pass(Knobs { ..base(), loan_owner: VerificationKey(attacker_key) })
}

test fail_topup_position_not_in_policy() fail {
  let p = PositionRef { market: fixtures.market, position_id: "loan-2", kind: LendingLoan }
  all_pass(Knobs { ..base(), loan_id: "loan-2", redeemer_position: p })
}

test fail_topup_market_not_approved() fail {
  let b = base()
  all_pass(
    with_global(b, ShieldGlobalParams { ..b.global, approved_markets: [fixtures.other_market] }),
  )
}

test fail_vault_loses_more_than_declared() fail {
  // amount is honest but the vault continuation is short by 200 ADA
  all_pass(Knobs { ..base(), vault_removed: Some(need + need / 100 + 200 * ada) })
}

test fail_fee_to_wrong_address() fail {
  all_pass(Knobs { ..base(), fee_addr: address.from_verification_key(attacker_key) })
}

test fail_fee_underpaid() fail {
  all_pass(Knobs { ..base(), fee_paid: 1 })
}

// ❌ need bound ----------------------------------------------------------------

test fail_overreact_10x() fail {
  let a = need * 10
  all_pass(Knobs { ..base(), amount: a, pos_added: a, fee_paid: a / 100 })
}

test fail_amount_above_slippage() fail {
  let a = need * 103 / 100
  all_pass(Knobs { ..base(), amount: a, pos_added: a, fee_paid: a / 100 })
}

test fail_above_max_per_save() fail {
  let b = base()
  all_pass(with_policy(b, ShieldPolicy { ..b.policy, max_per_save: 400 * ada }))
}

test fail_save_when_healthy() fail {
  all_pass(Knobs { ..base(), price: 450_000 })
}

test fail_undersized_save() fail {
  // too small to reach target although no cap binds
  let a = 100 * ada
  all_pass(Knobs { ..base(), amount: a, pos_added: a, fee_paid: a / 100 })
}

test fail_stale_oracle() fail {
  all_pass(Knobs { ..base(), oracle_at: now - 2_000_000 })
}

// ❌ rate limit ---------------------------------------------------------------

test fail_during_cooldown() fail {
  let b = base()
  all_pass(Knobs { ..b, vault: VaultDatum { ..b.vault, last_save_at: now - 1000 } })
}

test fail_daily_cap_exceeded() fail {
  let b = base()
  all_pass(Knobs { ..b, vault: VaultDatum { ..b.vault, spent_today: 500 * ada } })
}

test fail_state_not_recorded() fail {
  all_pass(Knobs { ..base(), cont: Some(fixtures.default_vault()) })
}

test fail_unbounded_validity() fail {
  all_pass(Knobs { ..base(), upper: now + 7_200_000 })
}

// ❌ session ------------------------------------------------------------------

test fail_expired_agent_key() fail {
  let b = base()
  all_pass(with_policy(b, ShieldPolicy { ..b.policy, agent_expires_at: now }))
}

test fail_unknown_signer() fail {
  all_pass(Knobs { ..base(), signers: [attacker_key] })
}

test fail_keeper_before_grace() fail {
  all_pass(
    Knobs {
      ..base(),
      actor: KeeperActor(VerificationKey(keeper_key)),
      signers: [keeper_key],
      fee_addr: address.from_verification_key(keeper_key),
      oracle_at: now - 100_000,
    },
  )
}

test fail_keeper_not_listed() fail {
  all_pass(
    Knobs {
      ..base(),
      actor: KeeperActor(VerificationKey(attacker_key)),
      signers: [attacker_key],
      fee_addr: address.from_verification_key(attacker_key),
      oracle_at: now - 300_000,
    },
  )
}

test fail_keeper_return_to_owner() fail {
  all_pass(
    Knobs {
      ..base(),
      is_return: True,
      amount: 100 * ada,
      fee_paid: 0,
      actor: KeeperActor(VerificationKey(keeper_key)),
      signers: [keeper_key],
      oracle_at: now - 300_000,
    },
  )
}

// ❌ vault structure ----------------------------------------------------------

test fail_paused() fail {
  let b = base()
  all_pass(with_global(b, ShieldGlobalParams { ..b.global, pause_agent_actions: True }))
}

test fail_missing_rule_withdrawal() fail {
  all_pass(
    Knobs { ..base(), withdraw_rules: [fixtures.rule1, fixtures.rule2, fixtures.rule3] },
  )
}

test fail_two_vault_inputs() fail {
  all_pass(Knobs { ..base(), extra_vault_input: True })
}

// properties (I1, I2) ---------------------------------------------------------

/// I2 (accept side): any amount in [need, need·1.02] is accepted.
test prop_amount_within_bound_ok(a via fuzz.int_between(406_250_000, 414_375_000)) {
  all_pass(Knobs { ..base(), amount: a, pos_added: a, fee_paid: a / 100 })
}

/// I2 (reject side): any amount above need·1.02 is rejected.
test prop_amount_above_bound_rejected(
  a via fuzz.int_between(414_375_001, 2_000_000_000),
) fail {
  all_pass(Knobs { ..base(), amount: a, pos_added: a, fee_paid: a / 100 })
}

/// I1: a drain to any address other than the position is never accepted,
/// whatever the amount diverted.
test prop_no_drain(d via fuzz.int_between(1, 400_000_000)) fail {
  let b = base()
  all_pass(
    Knobs {
      ..b,
      pos_added: need - d,
      extra_output: Some(
        Output {
          address: address.from_verification_key(attacker_key),
          value: assets.from_lovelace(d),
          datum: NoDatum,
          reference_script: None,
        },
      ),
    },
  )
}

