// Agent Shield SDK: every transaction of the protocol, as Mesh 2 TxBuilder parts.
// Framework-agnostic (no node:fs), usable from the agent, the CLI, tests and the frontend.
import {
  type BuiltTx,
  deserializeAddress,
  deserializeDatum,
  guard,
  type IEvaluator,
  type IFetcher,
  type ISubmitter,
  mConStr0,
  metadata,
  mint,
  type NetworkInput,
  output,
  type PartEntry,
  type PlutusScript,
  referenceInput,
  spend,
  toMeshUtxo,
  TxBuilder,
  type TxWallet,
  type UTxO,
  validity,
  withdrawal,
} from "@meshsdk/core";
import {
  launchParts,
  proposeParts,
  applyParts,
  proposalTiming,
  registerWithdrawalScript,
  SETTINGS_TOKEN_NAME,
  settingsScriptAddress,
  type SettingsDatum,
  type Credential,
} from "@contracts-library/meshjs";

import {
  type Actor,
  addCollateralRedeemer,
  buybackClaimRedeemer,
  buybackDatumJson,
  buybackExerciseRedeemer,
  decodeBuybackDatum,
  decodeEscrowDatum,
  escrowDatumData,
  escrowPayoutRedeemer,
  escrowRefundRedeemer,
  decodeGlobalSettings,
  decodeLoanDatum,
  decodeOracleDatum,
  decodePolicySettings,
  decodeVaultDatum,
  liquidateRedeemer,
  type LoanDatum,
  loanDatumData,
  oracleDatumData,
  oracleUpdateRedeemer,
  ownerSpendRedeemer,
  type PositionRef,
  saveRedeemer,
  shieldGlobalData,
  type ShieldGlobalParams,
  type ShieldPolicy,
  shieldPolicyData,
  type VaultDatum,
  vaultDatumData,
  withdrawLoanRedeemer,
} from "./data.js";
import { buybackPrice, feeOf, LIQUIDATION_BONUS_BPS } from "./math.js";
import {
  type Deployment,
  deriveScripts,
  REF_SCRIPT_BATCHES,
  type RefScriptName,
  hashOf,
  ORACLE_NAME,
  RULE_NAMES,
  type ShieldScripts,
  type UserPolicyDeployment,
  userSettingsScript,
} from "./scripts.js";

export type Provider = IFetcher & ISubmitter;
export const ADA = 1_000_000n;
export const MIN_OUT = 1_500_000n;
/** Smallest escrow continuation kept (min-UTxO with its datum). */
const MIN_ESCROW = 2_000_000n;
const DAY_MS = 86_400_000;
/** Width of a save's validity range (on-chain cap: 1 h). */
export const SAVE_TTL_MS = 3 * 60_000;

export const keyHashOf = (address: string): string => {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error(`${address} has no payment key`);
  return pubKeyHash;
};

export async function chainTime(fetcher: IFetcher): Promise<number> {
  try {
    const block = await fetcher.get("blocks/latest");
    if (Number.isFinite(Number(block?.time))) return Number(block.time) * 1000;
  } catch {
    // Not a Blockfrost-shaped API: fall through to Koios.
  }
  const tip = await fetcher.get("tip"); // Koios
  return Number(tip[0].block_time) * 1000;
}

const max = (a: bigint, b: bigint) => (a > b ? a : b);

/** Optional knobs to *disable* the off-chain clamp: used by the attack lab to show the chain refusing. */
export type SaveOverrides = {
  /** Lovelace actually put into the position (default: amount). */
  positionAdded?: bigint;
  /** Extra output paid with value taken from the vault (a drain attempt). */
  divertTo?: { address: string; lovelace: bigint };
  /** Leave the escrow out (attack lab: keep attacks about the vault). */
  skipEscrow?: boolean;
};

export type ShieldUser = {
  /** The owner's own Settings instance holding their policy. */
  policy: UserPolicyDeployment;
  ownerAddr: string;
};

export class ShieldClient {
  readonly scripts: ShieldScripts;
  readonly addresses: { oracle: string; lending: string; vault: string; buyback: string; escrow: string; globalSettings: string };

