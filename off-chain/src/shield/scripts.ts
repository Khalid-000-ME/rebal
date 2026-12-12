// Derive every Agent Shield script from the bundled blueprint and a deployment.
import {
  applyParamsToScript,
  builtinByteString,
  outputReference,
  type PlutusScript,
  resolveScriptHash,
  stringToHex,
} from "@meshsdk/core";
import {
  SETTINGS_TOKEN_NAME,
  settingsTypedScript,
  type SettingsParams,
} from "@contracts-library/meshjs";

import { bundledBlueprint } from "../blueprint.generated.js";

export const V3 = "V3" as const;
export const ORACLE_NAME = stringToHex("oracle");
export const RULE_NAMES = ["direction", "need_bound", "rate_limit", "session"] as const;
export type RuleName = (typeof RULE_NAMES)[number];

type Blueprint = { validators: { title: string; compiledCode: string }[] };

function code(suffix: string): string {
  const bp = bundledBlueprint as Blueprint | null;
  if (!bp) throw new Error("No blueprint bundled: run `just -f on-chain/Justfile build` first.");
  const v = bp.validators.find((x) => x.title.endsWith(`.${suffix}`));
  if (!v) throw new Error(`validator ${suffix} not in blueprint`);
  return v.compiledCode;
}

const script = (c: string): PlutusScript => ({ code: c, version: V3 });
export const hashOf = (s: PlutusScript) => resolveScriptHash(s.code, s.version);

/** Everything that pins a deployment; persisted as deployment.<network>.json. */
export type Deployment = {
  network: string;
  operatorKeyHash: string;
  oracleSeed: { txHash: string; outputIndex: number };
  globalSettings: { seedUtxo: { txHash: string; outputIndex: number }; authKeyHash: string; applyDelay: number };
  maxOracleAgeMs: number;
  /** Grace Buyback: how long a liquidated owner may buy the collateral back. */
  buybackWindowMs: number;
  /** bech32 address receiving the protocol fee (also stored in the global datum). */
  treasury: string;
  /** Reference-script UTxOs (vault, 4 rules, lending): a Save is too big with inline scripts. */
  refScripts?: Partial<Record<RefScriptName, { txHash: string; outputIndex: number }>>;
};

export const REF_SCRIPT_BATCHES = [
  ["vault", "direction", "need_bound"],
  ["rate_limit", "session", "lending", "escrow"],
] as const;
export type RefScriptName = "vault" | "direction" | "need_bound" | "rate_limit" | "session" | "lending" | "escrow";

export function globalSettingsParams(d: Deployment["globalSettings"]): SettingsParams {
  const auth = { kind: "key", hash: d.authKeyHash } as const;
  return {
    seedUtxo: d.seedUtxo,
    proposeAuth: auth,
    applyAuth: auth,
    applyDelay: d.applyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  };
}

/** A user's own Settings instance (their policy). */
export type UserPolicyDeployment = {
  seedUtxo: { txHash: string; outputIndex: number };
  ownerKeyHash: string;
  applyDelay: number;
};

export function userSettingsParams(u: UserPolicyDeployment): SettingsParams {
  const auth = { kind: "key", hash: u.ownerKeyHash } as const;
  return {
    seedUtxo: u.seedUtxo,
    proposeAuth: auth,
    applyAuth: auth,
    applyDelay: u.applyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  };
}

export function oneShotScript(tokenHex: string, seed: { txHash: string; outputIndex: number }) {
  return script(
    applyParamsToScript(
      code("one_shot.mint"),
      [builtinByteString(tokenHex), outputReference(seed.txHash, seed.outputIndex)],
      "JSON",
    ),
  );
}

export type ShieldScripts = ReturnType<typeof deriveScripts>;

export function deriveScripts(d: Deployment) {
  const oracleNft = oneShotScript(ORACLE_NAME, d.oracleSeed);
  const oraclePolicy = hashOf(oracleNft);
  const oracle = script(applyParamsToScript(code("mock_oracle.spend"), [d.operatorKeyHash]));
  const buyback = script(applyParamsToScript(code("buyback_vault.spend"), []));
  const buybackHash = hashOf(buyback);
  const lending = script(
    applyParamsToScript(code("mock_lending.spend"), [
      oraclePolicy,
      ORACLE_NAME,
      d.maxOracleAgeMs,
      buybackHash,
      d.buybackWindowMs,
    ]),
  );
  const globalSettings = settingsTypedScript(globalSettingsParams(d.globalSettings));
  const globalPolicy = hashOf(globalSettings);
  const vault = script(applyParamsToScript(code("shield_vault.spend"), [globalPolicy, SETTINGS_TOKEN_NAME]));
  const vaultHash = hashOf(vault);
  const rules = Object.fromEntries(
    RULE_NAMES.map((n) => [
      n,
      script(
        applyParamsToScript(code(`rule_${n}.withdraw`), [vaultHash, globalPolicy, SETTINGS_TOKEN_NAME]),
      ),
    ]),
  ) as Record<RuleName, PlutusScript>;
  const escrow = script(applyParamsToScript(code("save_escrow.spend"), [vaultHash]));
  return {
    oracleNft,
    oraclePolicy,
    oracle,
    lending,
    lendingHash: hashOf(lending),
    buyback,
    buybackHash,
    escrow,
    escrowHash: hashOf(escrow),
    globalSettings,
    globalPolicy,
    vault,
    vaultHash,
    rules,
    ruleHashes: RULE_NAMES.map((n) => hashOf(rules[n])),
  };
}

export function userSettingsScript(u: UserPolicyDeployment) {
  const s = settingsTypedScript(userSettingsParams(u));
  return { script: s, policyId: hashOf(s) };
}
