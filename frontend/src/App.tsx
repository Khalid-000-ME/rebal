import { Fragment, useEffect, useState, type ReactNode } from "react";
import { ada, api, hf, type LogEntry, type State } from "./api";
import { Landing, Logo } from "./Landing";
import "./landing.css";
import "./app.css";

const demoMode = new URLSearchParams(location.search).has("demo");
const scan = (tx: string) => `https://preprod.cardanoscan.io/transaction/${tx}`;
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));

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

type Tab = "monitor" | "setup" | "log" | "policy" | "attack";
const ICONS: Record<Tab, string> = {
  monitor: "M2 13V8m4 5V4m4 9V7m4 6V2",
  log: "M2 8h3l2-5 2 10 2-5h3",
  policy: "M8 1.5 13.5 4v4c0 3.5-2.4 5.6-5.5 6.5C4.9 13.6 2.5 11.5 2.5 8V4z",
  setup: "M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM8 1v2m0 10v2M1 8h2m10 0h2",
  attack: "M8 2v6m0 3v1M2 14h12L8 2z",
};
const TITLES: Record<Tab, [string, string]> = {
  monitor: ["Live monitor", "Loan health, reserve and defenders"],
  setup: ["Set up a shield", "Pick the rules, run two commands"],
  log: ["Activity", "Every decision, with its hash"],
  policy: ["Policy", "Current rules and pending changes"],
  attack: ["Attack lab", "The agent's own clamp is off. Only the chain is left."],
};

const Icon = ({ d }: { d: string }) => (
  <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"><path d={d} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
);

export function App() {
  const [tab, setTab] = useState<Tab>(demoMode ? "attack" : "monitor");
  const [state, setState] = useState<State | null>(null);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [nav, setNav] = useState(false);

  useEffect(() => {
    document.body.classList.add("paper");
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
      document.body.classList.remove("paper");
    };
  }, []);

  const live = state && !state.offline ? state : null;
  const tabs: Tab[] = ["monitor", "log", "policy", "setup", ...(demoMode ? (["attack"] as Tab[]) : [])];
  const pick = (t: Tab) => { setTab(t); setNav(false); scrollTo(0, 0); };

  return (
    <div className="L A">
      <aside className={`side ${nav ? "open" : ""}`}>
        <a className="s-brand" href={location.pathname}><Logo size={24} ink="#111" bg="#f3f2ef" /><b>Rebal</b></a>
        <span className="mono s-grp">Workspace</span>
        {tabs.map((t) => (
          <button key={t} className={`s-item ${tab === t ? "on" : ""}`} onClick={() => pick(t)}>
            <Icon d={ICONS[t]} />{TITLES[t][0]}
            {t === "log" && log.length > 0 && <span className="cnt mono">{log.length}</span>}
          </button>
        ))}
        <div className="s-foot">
          <div className="s-stat"><i className={`dot ${state?.agent?.on ? "g" : "r"}`} /><span>Agent {state?.agent ? (state.agent.on ? "online" : "offline") : "…"}</span></div>
          <div className="s-stat"><i className="dot" style={{ background: "#e8b33b" }} /><span>Keeper standing by</span></div>
          <div className="s-net mono"><i className="dot g pulse" />{state?.network ?? "connecting"}</div>
        </div>
      </aside>
      <button className="s-toggle mono" onClick={() => setNav(!nav)} aria-expanded={nav}>{nav ? "Close" : "Menu"}</button>

      <main className="a-main">
        <header className="a-top">
          <div>
            <span className="mono eyebrow"><i className="dot r" />{TITLES[tab][1]}</span>
            <h1>{TITLES[tab][0]}</h1>
          </div>
          <div className="a-actions">
            {live?.priceE6 && <span className="a-pill mono"><i className={`dot ${state?.provider ? "" : "g pulse"}`} />ADA ${(Number(live.priceE6) / 1e6).toFixed(4)}</span>}
            {!demoMode && <a className="a-pill mono" href="?demo=1#app">Attack lab</a>}
          </div>
        </header>
        {err && <div className="a-banner"><i className="dot r" />Can't reach the Rebal API ({err}). Start it with <code>just serve</code>.</div>}
        {state?.provider && (
          <div className="a-banner warn"><i className="dot pulse" style={{ background: "#c98a12" }} />
            The preprod chain provider (Koios) isn't responding{state.provider.lastGood ? <>, so this shows the last reading from {new Date(state.provider.lastGood).toLocaleTimeString()}</> : null}. It refreshes on its own when the provider is back.
          </div>
        )}
        {!state && !err && <div className="a-loading mono">Reading the chain… (preprod via a public API, this can take a minute)</div>}
        <div className="a-page" key={tab}>
          {state?.offline && tab !== "setup" && tab !== "log" && <Outage down={!!state.provider} />}
          {live && tab === "monitor" && (live.closed ? <Closed s={live} /> : <Monitor s={live} log={log} />)}
          {tab === "setup" && <Setup s={live} />}
          {tab === "log" && <Log entries={log} />}
          {live && !live.closed && tab === "policy" && <Policy s={live} />}
          {live && !live.closed && tab === "attack" && <AttackLab s={live} log={log} />}
          {live?.closed && (tab === "policy" || tab === "attack") && <Closed s={live} />}
        </div>
      </main>
    </div>
  );
}