  constructor(
    readonly provider: Provider,
    readonly network: NetworkInput,
    readonly deployment: Deployment,
    readonly networkId: 0 | 1 = 0,
    readonly evaluator?: IEvaluator,
  ) {
    this.scripts = deriveScripts(deployment);
    const b = this.builder();
    this.addresses = {
      oracle: b.scriptAddress(this.scripts.oracle),
      lending: b.scriptAddress(this.scripts.lending),
      vault: b.scriptAddress(this.scripts.vault),
      buyback: b.scriptAddress(this.scripts.buyback),
      escrow: b.scriptAddress(this.scripts.escrow),
      globalSettings: settingsScriptAddress(this.scripts.globalSettings, networkId),
    };
  }

  builder() {
    return new TxBuilder({ network: this.network, provider: this.provider, ...(this.evaluator ? { evaluator: this.evaluator } : {}) });
  }

  // ----------------------------------------------------------------- reads --

  async oracleUtxo(): Promise<UTxO> {
    const u = await this.provider.fetchAddressUTxOs(
      this.addresses.oracle,
      this.scripts.oraclePolicy + ORACLE_NAME,
    );
    if (!u[0]) throw new Error("oracle UTxO not found (run deploy)");
    return u[0];
  }

  async oracle() {
    return decodeOracleDatum((await this.oracleUtxo()).output.plutusData!);
  }

  async globalUtxo(): Promise<UTxO> {
    const u = await this.provider.fetchAddressUTxOs(
      this.addresses.globalSettings,
      this.scripts.globalPolicy + SETTINGS_TOKEN_NAME,
    );
    if (!u[0]) throw new Error("global settings UTxO not found (run deploy)");
    return u[0];
  }

  async global() {
    return decodeGlobalSettings((await this.globalUtxo()).output.plutusData!);
  }

  userSettings(user: ShieldUser) {
    const { script, policyId } = userSettingsScript(user.policy);
    return { script, policyId, address: settingsScriptAddress(script, this.networkId) };
  }

  async policyUtxo(user: ShieldUser): Promise<UTxO> {
    const s = this.userSettings(user);
    const u = await this.provider.fetchAddressUTxOs(s.address, s.policyId + SETTINGS_TOKEN_NAME);
    if (!u[0]) throw new Error("user policy settings UTxO not found");
    return u[0];
  }

  async policy(user: ShieldUser) {
    return decodePolicySettings((await this.policyUtxo(user)).output.plutusData!);
  }

  /** The user's vault UTxO (the one bound to their policy NFT). */
  async vaultUtxo(user: ShieldUser): Promise<{ utxo: UTxO; datum: VaultDatum } | null> {
    const { policyId } = this.userSettings(user);
    const all = await this.provider.fetchAddressUTxOs(this.addresses.vault);
    // Anyone can park a dust UTxO that names someone else's policy: pick the
    // largest one so dust can't distract the agent.
    let best: { utxo: UTxO; datum: VaultDatum; lovelace: bigint } | null = null;
    for (const utxo of all) {
      if (!utxo.output.plutusData) continue;
      try {
        const datum = decodeVaultDatum(utxo.output.plutusData);
        if (datum.policySettingsPolicy !== policyId) continue;
        const lovelace = BigInt(utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? 0);
        if (!best || lovelace > best.lovelace) best = { utxo, datum, lovelace };
      } catch {
        /* not a vault datum */
      }
    }
    return best ? { utxo: best.utxo, datum: best.datum } : null;
  }

  async loanUtxo(loanIdHex: string) {
    const all = await this.provider.fetchAddressUTxOs(this.addresses.lending);
    for (const utxo of all) {
      if (!utxo.output.plutusData) continue;
      try {
        const datum = decodeLoanDatum(utxo.output.plutusData);
        if (datum.loanId === loanIdHex) return { utxo, datum };
      } catch {
        /* skip */
      }
    }
    return null;
  }

  /** Human names for script hashes (to label validator rejections). */
  scriptNames(): Record<string, string> {
    const s = this.scripts;
    return {
      [s.vaultHash]: "shield_vault",
      [s.ruleHashes[0]!]: "rule_direction",
      [s.ruleHashes[1]!]: "rule_need_bound",
      [s.ruleHashes[2]!]: "rule_rate_limit",
      [s.ruleHashes[3]!]: "rule_session",
      [s.lendingHash]: "mock_lending",
    };
  }

  /** Replace script hashes in an error message by validator names. */
  labelError(msg: string): string {
    let out = msg;
    for (const [h, n] of Object.entries(this.scriptNames())) out = out.split(h).join(`${n} (${h.slice(0, 8)}…)`);
    return out;
  }

  // ------------------------------------------------------- reference scripts --

  private refCache = new Map<string, UTxO>();

