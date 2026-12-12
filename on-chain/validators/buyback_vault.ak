//// Grace Buyback vault. `mock_lending`'s `Liquidate` sends a liquidated loan's
//// collateral here, with a `BuybackDatum` it computes itself (this script
//// cannot see how its output was made, so the market checks the datum).
////
//// - `Exercise`: until `deadline` (tx upper bound), the owner takes the
////   collateral by paying `price_lovelace` to the liquidator.
//// - `Claim`: once `deadline` has passed (tx lower bound), the liquidator
////   takes it.
////
//// One buyback input per transaction, so one payment cannot settle two.

use aiken/collection/list
use aiken/interval
use cardano/address.{Address, VerificationKey}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, find_input,
}
use contracts_library/authorization.{is_authorized}
use shield/save
use shield/types.{BuybackDatum, BuybackRedeemer, Claim, Exercise}

validator buyback_vault {
  spend(
    datum: Option<BuybackDatum>,
    redeemer: BuybackRedeemer,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(d) = datum
    expect Some(own) = find_input(tx.inputs, own_ref)
    expect [_] = list.filter(
      tx.inputs,
      fn(i) {
        i.output.address.payment_credential == own.output.address.payment_credential
      },
    )
    let (lower, upper) = save.bounds(tx)
    when redeemer is {
      Exercise { pay_ix } -> {
        expect Some(pay) = list.at(tx.outputs, pay_ix)
        and {
          upper <= d.deadline,
          is_authorized(d.owner, tx.extra_signatories, tx.withdrawals),
          pay.address == d.liquidator_addr,
          assets.lovelace_of(pay.value) >= d.price_lovelace,
        }
      }
      Claim -> and {
          lower > d.deadline,
          is_authorized(d.liquidator, tx.extra_signatories, tx.withdrawals),
        }
    }
  }

  else(_) {
    fail
  }
}

// ----------------------------------- tests -----------------------------------

const vault = #"b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0"

const owner = #"01010101010101010101010101010101010101010101010101010101"

const liquidator = #"0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a"

const stranger = #"66666666666666666666666666666666666666666666666666666666"

const deadline = 1_800_000_600_000

fn bb_datum() -> BuybackDatum {
  BuybackDatum {
    owner: VerificationKey(owner),
    owner_addr: address.from_verification_key(owner),
    liquidator: VerificationKey(liquidator),
    liquidator_addr: address.from_verification_key(liquidator),
    price_lovelace: 1_050_000_000,
    deadline,
    loan_id: "loan-1",
  }
}

fn bb_input(i: Int) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: #"cc", output_index: i },
    output: Output {
      address: address.from_script(vault),
      value: assets.from_lovelace(1_000_000_000),
      datum: InlineDatum(bb_datum()),
      reference_script: None,
    },
  }
}

fn bb_tx(
  lower: Int,
  upper: Int,
  signer: ByteArray,
  pay_to: Address,
  pay: Int,
  extra_inputs: List<Input>,
) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [bb_input(0), ..extra_inputs],
    outputs: [
      Output {
        address: pay_to,
        value: assets.from_lovelace(pay),
        datum: transaction.NoDatum,
        reference_script: None,
      },
    ],
    validity_range: interval.between(lower, upper),
    extra_signatories: [signer],
  }
}

fn run(tx: Transaction, r: BuybackRedeemer) -> Bool {
  buyback_vault.spend(
    Some(bb_datum()),
    r,
    OutputReference { transaction_id: #"cc", output_index: 0 },
    tx,
  )
}

fn liq_addr() -> Address {
  address.from_verification_key(liquidator)
}

test buyback_owner_exercises_in_window() {
  run(
    bb_tx(deadline - 120_000, deadline, owner, liq_addr(), 1_050_000_000, []),
    Exercise { pay_ix: 0 },
  )
}

test buyback_exercise_after_deadline_fails() fail {
  run(
    bb_tx(deadline - 60_000, deadline + 1, owner, liq_addr(), 1_050_000_000, []),
    Exercise { pay_ix: 0 },
  )
}

test buyback_exercise_underpaid_fails() fail {
  run(
    bb_tx(deadline - 120_000, deadline, owner, liq_addr(), 1_049_999_999, []),
    Exercise { pay_ix: 0 },
  )
}

test buyback_exercise_pays_wrong_party_fails() fail {
  run(
    bb_tx(
      deadline - 120_000,
      deadline,
      owner,
      address.from_verification_key(stranger),
      1_050_000_000,
      [],
    ),
    Exercise { pay_ix: 0 },
  )
}

test buyback_exercise_needs_owner() fail {
  run(
    bb_tx(deadline - 120_000, deadline, stranger, liq_addr(), 1_050_000_000, []),
    Exercise { pay_ix: 0 },
  )
}

test buyback_one_payment_cannot_settle_two() fail {
  run(
    bb_tx(
      deadline - 120_000,
      deadline,
      owner,
      liq_addr(),
      1_050_000_000,
      [bb_input(1)],
    ),
    Exercise { pay_ix: 0 },
  )
}

test buyback_liquidator_claims_after_deadline() {
  run(
    bb_tx(deadline + 1, deadline + 60_000, liquidator, liq_addr(), 0, []),
    Claim,
  )
}

test buyback_early_claim_fails() fail {
  run(bb_tx(deadline, deadline + 60_000, liquidator, liq_addr(), 0, []), Claim)
}

test buyback_claim_needs_liquidator() fail {
  run(
    bb_tx(deadline + 1, deadline + 60_000, stranger, liq_addr(), 0, []),
    Claim,
  )
}