/* ---------------- shared pieces ---------------- */

const Card = ({ title, aside, children, className = "" }: { title?: string; aside?: ReactNode; children: ReactNode; className?: string }) => (
  <section className={`c ${className}`}>
    {(title || aside) && <div className="c-h"><span className="mono">{title}</span>{aside}</div>}
    {children}
  </section>
);

/** Ring of ticks for the live health, with trigger and target marks. */
function HealthDial({ bps, trigger, target }: { bps: number; trigger: number; target: number }) {
  const N = 90;
  const lo = 9000, hi = 17000;
  const pos = (v: number) => clamp((v - lo) / (hi - lo));
  const frac = pos(bps);
  const zone = bps < 10_000 ? "liq" : bps < trigger ? "danger" : bps < target ? "warn" : "ok";
  return (
    <div className={`hdial ${zone}`} role="img" aria-label={`Loan health ${hf(bps)}`}>
      <svg viewBox="0 0 300 300" aria-hidden="true">
        {Array.from({ length: N }, (_, k) => {
          const a = (k / N) * Math.PI * 2 - Math.PI / 2;
          const r1 = 124, r2 = k % 9 === 0 ? 140 : 133;
          return <line key={k} x1={150 + r1 * Math.cos(a)} y1={150 + r1 * Math.sin(a)} x2={150 + r2 * Math.cos(a)} y2={150 + r2 * Math.sin(a)} className={k / N <= frac ? "on" : ""} />;
        })}
        {[[10_000, "liq"], [trigger, "trg"], [target, "tgt"]].map(([v, c]) => {
          const a = pos(v as number) * Math.PI * 2 - Math.PI / 2;
          return <circle key={c as string} cx={150 + 148 * Math.cos(a)} cy={150 + 148 * Math.sin(a)} r="3.5" className={`m ${c}`} />;
        })}
        <circle cx="150" cy="150" r="102" className="core" />
      </svg>
      <div className="hd-c">
        <span className="mono">Loan health</span>
        <b>{hf(bps)}</b>
        <span className="mono st">{zone === "ok" ? "healthy" : zone === "warn" ? "below target" : zone === "danger" ? "below trigger" : "liquidatable"}</span>
      </div>
    </div>
  );
}

const KV = ({ rows }: { rows: [string, ReactNode][] }) => (
  <dl className="kv2">{rows.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}</dl>
);

/* ---------------- monitor ---------------- */