  /** Where reference scripts are parked: the oracle NFT policy's address, which can never be spent. */
  get refStoreAddress(): string {
    return this.builder().scriptAddress(this.scripts.oracleNft);
  }

  private plutusOf(name: RefScriptName): PlutusScript {
    if (name === "vault") return this.scripts.vault;
    if (name === "lending") return this.scripts.lending;
    if (name === "escrow") return this.scripts.escrow;
    return this.scripts.rules[name];
  }

  /** The script as a reference input when deployed that way, else inline. */
  async scriptInput(name: RefScriptName) {
    const ref = this.deployment.refScripts?.[name];
    if (!ref) return this.plutusOf(name);
    const key = `${ref.txHash}#${ref.outputIndex}`;
    let utxo = this.refCache.get(key);
    if (!utxo) {
      utxo = (await this.provider.fetchUTxOs(ref.txHash)).find((u) => u.input.outputIndex === ref.outputIndex);
      if (!utxo) throw new Error(`reference script ${name} not found`);
      this.refCache.set(key, utxo);
    }
    return { reference: utxo, version: "V3" as const, scriptHash: hashOf(this.plutusOf(name)) };
  }

  /** Deploy txs 3–4: park the big scripts as reference scripts. Returns the built txs in order. */
  async deployRefScripts(wallet: TxWallet, batch: 0 | 1): Promise<{ built: BuiltTx; names: readonly RefScriptName[] }> {
    const names = REF_SCRIPT_BATCHES[batch];
    const built = await this.builder().build(
      names.map((n) => output({ address: this.refStoreAddress, value: { lovelace: 25n * ADA }, scriptRef: this.plutusOf(n), label: n })),
      { payer: wallet, canSelect: plainUtxo },
    );
    return { built, names };
  }

  // ---------------------------------------------------------------- deploy --

  /** Tx 1: mint the oracle NFT and publish the first price. */
  async deployOracle(wallet: TxWallet, priceE6: bigint): Promise<BuiltTx> {
    const now = await chainTime(this.provider);
    const b = this.builder();
    const { utxos } = await b.readPayer(wallet);
    const seed = utxos.find(
      (u) =>
        u.txHash === this.deployment.oracleSeed.txHash &&
        u.outputIndex === this.deployment.oracleSeed.outputIndex,
    );
    if (!seed) throw new Error("oracle seed UTxO not in wallet");
    return b.build(
      [
        spend.pubKey({ utxo: seed }),
        mint.plutus({
          script: this.scripts.oracleNft,
          redeemer: { data: mConStr0([]) },
          assets: { [ORACLE_NAME]: 1n },
        }),
        output({
          address: this.addresses.oracle,
          value: { lovelace: 2n * ADA, [this.scripts.oraclePolicy + ORACLE_NAME]: 1n },
          datum: { type: "inline", data: oracleDatumData({ priceE6, updatedAt: now }) },
        }),
      ],
      {
        payer: wallet,
        canSelect: (u) =>
          plainUtxo(u) &&
          !(u.txHash === this.deployment.globalSettings.seedUtxo.txHash && u.outputIndex === this.deployment.globalSettings.seedUtxo.outputIndex),
      },
    );
  }

  /** Tx 2: launch the global Settings. */
  async deployGlobal(wallet: TxWallet, params: Omit<ShieldGlobalParams, "rules" | "oraclePolicy" | "oracleName" | "approvedMarkets">): Promise<BuiltTx> {
    const b = this.builder();
    const { utxos } = await b.readPayer(wallet);
    const g = this.deployment.globalSettings;
    const seed = utxos.find((u) => u.txHash === g.seedUtxo.txHash && u.outputIndex === g.seedUtxo.outputIndex);
    if (!seed) throw new Error("global settings seed UTxO not in wallet");
    const value = shieldGlobalData({
      ...params,
      approvedMarkets: [this.scripts.lendingHash],
      oraclePolicy: this.scripts.oraclePolicy,
      oracleName: ORACLE_NAME,
      rules: this.scripts.ruleHashes,
    });
    const parts: PartEntry[] = [
      ...launchParts({
        script: this.scripts.globalSettings,
        seedUtxo: toMeshUtxo(seed),
        datum: { current: value, next: null, nextApply: null },
        applyAuth: { kind: "key", hash: g.authKeyHash },
        networkId: this.networkId,
        minUtxoLovelace: 5n * ADA,
      }),
    ];
    return b.build(parts, { payer: wallet, canSelect: (u) => plainUtxo(u) || (u.txHash === g.seedUtxo.txHash && u.outputIndex === g.seedUtxo.outputIndex) });
  }

