// Serverless Rebal API for the hosted web app (Vercel). Same handlers as the
// local server (off-chain/src/server.ts); /api/* is rewritten here (vercel.json).
// There is no always-on agent loop: each fresh /api/state read runs one agent
// (or keeper) pass first, and the CDN cache bounds how often that happens.
// Secrets (role mnemonics, token, LLM key) come from the project's env vars.
import deployment from "../../off-chain/deployment.preprod.json" with { type: "json" };
import { loadEnv } from "../../off-chain/src/node.js";
import { agentTick, closedState, handle, json, sender, state } from "../../off-chain/src/api.js";

process.env.SHIELD_NETWORK ??= "preprod";
process.env.SHIELD_DEPLOYMENT_JSON ??= JSON.stringify(deployment);

const reply = (status: number, body: unknown, cache = "no-store") =>
  new Response(json(body), { status, headers: { "content-type": "application/json", "cache-control": cache } });

async function route(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = `/api/${url.searchParams.get("p") ?? ""}`;
  const env = loadEnv();
  const send = sender(env, false);

  if (path === "/api/state") {
    const on = url.searchParams.get("agent") !== "0";
    let note = on ? "watching" : "off (keeper fallback armed)";
    try {
      await agentTick(env, on, send, (m) => (note = m));
    } catch (e) {
      note = e instanceof Error ? e.message.slice(0, 160) : String(e);
    }
    const agent = { on, lastBeat: Date.now(), note };
    try {
      return reply(200, await state(env, agent), "public, s-maxage=20, stale-while-revalidate=40");
    } catch (e) {
      try {
        return reply(200, { ...(await closedState(env, e)), agent }, "public, s-maxage=20");
      } catch {
        return reply(200, { network: env.network, offline: true, agent, provider: { offlineSince: Date.now(), lastGood: null } });
      }
    }
  }
  const query = new URLSearchParams(url.searchParams);
  query.delete("p");
  const r = await handle(env, { method: req.method, path, query, token: req.headers.get("x-rebal-token") ?? undefined }, send, () => {});
  return reply(r.status, r.body);
}

export const GET = route;
export const POST = route;
