// Deterministic policy engine: decide whether and how much to save.
// The LLM may only explain or pick between equal options; this engine clamps
// every proposal to the on-chain rules, and the chain enforces them anyway.
import { healthBps, needLovelace, withinNeed, feeOf } from "../shield/math.js";
import type { ShieldPolicy, PositionRef } from "../shield/data.js";

export type Snapshot = {
  now: number;
  priceE6: bigint;
  oracleUpdatedAt: number;
  maxOracleAgeMs: number;
  protocolFeeBps: number;
  loan: { collateral: bigint; debt: bigint; thrBps: bigint };
  position: PositionRef;
  policy: Omit<ShieldPolicy, "ownerAddr">;
  vault: { lovelace: bigint; lastSaveAt: number; spentToday: bigint; dayStart: number };
};

export type Plan =
  | { act: false; why: string; health: bigint; need: bigint }
  | { act: true; amount: bigint; health: bigint; need: bigint; healthAfter: bigint; why: string };

const MIN_VAULT_LEFT = 2_000_000n;
const DAY_MS = 86_400_000;

export function plan(s: Snapshot, opts: { keeper?: boolean } = {}): Plan {
  const { collateral, debt, thrBps } = s.loan;
  const h = healthBps(collateral, debt, thrBps, s.priceE6);
  const need = needLovelace(collateral, debt, thrBps, s.priceE6, BigInt(s.policy.targetHealthBps));
  const no = (why: string): Plan => ({ act: false, why, health: h, need });

  if (h >= BigInt(s.policy.triggerHealthBps)) return no("health above trigger");
  if (s.now - s.oracleUpdatedAt > s.maxOracleAgeMs - 15 * 60_000) return no("oracle price too old to act on");
  if (s.vault.lastSaveAt > 0 && s.now < s.vault.lastSaveAt + s.policy.cooldownMs) return no("cooldown");
  if (opts.keeper) {
    const since = Math.max(s.vault.lastSaveAt, s.oracleUpdatedAt);
    if (s.now < since + s.policy.keeperGraceMs) return no("keeper grace period not over (agent may still act)");
  }
  if (s.now > s.policy.agentExpiresAt && !opts.keeper) return no("agent session key expired");

  const spent = s.now >= s.vault.dayStart + DAY_MS ? 0n : s.vault.spentToday;
  const dailyLeft = s.policy.maxPerDay - spent;
  const feeBps = BigInt(s.policy.saveFeeBps + s.protocolFeeBps);
  const affordable = ((s.vault.lovelace - MIN_VAULT_LEFT) * 10_000n) / (10_000n + feeBps);
  let amount = need;
  for (const cap of [s.policy.maxPerSave, dailyLeft, affordable]) if (cap < amount) amount = cap;
  if (amount <= 0n) return no("no budget left (daily cap or reserve exhausted)");
  if (!withinNeed(amount, need)) return no("internal: amount above need bound");
  const after = healthBps(collateral + amount, debt, thrBps, s.priceE6);
  const capped = amount < need;
  // a cap-limited partial save is valid on-chain only when it hits max_per_save or the daily cap
  if (capped && amount !== s.policy.maxPerSave && amount !== dailyLeft) {
    return no("reserve too small for a valid partial save; owner should top up the vault");
  }
  void feeOf;
  return {
    act: true,
    amount,
    health: h,
    need,
    healthAfter: after,
    why: capped ? "partial save, capped by policy limits" : "restore health to target",
  };
}