  /** Register rule stake credentials (publish handler runs); 2 per tx to stay under 16 KB. */
  async registerRules(wallet: TxWallet, names: readonly (typeof RULE_NAMES)[number][]): Promise<BuiltTx> {
    return this.builder().build(
      names.map((n) => registerWithdrawalScript(this.scripts.rules[n])),
      { payer: wallet, canSelect: plainUtxo },
    );
  }

  /** Operator: publish a new price. */
  async setPrice(operator: TxWallet, priceE6: bigint): Promise<BuiltTx> {
    const now = await chainTime(this.provider);
    const utxo = await this.oracleUtxo();
    const b = this.builder();
    return b.build(
      [
        spend.plutus({
          utxo,
          script: this.scripts.oracle,
          redeemer: { data: (ctx) => oracleUpdateRedeemer(ctx.output("oracle")) },
          datum: "inline",
        }),
        output({
          address: this.addresses.oracle,
          value: utxo.output.amount,
          datum: { type: "inline", data: oracleDatumData({ priceE6, updatedAt: now }) },
          label: "oracle",
        }),
        guard.pubKey({ keyHash: this.deployment.operatorKeyHash }),
      ],
      { payer: operator },
    );
  }

  // ---------------------------------------------------------------- market --

  /** Open a mock loan (debt is book-kept; the mock has no USDM pool). */
  async openLoan(owner: TxWallet, loan: Omit<LoanDatum, "owner" | "ownerAddr">): Promise<BuiltTx> {
    const b = this.builder();
    const { changeAddress } = await b.readPayer(owner);
    const datum: LoanDatum = {
      ...loan,
      owner: { kind: "key", hash: keyHashOf(changeAddress) },
      ownerAddr: changeAddress,
    };
    return b.build(
      [
        output({
          address: this.addresses.lending,
          value: { lovelace: loan.collateralLovelace },
          datum: { type: "inline", data: loanDatumData(datum) },
        }),
      ],
      { payer: owner },
    );
  }

  /**
   * Liquidate an unhealthy loan. The collateral goes to the Grace Buyback vault,
   * with a datum the market recomputes on-chain: owner, buyback price (debt at the
   * oracle price + bonus), deadline (tx upper bound + window).
   */
  async liquidate(liquidator: TxWallet, loanIdHex: string): Promise<BuiltTx> {
    const loan = await this.loanUtxo(loanIdHex);
    if (!loan) throw new Error("loan not found");
    const oracle = await this.oracle();
    const now = await chainTime(this.provider);
    const b = this.builder();
    const { changeAddress } = await b.readPayer(liquidator);
    const liquidatorCred: Credential = { kind: "key", hash: keyHashOf(changeAddress) };
    const upperSlot = b.slotAt(now + SAVE_TTL_MS, "down");
    const upper = b.timeAt(upperSlot);
    const priceLovelace = buybackPrice(loan.datum.debtUsdm, oracle.priceE6, LIQUIDATION_BONUS_BPS);
    const collateral = BigInt(loan.utxo.output.amount.find((a) => a.unit === "lovelace")!.quantity);
    return b.build(
      [
        spend.plutus({
          utxo: loan.utxo,
          script: await this.scriptInput("lending"),
          redeemer: { data: liquidateRedeemer(0, liquidatorCred, changeAddress) },
          datum: "inline",
        }),
        output({
          address: this.addresses.buyback,
          value: { lovelace: collateral },
          datum: {
            type: "inline",
            data: {
              type: "JSON",
              content: buybackDatumJson(loan.utxo.output.plutusData!, {
                liquidator: liquidatorCred,
                liquidatorAddr: changeAddress,
                priceLovelace,
                deadline: upper + this.deployment.buybackWindowMs,
              }),
            },
          },
          label: "buyback",
        }),
        referenceInput({ utxo: await this.oracleUtxo() }),
        validity({ invalidBefore: b.slotAt(now, "down"), invalidHereafter: upperSlot }),
      ],
      { payer: liquidator },
    );
  }

  /** The Grace Buyback UTxO of a liquidated loan, if any. */
  async buybackUtxo(loanIdHex: string) {
    const all = await this.provider.fetchAddressUTxOs(this.addresses.buyback);
    for (const utxo of all) {
      if (!utxo.output.plutusData) continue;
      try {
        const datum = decodeBuybackDatum(utxo.output.plutusData);
        if (datum.loanId === loanIdHex) return { utxo, datum };
      } catch {
        /* skip */
      }
    }
    return null;
  }

