//// Test fixtures: one valid TopUp save transaction, parameterised by knobs,
//// so each negative test is a one-field mutation.

use aiken/collection/list
use aiken/interval
use cardano/address.{Address, Credential, Script, VerificationKey}
use cardano/assets.{add, from_lovelace}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Spend, Transaction, placeholder,
}
use contracts_library/settings/types.{SettingsDatum} as cl_types
use shield/types.{
  Actor, AgentActor, LendingLoan, LoanDatum, OracleDatum, PositionRef,
  ReturnToOwner, Save, ShieldGlobal, ShieldGlobalParams, ShieldPolicy,
  ShieldPolicySettings, TopUp, VaultDatum, VaultRedeemer,
}

pub const vault_hash = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

pub const market = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

pub const other_market =
  #"bcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbc"

pub const global_policy =
  #"c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1"

pub const global_name = "global"

pub const user_policy = #"c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2"

pub const user_name = "policy"

pub const oracle_policy =
  #"d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1"

pub const oracle_name = "oracle"

pub const rule1 = #"e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1"

pub const rule2 = #"e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2"

pub const rule3 = #"e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3"

pub const rule4 = #"e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4"

pub const owner_key = #"01010101010101010101010101010101010101010101010101010101"

pub const agent_key = #"02020202020202020202020202020202020202020202020202020202"

pub const keeper_key = #"03030303030303030303030303030303030303030303030303030303"

pub const attacker_key =
  #"66666666666666666666666666666666666666666666666666666666"

pub const treasury_key =
  #"07070707070707070707070707070707070707070707070707070707"

pub const now = 1_800_000_000_000

pub const ada = 1_000_000

pub fn owner_addr() -> Address {
  address.from_verification_key(owner_key)
}

pub fn position() -> PositionRef {
  PositionRef { market, position_id: "loan-1", kind: LendingLoan }
}

pub fn default_policy() -> ShieldPolicy {
  ShieldPolicy {
    owner: VerificationKey(owner_key),
    owner_addr: owner_addr(),
    positions: [position()],
    target_health_bps: 15000,
    trigger_health_bps: 12000,
    max_per_save: 500 * ada,
    max_per_day: 800 * ada,
    cooldown_ms: 600_000,
    agent: VerificationKey(agent_key),
    agent_expires_at: now + 7 * 86_400_000,
    keepers: [VerificationKey(keeper_key)],
    keeper_grace_ms: 300_000,
    save_fee_bps: 100,
  }
}

pub fn default_global() -> ShieldGlobalParams {
  ShieldGlobalParams {
    pause_agent_actions: False,
    max_oracle_age_ms: 900_000,
    protocol_fee_bps: 0,
    treasury: address.from_verification_key(treasury_key),
    approved_markets: [market],
    oracle_policy,
    oracle_name,
    rules: [rule1, rule2, rule3, rule4],
  }
}

/// Every knob of a save transaction.
pub type Knobs {
  /// The redeemer's action is built from these.
  is_return: Bool,
  amount: Int,
  /// Lovelace actually added to the position output.
  pos_added: Int,
  /// Lovelace actually removed from the vault (default amount + fees).
  vault_removed: Option<Int>,
  fee_paid: Int,
  fee_addr: Address,
  return_addr: Address,
  price: Int,
  oracle_at: Int,
  loan_owner: Credential,
  loan_id: ByteArray,
  loan_market: ByteArray,
  redeemer_position: PositionRef,
  signers: List<ByteArray>,
  actor: Actor,
  vault: VaultDatum,
  cont: Option<VaultDatum>,
  policy: ShieldPolicy,
  global: ShieldGlobalParams,
  withdraw_rules: List<ByteArray>,
  extra_vault_input: Bool,
  extra_output: Option<Output>,
  lower: Int,
  upper: Int,
}

pub const vault_lovelace = 1000 * ada

pub const loan_collateral = 1000 * ada

pub const loan_debt = 300_000_000

/// Price $0.40: health 1.0667 (< trigger 1.2). Need to 1.5 = 406.25 ADA.
pub const crash_price = 400_000

pub const need = 406_250_000

pub fn default_vault() -> VaultDatum {
  VaultDatum {
    policy_settings_policy: user_policy,
    policy_settings_name: user_name,
    last_save_at: 0,
    spent_today: 0,
    day_start: now - 1000,
  }
}

pub fn base() -> Knobs {
  Knobs {
    is_return: False,
    amount: need,
    pos_added: need,
    vault_removed: None,
    fee_paid: need / 100,
    fee_addr: address.from_verification_key(agent_key),
    return_addr: owner_addr(),
    price: crash_price,
    oracle_at: now - 60_000,
    loan_owner: VerificationKey(owner_key),
    loan_id: "loan-1",
    loan_market: market,
    redeemer_position: position(),
    signers: [agent_key],
    actor: AgentActor,
    vault: default_vault(),
    cont: None,
    policy: default_policy(),
    global: default_global(),
    withdraw_rules: [rule1, rule2, rule3, rule4],
    extra_vault_input: False,
    extra_output: None,
    lower: now,
    upper: now + 120_000,
  }
}

pub fn ref(i: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"0000000000000000000000000000000000000000000000000000000000000000",
    output_index: i,
  }
}

pub fn vault_ref() -> OutputReference {
  ref(0)
}

