// Local API for the web app: live state, decision log, demo controls.
// Runs next to the agent with the same env (devnet or preprod).
//   npx tsx src/server.ts      (port SHIELD_API_PORT, default 8787)
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { client, loadEnv, loadUser, roleWallet, waitForTx } from "./node.js";
import { snapshot, cycle, attack, short } from "./agent/run.js";
import { readLog } from "./agent/log.js";
import { healthBps, needLovelace } from "./shield/math.js";
import { chainTime } from "./shield/sdk.js";
import type { BuiltTx } from "@meshsdk/core";

const env = loadEnv();
const port = Number(process.env.SHIELD_API_PORT ?? 8787);
let agentOn = true;
let lastAgentBeat = 0;
let lastAgentNote = "starting";
const send = async (b: unknown) => {
  const t = b as BuiltTx;
  await t.sign();
  await t.submit();
  await waitForTx(env.provider, t.txHash);
  return t.txHash;
};

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

async function state() {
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
    agent: { on: agentOn, lastBeat: lastAgentBeat, note: lastAgentNote },
    keeper: { eligibleAt: h < BigInt(s.policy.triggerHealthBps) ? keeperEligibleAt : null },
    escrow: await escrowState(c, user),
    buyback: await buybackState(c, user),
    addresses: c.addresses,
  };
}

/** No shield or no loan left (reserve withdrawn, loan liquidated): what remains. */
async function closedState(e: unknown) {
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

// One chain read at a time, shared by every poller; serve the last snapshot while a refresh runs,
// so a slow public provider never piles up requests. The last good snapshot is kept on disk and
// served (marked stale) while the provider is unreachable, instead of a misleading "not found".
const CACHE = `.cache/state.${env.network}.json`;
type Snap = { at: number; v: Record<string, unknown> };
let snap: Snap | null = null;
try {
  snap = { at: 0, v: JSON.parse(readFileSync(CACHE, "utf8")) };
} catch {
  /* no cache yet */
}
let lastGood = snap ? Number((snap.v as { now?: number }).now ?? 0) : 0;
let offlineSince: number | null = null;
let refreshing: Promise<void> | null = null;

/** Is the chain provider answering at all? (Koios returns [] on failure, which looks like "not found".) */
async function providerUp(): Promise<boolean> {
  if (env.isDevnet) return true;
  try {
    const r = await fetch(`https://${env.network}.koios.rest/api/v1/tip`, { signal: AbortSignal.timeout(8000) });
    return r.ok;
  } catch {
    return false;
  }
}

function refresh(): Promise<void> {
  return (refreshing ??= (async () => {
    let v: Record<string, unknown> | null = null;
    try {
      v = await state();
    } catch (e) {
      if (await providerUp()) v = await closedState(e);
    }
    if (v) {
      offlineSince = null;
      lastGood = Date.now();
      snap = { at: Date.now(), v };
      try {
        mkdirSync(".cache", { recursive: true });
        writeFileSync(CACHE, json(v));
      } catch {
        /* cache is best effort */
      }
    } else {
      offlineSince ??= Date.now();
      if (snap) snap.at = Date.now();
    }
  })().finally(() => (refreshing = null)));
}

async function cachedState(): Promise<unknown> {
  if (!refreshing && (!snap || Date.now() - snap.at > 5000)) void refresh();
  if (!snap) await Promise.race([refreshing, new Promise((r) => setTimeout(r, 8000))]);
  const agent = { on: agentOn, lastBeat: lastAgentBeat, note: lastAgentNote };
  const provider = offlineSince ? { offlineSince, lastGood: lastGood || null } : undefined;
  if (!snap) return { network: env.network, offline: true, agent, provider };
  return { ...snap.v, agent, provider };
}

async function agentLoop() {
  const c = await client(env);
  const w = await roleWallet("agent", env);
  const k = await roleWallet("keeper", env);
  for (;;) {
    try {
      const user = loadUser(env);
      if (agentOn) {
        lastAgentBeat = Date.now();
        await cycle(c, user, { wallet: w.wallet, keyHash: w.keyHash, mode: "agent" }, send, (m) => {
          lastAgentNote = m;
          console.log(m);
        });
      } else {
        await cycle(c, user, { wallet: k.wallet, keyHash: k.keyHash, mode: "keeper" }, send, console.log);
      }
    } catch (e) {
      lastAgentNote = short(e);
    }
    await new Promise((r) => setTimeout(r, Number(process.env.AGENT_POLL_MS ?? 8000)));
  }
}

// Optional shared token for write endpoints. Unset = open (local dev).
const apiToken = process.env.SHIELD_API_TOKEN ?? "";
function authorized(h: string | string[] | undefined): boolean {
  if (!apiToken) return true;
  const a = Buffer.from(String(h ?? "")), b = Buffer.from(apiToken);
  return a.length === b.length && timingSafeEqual(a, b);
}

createServer(async (req, res) => {
  res.setHeader("content-type", "application/json");
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-headers", "x-rebal-token");
  const url = new URL(req.url ?? "/", "http://x");
  try {
    if (url.pathname === "/api/state") return res.end(json(await cachedState()));
    if (url.pathname === "/api/log") return res.end(json(readLog().reverse()));
    if (req.method !== "POST") return res.writeHead(404).end("{}");
    if (!authorized(req.headers["x-rebal-token"])) return res.writeHead(401).end(json({ error: "token required" }));
    const c = await client(env);
    const user = loadUser(env);
    if (url.pathname === "/api/price") {
      const op = await roleWallet("operator", env);
      const p = BigInt(Math.round(Number(url.searchParams.get("usd")) * 1e6));
      return res.end(json({ tx: await send(await c.setPrice(op.wallet, p)) }));
    }
    if (url.pathname === "/api/agent") {
      agentOn = url.searchParams.get("on") === "1";
      lastAgentNote = agentOn ? "restarted" : "killed (keeper fallback armed)";
      return res.end(json({ agentOn }));
    }
    if (url.pathname.startsWith("/api/attack/")) {
      const kind = url.pathname.split("/").pop() as "inject" | "overreact" | "foreign";
      const a = await roleWallet("agent", env);
      const at = await roleWallet("attacker", env);
      return res.end(json(await attack(c, user, { wallet: a.wallet, keyHash: a.keyHash, mode: "agent" }, kind, at.address, send)));
    }
    if (url.pathname === "/api/owner-withdraw") {
      const o = await roleWallet("owner", env);
      return res.end(json({ tx: await send(await c.ownerWithdraw(o.wallet, user)) }));
    }
    res.writeHead(404).end("{}");
  } catch (e) {
    res.writeHead(500).end(json({ error: short(e) }));
  }
}).listen(port, () => console.log(`Rebal API on http://localhost:${port} (${env.network})`));

void chainTime;
if (process.env.SHIELD_RUN_AGENT !== "0") void agentLoop();