  /** The former owner buys the collateral back: pays the liquidator, keeps the rest. */
  async exerciseBuyback(owner: TxWallet, loanIdHex: string, liquidatorAddr: string): Promise<BuiltTx> {
    const bb = await this.buybackUtxo(loanIdHex);
    if (!bb) throw new Error("no buyback for this loan");
    const now = await chainTime(this.provider);
    const b = this.builder();
    const { changeAddress } = await b.readPayer(owner);
    const until = Math.min(now + SAVE_TTL_MS, bb.datum.deadline);
    if (until <= now) throw new Error("the buyback window has closed");
    return b.build(
      [
        spend.plutus({
          utxo: bb.utxo,
          script: this.scripts.buyback,
          redeemer: { data: buybackExerciseRedeemer(0) },
          datum: "inline",
        }),
        output({ address: liquidatorAddr, value: { lovelace: bb.datum.priceLovelace }, label: "payment" }),
        guard.pubKey({ keyHash: keyHashOf(changeAddress) }),
        validity({ invalidBefore: b.slotAt(now, "down"), invalidHereafter: b.slotAt(until, "down") }),
      ],
      { payer: owner },
    );
  }

  /** After the window, the liquidator takes the collateral. */
  async claimBuyback(liquidator: TxWallet, loanIdHex: string): Promise<BuiltTx> {
    const bb = await this.buybackUtxo(loanIdHex);
    if (!bb) throw new Error("no buyback for this loan");
    const now = await chainTime(this.provider);
    if (now <= bb.datum.deadline) throw new Error("the owner's buyback window is still open");
    const b = this.builder();
    const { changeAddress } = await b.readPayer(liquidator);
    return b.build(
      [
        spend.plutus({ utxo: bb.utxo, script: this.scripts.buyback, redeemer: { data: buybackClaimRedeemer() }, datum: "inline" }),
        guard.pubKey({ keyHash: keyHashOf(changeAddress) }),
        validity({ invalidBefore: b.slotAt(now, "up"), invalidHereafter: b.slotAt(now + SAVE_TTL_MS, "down") }),
      ],
      { payer: liquidator },
    );
  }

  async withdrawLoan(owner: TxWallet, loanIdHex: string): Promise<BuiltTx> {
    const loan = await this.loanUtxo(loanIdHex);
    if (!loan) throw new Error("loan not found");
    const b = this.builder();
    const { changeAddress } = await b.readPayer(owner);
    return b.build(
      [
        spend.plutus({
          utxo: loan.utxo,
          script: await this.scriptInput("lending"),
          redeemer: { data: withdrawLoanRedeemer() },
          datum: "inline",
        }),
        guard.pubKey({ keyHash: keyHashOf(changeAddress) }),
      ],
      { payer: owner },
    );
  }

  // ---------------------------------------------------------------- shield --

