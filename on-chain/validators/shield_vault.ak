//// Agent Shield — the vault holding a user's reserve.
////
//// `OwnerSpend`: the owner may do anything; this path never reads the global
//// settings, so it works even while agent actions are paused (I4).
//// `Save`: an agent or keeper moves funds under the four rule scripts, which
//// must all run as withdraw-0 in the same tx (their hashes live in the global
//// settings). The vault itself checks single input, continuation and value
//// conservation, and fees.

use cardano/address.{Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference, Transaction, find_input}
use contracts_library/authorization.{is_authorized}
use protocol_settings.{read_policy}
use shield/fixtures
use shield/save
use shield/types.{OwnerSpend, Save, ShieldGlobalParams, VaultDatum, VaultRedeemer}

validator shield_vault(global_policy: PolicyId, global_name: AssetName) {
  spend(
    datum: Option<VaultDatum>,
    redeemer: VaultRedeemer,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(d) = datum
    when redeemer is {
      OwnerSpend -> {
        let policy =
          read_policy(tx, d.policy_settings_policy, d.policy_settings_name)
        is_authorized(policy.owner, tx.extra_signatories, tx.withdrawals)
      }
      Save { .. } -> {
        expect Some(own) = find_input(tx.inputs, own_ref)
        let script_hash = own.output.address.payment_credential
        expect Script(vault_hash) = script_hash
        // exactly one vault input, and it is this one
        let only = save.single_vault_input(tx, vault_hash)
        expect only.output_reference == own_ref
        let ctx =
          save.load_with(tx, own, redeemer, global_policy, global_name)
        save.check_vault_save(tx, ctx)
      }
    }
  }

  else(_) {
    fail
  }
}

// ----------------------------------- tests -----------------------------------

fn run(tx: Transaction, r: VaultRedeemer) -> Bool {
  shield_vault.spend(
    fixtures.global_policy,
    fixtures.global_name,
    Some(fixtures.default_vault()),
    r,
    fixtures.vault_ref(),
    tx,
  )
}

test vault_accepts_agent_save() {
  let k = fixtures.base()
  run(fixtures.build(k), fixtures.redeemer(k))
}

test vault_rejects_agent_save_when_paused() fail {
  let k = fixtures.base()
  let k =
    fixtures.Knobs {
      ..k,
      global: ShieldGlobalParams { ..k.global, pause_agent_actions: True },
    }
  run(fixtures.build(k), fixtures.redeemer(k))
}

test vault_owner_spend_while_paused() {
  // I4: the owner path never reads the global settings
  let k = fixtures.base()
  let k =
    fixtures.Knobs {
      ..k,
      global: ShieldGlobalParams { ..k.global, pause_agent_actions: True },
      signers: [fixtures.owner_key],
    }
  run(fixtures.build(k), OwnerSpend)
}

test vault_owner_spend_needs_owner() fail {
  let k = fixtures.Knobs { ..fixtures.base(), signers: [fixtures.agent_key] }
  run(fixtures.build(k), OwnerSpend)
}

test vault_rejects_missing_rule() fail {
  let k =
    fixtures.Knobs {
      ..fixtures.base(),
      withdraw_rules: [fixtures.rule1, fixtures.rule2, fixtures.rule4],
    }
  run(fixtures.build(k), fixtures.redeemer(k))
}
