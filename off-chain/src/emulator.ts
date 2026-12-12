// In-memory chain for tests: a UTxO set, a clock, and the Scalus offline
// evaluator, so the real transactions (built by the same SDK, scripts run for
// real) can be exercised without a devnet. Not a ledger: it doesn't check
// signatures, fees or stake registration; script evaluation is real.
import { randomBytes } from "node:crypto";
import {
  type BuiltTx,
  customNetwork,
  DEFAULT_PROTOCOL_PARAMETERS,
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
  type IFetcher,
  type ISubmitter,
  type NetworkInput,
  OfflineEvaluator,
  type Protocol,
  toMeshUtxo,
  type UTxO,
} from "@meshsdk/core";

export class Emulator implements IFetcher, ISubmitter {
  private utxos = new Map<string, UTxO>();
  private offset = 0;
  readonly slotLengthMs = 1000;
  readonly systemStart: number;
  readonly chainNetwork: NetworkInput;
  readonly evaluator: InstanceType<typeof OfflineEvaluator>;

  constructor() {
    this.systemStart = Math.floor(Date.now() / 1000) * 1000 - 1_000_000_000;
    this.chainNetwork = customNetwork({
      name: "emulator",
      magic: 42,
      systemStart: this.systemStart,
      slotLengthMs: this.slotLengthMs,
      epochLength: 432_000,
    });
    this.evaluator = new OfflineEvaluator(this, undefined, {
      zeroTime: this.systemStart,
      zeroSlot: 0,
      slotLength: this.slotLengthMs,
    });
  }

  now(): number {
    return Math.floor((Date.now() + this.offset) / 1000) * 1000;
  }
  advanceTo(time: number) {
    const d = time - this.now();
    if (d > 0) this.offset += d + 1000;
  }

  private key = (h: string, i: number) => `${h}#${i}`;

  /** Faucet. */
  fund(address: string, lovelace: bigint) {
    const txHash = randomBytes(32).toString("hex");
    this.utxos.set(this.key(txHash, 0), {
      input: { txHash, outputIndex: 0 },
      output: { address, amount: [{ unit: "lovelace", quantity: lovelace.toString() }] },
    });
  }

  /** Apply a built (and signed) tx: spend its inputs, add its outputs. */
  apply(built: BuiltTx): string {
    for (const i of built.inputs) {
      const k = this.key(i.txHash, i.outputIndex);
      if (!this.utxos.has(k)) throw new Error(`emulator: input ${k} is not unspent`);
    }
    for (const i of built.inputs) this.utxos.delete(this.key(i.txHash, i.outputIndex));
    for (const o of built.outputs) this.utxos.set(this.key(o.txHash, o.outputIndex), toMeshUtxo(o));
    this.lastApplied = built.txHash;
    return built.txHash;
  }

  // ------------------------------------------------------------- IFetcher --
  async fetchAddressUTxOs(address: string, asset?: string): Promise<UTxO[]> {
    return [...this.utxos.values()].filter(
      (u) => u.output.address === address && (!asset || u.output.amount.some((a) => a.unit === asset)),
    );
  }
  async fetchUTxOs(hash: string, index?: number): Promise<UTxO[]> {
    return [...this.utxos.values()].filter((u) => u.input.txHash === hash && (index === undefined || u.input.outputIndex === index));
  }
  async fetchProtocolParameters(): Promise<Protocol> {
    return DEFAULT_PROTOCOL_PARAMETERS;
  }
  async fetchCostModels(): Promise<number[][]> {
    return [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST];
  }
  async get(url: string): Promise<unknown> {
    if (url.startsWith("blocks/latest")) {
      const t = this.now();
      return { time: t / 1000, slot: (t - this.systemStart) / this.slotLengthMs, height: 1 };
    }
    throw new Error(`emulator: unsupported GET ${url}`);
  }
  private lastApplied = "";
  /** Called by BuiltTx.submit() after apply(); returning the hash also clears the wallet's UTxO cache. */
  async submitTx(_tx: string): Promise<string> {
    return this.lastApplied;
  }
  async fetchAccountInfo(): Promise<never> { throw new Error("n/a"); }
  async fetchAddressAssets(): Promise<never> { throw new Error("n/a"); }
  async fetchAddressTxs(): Promise<never> { throw new Error("n/a"); }
  async fetchAssetAddresses(): Promise<never> { throw new Error("n/a"); }
  async fetchAssetMetadata(): Promise<never> { throw new Error("n/a"); }
  async fetchBlockInfo(): Promise<never> { throw new Error("n/a"); }
  async fetchCollectionAssets(): Promise<never> { throw new Error("n/a"); }
  async fetchHandle(): Promise<never> { throw new Error("n/a"); }
  async fetchHandleAddress(): Promise<never> { throw new Error("n/a"); }
  async fetchTxInfo(): Promise<never> { throw new Error("n/a"); }
  async fetchGovernanceProposal(): Promise<never> { throw new Error("n/a"); }
}
