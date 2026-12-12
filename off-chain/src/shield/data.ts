// Plutus data encoders/decoders for Agent Shield (mirror on-chain/lib/shield/types.ak).
import { type Data, deserializeAddress, deserializeDatum, mConStr, mConStr0, mConStr1 } from "@meshsdk/core";
import { addressToData, credentialToData, type Credential } from "@contracts-library/meshjs";

export type { Credential };

export const bool = (b: boolean): Data => (b ? mConStr1([]) : mConStr0([]));

export type PositionKind = "LendingLoan" | "PerpsMargin" | "CdpVault";
const KINDS: PositionKind[] = ["LendingLoan", "PerpsMargin", "CdpVault"];

export type PositionRef = { market: string; positionId: string; kind: PositionKind };

export type ShieldGlobalParams = {
  pauseAgentActions: boolean;
  maxOracleAgeMs: number;
  protocolFeeBps: number;
  treasury: string; // bech32
  approvedMarkets: string[];
  oraclePolicy: string;
  oracleName: string; // hex
  rules: string[]; // [direction, need_bound, rate_limit, session]
};

export type ShieldPolicy = {
  owner: Credential;
  ownerAddr: string; // bech32
  positions: PositionRef[];
  targetHealthBps: number;
  triggerHealthBps: number;
  maxPerSave: bigint;
  maxPerDay: bigint;
  cooldownMs: number;
  agent: Credential;
  agentExpiresAt: number;
  keepers: Credential[];
  keeperGraceMs: number;
  saveFeeBps: number;
};

export type VaultDatum = {
  policySettingsPolicy: string;
  policySettingsName: string;
  lastSaveAt: number;
  spentToday: bigint;
  dayStart: number;
};

export type LoanDatum = {
  owner: Credential;
  ownerAddr: string;
  collateralLovelace: bigint;
  debtUsdm: bigint;
  liqThresholdBps: number;
  loanId: string; // hex
};

export type OracleDatum = { priceE6: bigint; updatedAt: number };

export type Actor = { kind: "agent" } | { kind: "keeper"; keeper: Credential };

export type SaveAction =
  | { kind: "TopUp"; position: PositionRef; amount: bigint; posInIx: number; posOutIx: number }
  | { kind: "ReturnToOwner"; amount: bigint; outIx: number };

// ------------------------------- encoders -----------------------------------

export const positionRefData = (p: PositionRef): Data =>
  mConStr0([p.market, p.positionId, mConStr(KINDS.indexOf(p.kind), [])]);

export const shieldGlobalData = (g: ShieldGlobalParams): Data =>
  mConStr0([
    mConStr0([
      bool(g.pauseAgentActions),
      g.maxOracleAgeMs,
      g.protocolFeeBps,
      addressToData(g.treasury),
      g.approvedMarkets,
      g.oraclePolicy,
      g.oracleName,
      g.rules,
    ]),
  ]);

export const shieldPolicyData = (p: ShieldPolicy): Data =>
  mConStr0([
    mConStr0([
      credentialToData(p.owner),
      addressToData(p.ownerAddr),
      p.positions.map(positionRefData),
      p.targetHealthBps,
      p.triggerHealthBps,
      p.maxPerSave,
      p.maxPerDay,
      p.cooldownMs,
      credentialToData(p.agent),
      p.agentExpiresAt,
      p.keepers.map(credentialToData),
      p.keeperGraceMs,
      p.saveFeeBps,
    ]),
  ]);

export const vaultDatumData = (d: VaultDatum): Data =>
  mConStr0([d.policySettingsPolicy, d.policySettingsName, d.lastSaveAt, d.spentToday, d.dayStart]);

export const loanDatumData = (d: LoanDatum): Data =>
  mConStr0([
    credentialToData(d.owner),
    addressToData(d.ownerAddr),
    d.collateralLovelace,
    d.debtUsdm,
    d.liqThresholdBps,
    d.loanId,
  ]);

export const oracleDatumData = (d: OracleDatum): Data => mConStr0([d.priceE6, d.updatedAt]);

const actorData = (a: Actor): Data =>
  a.kind === "agent" ? mConStr0([]) : mConStr1([credentialToData(a.keeper)]);