fn settings_input(i: Int, policy: ByteArray, name: ByteArray, current: Data) {
  Input {
    output_reference: ref(i),
    output: Output {
      address: address.from_script(policy),
      value: from_lovelace(2 * ada) |> add(policy, name, 1),
      datum: InlineDatum(SettingsDatum { current, next: None, next_apply: None }),
      reference_script: None,
    },
  }
}

pub fn loan(k: Knobs, collateral: Int) -> LoanDatum {
  LoanDatum {
    owner: k.loan_owner,
    owner_addr: owner_addr(),
    collateral_lovelace: collateral,
    debt_usdm: loan_debt,
    liq_threshold_bps: 8000,
    loan_id: k.loan_id,
  }
}

pub fn redeemer(k: Knobs) -> VaultRedeemer {
  let action =
    if k.is_return {
      ReturnToOwner { amount: k.amount, out_ix: 1 }
    } else {
      TopUp {
        position: k.redeemer_position,
        amount: k.amount,
        pos_in_ix: 1,
        pos_out_ix: 0,
      }
    }
  Save {
    action,
    actor: k.actor,
    cont_ix: 2,
    fee_ix: 3,
    treasury_ix: 4,
    decision_hash: #"deadbeef",
  }
}

pub fn build(k: Knobs) -> Transaction {
  let fee = if k.is_return { 0 } else { k.amount * k.policy.save_fee_bps / 10_000 }
  let pfee =
    if k.is_return { 0 } else { k.amount * k.global.protocol_fee_bps / 10_000 }
  let removed =
    when k.vault_removed is {
      Some(r) -> r
      None -> k.amount + fee + pfee
    }
  let vault_addr = address.from_script(vault_hash)
  let vault_in =
    Input {
      output_reference: vault_ref(),
      output: Output {
        address: vault_addr,
        value: from_lovelace(vault_lovelace),
        datum: InlineDatum(k.vault),
        reference_script: None,
      },
    }
  let loan_addr = address.from_script(k.loan_market)
  let loan_in =
    Input {
      output_reference: ref(1),
      output: Output {
        address: loan_addr,
        value: from_lovelace(loan_collateral),
        datum: InlineDatum(loan(k, loan_collateral)),
        reference_script: None,
      },
    }
  let (spent, day_start) =
    if k.lower >= k.vault.day_start + 86_400_000 {
      (0, k.lower)
    } else {
      (k.vault.spent_today, k.vault.day_start)
    }
  let cont_datum =
    when k.cont is {
      Some(d) -> d
      None ->
        if k.is_return {
          k.vault
        } else {
          VaultDatum {
            ..k.vault,
            last_save_at: k.upper,
            spent_today: spent + k.amount,
            day_start,
          }
        }
    }
  let first =
    if k.is_return {
      // the loan is untouched; output 0 is a placeholder, 1 pays the owner
      Output {
        address: address.from_verification_key(attacker_key),
        value: from_lovelace(2 * ada),
        datum: transaction.NoDatum,
        reference_script: None,
      }
    } else {
      Output {
        address: loan_addr,
        value: from_lovelace(loan_collateral + k.pos_added),
        datum: InlineDatum(loan(k, loan_collateral + k.pos_added)),
        reference_script: None,
      }
    }
  let second =
    if k.is_return {
      Output {
        address: k.return_addr,
        value: from_lovelace(k.amount),
        datum: transaction.NoDatum,
        reference_script: None,
      }
    } else {
      Output {
        address: address.from_verification_key(owner_key),
        value: from_lovelace(2 * ada),
        datum: transaction.NoDatum,
        reference_script: None,
      }
    }
  let outputs =
    [
      first,
      second,
      Output {
        address: vault_addr,
        value: from_lovelace(vault_lovelace - removed),
        datum: InlineDatum(cont_datum),
        reference_script: None,
      },
      Output {
        address: k.fee_addr,
        value: from_lovelace(k.fee_paid),
        datum: transaction.NoDatum,
        reference_script: None,
      },
      Output {
        address: k.global.treasury,
        value: from_lovelace(pfee),
        datum: transaction.NoDatum,
        reference_script: None,
      },
    ]
  let outputs =
    when k.extra_output is {
      Some(o) -> list.concat(outputs, [o])
      None -> outputs
    }
  let extra =
    if k.extra_vault_input {
      [
        Input {
          output_reference: ref(7),
          output: Output {
            address: vault_addr,
            value: from_lovelace(10 * ada),
            datum: InlineDatum(k.vault),
            reference_script: None,
          },
        },
      ]
    } else {
      []
    }
  let r: Data = redeemer(k)
  let global_data: Data = ShieldGlobal { params: k.global }
  let policy_data: Data = ShieldPolicySettings { policy: k.policy }
  Transaction {
    ..placeholder,
    inputs: list.concat([vault_in, loan_in], extra),
    reference_inputs: [
      settings_input(10, global_policy, global_name, global_data),
      settings_input(11, user_policy, user_name, policy_data),
      Input {
        output_reference: ref(12),
        output: Output {
          address: address.from_script(oracle_policy),
          value: from_lovelace(2 * ada) |> add(oracle_policy, oracle_name, 1),
          datum: InlineDatum(
            OracleDatum { price_e6: k.price, updated_at: k.oracle_at },
          ),
          reference_script: None,
        },
      },
    ],
    outputs,
    withdrawals: list.map(k.withdraw_rules, fn(h) { Pair(Script(h), 0) }),
    validity_range: interval.between(k.lower, k.upper),
    extra_signatories: k.signers,
    redeemers: [Pair(Spend(vault_ref()), r)],
  }
}
