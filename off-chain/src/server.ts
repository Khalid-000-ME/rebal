// Local API for the web app: live state, decision log, demo controls.
// Runs next to the agent with the same env (devnet or preprod).
//   npx tsx src/server.ts      (port SHIELD_API_PORT, default 8787)
// The same handlers back the serverless deployment (frontend/api/rebal.ts).
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { loadEnv } from "./node.js";
import { short } from "./agent/run.js";
import { agentTick, closedState, handle, json, sender, state } from "./api.js";

const env = loadEnv();
const port = Number(process.env.SHIELD_API_PORT ?? 8787);
let agentOn = true;
let lastAgentBeat = 0;
let lastAgentNote = "starting";
const send = sender(env, true);
const agentStatus = () => ({ on: agentOn, lastBeat: lastAgentBeat, note: lastAgentNote });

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
      v = await state(env, agentStatus());
    } catch (e) {
      if (await providerUp()) v = await closedState(env, e);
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
  const agent = agentStatus();
  const provider = offlineSince ? { offlineSince, lastGood: lastGood || null } : undefined;
  if (!snap) return { network: env.network, offline: true, agent, provider };
  return { ...snap.v, agent, provider };
}

async function agentLoop() {
  for (;;) {
    try {
      if (agentOn) lastAgentBeat = Date.now();
      await agentTick(env, agentOn, send, (m) => {
        if (agentOn) lastAgentNote = m;
        console.log(m);
      });
    } catch (e) {
      lastAgentNote = short(e);
    }
    await new Promise((r) => setTimeout(r, Number(process.env.AGENT_POLL_MS ?? 8000)));
  }
}

createServer(async (req, res) => {
  res.setHeader("content-type", "application/json");
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-headers", "x-rebal-token");
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname === "/api/state") return res.end(json(await cachedState()));
  const r = await handle(env, { method: req.method ?? "GET", path: url.pathname, query: url.searchParams, token: req.headers["x-rebal-token"] }, send, (on) => {
    agentOn = on;
    lastAgentNote = on ? "restarted" : "killed (keeper fallback armed)";
  });
  res.writeHead(r.status).end(json(r.body));
}).listen(port, () => console.log(`Rebal API on http://localhost:${port} (${env.network})`));

if (process.env.SHIELD_RUN_AGENT !== "0") void agentLoop();
