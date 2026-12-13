// Node-only helpers: env, provider, role wallets, deployment persistence.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { config as loadDotenv } from "dotenv";
import {
  BlockfrostProvider,
  KoiosProvider,
  customNetwork,
  OfflineEvaluator,
  MeshWallet,
  type NetworkInput,
  YaciProvider,
} from "@meshsdk/core";

import { chainTime, ShieldClient, type ShieldUser } from "./shield/sdk.js";
import { Emulator } from "./emulator.js";
import type { Deployment } from "./shield/scripts.js";

export type ChainProvider = BlockfrostProvider | KoiosProvider | YaciProvider | Emulator;
export type Role = "operator" | "owner" | "agent" | "keeper" | "attacker";
export const ROLES: Role[] = ["operator", "owner", "agent", "keeper", "attacker"];

const ROOT = resolve(import.meta.dirname, "..");
export const KEYS_DIR = process.env.SHIELD_KEYS_DIR ?? resolve(ROOT, "keys");
export const STATE_DIR = process.env.SHIELD_STATE_DIR ?? ROOT;

export type Env = {
  network: "preprod" | "preview" | "devnet" | "emulator";
  emulator?: Emulator;
  networkId: 0;
  provider: ChainProvider;
  isDevnet: boolean;
};

/**
 * INDEXER_URL set (a local Yaci devnet) → YaciProvider.
 * Otherwise BLOCKFROST_PROJECT_ID (preprod/preview) → Blockfrost.
 */
export function loadEnv(): Env {
  if (process.env.SHIELD_EMULATOR === "1") {
    const emulator = sharedEmulator ?? (sharedEmulator = new Emulator());
    return { network: "emulator", networkId: 0, provider: emulator, isDevnet: true, emulator };
  }
  // Most specific first (override: false keeps the first value): local overrides beat the shared seam.
  for (const p of [resolve(ROOT, ".env.local"), resolve(ROOT, "../.env.local"), resolve(ROOT, "../.env")]) {
    if (existsSync(p)) loadDotenv({ path: p, override: false });
  }
  const indexer = (process.env.INDEXER_URL ?? "").trim();
  if (indexer && process.env.SHIELD_NETWORK !== "preprod") {
    const admin = (process.env.YACI_ADMIN_URL ?? "").trim();
    return {
      network: "devnet",
      networkId: 0,
      provider: admin ? new YaciProvider(indexer, admin) : new YaciProvider(indexer),
      isDevnet: true,
    };
  }
  const network = (process.env.CARDANO_NETWORK ?? "preprod") as "preprod" | "preview";
  const id = (process.env.BLOCKFROST_PROJECT_ID ?? "").trim();
  if (id) return { network, networkId: 0, provider: new BlockfrostProvider(id), isDevnet: false };
  // No Blockfrost key: Koios public API (keyless, rate-limited; KOIOS_TOKEN raises the limit).
  const token = (process.env.KOIOS_TOKEN ?? "").trim();
  const koios: any = new (KoiosProvider as any)(`https://${network}.koios.rest/api/v1`, token);
  if (!token) delete koios._axiosInstance.defaults.headers.Authorization;
  koios._axiosInstance.defaults.headers.common["Content-Type"] = "application/json";
  retryTransient(koios._axiosInstance);
  return { network, networkId: 0, provider: koios as KoiosProvider, isDevnet: false };
}

export async function resolveNetwork(
  env: Env,
  provider: ChainProvider,
): Promise<NetworkInput> {
  if (env.emulator) return env.emulator.chainNetwork;
  if (!env.isDevnet) return env.network as NetworkInput;

  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis?.epoch_length) > 0) epochLength = Number(genesis.epoch_length);
    if (Number.isSafeInteger(genesis?.network_magic)) magic = genesis.network_magic;
  } catch {
    // No genesis endpoint (Yaci Store): keep the devnet default of 1 s slots.
  }
  // A fresh Yano devnet first replays past slots faster than real time: wait until its tip
  // has caught up with the wall clock, or the slot↔time mapping derived below drifts.
  let block = await provider.get("blocks/latest");
  for (let i = 0; i < 90 && Math.abs(Number(block?.time) * 1000 - Date.now()) > 5_000; i++) {
    await wait(2000);
    block = await provider.get("blocks/latest");
  }
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error("The devnet returned no latest block to derive its slot timing");
  }
  return customNetwork({
    name: "devnet",
    magic,
    systemStart: time * 1000 - slot * slotLengthMs,
    slotLengthMs,
    epochLength,
  });
}

let sharedEmulator: Emulator | undefined;

// ------------------------------------------------------------- wallets ------

export function walletFile(role: Role, env: Env) {
  return resolve(KEYS_DIR, `${env.network}.${role}.json`);
}

