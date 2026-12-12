//// Pay-per-save escrow. The owner pre-funds it; it pays `fee_per_save` to
//// whoever performed a successful Save, in that same transaction, on *this
//// owner's* vault, and to nobody else.
////
//// - The Save is identified by a `shield_vault` input spent with a `Save`
////   redeemer whose datum names the escrow's policy Settings instance. That
////   binds the payout to this owner's vault: a save on another vault (even a
////   dust vault the agent controls) cannot unlock it.
//// - The payee comes from the Save: a keeper's credential from the redeemer,
////   the agent's from the owner's policy (reference input). The vault script
////   runs in the same tx, so the Save itself is fully checked.
//// - One escrow input and one vault input per tx; the continuation keeps the
////   datum and the rest of the funds.

use aiken/collection/list
use aiken/collection/pairs
use aiken/crypto.{ScriptHash}
use cardano/address.{Address, Credential, Script, VerificationKey}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Spend, Transaction, find_input,
}
use contracts_library/authorization.{is_authorized}
use protocol_settings
use shield/fixtures
use shield/types.{
  AgentActor, EscrowDatum, EscrowRedeemer, KeeperActor, Payout, Refund, Save,
  VaultDatum, VaultRedeemer,
}

validator save_escrow(vault_hash: ScriptHash) {
  spend(
    datum: Option<EscrowDatum>,
    redeemer: EscrowRedeemer,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(d) = datum
    when redeemer is {
      Refund -> is_authorized(d.owner, tx.extra_signatories, tx.withdrawals)
      Payout { pay_ix, cont_ix } -> {
        expect Some(own) = find_input(tx.inputs, own_ref)
        let own_cred = own.output.address.payment_credential
        expect [_] = list.filter(
          tx.inputs,
          fn(i) { i.output.address.payment_credential == own_cred },
        )
        expect [vault_in] = list.filter(
          tx.inputs,
          fn(i) { i.output.address.payment_credential == Script(vault_hash) },
        )
        expect InlineDatum(raw_vd) = vault_in.output.datum
        expect vd: VaultDatum = raw_vd
        expect Some(raw_r) = pairs.get_first(
          tx.redeemers,
          Spend(vault_in.output_reference),
        )
        expect vr: VaultRedeemer = raw_r
        expect Save { actor, .. } = vr
        let payee: Credential = when actor is {
          KeeperActor { keeper } -> keeper
          AgentActor ->
            protocol_settings.read_policy(
              tx,
              d.policy_settings_policy,
              d.policy_settings_name,
            ).agent
        }
        expect Some(pay) = list.at(tx.outputs, pay_ix)
        expect Some(cont) = list.at(tx.outputs, cont_ix)
        and {
          vd.policy_settings_policy == d.policy_settings_policy,
          vd.policy_settings_name == d.policy_settings_name,
          pay.address.payment_credential == payee,
          assets.lovelace_of(pay.value) >= d.fee_per_save,
          cont.address == own.output.address,
          cont.datum == own.output.datum,
          assets.lovelace_of(cont.value) >= assets.lovelace_of(own.output.value) - d.fee_per_save,
        }
      }
    }
  }

  else(_) {
    fail
  }
}

// ----------------------------------- tests -----------------------------------

const escrow_hash = #"e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5"

const fee = 5_000_000

fn escrow_datum() -> EscrowDatum {
  EscrowDatum {
    owner: VerificationKey(fixtures.owner_key),
    policy_settings_policy: fixtures.user_policy,
    policy_settings_name: fixtures.user_name,
    fee_per_save: fee,
  }
}