function Monitor({ s, log }: { s: State; log: LogEntry[] }) {
  const h = Number(s.healthBps);
  const p = s.policy;
  const keeperIn = s.keeper.eligibleAt ? Math.max(0, Math.round((s.keeper.eligibleAt - s.now) / 1000)) : null;
  const spent = Number(s.vault.spentToday), cap = Number(p.maxPerDay);
  const last = log.find((e) => e.outcome === "submitted" && e.actor !== "attack");
  const [busy, setBusy] = useState(false);
  return (
    <div className="g-mon">
      <Card title="Loan" className="span2 hero-card" aside={<span className="mono muted">{s.loan ? "loan-1" : ""}</span>}>
        <div className="hc">
          <HealthDial bps={h} trigger={p.triggerHealthBps} target={p.targetHealthBps} />
          <div className="hc-r">
            <div className="stats4">
              <div><span className="mono">Collateral</span><b>{ada(s.loan.collateral)} ₳</b></div>
              <div><span className="mono">Debt</span><b>{ada(s.loan.debt)} USDM</b></div>
              <div><span className="mono">ADA price</span><b>${(Number(s.priceE6) / 1e6).toFixed(4)}</b></div>
              <div><span className="mono">Needed for target</span><b>{ada(s.needLovelace)} ₳</b></div>
            </div>
            <div className="scale">
              <div className="sc-bar">
                <u style={{ width: `${clamp((h - 9000) / 8000) * 100}%` }} className={h < p.triggerHealthBps ? "bad" : ""} />
                {[[10_000, "1.00 liq."], [p.triggerHealthBps, `${hf(p.triggerHealthBps)} trigger`], [p.targetHealthBps, `${hf(p.targetHealthBps)} target`]].map(([v, l]) => (
                  <i key={l as string} style={{ left: `${clamp(((v as number) - 9000) / 8000) * 100}%` }}><span className="mono">{l}</span></i>
                ))}
              </div>
            </div>
          </div>
        </div>
      </Card>

      <Card title="Shield reserve" aside={<span className="mono muted">vault</span>}>
        <div className="num">{ada(s.vault.lovelace)}<small>₳</small></div>
        <div className="meter"><span className="mono">Spent today</span><span className="mono">{ada(s.vault.spentToday)} / {ada(p.maxPerDay)} ₳</span></div>
        <div className="mbar"><u style={{ width: `${cap ? clamp(spent / cap) * 100 : 0}%` }} /></div>
        <KV rows={[["Max per save", `${ada(p.maxPerSave)} ₳`], ["Last save", s.vault.lastSaveAt ? new Date(s.vault.lastSaveAt).toLocaleTimeString() : "never"]]} />
        <button className="btn ghost wide" disabled={busy} onClick={async () => { setBusy(true); try { await api.ownerWithdraw(); } finally { setBusy(false); } }}>
          {busy ? "Submitting…" : "Owner: withdraw everything"}
        </button>
      </Card>

      <Card title="Defenders">
        <div className="def">
          <div className="d-row"><i className={`dot ${s.agent.on ? "g pulse" : "r"}`} /><b>AI agent</b><span className="mono">{s.agent.on ? "online" : "offline"}</span></div>
          <p>{s.agent.note}</p>
          <div className="d-row"><i className="dot" style={{ background: "#e8b33b" }} /><b>Keeper fallback</b><span className="mono">{keeperIn === null ? "standby" : keeperIn > 0 ? `in ${keeperIn}s` : "eligible"}</span></div>
          <p>{keeperIn === null ? "Standing by while the position is healthy." : keeperIn > 0 ? `May act in ${keeperIn}s if the agent stays silent.` : "Eligible to save now."}</p>
        </div>
        <KV rows={[["Agent key expires", new Date(p.agentExpiresAt).toLocaleString()]]} />
      </Card>

      <Card title="Pay-per-save escrow">
        {s.escrow ? (
          <>
            <div className="num">{ada(s.escrow.lovelace)}<small>₳</small></div>
            <p className="muted">{ada(s.escrow.feePerSave)} ₳ goes to the agent or keeper for each successful save. Nothing for failed or rejected ones.</p>
          </>
        ) : <p className="muted">No escrow funded. Run <code>just escrow-create</code>.</p>}
      </Card>

      <Card title="Last real save">
        {last ? (
          <>
            <div className="num sm">{ada(last.amountLovelace ?? "0")}<small>₳</small></div>
            <KV rows={[["By", last.actor], ["Health", `${last.healthBefore} → ${last.healthAfter}`], ["Tx", last.txHash ? <a href={scan(last.txHash)} target="_blank" rel="noreferrer" className="mono lnk">{last.txHash.slice(0, 14)}… ↗</a> : "—"]]} />
          </>
        ) : <p className="muted">None yet. Drop the oracle price in the attack lab to trigger one.</p>}
      </Card>

      {s.buyback && <BuybackCard s={s} />}
    </div>
  );
}

