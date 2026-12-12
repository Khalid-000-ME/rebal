//// Mock lending market: each loan is a UTxO holding its collateral (lovelace)
//// and a `LoanDatum`. Debt is book-kept in the datum (no real USDM pool in the
//// mock). Anyone may add collateral; only the owner may withdraw; anyone may
//// liquidate a loan whose health is below 1.0 at a fresh oracle price. A
//// liquidation does not pay the liquidator directly: all the collateral goes
//// to `buyback_vault` (Grace Buyback), where the former owner can buy it back
//// for the debt's value plus the bonus until `upper + grace_window_ms`.

use aiken/collection/list
use aiken/crypto.{ScriptHash}
use aiken/interval
use cardano/address.{Address, Credential, VerificationKey}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, find_input,
}
use contracts_library/authorization.{is_authorized}
use shield/fixtures
use shield/math
use shield/save
use shield/types.{BuybackDatum, LoanDatum, OracleDatum}

pub type LoanRedeemer {
  AddCollateral { out_ix: Int }
  Withdraw
  /// `out_ix`: the buyback vault output; the liquidator names where the
  /// buyback payment (or, after the window, the collateral) goes.
  Liquidate { out_ix: Int, liquidator: Credential, liquidator_addr: Address }
}

/// Liquidation bonus, included in the buyback price.
pub const liquidation_bonus_bps = 500

validator mock_lending(
  oracle_policy: PolicyId,
  oracle_name: AssetName,
  max_oracle_age_ms: Int,
  buyback_hash: ScriptHash,
  grace_window_ms: Int,
) {
  spend(
    datum: Option<LoanDatum>,
    redeemer: LoanRedeemer,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(d) = datum
    expect Some(own) = find_input(tx.inputs, own_ref)
    // one loan per tx (double-satisfaction guard)
    expect [_] = list.filter(
      tx.inputs,
      fn(i) {
        i.output.address.payment_credential == own.output.address.payment_credential
      },
    )
    when redeemer is {
      AddCollateral { out_ix } -> {
        expect Some(out) = list.at(tx.outputs, out_ix)
        expect InlineDatum(raw) = out.datum
        expect nd: LoanDatum = raw
        let added = nd.collateral_lovelace - d.collateral_lovelace
        and {
          added > 0,
          out.address == own.output.address,
          nd == LoanDatum { ..d, collateral_lovelace: nd.collateral_lovelace },
          assets.match(out.value, own.output.value, fn(a, b) { a - b == added }),
        }
      }
      Withdraw -> is_authorized(d.owner, tx.extra_signatories, tx.withdrawals)
      Liquidate { out_ix, liquidator, liquidator_addr } -> {
        let (_, upper) = save.bounds(tx)
        let o = save.oracle_from(tx, oracle_policy, oracle_name)
        expect Some(out) = list.at(tx.outputs, out_ix)
        expect InlineDatum(raw) = out.datum
        expect bd: BuybackDatum = raw
        and {
          save.fresh(o, upper, max_oracle_age_ms),
          math.health_bps(
            d.collateral_lovelace,
            d.debt_usdm,
            d.liq_threshold_bps,
            o.price_e6,
          ) < 10_000,
          out.address == address.from_script(buyback_hash),
          assets.lovelace_of(out.value) >= assets.lovelace_of(own.output.value),
          bd == BuybackDatum {
            owner: d.owner,
            owner_addr: d.owner_addr,
            liquidator,
            liquidator_addr,
            price_lovelace: math.buyback_price(
              d.debt_usdm,
              o.price_e6,
              liquidation_bonus_bps,
            ),
            deadline: upper + grace_window_ms,
            loan_id: d.loan_id,
          },
        }
      }
    }
  }

  else(_) {
    fail
  }
}

// ----------------------------------- tests -----------------------------------

fn loan_tx(k: fixtures.Knobs) -> Transaction {
  fixtures.build(k)
}

fn run_loan(k: fixtures.Knobs, r: LoanRedeemer) -> Bool {
  mock_lending.spend(
    fixtures.oracle_policy,
    fixtures.oracle_name,
    900_000,
    buyback,
    grace_ms,
    Some(fixtures.loan(k, fixtures.loan_collateral)),
    r,
    fixtures.ref(1),
    loan_tx(k),
  )
}

test lending_add_collateral_by_anyone() {
  run_loan(fixtures.base(), AddCollateral { out_ix: 0 })
}

test lending_add_collateral_must_add() fail {
  run_loan(
    fixtures.Knobs { ..fixtures.base(), pos_added: 0 },
    AddCollateral { out_ix: 0 },
  )
}