  /**
   * Create a shield: launch the owner's policy Settings instance (owner-keyed,
   * with an apply delay) and lock the reserve in a vault bound to it.
   */
  async createShield(
    owner: TxWallet,
    policy: Omit<ShieldPolicy, "owner" | "ownerAddr">,
    reserveLovelace: bigint,
    applyDelayMs: number,
  ): Promise<{ built: BuiltTx; user: ShieldUser }> {
    const b = this.builder();
    const { utxos, changeAddress } = await b.readPayer(owner);
    const seed = utxos[0];
    if (!seed) throw new Error("owner wallet is empty");
    const ownerKeyHash = keyHashOf(changeAddress);
    const user: ShieldUser = {
      policy: {
        seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex },
        ownerKeyHash,
        applyDelay: applyDelayMs,
      },
      ownerAddr: changeAddress,
    };
    const full: ShieldPolicy = { ...policy, owner: { kind: "key", hash: ownerKeyHash }, ownerAddr: changeAddress };
    const settings = this.userSettings(user);
    const now = await chainTime(this.provider);
    const parts: PartEntry[] = [
      ...launchParts({
        script: settings.script,
        seedUtxo: toMeshUtxo(seed),
        datum: { current: shieldPolicyData(full), next: null, nextApply: null },
        applyAuth: { kind: "key", hash: ownerKeyHash },
        networkId: this.networkId,
        minUtxoLovelace: 6n * ADA,
      }),
      output({
        address: this.addresses.vault,
        value: { lovelace: reserveLovelace },
        datum: {
          type: "inline",
          data: vaultDatumData({
            policySettingsPolicy: settings.policyId,
            policySettingsName: SETTINGS_TOKEN_NAME,
            lastSaveAt: 0,
            spentToday: 0n,
            dayStart: now,
          }),
        },
      }),
    ];
    return { built: await b.build(parts, { payer: owner }), user };
  }

  // ---------------------------------------------------------------- escrow --

  /** The owner's pay-per-save escrow (largest, if several). */
  async escrowUtxo(user: ShieldUser) {
    const { policyId } = this.userSettings(user);
    let best: { utxo: UTxO; datum: ReturnType<typeof decodeEscrowDatum> } | null = null;
    for (const utxo of await this.provider.fetchAddressUTxOs(this.addresses.escrow)) {
      if (!utxo.output.plutusData) continue;
      try {
        const datum = decodeEscrowDatum(utxo.output.plutusData);
        if (datum.policySettingsPolicy !== policyId) continue;
        const l = (u: UTxO) => BigInt(u.output.amount.find((a) => a.unit === "lovelace")!.quantity);
        if (!best || l(utxo) > l(best.utxo)) best = { utxo, datum };
      } catch {
        /* skip */
      }
    }
    return best;
  }

  /** Fund a pay-per-save escrow: `feePerSave` to the actor of each successful save. */
  async createEscrow(owner: TxWallet, user: ShieldUser, feePerSave: bigint, lovelace: bigint): Promise<BuiltTx> {
    const { policyId } = this.userSettings(user);
    return this.builder().build(
      [
        output({
          address: this.addresses.escrow,
          value: { lovelace },
          datum: {
            type: "inline",
            data: escrowDatumData({
              owner: { kind: "key", hash: user.policy.ownerKeyHash },
              policySettingsPolicy: policyId,
              policySettingsName: SETTINGS_TOKEN_NAME,
              feePerSave,
            }),
          },
        }),
      ],
      { payer: owner },
    );
  }

  /** The owner takes the escrow back. */
  async refundEscrow(owner: TxWallet, user: ShieldUser): Promise<BuiltTx> {
    const esc = await this.escrowUtxo(user);
    if (!esc) throw new Error("no escrow");
    return this.builder().build(
      [
        spend.plutus({ utxo: esc.utxo, script: await this.scriptInput("escrow"), redeemer: { data: escrowRefundRedeemer() }, datum: "inline" }),
        guard.pubKey({ keyHash: user.policy.ownerKeyHash }),
      ],
      { payer: owner },
    );
  }

  /** Owner escape hatch: take the whole vault back (never paused). */
  async ownerWithdraw(owner: TxWallet, user: ShieldUser): Promise<BuiltTx> {
    const v = await this.vaultUtxo(user);
    if (!v) throw new Error("vault not found");
    const b = this.builder();
    return b.build(
      [
        spend.plutus({
          utxo: v.utxo,
          script: await this.scriptInput("vault"),
          redeemer: { data: ownerSpendRedeemer() },
          datum: "inline",
        }),
        referenceInput({ utxo: await this.policyUtxo(user) }),
        guard.pubKey({ keyHash: user.policy.ownerKeyHash }),
      ],
      { payer: owner },
    );
  }

  /** Rebuild the full current/pending policy (the datum doesn't carry bech32). */
  fullPolicy(user: ShieldUser, p: Omit<ShieldPolicy, "ownerAddr">): ShieldPolicy {
    return { ...p, ownerAddr: user.ownerAddr };
  }

  private settingsDatum(user: ShieldUser, utxo: UTxO): SettingsDatum {
    const dec = decodePolicySettings(utxo.output.plutusData!);
    return {
      current: shieldPolicyData(this.fullPolicy(user, dec.current)),
      next: dec.pending ? shieldPolicyData(this.fullPolicy(user, dec.pending.value)) : null,
      nextApply: dec.pending ? dec.pending.applyAfter : null,
    };
  }

  /** Propose a new policy; it can be applied only after the apply delay (I5). */
  async proposePolicy(owner: TxWallet, user: ShieldUser, next: ShieldPolicy) {
    const now = await chainTime(this.provider);
    const utxo = await this.policyUtxo(user);
    const timing = { validFrom: now, applyDelay: user.policy.applyDelay, ttlMs: 180_000 };
    const built = await this.builder().build(
      proposeParts({
        ...timing,
        script: this.userSettings(user).script,
        settingsUtxo: utxo,
        datum: this.settingsDatum(user, utxo),
        newValue: shieldPolicyData(next),
        proposeAuth: { kind: "key", hash: user.policy.ownerKeyHash },
      }),
      { payer: owner },
    );
    return { built, applyAfter: proposalTiming(timing).nextApply };
  }

  /** Make the pending policy current (fails on-chain before the delay). */
  async applyPolicy(owner: TxWallet, user: ShieldUser) {
    const now = await chainTime(this.provider);
    const utxo = await this.policyUtxo(user);
    return this.builder().build(
      applyParts({
        script: this.userSettings(user).script,
        settingsUtxo: utxo,
        datum: this.settingsDatum(user, utxo),
        validFrom: now,
        applyAuth: { kind: "key", hash: user.policy.ownerKeyHash },
      }),
      { payer: owner },
    );
  }

  // ------------------------------------------------------------------ save --

  /**
   * Build a Save: TopUp an own loan, or ReturnToOwner. Adds the 4 rule
   * withdraw-0s, the reference inputs (global settings, policy, oracle), the
   * actor's required signature and a CIP-20 (label 674) decision record.
   */
  async buildSave(args: {
    actorWallet: TxWallet;
    actor: Actor;
    user: ShieldUser;
    ownerAddr: string;
    action: { kind: "TopUp"; position: PositionRef; amount: bigint } | { kind: "ReturnToOwner"; amount: bigint };
    decisionHash: string;
    reason?: string;
    model?: string;
    overrides?: SaveOverrides;
  }): Promise<BuiltTx> {
    const { actorWallet, actor, user, action, overrides } = args;
    const vault = await this.vaultUtxo(user);
    if (!vault) throw new Error("vault not found");
    const policyUtxo = await this.policyUtxo(user);
    const policy = decodePolicySettings(policyUtxo.output.plutusData!).current;
    const globalUtxo = await this.globalUtxo();
    const global = decodeGlobalSettings(globalUtxo.output.plutusData!);
    const oracleUtxo = await this.oracleUtxo();

    const b = this.builder();
    await b.chain();
    const { changeAddress } = await b.readPayer(actorWallet);
    const actorKey = actor.kind === "agent" ? policy.agent.hash : actor.keeper.hash;

    const now = await chainTime(this.provider);
    const lowerSlot = b.slotAt(now, "down");
    const upperSlot = b.slotAt(now + SAVE_TTL_MS, "down");
    const lower = b.timeAt(lowerSlot);
    const upper = b.timeAt(upperSlot);

    const isTopUp = action.kind === "TopUp";
    const amount = action.amount;
    const fee = isTopUp ? feeOf(amount, policy.saveFeeBps) : 0n;
    const pfee = isTopUp ? feeOf(amount, global.protocolFeeBps) : 0n;
    const vaultLovelace = BigInt(vault.utxo.output.amount.find((a) => a.unit === "lovelace")!.quantity);

    // rate-limit state
    const d = vault.datum;
    const rolled = lower >= d.dayStart + DAY_MS;
    const spent = rolled ? 0n : d.spentToday;
    const nextDatum: VaultDatum = isTopUp
      ? { ...d, lastSaveAt: upper, spentToday: spent + amount, dayStart: rolled ? lower : d.dayStart }
      : d;

    const parts: PartEntry[] = [];
    let loanUtxo: UTxO | undefined;

    if (action.kind === "TopUp") {
      const loan = await this.loanUtxo(action.position.positionId);
      if (!loan) throw new Error("position not found on chain");
      loanUtxo = loan.utxo;
      const added = overrides?.positionAdded ?? amount;
      const loanLovelace = BigInt(loan.utxo.output.amount.find((a) => a.unit === "lovelace")!.quantity);
      parts.push(
        spend.plutus({
          utxo: loan.utxo,
          script: await this.scriptInput("lending"),
          redeemer: { data: (ctx) => addCollateralRedeemer(ctx.output("position")) },
          datum: "inline",
        }),
        output({
          address: this.addresses.lending,
          value: { lovelace: loanLovelace + added },
          // Same datum, collateral += added (keeps the loan's own owner fields).
          datum: { type: "inline", data: { type: "JSON", content: bumpCollateral(loan.utxo.output.plutusData!, added) } },
          label: "position",
        }),
      );
      if (fee > 0n) parts.push(output({ address: changeAddress, value: { lovelace: max(fee, MIN_OUT) }, label: "fee" }));
      if (pfee > 0n) {
        parts.push(output({ address: this.deployment.treasury, value: { lovelace: max(pfee, MIN_OUT) }, label: "treasury" }));
      }
    } else {
      parts.push(output({ address: args.ownerAddr, value: { lovelace: amount }, label: "return" }));
    }
    if (overrides?.divertTo) {
      parts.push(output({ address: overrides.divertTo.address, value: { lovelace: overrides.divertTo.lovelace }, label: "divert" }));
    }

    // Pay-per-save escrow (if the owner funded one): pays the actor of this save.
    if (isTopUp && !overrides?.skipEscrow) {
      const esc = await this.escrowUtxo(user);
      if (esc) {
        const escLovelace = BigInt(esc.utxo.output.amount.find((a) => a.unit === "lovelace")!.quantity);
        const pay = esc.datum.feePerSave;
        if (escLovelace - pay >= MIN_ESCROW) {
          parts.push(
            spend.plutus({
              utxo: esc.utxo,
              script: await this.scriptInput("escrow"),
              redeemer: { data: (ctx) => escrowPayoutRedeemer(ctx.output("escrow-pay"), ctx.output("escrow")) },
              datum: "inline",
            }),
            output({ address: changeAddress, value: { lovelace: max(pay, MIN_OUT) }, label: "escrow-pay" }),
            output({
              address: this.addresses.escrow,
              value: { lovelace: escLovelace - pay },
              datum: { type: "inline", data: escrowDatumData(esc.datum) },
              label: "escrow",
            }),
          );
        }
      }
    }

    const removed = amount + fee + pfee;
    parts.push(
      output({
        address: this.addresses.vault,
        value: { lovelace: vaultLovelace - removed },
        datum: { type: "inline", data: vaultDatumData(nextDatum) },
        label: "vault",
      }),
      spend.plutus({
        utxo: vault.utxo,
        script: await this.scriptInput("vault"),
        datum: "inline",
        redeemer: {
          data: (ctx) =>
            saveRedeemer({
              action:
                action.kind === "TopUp"
                  ? {
                      kind: "TopUp",
                      position: action.position,
                      amount,
                      posInIx: ctx.input(loanUtxo!),
                      posOutIx: ctx.output("position"),
                    }
                  : { kind: "ReturnToOwner", amount, outIx: ctx.output("return") },
              actor,
              contIx: ctx.output("vault"),
              feeIx: fee > 0n ? ctx.output("fee") : 0,
              treasuryIx: pfee > 0n ? ctx.output("treasury") : 0,
              decisionHash: args.decisionHash,
            }),
        },
      }),
      referenceInput({ utxo: globalUtxo }),
      referenceInput({ utxo: policyUtxo }),
      referenceInput({ utxo: oracleUtxo }),
      ...(await Promise.all(
        RULE_NAMES.map(async (n) =>
          withdrawal.plutus({ script: await this.scriptInput(n), redeemer: { data: mConStr0([]) }, amount: 0n }),
        ),
      )),
      validity({ invalidBefore: lowerSlot, invalidHereafter: upperSlot }),
      guard.pubKey({ keyHash: actorKey }),
      metadata({
        metadataLabel: 674,
        value: {
          msg: [
            "agent-shield save · decision sha256:",
            args.decisionHash.slice(0, 64),
            `model: ${args.model ?? "deterministic"}`.slice(0, 64),
            (args.reason ?? "").slice(0, 64),
          ],
        },
      }),
    );
    return b.build(parts, { payer: actorWallet, canSelect: plainUtxo });
  }

}

function isScriptUtxo(u: { address: string }): boolean {
  return u.address.startsWith("addr_test1w") || u.address.startsWith("addr1w");
}

/** Coin selection: only plain key-address UTxOs without a reference script or datum. */
export function plainUtxo(u: { address: string; script?: unknown; datum?: unknown }): boolean {
  return !isScriptUtxo(u) && !u.script && !u.datum;
}

export { hashOf };

/** A loan datum (as Plutus JSON) with collateral_lovelace increased by `added`. */
function bumpCollateral(cbor: string, added: bigint): object {
  const j = deserializeDatum<{ fields: { int: number | bigint }[] }>(cbor);
  const fields = [...j.fields];
  fields[2] = { int: BigInt(fields[2]!.int) + added };
  return { ...j, fields };
}
