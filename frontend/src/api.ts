export type State = {
  network: string;
  /** Set when the shield or the loan is gone: only `escrow` / `buyback` are meaningful. */
  closed?: string;
  /** No snapshot at all yet and the chain provider is unreachable. */
  offline?: boolean;
  /** Set while the chain provider is unreachable: the data shown is the last good snapshot. */
  provider?: { offlineSince: number; lastGood: number | null };
  now: number;
  priceE6: string;
  oracleUpdatedAt: number;
  loan: { collateral: string; debt: string; thrBps: string };
  healthBps: string;
  needLovelace: string;
  policy: {
    targetHealthBps: number;
    triggerHealthBps: number;
    maxPerSave: string;
    maxPerDay: string;
    cooldownMs: number;
    agentExpiresAt: number;
    keeperGraceMs: number;
    saveFeeBps: number;
    agent: { hash: string };
    keepers: { hash: string }[];
  };
  pending: { value: State["policy"]; applyAfter: number } | null;
  vault: { lovelace: string; lastSaveAt: number; spentToday: string; dayStart: number };
  agent: { on: boolean; lastBeat: number; note: string };
  keeper: { eligibleAt: number | null };
  escrow: { lovelace: string; feePerSave: string } | null;
  buyback: { lovelace: string; priceLovelace: string; deadline: number } | null;
  addresses: Record<string, string>;
};

export type LogEntry = {
  hash: string;
  at: string;
  actor: "agent" | "keeper" | "attack";
  model: string;
  action: string;
  amountLovelace?: string;
  healthBefore?: string;
  healthAfter?: string;
  need?: string;
  reason: string;
  llmExplanation?: string;
  txHash?: string;
  outcome?: string;
  error?: string;
};

const TOKEN_KEY = "rebal-api-token";
const AGENT_KEY = "rebal-agent-on";

async function call<T>(path: string, post = false, retry = true): Promise<T> {
  const headers: Record<string, string> = {};
  const token = localStorage.getItem(TOKEN_KEY);
  if (post && token) headers["x-rebal-token"] = token;
  const r = await fetch(path, { method: post ? "POST" : "GET", headers });
  if (r.status === 401 && post && retry) {
    const t = window.prompt("This demo's write actions need an access token:");
    if (t) {
      localStorage.setItem(TOKEN_KEY, t.trim());
      return call<T>(path, post, false);
    }
  }
  if (r.status === 401) localStorage.removeItem(TOKEN_KEY);
  const body = await r.json();
  if (!r.ok) throw new Error(body.error ?? r.statusText);
  return body as T;
}

export const api = {
  // The hosted API has no memory between requests, so the viewer's agent switch rides along.
  state: () => call<State>(`/api/state?agent=${localStorage.getItem(AGENT_KEY) === "0" ? 0 : 1}`),
  log: () => call<LogEntry[]>("/api/log"),
  price: (usd: string) => call<{ tx: string }>(`/api/price?usd=${usd}`, true),
  agent: async (on: boolean) => {
    const r = await call<{ agentOn: boolean }>(`/api/agent?on=${on ? 1 : 0}`, true);
    localStorage.setItem(AGENT_KEY, on ? "1" : "0");
    return r;
  },
  attack: (kind: string) => call<{ accepted: boolean; detail: string }>(`/api/attack/${kind}`, true),
  ownerWithdraw: () => call<{ tx: string }>("/api/owner-withdraw", true),
};

export const ada = (l: string | bigint) => (Number(l) / 1e6).toLocaleString(undefined, { maximumFractionDigits: 2 });
export const hf = (bps: string | number) => (Number(bps) / 10_000).toFixed(2);