const actionData = (a: SaveAction): Data =>
  a.kind === "TopUp"
    ? mConStr0([positionRefData(a.position), a.amount, a.posInIx, a.posOutIx])
    : mConStr1([a.amount, a.outIx]);

export const ownerSpendRedeemer = (): Data => mConStr0([]);

export const saveRedeemer = (r: {
  action: SaveAction;
  actor: Actor;
  contIx: number;
  feeIx: number;
  treasuryIx: number;
  decisionHash: string;
}): Data =>
  mConStr1([actionData(r.action), actorData(r.actor), r.contIx, r.feeIx, r.treasuryIx, r.decisionHash]);

// mock_lending: AddCollateral { out_ix } | Withdraw | Liquidate
export const addCollateralRedeemer = (outIx: number): Data => mConStr0([outIx]);
export const withdrawLoanRedeemer = (): Data => mConStr1([]);
export const liquidateRedeemer = (outIx: number, liquidator: Credential, liquidatorAddr: string): Data =>
  mConStr(2, [outIx, credentialToData(liquidator), addressToData(liquidatorAddr)]);
export const buybackExerciseRedeemer = (payIx: number): Data => mConStr0([payIx]);
export const buybackClaimRedeemer = (): Data => mConStr1([]);

/** Grace Buyback datum, as JSON (owner fields copied verbatim from the loan datum). */
export const buybackDatumJson = (loanCbor: string, b: { liquidator: Credential; liquidatorAddr: string; priceLovelace: bigint; deadline: number }): object => {
  const f = deserializeDatum<J>(loanCbor).fields!;
  return {
    constructor: 0,
    fields: [f[0], f[1], credentialJson(b.liquidator), addressJson(b.liquidatorAddr), { int: b.priceLovelace }, { int: b.deadline }, f[5]],
  };
};

const credentialJson = (c: Credential): J => ({ constructor: c.kind === "key" ? 0 : 1, fields: [{ bytes: c.hash } as J] });

/** A Shelley base/enterprise address as Plutus `Address` JSON. */
export function addressJson(bech32: string): J {
  const a = deserializeAddress(bech32);
  const pay: Credential = a.scriptHash ? { kind: "script", hash: a.scriptHash } : { kind: "key", hash: a.pubKeyHash };
  const stakeHash = a.stakeScriptCredentialHash || a.stakeCredentialHash;
  const stake: J = stakeHash
    ? {
        constructor: 0,
        fields: [{ constructor: 0, fields: [credentialJson(a.stakeScriptCredentialHash ? { kind: "script", hash: stakeHash } : { kind: "key", hash: stakeHash })] }],
      }
    : { constructor: 1, fields: [] };
  return { constructor: 0, fields: [credentialJson(pay), stake] };
}

export type BuybackDatum = {
  owner: Credential;
  liquidator: Credential;
  liquidatorAddrData: J;
  priceLovelace: bigint;
  deadline: number;
  loanId: string;
};
// mock_oracle: Update { out_ix } | Close
export const oracleUpdateRedeemer = (outIx: number): Data => mConStr0([outIx]);

// ------------------------------- decoders -----------------------------------

export type J = { constructor?: number | bigint; fields?: J[]; int?: number | bigint; bytes?: string; list?: J[] };

const int = (j: J | undefined): bigint => {
  if (j?.int === undefined) throw new Error("expected int");
  return BigInt(j.int);
};
const bytes = (j: J | undefined): string => {
  if (j?.bytes === undefined) throw new Error("expected bytes");
  return j.bytes;
};
const ctor = (j: J | undefined): number => Number(j?.constructor ?? -1);
const credential = (j: J | undefined): Credential => ({
  kind: ctor(j) === 0 ? "key" : "script",
  hash: bytes(j?.fields?.[0]),
});

const fields = (cbor: string): J[] => deserializeDatum<J>(cbor).fields ?? [];

export function decodeVaultDatum(cbor: string): VaultDatum {
  const f = fields(cbor);
  return {
    policySettingsPolicy: bytes(f[0]),
    policySettingsName: bytes(f[1]),
    lastSaveAt: Number(int(f[2])),
    spentToday: int(f[3]),
    dayStart: Number(int(f[4])),
  };
}