fn escrow_out(d: EscrowDatum, lovelace: Int) -> Output {
  Output {
    address: address.from_script(escrow_hash),
    value: assets.from_lovelace(lovelace),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

fn escrow_ref(i: Int) -> OutputReference {
  OutputReference { transaction_id: #"ee", output_index: i }
}

/// The fixture's valid Save tx, plus the escrow input, the payout and the continuation.
fn with_escrow(
  k: fixtures.Knobs,
  d: EscrowDatum,
  pay_to: Address,
  pay: Int,
  cont: Int,
  extra: List<Input>,
) -> Transaction {
  let tx = fixtures.build(k)
  Transaction {
    ..tx,
    inputs: list.concat(
      tx.inputs,
      [
        Input {
          output_reference: escrow_ref(0),
          output: escrow_out(d, 50_000_000),
        },
        ..extra
      ],
    ),
    outputs: list.concat(
      tx.outputs,
      [
        Output {
          address: pay_to,
          value: assets.from_lovelace(pay),
          datum: transaction.NoDatum,
          reference_script: None,
        },
        escrow_out(d, cont),
      ],
    ),
  }
}

fn payout(tx: Transaction) -> Bool {
  payout_with(escrow_datum(), tx)
}

fn payout_with(d: EscrowDatum, tx: Transaction) -> Bool {
  let n = list.length(tx.outputs)
  save_escrow.spend(
    fixtures.vault_hash,
    Some(d),
    Payout { pay_ix: n - 2, cont_ix: n - 1 },
    escrow_ref(0),
    tx,
  )
}

fn agent_addr() -> Address {
  address.from_verification_key(fixtures.agent_key)
}

test escrow_pays_agent_for_a_save() {
  payout(
    with_escrow(
      fixtures.base(),
      escrow_datum(),
      agent_addr(),
      fee,
      45_000_000,
      [],
    ),
  )
}

test escrow_pays_keeper_for_a_keeper_save() {
  let k = fixtures.Knobs {
    ..fixtures.base(),
    actor: KeeperActor { keeper: VerificationKey(fixtures.keeper_key) },
  }
  payout(
    with_escrow(
      k,
      escrow_datum(),
      address.from_verification_key(fixtures.keeper_key),
      fee,
      45_000_000,
      [],
    ),
  )
}

test escrow_pays_only_the_actor() fail {
  payout(
    with_escrow(
      fixtures.base(),
      escrow_datum(),
      address.from_verification_key(fixtures.attacker_key),
      fee,
      45_000_000,
      [],
    ),
  )
}

test escrow_pays_at_most_the_fee() fail {
  payout(
    with_escrow(
      fixtures.base(),
      escrow_datum(),
      agent_addr(),
      fee,
      44_999_999,
      [],
    ),
  )
}

test escrow_needs_a_save_on_this_vault() fail {
  // the escrow names another user's policy instance
  let d = EscrowDatum { ..escrow_datum(), policy_settings_name: "someone-else" }
  payout_with(
    d,
    with_escrow(fixtures.base(), d, agent_addr(), fee, 45_000_000, []),
  )
}

test escrow_needs_a_vault_save() fail {
  // no vault input at all: just the escrow and a payout
  let tx = with_escrow(
    fixtures.base(),
    escrow_datum(),
    agent_addr(),
    fee,
    45_000_000,
    [],
  )
  payout(
    Transaction {
      ..tx,
      inputs: list.filter(
        tx.inputs,
        fn(i) {
          i.output.address.payment_credential != Script(fixtures.vault_hash)
        },
      ),
    },
  )
}

test escrow_one_payout_per_tx() fail {
  payout(
    with_escrow(
      fixtures.base(),
      escrow_datum(),
      agent_addr(),
      fee,
      45_000_000,
      [
        Input {
          output_reference: escrow_ref(1),
          output: escrow_out(escrow_datum(), 50_000_000),
        },
      ],
    ),
  )
}

test escrow_refund_by_owner() {
  save_escrow.spend(
    fixtures.vault_hash,
    Some(escrow_datum()),
    Refund,
    escrow_ref(0),
    Transaction {
      ..transaction.placeholder,
      extra_signatories: [fixtures.owner_key],
    },
  )
}

test escrow_refund_needs_owner() fail {
  save_escrow.spend(
    fixtures.vault_hash,
    Some(escrow_datum()),
    Refund,
    escrow_ref(0),
    Transaction {
      ..transaction.placeholder,
      extra_signatories: [fixtures.agent_key],
    },
  )
}
