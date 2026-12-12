// Health-factor arithmetic, identical to on-chain/lib/shield/math.ak.
export const BPS = 10_000n;

export function healthBps(collateral: bigint, debt: bigint, thrBps: bigint, priceE6: bigint): bigint {
  if (debt <= 0n) return 1_000_000_000n;
  return (collateral * priceE6 * thrBps) / (1_000_000n * debt);
}

export function needLovelace(
  collateral: bigint,
  debt: bigint,
  thrBps: bigint,
  priceE6: bigint,
  targetBps: bigint,
): bigint {
  const gap = targetBps * debt * 1_000_000n - collateral * priceE6 * thrBps;
  if (gap <= 0n) return 0n;
  const d = priceE6 * thrBps;
  return (gap + d - 1n) / d;
}

export const withinNeed = (amount: bigint, need: bigint) => amount * 100n <= need * 102n + 99n;
export const feeOf = (amount: bigint, bps: number) => (amount * BigInt(bps)) / BPS;
export const fmtHealth = (bps: bigint) => (Number(bps) / 10_000).toFixed(3);

/** Liquidation bonus, as in mock_lending (`liquidation_bonus_bps`). */
export const LIQUIDATION_BONUS_BPS = 500;

/** Grace Buyback price: the debt's ADA value at `priceE6`, plus the bonus, rounded up (as on-chain). */
export function buybackPrice(debtUsdm: bigint, priceE6: bigint, bonusBps: number): bigint {
  const num = debtUsdm * 1_000_000n * BigInt(10_000 + bonusBps);
  const den = priceE6 * 10_000n;
  return (num + den - 1n) / den;
}
