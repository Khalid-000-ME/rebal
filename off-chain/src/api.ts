// Request handling shared by the local server (src/server.ts) and the
// serverless deployment (frontend/api/rebal.ts): live state, decision log and
// the demo's write actions. Callers own caching and the agent schedule.
import { timingSafeEqual } from "node:crypto";
import type { BuiltTx } from "@meshsdk/core";

import { client, loadUser, roleWallet, waitForTx, type Env } from "./node.js";
import { snapshot, cycle, attack, short } from "./agent/run.js";
import { readLog } from "./agent/log.js";
import { healthBps, needLovelace } from "./shield/math.js";

export type AgentStatus = { on: boolean; lastBeat: number; note: string };
export type ApiReply = { status: number; body: unknown };

export const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

/** Sign and submit; `wait` also waits for the chain to include it (a long-running server can, a request should not). */
export function sender(env: Env, wait: boolean) {
  return async (b: unknown) => {
    const t = b as BuiltTx;
    await t.sign();
    await t.submit();
    if (wait) await waitForTx(env.provider, t.txHash);
    return t.txHash;
  };
}

export async function state(env: Env, agent: AgentStatus) {
  const c = await client(env);
  const user = loadUser(env);
  const s = await snapshot(c, user);
  const pol = await c.policy(user);
  const h = healthBps(s.loan.collateral, s.loan.debt, s.loan.thrBps, s.priceE6);
  const need = needLovelace(s.loan.collateral, s.loan.debt, s.loan.thrBps, s.priceE6, BigInt(s.policy.targetHealthBps));
  const keeperEligibleAt = Math.max(s.oracleUpdatedAt, s.vault.lastSaveAt) + s.policy.keeperGraceMs;
  return {
    network: env.network,
    now: s.now,
    priceE6: s.priceE6,
    oracleUpdatedAt: s.oracleUpdatedAt,
    loan: s.loan,
    healthBps: h,
    needLovelace: need,
    policy: s.policy,
    pending: pol.pending,
    vault: s.vault,
    agent,
    keeper: { eligibleAt: h < BigInt(s.policy.triggerHealthBps) ? keeperEligibleAt : null },
    escrow: await escrowState(c, user),
    buyback: await buybackState(c, user),
    addresses: c.addresses,
  };
}

/** No shield or no loan left (reserve withdrawn, loan liquidated): what remains. */
export async function closedState(env: Env, e: unknown) {
  const c = await client(env);
  const user = loadUser(env);
  return {
    network: env.network,
    closed: e instanceof Error ? e.message : String(e),
    escrow: await escrowState(c, user).catch(() => null),
    buyback: await buybackState(c, user).catch(() => null),
  };
}

async function escrowState(c: Awaited<ReturnType<typeof client>>, user: ReturnType<typeof loadUser>) {
  const e = await c.escrowUtxo(user);
  if (!e) return null;
  const lovelace = e.utxo.output.amount.find((a) => a.unit === "lovelace")!.quantity;
  return { lovelace, feePerSave: e.datum.feePerSave.toString() };
}

async function buybackState(c: Awaited<ReturnType<typeof client>>, user: ReturnType<typeof loadUser>) {
  const b = await c.buybackUtxo(user.loanId);
  if (!b) return null;
  const lovelace = b.utxo.output.amount.find((a) => a.unit === "lovelace")!.quantity;
  return { lovelace, priceLovelace: b.datum.priceLovelace.toString(), deadline: b.datum.deadline };
}

/** One agent (or, with the agent off, keeper) pass: save if the loan needs it. */
export async function agentTick(env: Env, on: boolean, send: (b: unknown) => Promise<string>, log: (m: string) => void) {
  const c = await client(env);
  const user = loadUser(env);
  const w = await roleWallet(on ? "agent" : "keeper", env);
  return cycle(c, user, { wallet: w.wallet, keyHash: w.keyHash, mode: on ? "agent" : "keeper" }, send, log);
}

// Optional shared token for write endpoints. Unset = open (local dev).
export function authorized(h: string | string[] | undefined): boolean {
  const apiToken = process.env.SHIELD_API_TOKEN ?? "";
  if (!apiToken) return true;
  const a = Buffer.from(String(h ?? "")),
    b = Buffer.from(apiToken);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Everything but GET /api/state. `setAgent` lets the caller keep the on/off switch
 * (the local server holds it in memory; the serverless app keeps it per viewer).
 */
export async function handle(
  env: Env,
  req: { method: string; path: string; query: URLSearchParams; token?: string | string[] },
  send: (b: unknown) => Promise<string>,
  setAgent: (on: boolean) => void,
): Promise<ApiReply> {
  try {
    if (req.path === "/api/log") return { status: 200, body: readLog().reverse() };
    if (req.method !== "POST") return { status: 404, body: {} };
    if (!authorized(req.token)) return { status: 401, body: { error: "token required" } };
    if (req.path === "/api/agent") {
      const on = req.query.get("on") === "1";
      setAgent(on);
      return { status: 200, body: { agentOn: on } };
    }
    const c = await client(env);
    const user = loadUser(env);
    if (req.path === "/api/price") {
      const op = await roleWallet("operator", env);
      const p = BigInt(Math.round(Number(req.query.get("usd")) * 1e6));
      return { status: 200, body: { tx: await send(await c.setPrice(op.wallet, p)) } };
    }
    if (req.path.startsWith("/api/attack/")) {
      const kind = req.path.split("/").pop() as "inject" | "overreact" | "foreign";
      const a = await roleWallet("agent", env);
      const at = await roleWallet("attacker", env);
      return { status: 200, body: await attack(c, user, { wallet: a.wallet, keyHash: a.keyHash, mode: "agent" }, kind, at.address, send) };
    }
    if (req.path === "/api/owner-withdraw") {
      const o = await roleWallet("owner", env);
      return { status: 200, body: { tx: await send(await c.ownerWithdraw(o.wallet, user)) } };
    }
    return { status: 404, body: {} };
  } catch (e) {
    return { status: 500, body: { error: short(e) } };
  }
}
