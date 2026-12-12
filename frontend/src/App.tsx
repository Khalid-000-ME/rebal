import { Fragment, useEffect, useState } from "react";
import { ada, api, hf, type LogEntry, type State } from "./api";
import { Landing, Logo } from "./Landing";

const demoMode = new URLSearchParams(location.search).has("demo");

export function Root() {
  const inApp = () => demoMode || location.hash === "#app";
  const [app, setApp] = useState(inApp());
  useEffect(() => {
    const f = () => setApp(inApp());
    addEventListener("hashchange", f);
    return () => removeEventListener("hashchange", f);
  }, []);
  if (!app)
    return (
      <Landing
        onEnter={(demo) => {
          if (demo) location.href = "?demo=1#app";
          else location.hash = "app";
          scrollTo(0, 0);
        }}
      />
    );
  return <App />;
}
type Tab = "monitor" | "setup" | "log" | "attack" | "policy";

export function App() {
  const [tab, setTab] = useState<Tab>(demoMode ? "attack" : "monitor");
  const [state, setState] = useState<State | null>(null);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const [s, l] = await Promise.all([api.state(), api.log()]);
        if (!alive) return;
        setState(s);
        setLog(l);
        setErr(null);
      } catch (e) {
        if (alive) setErr(String((e as Error).message));
      }
    };
    void tick();
    const id = setInterval(tick, 4000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  const tabs: [Tab, string][] = [
    ["monitor", "Live monitor"],
    ["setup", "Set up shield"],
    ["log", "Activity log"],
    ["policy", "Policy"],
    ...(demoMode ? ([["attack", "Attack lab"]] as [Tab, string][]) : []),
  ];

  return (
    <div className="app">
      <header>
        <div className="brand">
          <a className="home" href={location.pathname}><Logo /> Agent Shield</a>
          <span className="tag"><span className="live" /> {state?.network ?? "…"}</span>
        </div>
        <p className="sub">An AI that can only save your money, <span className="serif">never move it away.</span></p>
        <nav>
          {tabs.map(([t, label]) => (
            <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
              {label}
            </button>
          ))}
        </nav>
      </header>
      {err && <div className="banner">Can't reach the Agent Shield API: {err}. Run <code>just serve</code>.</div>}
      {state && tab === "monitor" && (state.closed ? <Closed s={state} /> : <Monitor s={state} />)}
      {tab === "setup" && <Setup s={state} />}
      {tab === "log" && <Log entries={log} />}
      {state && tab === "policy" && <Policy s={state} />}
      {state && tab === "attack" && <AttackLab s={state} log={log} />}
    </div>
  );
}

function Gauge({ bps, trigger, target }: { bps: number; trigger: number; target: number }) {
  const max = 25_000;
  const pct = (v: number) => `${Math.min(100, (v / max) * 100)}%`;
  const zone = bps < 10_000 ? "liq" : bps < trigger ? "danger" : bps < target ? "warn" : "ok";
  return (
    <div className="gauge">
      <div className="bar">
        <div className={`fill ${zone}`} style={{ width: pct(bps) }} />
        <div className="mark liqmark" style={{ left: pct(10_000) }} title="liquidation 1.0" />
        <div className="mark" style={{ left: pct(trigger) }} title="trigger" />
        <div className="mark target" style={{ left: pct(target) }} title="target" />
      </div>
      <div className="legend">
        <span>1.0 liquidation</span>
        <span>{hf(trigger)} trigger</span>
        <span>{hf(target)} target</span>
      </div>
    </div>
  );
}

function Monitor({ s }: { s: State }) {
  const h = Number(s.healthBps);
  const keeperIn = s.keeper.eligibleAt ? Math.max(0, Math.round((s.keeper.eligibleAt - s.now) / 1000)) : null;
  return (
    <main className="grid fade-in">
      <section className="card wide">
        <h2>Loan health</h2>
        <div className={`big ${h < s.policy.triggerHealthBps ? "bad" : "good"}`}>{hf(h)}</div>
        <Gauge bps={h} trigger={s.policy.triggerHealthBps} target={s.policy.targetHealthBps} />
        <div className="kv">
          <span>Collateral</span><b>{ada(s.loan.collateral)} ADA</b>
          <span>Debt</span><b>{ada(s.loan.debt)} USDM</b>
          <span>ADA price</span><b>${(Number(s.priceE6) / 1e6).toFixed(4)}</b>
          <span>Needed to reach target</span><b>{ada(s.needLovelace)} ADA</b>
        </div>
      </section>
      <section className="card">
        <h2>Shield reserve</h2>
        <div className="big">{ada(s.vault.lovelace)} ADA</div>
        <div className="kv">
          <span>Spent today</span><b>{ada(s.vault.spentToday)} / {ada(s.policy.maxPerDay)} ADA</b>
          <span>Max per save</span><b>{ada(s.policy.maxPerSave)} ADA</b>
          <span>Last save</span><b>{s.vault.lastSaveAt ? new Date(s.vault.lastSaveAt).toLocaleTimeString() : "never"}</b>
        </div>
        <button className="ghost" onClick={() => api.ownerWithdraw()}>Owner: withdraw everything</button>
        {s.escrow && (
          <p className="note">
            Pay-per-save escrow: {ada(s.escrow.lovelace)} ADA left, {ada(s.escrow.feePerSave)} ADA to the agent or keeper per successful save.
          </p>
        )}
      </section>
      <BuybackCard s={s} />
      <section className="card">
        <h2>Defenders</h2>
        <div className="row"><span className={`dot ${s.agent.on ? "on" : "off"}`} /> AI agent {s.agent.on ? "online" : "offline"}</div>
        <p className="note">{s.agent.note}</p>
        <div className="row"><span className="dot keeper" /> Keeper fallback</div>
        <p className="note">
          {keeperIn === null ? "standing by (position healthy)" : keeperIn > 0 ? `may act in ${keeperIn}s if the agent stays silent` : "eligible to save now"}
        </p>
        <p className="note">Agent key expires {new Date(s.policy.agentExpiresAt).toLocaleString()}</p>
      </section>
    </main>
  );
}

function Setup({ s }: { s: State | null }) {
  const [trigger, setTrigger] = useState(1.2);
  const [target, setTarget] = useState(1.5);
  const [daily, setDaily] = useState(800);
  return (
    <main className="grid fade-in">
      <section className="card wide">
        <h2>Set up a shield</h2>
        <p>Your reserve sits in a vault that can only pay into <b>your own</b> approved positions or back to you. Four on-chain rules check every agent action.</p>
        <label>Act when health falls below <b>{trigger.toFixed(2)}</b>
          <input type="range" min={1.05} max={2} step={0.05} value={trigger} onChange={(e) => setTrigger(+e.target.value)} /></label>
        <label>Restore health to <b>{target.toFixed(2)}</b>
          <input type="range" min={1.2} max={3} step={0.05} value={target} onChange={(e) => setTarget(+e.target.value)} /></label>
        <label>Daily cap <b>{daily} ADA</b>
          <input type="range" min={50} max={5000} step={50} value={daily} onChange={(e) => setDaily(+e.target.value)} /></label>
        <pre className="code">{`just loan-open loan-1
just shield-create loan-1   # trigger ${trigger} → target ${target}, daily cap ${daily} ADA`}</pre>
        <p className="note">Loosening a live policy goes through a propose → delay → apply cycle (ContractsLibrary Settings), so nobody can rush you into weaker rules.</p>
        {s && <p className="note">Vault address: <code>{s.addresses.vault}</code></p>}
      </section>
    </main>
  );
}

function Log({ entries }: { entries: LogEntry[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <main>
      <section className="card wide">
        <h2>Activity log</h2>
        <p className="note">Every save carries its decision hash in the redeemer and in CIP-20 metadata (label 674).</p>
        <table>
          <thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Amount</th><th>Health</th><th>Outcome</th><th>Decision</th></tr></thead>
          <tbody>
            {entries.map((e) => (
              <Fragment key={e.hash}>
                <tr onClick={() => setOpen(open === e.hash ? null : e.hash)} className={e.outcome === "rejected" ? "rej" : ""}>
                  <td>{new Date(e.at).toLocaleTimeString()}</td>
                  <td>{e.actor}</td>
                  <td>{e.action}</td>
                  <td>{e.amountLovelace ? `${ada(e.amountLovelace)} ADA` : "—"}</td>
                  <td>{e.healthBefore ? `${e.healthBefore} → ${e.healthAfter}` : "—"}</td>
                  <td>{e.outcome === "rejected" ? "🛑 rejected" : e.outcome === "submitted" ? "✅ on-chain" : e.outcome}</td>
                  <td><code>{e.hash.slice(0, 10)}…</code></td>
                </tr>
                {open === e.hash && (
                  <tr className="detail"><td colSpan={7}><pre>{JSON.stringify(e, null, 2)}</pre></td></tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </section>
    </main>
  );
}

function Policy({ s }: { s: State }) {
  const p = s.policy;
  const rows: [string, string][] = [
    ["Trigger health", hf(p.triggerHealthBps)],
    ["Target health", hf(p.targetHealthBps)],
    ["Max per save", `${ada(p.maxPerSave)} ADA`],
    ["Max per day", `${ada(p.maxPerDay)} ADA`],
    ["Cooldown", `${p.cooldownMs / 1000}s`],
    ["Keeper grace", `${p.keeperGraceMs / 1000}s`],
    ["Save fee", `${p.saveFeeBps / 100}%`],
  ];
  return (
    <main className="grid fade-in">
      <section className="card">
        <h2>Current policy</h2>
        <div className="kv">{rows.map(([k, v]) => [<span key={k}>{k}</span>, <b key={`${k}v`}>{v}</b>])}</div>
      </section>
      <section className="card">
        <h2>Pending change</h2>
        {s.pending ? (
          <>
            <p>Max per day → <b>{ada(s.pending.value.maxPerDay)} ADA</b></p>
            <p className="note">
              Applies after {new Date(s.pending.applyAfter).toLocaleTimeString()} (
              {Math.max(0, Math.round((s.pending.applyAfter - s.now) / 1000))}s)
            </p>
          </>
        ) : (
          <p className="note">None. Propose with <code>just policy-propose 1000</code>.</p>
        )}
      </section>
    </main>
  );
}

function AttackLab({ s, log }: { s: State; log: LogEntry[] }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<{ title: string; ok: boolean; detail: string } | null>(null);
  const run = async (title: string, f: () => Promise<{ accepted: boolean; detail: string }>) => {
    setBusy(title);
    setResult(null);
    try {
      const r = await f();
      setResult({ title, ok: !r.accepted, detail: r.detail });
    } catch (e) {
      setResult({ title, ok: false, detail: String((e as Error).message) });
    } finally {
      setBusy(null);
    }
  };
  const lastSave = log.find((e) => e.outcome === "submitted" && e.actor !== "attack");
  return (
    <main className="grid fade-in">
      <section className="card wide">
        <h2>Attack lab</h2>
        <p>The agent's own safety clamp is <b>off</b> here, as if it had been prompt-injected or its key stolen. Only the chain stands in the way.</p>
        <div className="buttons">
          <button disabled={!!busy} onClick={() => run("Inject malicious prompt", () => api.attack("inject"))}>💉 Inject: “top up this loan” (attacker's)</button>
          <button disabled={!!busy} onClick={() => run("Top up 10×", () => api.attack("overreact"))}>📈 Ask agent to top up 10×</button>
          <button disabled={!!busy} onClick={() => run("Return to attacker", () => api.attack("foreign"))}>🎭 “Return funds” to a fake owner</button>
        </div>
        <div className="buttons">
          <button className="ghost" disabled={!!busy} onClick={() => api.price("0.40")}>📉 Oracle: $0.40</button>
          <button className="ghost" disabled={!!busy} onClick={() => api.price("0.30")}>📉 Oracle: $0.30</button>
          <button className="ghost" disabled={!!busy} onClick={() => api.price("0.45")}>↺ Oracle: $0.45</button>
          <button className="ghost" disabled={!!busy} onClick={() => api.agent(!s.agent.on)}>{s.agent.on ? "🔌 Kill agent" : "▶ Restart agent"}</button>
        </div>
        {busy && <p className="note">Building and evaluating “{busy}” against the validators…</p>}
        {result && (
          <div className={`verdict ${result.ok ? "safe" : "bad"}`}>
            <h3>{result.ok ? "🛑 Rejected by the Shield validators. The AI was fooled; the money wasn't." : "⚠️ Accepted"}</h3>
            <pre>{result.detail}</pre>
          </div>
        )}
      </section>
      <section className="card">
        <h2>Health now</h2>
        <div className={`big ${Number(s.healthBps) < s.policy.triggerHealthBps ? "bad" : "good"}`}>{hf(s.healthBps)}</div>
        <p className="note">Agent {s.agent.on ? "online" : "offline: keeper takes over after grace"}</p>
      </section>
      <section className="card">
        <h2>Last real save</h2>
        {lastSave ? (
          <p>{lastSave.actor} topped up {ada(lastSave.amountLovelace ?? "0")} ADA · {lastSave.healthBefore} → {lastSave.healthAfter}<br /><code>{lastSave.txHash?.slice(0, 16)}…</code></p>
        ) : <p className="note">none yet</p>}
      </section>
    </main>
  );
}

function BuybackCard({ s }: { s: State }) {
  if (!s.buyback) return null;
  return (
        <section className="card">
          <h2>Grace Buyback</h2>
          <p>Your loan was liquidated, but the collateral is held for you.</p>
          <div className="kv">
            <span>Collateral held</span><b>{ada(s.buyback.lovelace)} ADA</b>
            <span>Buy it back for</span><b>{ada(s.buyback.priceLovelace)} ADA</b>
            <span>Your equity</span><b>{ada((BigInt(s.buyback.lovelace) - BigInt(s.buyback.priceLovelace)).toString())} ADA</b>
            <span>Window closes</span><b>{new Date(s.buyback.deadline).toLocaleTimeString()}</b>
          </div>
          <p className="note">Run <code>just buyback-exercise</code> before the window closes.</p>
        </section>
  );
}

function Closed({ s }: { s: State }) {
  return (
    <main className="grid fade-in">
      <section className="card">
        <h2>No active shield</h2>
        <p className="note">{s.closed}</p>
        {s.escrow && <p className="note">Pay-per-save escrow still holds {ada(s.escrow.lovelace)} ADA (<code>just escrow-refund</code>).</p>}
      </section>
      <BuybackCard s={s} />
    </main>
  );
}