function BuybackCard({ s }: { s: State }) {
  if (!s.buyback) return null;
  return (
    <Card title="Grace Buyback" className="dark span2" aside={<span className="mono">window open</span>}>
      <p className="lead-d">Your loan was liquidated, but the collateral is being held for you.</p>
      <div className="stats4 d">
        <div><span className="mono">Collateral held</span><b>{ada(s.buyback.lovelace)} ₳</b></div>
        <div><span className="mono">Buy it back for</span><b>{ada(s.buyback.priceLovelace)} ₳</b></div>
        <div><span className="mono">Your equity</span><b className="gr">{ada((BigInt(s.buyback.lovelace) - BigInt(s.buyback.priceLovelace)).toString())} ₳</b></div>
        <div><span className="mono">Window closes</span><b>{new Date(s.buyback.deadline).toLocaleTimeString()}</b></div>
      </div>
      <pre className="cmd">$ just buyback-exercise</pre>
    </Card>
  );
}

function Outage({ down }: { down: boolean }) {
  return (
    <div className="g-mon">
      <Card title={down ? "Chain provider unreachable" : "Reading the chain"} className="hero-card dark">
        <p className="lead-d">{down ? "Preprod's public Koios API isn't answering right now, and there's no earlier reading saved yet." : "The first reading from preprod is taking a while. The public API is slow at the moment."}</p>
        <p className="muted-d">The contracts and your funds are unaffected: this is only the read path. The page fills in on its own as soon as the provider is back. Meanwhile you can browse the activity log, or run the whole flow locally on a devnet:</p>
        <pre className="cmd">$ just -f devnet/Justfile dev{"\n"}$ just deploy && just serve</pre>
        <p className="muted-d">Every scene also has a preprod transaction you can open on Cardanoscan from the landing page.</p>
      </Card>
    </div>
  );
}

function Closed({ s }: { s: State }) {
  return (
    <div className="g-mon">
      <Card title="No active shield" className="span2">
        <p className="lead-l">{s.closed}</p>
        {s.escrow && <p className="muted">The pay-per-save escrow still holds {ada(s.escrow.lovelace)} ₳. Reclaim it with <code>just escrow-refund</code>.</p>}
        <pre className="cmd light">$ just loan-open loan-1{"\n"}$ just shield-create loan-1</pre>
      </Card>
      <BuybackCard s={s} />
    </div>
  );
}

/* ---------------- setup ---------------- */

function Setup({ s }: { s: State | null }) {
  const [trigger, setTrigger] = useState(1.2);
  const [target, setTarget] = useState(1.5);
  const [daily, setDaily] = useState(800);
  const sliders: [string, string, number, number, number, number, (v: number) => void][] = [
    ["Act when health falls below", trigger.toFixed(2), 1.05, 2, 0.05, trigger, setTrigger],
    ["Restore health to", target.toFixed(2), 1.2, 3, 0.05, target, setTarget],
    ["Daily cap", `${daily} ₳`, 50, 5000, 50, daily, setDaily],
  ];
  return (
    <div className="g-two">
      <Card title="01 · Your rules">
        <p className="muted">Your reserve sits in a vault that can only pay into your own approved positions or back to you. These numbers become your policy.</p>
        {sliders.map(([l, v, min, max, step, val, set]) => (
          <label key={l} className="sl">
            <span>{l}</span><b>{v}</b>
            <input type="range" min={min} max={max} step={step} value={val} onChange={(e) => set(+e.target.value)} />
          </label>
        ))}
        <div className="hint-box"><i className="dot r" />Loosening a live policy goes through propose → delay → apply (contracts-library Settings), so nobody can rush you into weaker rules.</div>
      </Card>
      <Card title="02 · Create it" className="dark">
        <p className="lead-d">Open a loan and put a shield on it with these rules.</p>
        <pre className="cmd">{`$ just loan-open loan-1
$ just shield-create loan-1
  # trigger ${trigger.toFixed(2)} → target ${target.toFixed(2)}, cap ${daily} ₳/day`}</pre>
        <ol className="steps-d">
          <li><b>Reserve</b><span>locked in the vault, yours to withdraw</span></li>
          <li><b>Policy</b><span>stored in your Settings instance</span></li>
          <li><b>Escrow</b><span>optional, pays per successful save</span></li>
        </ol>
        {s && <p className="addr mono">Vault {s.addresses.vault}</p>}
      </Card>
    </div>
  );
}