test lending_withdraw_needs_owner() fail {
  run_loan(fixtures.base(), Withdraw)
}

test lending_withdraw_by_owner() {
  run_loan(
    fixtures.Knobs { ..fixtures.base(), signers: [fixtures.owner_key] },
    Withdraw,
  )
}

// ---- liquidation → Grace Buyback

const buyback = #"b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0"

const grace_ms = 600_000

const liquidator = #"0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a"

const upper = fixtures.now + 60_000

fn liq_datum(price: Int) -> BuybackDatum {
  let k = fixtures.base()
  BuybackDatum {
    owner: k.loan_owner,
    owner_addr: fixtures.owner_addr(),
    liquidator: VerificationKey(liquidator),
    liquidator_addr: address.from_verification_key(liquidator),
    price_lovelace: math.buyback_price(fixtures.loan_debt, price, 500),
    deadline: upper + grace_ms,
    loan_id: k.loan_id,
  }
}

fn liq_tx(
  price: Int,
  to: Address,
  lovelace: Int,
  bd: BuybackDatum,
) -> Transaction {
  let k = fixtures.base()
  Transaction {
    ..transaction.placeholder,
    inputs: [
      Input {
        output_reference: fixtures.ref(1),
        output: Output {
          address: address.from_script(fixtures.market),
          value: assets.from_lovelace(fixtures.loan_collateral),
          datum: InlineDatum(fixtures.loan(k, fixtures.loan_collateral)),
          reference_script: None,
        },
      },
    ],
    reference_inputs: [
      Input {
        output_reference: fixtures.ref(12),
        output: Output {
          address: address.from_script(fixtures.oracle_policy),
          value: assets.from_lovelace(2_000_000)
            |> assets.add(fixtures.oracle_policy, fixtures.oracle_name, 1),
          datum: InlineDatum(
            OracleDatum { price_e6: price, updated_at: fixtures.now - 10_000 },
          ),
          reference_script: None,
        },
      },
    ],
    outputs: [
      Output {
        address: to,
        value: assets.from_lovelace(lovelace),
        datum: InlineDatum(bd),
        reference_script: None,
      },
    ],
    validity_range: interval.between(fixtures.now - 60_000, upper),
  }
}

fn liquidate(tx: Transaction) -> Bool {
  run_loan_tx(
    tx,
    Liquidate {
      out_ix: 0,
      liquidator: VerificationKey(liquidator),
      liquidator_addr: address.from_verification_key(liquidator),
    },
  )
}

fn run_loan_tx(tx: Transaction, r: LoanRedeemer) -> Bool {
  mock_lending.spend(
    fixtures.oracle_policy,
    fixtures.oracle_name,
    900_000,
    buyback,
    grace_ms,
    Some(fixtures.loan(fixtures.base(), fixtures.loan_collateral)),
    r,
    fixtures.ref(1),
    tx,
  )
}

test lending_liquidate_to_buyback() {
  // $0.30: health 0.8; buyback price 1050 ADA
  liquidate(
    liq_tx(
      300_000,
      address.from_script(buyback),
      fixtures.loan_collateral,
      liq_datum(300_000),
    ),
  )
}

test lending_liquidate_healthy_fails() fail {
  liquidate(
    liq_tx(
      400_000,
      address.from_script(buyback),
      fixtures.loan_collateral,
      liq_datum(400_000),
    ),
  )
}

test lending_liquidate_to_liquidator_fails() fail {
  liquidate(
    liq_tx(
      300_000,
      address.from_verification_key(liquidator),
      fixtures.loan_collateral,
      liq_datum(300_000),
    ),
  )
}

test lending_liquidate_skims_collateral_fails() fail {
  liquidate(
    liq_tx(
      300_000,
      address.from_script(buyback),
      fixtures.loan_collateral - 1,
      liq_datum(300_000),
    ),
  )
}

test lending_liquidate_cheap_buyback_datum_fails() fail {
  liquidate(
    liq_tx(
      300_000,
      address.from_script(buyback),
      fixtures.loan_collateral,
      BuybackDatum { ..liq_datum(300_000), price_lovelace: 1 },
    ),
  )
}

test lending_liquidate_short_window_fails() fail {
  liquidate(
    liq_tx(
      300_000,
      address.from_script(buyback),
      fixtures.loan_collateral,
      BuybackDatum { ..liq_datum(300_000), deadline: upper },
    ),
  )
}

test lending_liquidate_steals_ownership_fails() fail {
  liquidate(
    liq_tx(
      300_000,
      address.from_script(buyback),
      fixtures.loan_collateral,
      BuybackDatum { ..liq_datum(300_000), owner: VerificationKey(liquidator) },
    ),
  )
}
