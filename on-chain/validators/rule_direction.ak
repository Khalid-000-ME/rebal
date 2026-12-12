//// Agent Shield rule script (withdraw-0): see `shield/save.check_direction`.
//// Invoked by every `Save` of the shield vault; validates the whole tx.

use aiken/crypto.{ScriptHash}
use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/withdraw_zero.{accept_registration}
use shield/fixtures
use shield/save

validator rule_direction(
  vault_hash: ScriptHash,
  global_policy: PolicyId,
  global_name: AssetName,
) {
  withdraw(_redeemer: Data, _account: Credential, tx: Transaction) {
    let ctx = save.load(tx, vault_hash, global_policy, global_name)
    save.check_direction(tx, ctx)
  }

  publish(_redeemer: Data, certificate: Certificate, _tx: Transaction) {
    accept_registration(certificate)
  }

  else(_) {
    fail
  }
}

// ----------------------------------- tests -----------------------------------

test rule_direction_accepts_valid_save() {
  let tx = fixtures.build(fixtures.base())
  rule_direction.withdraw(
    fixtures.vault_hash,
    fixtures.global_policy,
    fixtures.global_name,
    "",
    Script(fixtures.rule1),
    tx,
  )
}