/** Loan datum, minus the owner address (callers that need it know it). */
export function decodeLoanDatum(cbor: string): Omit<LoanDatum, "ownerAddr"> & { ownerAddrData: J } {
  const f = fields(cbor);
  return {
    owner: credential(f[0]),
    ownerAddrData: f[1]!,
    collateralLovelace: int(f[2]),
    debtUsdm: int(f[3]),
    liqThresholdBps: Number(int(f[4])),
    loanId: bytes(f[5]),
  };
}

export function decodeOracleDatum(cbor: string): OracleDatum {
  const f = fields(cbor);
  return { priceE6: int(f[0]), updatedAt: Number(int(f[1])) };
}

/** The numeric / credential parts of a user policy, from its Settings datum. */
export function decodePolicySettings(cbor: string): {
  current: Omit<ShieldPolicy, "ownerAddr">;
  pending: { value: Omit<ShieldPolicy, "ownerAddr">; applyAfter: number } | null;
} {
  const [current, next, nextApply] = fields(cbor);
  const dec = (j: J): Omit<ShieldPolicy, "ownerAddr"> => {
    const p = j.fields![0]!.fields!;
    return {
      owner: credential(p[0]),
      positions: (p[2]!.list ?? []).map((x) => ({
        market: bytes(x.fields![0]),
        positionId: bytes(x.fields![1]),
        kind: KINDS[ctor(x.fields![2])]!,
      })),
      targetHealthBps: Number(int(p[3])),
      triggerHealthBps: Number(int(p[4])),
      maxPerSave: int(p[5]),
      maxPerDay: int(p[6]),
      cooldownMs: Number(int(p[7])),
      agent: credential(p[8]),
      agentExpiresAt: Number(int(p[9])),
      keepers: (p[10]!.list ?? []).map(credential),
      keeperGraceMs: Number(int(p[11])),
      saveFeeBps: Number(int(p[12])),
    };
  };
  const some = (j: J | undefined) => (ctor(j) === 0 ? j!.fields![0] : undefined);
  const nv = some(next);
  const na = some(nextApply);
  return {
    current: dec(current!),
    pending: nv && na ? { value: dec(nv), applyAfter: Number(int(na)) } : null,
  };
}

export function decodeGlobalSettings(cbor: string): {
  pauseAgentActions: boolean;
  maxOracleAgeMs: number;
  protocolFeeBps: number;
  approvedMarkets: string[];
  rules: string[];
} {
  const [current] = fields(cbor);
  const p = current!.fields![0]!.fields!;
  return {
    pauseAgentActions: ctor(p[0]) === 1,
    maxOracleAgeMs: Number(int(p[1])),
    protocolFeeBps: Number(int(p[2])),
    approvedMarkets: (p[4]!.list ?? []).map(bytes),
    rules: (p[7]!.list ?? []).map(bytes),
  };
}

export function decodeBuybackDatum(cbor: string): BuybackDatum {
  const f = fields(cbor);
  return {
    owner: credential(f[0]),
    liquidator: credential(f[2]),
    liquidatorAddrData: f[3]!,
    priceLovelace: int(f[4]),
    deadline: Number(int(f[5])),
    loanId: bytes(f[6]),
  };
}

// ------------------------------ escrow (pay per save) ------------------------

export type EscrowDatum = { owner: Credential; policySettingsPolicy: string; policySettingsName: string; feePerSave: bigint };

export const escrowDatumData = (d: EscrowDatum): Data =>
  mConStr0([credentialToData(d.owner), d.policySettingsPolicy, d.policySettingsName, d.feePerSave]);

export const escrowPayoutRedeemer = (payIx: number, contIx: number): Data => mConStr0([payIx, contIx]);
export const escrowRefundRedeemer = (): Data => mConStr1([]);

export function decodeEscrowDatum(cbor: string): EscrowDatum {
  const f = fields(cbor);
  return { owner: credential(f[0]), policySettingsPolicy: bytes(f[1]), policySettingsName: bytes(f[2]), feePerSave: int(f[3]) };
}
