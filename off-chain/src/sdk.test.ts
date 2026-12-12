// Unit tests that need no chain: script derivation, datum encoding, the policy engine.
import { describe, expect, it } from "vitest";
import { serializeData } from "@meshsdk/core";
import { deriveScripts, type Deployment } from "./shield/scripts.js";
import { healthBps, needLovelace, withinNeed } from "./shield/math.js";
import { plan, type Snapshot } from "./agent/policy.js";
import { decisionHash } from "./agent/log.js";
import { vaultDatumData, decodeVaultDatum } from "./shield/data.js";

const z = { txHash: "11".repeat(32), outputIndex: 0 };
const dep: Deployment = {
  network: "test",
  operatorKeyHash: "22".repeat(28),
  oracleSeed: z,
  globalSettings: { seedUtxo: { ...z, outputIndex: 1 }, authKeyHash: "22".repeat(28), applyDelay: 0 },
  maxOracleAgeMs: 3_600_000,
  buybackWindowMs: 600_000,
  treasury: "addr_test1vqgqgqgqgqgqgqgqgqgqgqgqgqgqgqgqgqgqgqgqgqgqgqgqtsqgd7",
};

describe("scripts", () => {
  it("derives distinct hashes for vault and the 4 rules", () => {
    const s = deriveScripts(dep);
    const all = new Set([s.vaultHash, ...s.ruleHashes, s.lendingHash, s.oraclePolicy, s.globalPolicy]);
    expect(all.size).toBe(8);
    expect(s.ruleHashes.every((h) => /^[0-9a-f]{56}$/.test(h))).toBe(true);
  });
});

describe("math mirrors on-chain", () => {
  it("matches the Aiken example", () => {
    expect(healthBps(1_000_000_000n, 300_000_000n, 8000n, 450_000n)).toBe(12000n);
    const need = needLovelace(1_000_000_000n, 300_000_000n, 8000n, 400_000n, 15000n);
    expect(need).toBe(406_250_000n);
    expect(withinNeed((need * 102n) / 100n, need)).toBe(true);
    expect(withinNeed((need * 103n) / 100n, need)).toBe(false);
  });
});

describe("datums", () => {
  it("vault datum round-trips", () => {
    const d = { policySettingsPolicy: "ab".repeat(28), policySettingsName: "7365", lastSaveAt: 5, spentToday: 7n, dayStart: 9 };
    expect(decodeVaultDatum(serializeData(vaultDatumData(d)))).toEqual(d);
  });
});

const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  now: 1_000_000_000,
  priceE6: 400_000n,
  oracleUpdatedAt: 1_000_000_000 - 1000,
  maxOracleAgeMs: 3_600_000,
  buybackWindowMs: 600_000,
  protocolFeeBps: 20,
  loan: { collateral: 1100n * 1_000_000n, debt: 300_000_000n, thrBps: 8000n },
  position: { market: "aa", positionId: "01", kind: "LendingLoan" },
  policy: {
    owner: { kind: "key", hash: "00" },
    positions: [],
    targetHealthBps: 15000,
    triggerHealthBps: 12000,
    maxPerSave: 500_000_000n,
    maxPerDay: 800_000_000n,
    cooldownMs: 60_000,
    agent: { kind: "key", hash: "01" },
    agentExpiresAt: 2_000_000_000,
    keepers: [],
    keeperGraceMs: 90_000,
    saveFeeBps: 100,
  },
  vault: { lovelace: 800_000_000n, lastSaveAt: 0, spentToday: 0n, dayStart: 999_000_000 },
  ...over,
});

describe("policy engine", () => {
  it("tops up exactly the need when unhealthy", () => {
    const p = plan(snap());
    expect(p.act).toBe(true);
    if (p.act) {
      expect(p.amount).toBe(306_250_000n);
      expect(p.healthAfter >= 15000n).toBe(true);
    }
  });
  it("does nothing when healthy", () => expect(plan(snap({ priceE6: 450_000n })).act).toBe(false));
  it("respects cooldown", () =>
    expect(plan(snap({ vault: { ...snap().vault, lastSaveAt: 1_000_000_000 - 1000 } })).act).toBe(false));
  it("keeper waits for grace", () => expect(plan(snap(), { keeper: true }).act).toBe(false));
  it("keeper acts after grace", () =>
    expect(plan(snap({ oracleUpdatedAt: 1_000_000_000 - 100_000 }), { keeper: true }).act).toBe(true));
  it("caps at max_per_save", () => {
    const p = plan(snap({ priceE6: 250_000n }));
    expect(p.act && p.amount).toBe(500_000_000n);
  });
  it("decision hash is stable", () => {
    const d = { at: "x", actor: "agent" as const, model: "m", action: "TopUp", reason: "r" };
    expect(decisionHash(d)).toBe(decisionHash({ ...d }));
  });
});
