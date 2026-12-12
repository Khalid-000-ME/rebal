//// Health-factor arithmetic. All integer, no division on the safety path
//// (cross-multiplied), so rounding never favours the caller.

use aiken/fuzz

pub const bps = 10_000

/// Collateral value in USDM base units: lovelace * price_e6 / 1e6.
/// health_bps = value * liq_threshold_bps / debt  (10000 = 1.0)
pub fn health_bps(
  collateral_lovelace: Int,
  debt_usdm: Int,
  liq_threshold_bps: Int,
  price_e6: Int,
) -> Int {
  if debt_usdm <= 0 {
    // No debt: infinitely healthy.
    1_000_000_000
  } else {
    collateral_lovelace * price_e6 * liq_threshold_bps / (
      1_000_000 * debt_usdm
    )
  }
}

/// Lovelace needed to bring health to `target_bps` (rounded up, 0 if healthy).
/// need = ceil((target*debt*1e6 - lovelace*price*thr) / (price*thr))
pub fn need_lovelace(
  collateral_lovelace: Int,
  debt_usdm: Int,
  liq_threshold_bps: Int,
  price_e6: Int,
  target_bps: Int,
) -> Int {
  let gap = target_bps * debt_usdm * 1_000_000 - collateral_lovelace * price_e6 * liq_threshold_bps
  if gap <= 0 {
    0
  } else {
    let d = price_e6 * liq_threshold_bps
    ( gap + d - 1 ) / d
  }
}

/// `amount <= ceil(need * 1.02)`: at most 2% slippage over the computed need.
pub fn within_need(amount: Int, need: Int) -> Bool {
  amount * 100 <= need * 102 + 99
}

pub fn fee_of(amount: Int, fee_bps: Int) -> Int {
  amount * fee_bps / bps
}

// ----------------------------------- tests -----------------------------------

test health_example() {
  // 1000 ADA at $0.45 = $450; debt $300; thr 80% -> 450*0.8/300 = 1.2
  health_bps(1_000_000_000, 300_000_000, 8000, 450_000) == 12000
}

test need_restores_target() {
  let need = need_lovelace(1_000_000_000, 300_000_000, 8000, 450_000, 15000)
  health_bps(1_000_000_000 + need, 300_000_000, 8000, 450_000) >= 15000 && health_bps(
    1_000_000_000 + need - 1_000_000,
    300_000_000,
    8000,
    450_000,
  ) < 15000
}

test need_zero_when_healthy() {
  need_lovelace(2_000_000_000, 300_000_000, 8000, 450_000, 15000) == 0
}

test prop_need_restores(seed via fuzz_inputs()) {
  let (coll, debt, price) = seed
  let need = need_lovelace(coll, debt, 8000, price, 15000)
  health_bps(coll + need, debt, 8000, price) >= 15000
}

fn fuzz_inputs() -> Fuzzer<(Int, Int, Int)> {
  fuzz.map3(
    fuzz.int_between(1_000_000, 10_000_000_000),
    fuzz.int_between(1_000_000, 5_000_000_000),
    fuzz.int_between(10_000, 5_000_000),
    fn(c, d, p) { (c, d, p) },
  )
}

/// Lovelace the owner pays to buy back liquidated collateral: the debt's ADA
/// value at the liquidation price, plus `bonus_bps`, rounded up.
pub fn buyback_price(debt_usdm: Int, price_e6: Int, bonus_bps: Int) -> Int {
  let num = debt_usdm * 1_000_000 * ( 10_000 + bonus_bps )
  let den = price_e6 * 10_000
  ( num + den - 1 ) / den
}

test buyback_price_examples() {
  and {
    // 300 USDM at $0.30 = 1000 ADA, +5% = 1050 ADA
    buyback_price(300_000_000, 300_000, 500) == 1_050_000_000,
    // rounds up
    buyback_price(1, 3_000_000, 0) == 1,
  }
}