/** Load (or create) a role's throwaway wallet. Keys live in off-chain/keys (gitignored). */
export async function roleWallet(role: Role, env: Env): Promise<{ wallet: MeshWallet; address: string; keyHash: string }> {
  // Hosted deployments pass mnemonics as SHIELD_KEY_<ROLE> (space-separated) and never mint new wallets.
  const fromEnv = (process.env[`SHIELD_KEY_${role.toUpperCase()}`] ?? "").trim();
  const file = walletFile(role, env);
  let words: string[];
  if (fromEnv) words = fromEnv.split(/\s+/);
  else if (existsSync(file)) words = JSON.parse(readFileSync(file, "utf-8")).mnemonic;
  else if (process.env.VERCEL) throw new Error(`SHIELD_KEY_${role.toUpperCase()} is not set`);
  else {
    mkdirSync(KEYS_DIR, { recursive: true });
    words = MeshWallet.brew() as string[];
    writeFileSync(file, JSON.stringify({ role, mnemonic: words }, null, 2), { mode: 0o600 });
  }
  const wallet = new MeshWallet({
    networkId: env.networkId,
    fetcher: env.provider,
    submitter: env.provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  const { deserializeAddress } = await import("@meshsdk/core");
  return { wallet, address, keyHash: deserializeAddress(address).pubKeyHash };
}

// ---------------------------------------------------------- persistence -----

export const deploymentFile = (env: Env) => resolve(STATE_DIR, `deployment.${env.network}.json`);
export const userFile = (env: Env) => resolve(STATE_DIR, `shield-user.${env.network}.json`);

export function loadJson<T>(path: string): T | null {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf-8")) as T) : null;
}
export function saveJson(path: string, v: unknown) {
  writeFileSync(path, `${JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2)}\n`);
}

/** JSON from an env var (hosted deployments) or else from a file. */
function fromEnvOr<T>(name: string, path: string): T | null {
  const v = (process.env[name] ?? "").trim();
  return v ? (JSON.parse(v) as T) : loadJson<T>(path);
}

export async function client(env: Env): Promise<ShieldClient> {
  const d = fromEnvOr<Deployment>("SHIELD_DEPLOYMENT_JSON", deploymentFile(env));
  if (!d) throw new Error(`No deployment for ${env.network}: run \`just deploy\` first.`);
  return new ShieldClient(env.provider, await resolveNetwork(env, env.provider), d, env.networkId, env.emulator?.evaluator ?? publicEvaluator(env));
}

export function loadUser(env: Env): ShieldUser & { loanId: string } {
  const u = fromEnvOr<ShieldUser & { loanId: string }>("SHIELD_USER_JSON", userFile(env));
  if (!u) throw new Error("No shield yet: run `just shield-create`.");
  return u;
}

// -------------------------------------------------------------- waiting -----

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export { wait };

export type SpentRef = { txHash: string; outputIndex: number; address: string };

/**
 * Wait until the tx is on chain. With `spent` (one of its inputs), also accept that input
 * being consumed: Yaci's Yano-only devnet can index a script tx under a different hash than
 * the one it accepted, while the tx itself lands.
 */
export async function waitForTx(provider: ChainProvider, txHash: string, timeoutMs = 180_000, spent?: SpentRef) {
  if (provider instanceof Emulator) return;
  if (provider instanceof KoiosProvider) timeoutMs = Math.max(timeoutMs, 600_000); // public chain: blocks can be slow
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (provider instanceof KoiosProvider) {
        // Mesh's Koios fetchUTxOs answers [] on any error: ask the tx status directly.
        // (tx_status can lag behind tx_info: a block hash is enough.)
        const { data } = await (provider as any)._axiosInstance.post("tx_info", { _tx_hashes: [txHash] });
        if (data?.[0]?.block_hash) {
          // Koios' address UTxO index trails tx_info: let it catch up before the next build.
          await wait(20_000);
          return;
        }
      } else if ((await provider.fetchUTxOs(txHash).catch(() => [])).length > 0) return;
      if (spent && provider instanceof YaciProvider) {
        const left = await provider.fetchAddressUTxOs(spent.address);
        const still = left.some((u) => u.input.txHash === spent.txHash && u.input.outputIndex === spent.outputIndex);
        if (process.env.SHIELD_DEBUG) console.log(`(input ${spent.txHash.slice(0, 10)}#${spent.outputIndex} at ${spent.address.slice(0, 20)}… still unspent: ${still})`);
        if (!still) return;
      }
    } catch {
      /* not yet */
    }
    await wait(1500);
  }
  throw new Error(`tx ${txHash} not confirmed in time`);
}

export async function waitUntilChain(provider: ChainProvider, time: number) {
  if (provider instanceof Emulator) return provider.advanceTo(time);
  while ((await chainTime(provider)) < time) await wait(1500);
}

export async function topup(env: Env, address: string, ada: number) {
  if (env.emulator) return env.emulator.fund(address, BigInt(ada) * 1_000_000n);
  if (env.provider instanceof YaciProvider) await env.provider.addressTopup(address, String(ada));
}

/** Sign with the built tx's payer and submit; returns the hash once confirmed. */
export async function submit(env: Env, built: { sign: () => Promise<unknown>; submit: () => Promise<unknown> } | any): Promise<string> {
  await built.sign();
  const res = await built.submit();
  const hash = typeof res === "string" ? res : (res?.txHash ?? res?.hash ?? String(res));
  await waitForTx(env.provider, hash, undefined, built.inputs?.[0]);
  return hash;
}

/** Public networks: evaluate scripts locally (same evaluator as the tests) instead of a remote Ogmios call. */
function publicEvaluator(env: Env) {
  if (env.isDevnet || !(env.network === "preprod" || env.network === "preview")) return undefined;
  return new OfflineEvaluator(env.provider as any, env.network);
}

/**
 * Koios' public tier rate-limits bursts, and Mesh's Koios provider turns a failed
 * request into an empty UTxO list. Retry rate-limited / 5xx / network failures with backoff.
 */
function retryTransient(ax: any) {
  // Mesh's error formatter checks `instanceof XMLHttpRequest`, which Node lacks.
  (globalThis as any).XMLHttpRequest ??= class {};
  ax.interceptors.response.use(undefined, async (err: any) => {
    const cfg = err?.config;
    const status = err?.response?.status;
    const transient = !err?.response || status === 429 || status >= 500;
    if (!cfg || !transient || (cfg.__tries ?? 0) >= 6) throw err;
    cfg.__tries = (cfg.__tries ?? 0) + 1;
    await new Promise((r) => setTimeout(r, 750 * 2 ** (cfg.__tries - 1)));
    return ax.request(cfg);
  });
}
