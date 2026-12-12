//// Reads the two contracts-library Settings instances Agent Shield uses:
//// the protocol-wide `ShieldGlobal` and each user's `ShieldPolicySettings`.
//// Both are deployed with the library's `settings_typed` validator (shipped
//// precompiled in @contracts-library/meshjs), so changes follow
//// propose -> delay -> apply.

use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}
use contracts_library/settings/utils.{get_settings_datum}
use shield/types.{ShieldGlobal, ShieldGlobalParams, ShieldPolicy, ShieldPolicySettings}

/// Global params from the reference input holding the global settings NFT.
/// The NFT identity must come from validator parameters.
pub fn read_global(
  tx: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> ShieldGlobalParams {
  let datum = get_settings_datum(tx, settings_policy, settings_token_name)
  expect ShieldGlobal { params }: ShieldGlobal = datum.current
  params
}

/// A user's policy from the reference input holding their settings NFT.
pub fn read_policy(
  tx: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> ShieldPolicy {
  let datum = get_settings_datum(tx, settings_policy, settings_token_name)
  expect ShieldPolicySettings { policy }: ShieldPolicySettings = datum.current
  policy
}