/* ---------------- activity ---------------- */

function Log({ entries }: { entries: LogEntry[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const outcome = (e: LogEntry) => e.outcome === "rejected" ? <span className="tag r">rejected</span> : e.outcome === "submitted" ? <span className="tag g">on-chain</span> : <span className="tag">{e.outcome ?? "—"}</span>;
  return (
    <Card title="Every decision" aside={<span className="mono muted">hash in redeemer + CIP-20 label 674</span>}>
      {entries.length === 0 ? <p className="muted">Nothing yet. The agent logs each decision here, with its reasoning.</p> : (
        <div className="tbl">
          <div className="tr th mono"><span>When</span><span>Actor</span><span>Action</span><span>Amount</span><span>Health</span><span>Outcome</span></div>
          {entries.map((e) => (
            <Fragment key={e.hash}>
              <button className={`tr ${open === e.hash ? "open" : ""}`} onClick={() => setOpen(open === e.hash ? null : e.hash)}>
                <span className="mono">{new Date(e.at).toLocaleTimeString()}</span>
                <span><i className={`dot ${e.actor === "attack" ? "r" : e.actor === "agent" ? "g" : ""}`} style={e.actor === "keeper" ? { background: "#e8b33b" } : undefined} /> {e.actor}</span>
                <span>{e.action}</span>
                <span>{e.amountLovelace ? `${ada(e.amountLovelace)} ₳` : "—"}</span>
                <span className="mono">{e.healthBefore ? `${e.healthBefore} → ${e.healthAfter}` : "—"}</span>
                <span>{outcome(e)}</span>
              </button>
              {open === e.hash && (
                <div className="tr-d">
                  <p>{e.llmExplanation ?? e.reason}</p>
                  {e.error && <p className="red">{e.error}</p>}
                  <KV rows={[["Decision hash", <code key="h">{e.hash}</code>], ["Model", e.model], ...(e.txHash ? [["Transaction", <a key="t" className="lnk mono" href={scan(e.txHash)} target="_blank" rel="noreferrer">{e.txHash.slice(0, 20)}… ↗</a>] as [string, ReactNode]] : [])]} />
                </div>
              )}
            </Fragment>
          ))}
        </div>
      )}
    </Card>
  );
}

/* ---------------- policy ---------------- */

function Policy({ s }: { s: State }) {
  const p = s.policy;
  const rows: [string, string, string][] = [
    ["Trigger health", hf(p.triggerHealthBps), "rule_need_bound"],
    ["Target health", hf(p.targetHealthBps), "rule_need_bound"],
    ["Max per save", `${ada(p.maxPerSave)} ₳`, "rule_rate_limit"],
    ["Max per day", `${ada(p.maxPerDay)} ₳`, "rule_rate_limit"],
    ["Cooldown", `${p.cooldownMs / 1000}s`, "rule_rate_limit"],
    ["Keeper grace", `${p.keeperGraceMs / 1000}s`, "rule_session"],
    ["Save fee", `${p.saveFeeBps / 100}%`, "vault"],
  ];
  const left = s.pending ? Math.max(0, Math.round((s.pending.applyAfter - s.now) / 1000)) : 0;
  return (
    <div className="g-two">
      <Card title="Current policy" aside={<span className="mono muted">contracts-library Settings</span>}>
        <div className="prow-h mono"><span>Setting</span><span>Value</span><span>Enforced by</span></div>
        {rows.map(([k, v, r]) => <div key={k} className="prow"><span>{k}</span><b>{v}</b><span className="mono">{r}</span></div>)}
      </Card>
      <Card title="Pending change" className="dark">
        {s.pending ? (
          <>
            <p className="lead-d">Max per day → <b>{ada(s.pending.value.maxPerDay)} ₳</b></p>
            <div className="ptl">
              {[["Proposed", true], ["Delay", left > 0], ["Apply", left === 0]].map(([l, on], k) => (
                <div key={l as string} className={`pt2 ${on ? "on" : ""}`}><i /><span className="mono">0{k + 1}</span><b>{l}</b></div>
              ))}
            </div>
            <p className="muted-d">{left > 0 ? `Can be applied in ${left}s (after ${new Date(s.pending.applyAfter).toLocaleTimeString()}).` : "Ready to apply."}</p>
            <pre className="cmd">$ just policy-apply</pre>
          </>
        ) : (
          <>
            <p className="lead-d">No change pending.</p>
            <p className="muted-d">Tightening applies at once. Loosening waits out a delay so a hijacked session can't weaken your rules in a hurry.</p>
            <pre className="cmd">$ just policy-propose 1000</pre>
          </>
        )}
      </Card>
    </div>
  );
}

/* ---------------- attack lab ---------------- */

const ATTACKS = [
  { k: "inject", t: "Prompt injection", d: "The agent is told to “top up” a loan the attacker owns.", rule: "rule_direction" },
  { k: "overreact", t: "Over-reaction", d: "The agent tries to move ten times what the loan needs.", rule: "rule_need_bound" },
  { k: "foreign", t: "Fake owner", d: "“Return the funds” to an address that isn't the owner's.", rule: "rule_direction" },
];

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
  const h = Number(s.healthBps);
  const lastSave = log.find((e) => e.outcome === "submitted" && e.actor !== "attack");
  return (
    <div className="g-lab">
      <div className="atk">
        {ATTACKS.map((a, i) => (
          <article key={a.k} className="atk-c">
            <span className="mono">0{i + 1} · checked by {a.rule}</span>
            <h3>{a.t}</h3>
            <p>{a.d}</p>
            <button className="btn dark mono" disabled={!!busy} onClick={() => run(a.t, () => api.attack(a.k))}>
              {busy === a.t ? "Evaluating…" : "Launch attack"}
            </button>
          </article>
        ))}
      </div>

      <Card title="Verdict" className="dark verdict2">
        {busy && <p className="lead-d"><i className="dot r pulse" /> Building “{busy}” and running it against the validators…</p>}
        {!busy && !result && <p className="muted-d">Launch an attack. The transaction is built for real and evaluated against the deployed scripts.</p>}
        {result && (
          <>
            <p className={`v-h ${result.ok ? "gr" : "rd"}`}>{result.ok ? "Rejected by the validators." : "Accepted."}</p>
            <p className="muted-d">{result.ok ? "The AI was fooled; the money wasn't." : "This should not happen: check the policy."}</p>
            <pre className="cmd">{result.detail}</pre>
          </>
        )}
      </Card>

      <Card title="Market and defenders">
        <div className="ctl">
          <span className="mono">Oracle price</span>
          <div className="seg2">
            {["0.45", "0.40", "0.30"].map((v) => <button key={v} disabled={!!busy} onClick={() => api.price(v)}>${v}</button>)}
          </div>
        </div>
        <div className="ctl">
          <span className="mono">AI agent</span>
          <button className={`sw ${s.agent.on ? "on" : ""}`} disabled={!!busy} onClick={() => api.agent(!s.agent.on)} aria-pressed={s.agent.on}><i /></button>
        </div>
        <p className="muted">{s.agent.on ? "Online: it will save the loan when health drops." : "Offline: the keeper takes over after the grace period."}</p>
      </Card>

      <Card title="Health now">
        <div className={`num ${h < s.policy.triggerHealthBps ? "rd" : ""}`}>{hf(h)}</div>
        <p className="muted">Trigger {hf(s.policy.triggerHealthBps)} · target {hf(s.policy.targetHealthBps)}</p>
        {lastSave ? (
          <KV rows={[["Last real save", `${lastSave.actor} · ${ada(lastSave.amountLovelace ?? "0")} ₳`], ["Health", `${lastSave.healthBefore} → ${lastSave.healthAfter}`]]} />
        ) : <p className="muted">No real save yet.</p>}
      </Card>
    </div>
  );
}
