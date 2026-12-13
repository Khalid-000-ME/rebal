import { useEffect, useRef, useState } from "react";
import { api, type State } from "./api";

const scan = (tx: string) => `https://preprod.cardanoscan.io/transaction/${tx}`;

const PROOF: [string, string, string | null][] = [
  ["Prompt injection: agent told to fund an attacker's loan", "Rejected by rule_direction", null],
  ["Over-reaction: agent tries to dump the whole reserve", "Rejected by rule_need_bound", null],
  ["Agent save: 306.25 ADA, health 1.17 → 1.50, agent paid 5 ADA", "On-chain", "2609926c43847ccec75f7942a9ca8d00135fd3524df5de6f1b727317891c16cc"],
  ["Agent offline: keeper saves after the grace period", "On-chain", "c0c7a9141d01e39dc7832ed059220d89e812f694149d609575149234e10dff48"],
  ["Owner withdraws everything, any time", "On-chain", "a650448abee19685e290f41b3719465a129910a07f33598c37b0b1342ed0db18"],
  ["Crash to $0.19: loan liquidated into the Grace Buyback vault", "On-chain", "88fec00f02736ad2377fff45d246fffda09963a6f556d4355b7f25b47a674e0e"],
  ["Owner buys collateral back and keeps 217 ADA of equity", "On-chain", "4c228d12a4fb802333e98006998e5de63da42a47d45481c0aff1a1b034b1d20f"],
];

const QUOTE =
  "An AI agent will get tricked eventually. Rebal makes that a non-event: the agent can be fooled, the vault can't. *The AI was fooled,* the money wasn't.";

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Rebal mark: two half-discs knocked off-centre, then held in balance. */
export const Logo = ({ size = 28 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden="true">
    <rect width="28" height="28" rx="8" fill="#fff" />
    <path d="M5.5 13.2a6.5 6.5 0 0 1 13 0z" fill="#000" />
    <path d="M9.5 14.8a6.5 6.5 0 0 0 13 0z" fill="#000" />
  </svg>
);

const Arrow = () => (
  <svg className="arr" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M3 8h10M9 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const Chev = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
    <path d="m6 4 4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const I = ({ d }: { d: string }) => (
  <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
    <path d={d} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const SNIPPETS = {
  CLI: `git clone https://github.com/Khalid-000-ME/rebal && cd rebal
just build && just test      # validators, SDK, devnet smoke test
just deploy && just demo     # attacks, agent save, keeper, buyback`,
  SDK: `import { ShieldClient } from "./off-chain/src/shield/sdk";

const rebal = new ShieldClient(provider, "preprod", deployment);
const vault = await rebal.vaultUtxo(user);          // reserve + policy
const tx = await rebal.ownerWithdraw(owner, user);  // always yours`,
};

function Quickstart() {
  const [tab, setTab] = useState<keyof typeof SNIPPETS>("CLI");
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(SNIPPETS[tab].replace(/ +#.*$/gm, ""));
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };
  return (
    <div className="qs liquid-glass in" style={{ "--t": ".34s" } as React.CSSProperties}>
      <div className="qs-top">
        <div className="qs-tabs" role="tablist">
          {(Object.keys(SNIPPETS) as (keyof typeof SNIPPETS)[]).map((k) => (
            <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{k}</button>
          ))}
        </div>
        <button className="qs-copy" onClick={copy} aria-label="Copy to clipboard">{copied ? "Copied ✓" : "Copy"}</button>
      </div>
      <pre><code>{SNIPPETS[tab].split("\n").map((l, i) => {
        const [cmd, note] = l.split(/(?= +(?:#|\/\/) )/);
        return <span key={i} className="ln">{l.startsWith("import") || l.startsWith("const") || !l ? "" : <i>$ </i>}{cmd}{note && <em>{note}</em>}{"\n"}</span>;
      })}</code></pre>
    </div>
  );
}

/** The floating product mock. Uses live preprod numbers when the API is up. */
function Dash({ s }: { s: State | null }) {
  const health = s && !s.closed ? (Number(s.healthBps) / 10000).toFixed(2) : "1.50";
  const reserve = s?.vault ? Math.round(Number(s.vault.lovelace) / 1e6).toLocaleString() : "493";
  const price = s ? `$${(Number(s.priceE6) / 1e6).toFixed(2)}` : "$0.40";
  const escrow = s?.escrow ? Math.round(Number(s.escrow.lovelace) / 1e6) : 20;
  const kpis: [string, string, string, boolean?][] = [
    ["Loan health", health, "target 1.50 · trigger 1.20"],
    ["Shield reserve", `${reserve} ₳`, "only to your own positions"],
    ["ADA price", price, "oracle · fresh"],
    ["Escrow", `${escrow} ₳`, "5 ₳ per successful save", true],
  ];
  const guards: [string, number, string][] = [
    ["Direction", 100, "pass"],
    ["Need bound", 100, "pass"],
    ["Rate limit", 72, "1 / day used"],
    ["Session", 88, "key valid"],
  ];
  return (
    <div className="dash" role="img" aria-label="Rebal live monitor: loan health, reserve, price, escrow, health chart and the four on-chain guards">
      <aside className="dside">
        <div className="dlogo"><Logo size={20} /> Rebal</div>
        {[
          ["Monitor", "M2 13V8m4 5V4m4 9V7m4 6V2", true],
          ["Activity", "M2 8h3l2-5 2 10 2-5h3", false],
          ["Policy", "M8 1.5 13.5 4v4c0 3.5-2.4 5.6-5.5 6.5C4.9 13.6 2.5 11.5 2.5 8V4z", false],
          ["Attack lab", "M8 2v6m0 3v1M2 14h12L8 2z", false],
        ].map(([t, d, on]) => (
          <div key={t as string} className={`drow ${on ? "on" : ""}`}><I d={d as string} />{t}</div>
        ))}
        <div className="dgroup">Safety nets</div>
        <div className="drow"><I d="M2 5h12v8H2zM5 5V3h6v2" />Escrow</div>
        <div className="drow"><I d="M8 2a6 6 0 1 0 6 6M8 4v4l3 2" />Buyback</div>
      </aside>
      <div className="dmain">
        <div className="dtop">
          <div><b>Live monitor</b> <span>Cardano preprod</span></div>
          <div className="chips"><span>AI agent · online</span><span>Keeper · standby</span><span className="w">Withdraw</span></div>
        </div>
        <div className="kpis">
          {kpis.map(([l, v, d, m]) => (
            <div key={l} className="kpi"><small>{l}</small><b>{v}</b><em className={m ? "m" : ""}>{d}</em></div>
          ))}
        </div>
        <div className="drowb">
          <div className="panel">
            <div className="ph"><b>Loan health</b><span>price crash → agent save</span></div>
            <svg viewBox="0 0 520 250" preserveAspectRatio="none">
              {[50, 100, 150, 200].map((y) => <line key={y} x1="0" x2="520" y1={y} y2={y} stroke="rgba(255,255,255,.06)" />)}
              <line x1="0" x2="520" y1="150" y2="150" stroke="rgba(255,255,255,.35)" strokeDasharray="5 6" />
              <defs><linearGradient id="ga" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#fff" stopOpacity=".28" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></linearGradient></defs>
              <path d="M0 110 C60 105 110 112 160 125 S250 175 290 180 L300 180 C320 120 330 70 360 66 S460 62 520 60 L520 250 L0 250Z" fill="url(#ga)" />
              <path d="M0 110 C60 105 110 112 160 125 S250 175 290 180 L300 180 C320 120 330 70 360 66 S460 62 520 60" fill="none" stroke="#fff" strokeWidth="2" />
              <circle cx="300" cy="180" r="4.5" fill="#000" stroke="#fff" strokeWidth="2" />
              <text x="306" y="200" fill="#8c8c8c" fontSize="11">agent tops up 306 ₳</text>
              <text x="6" y="144" fill="#6a6a6a" fontSize="10">trigger 1.20</text>
              <circle cx="516" cy="60" r="4.5" fill="#fff" />
            </svg>
          </div>
          <div className="panel">
            <div className="ph"><b>On-chain guards</b><span>4 of 4 enforced</span></div>
            {guards.map(([l, p, v]) => (
              <div key={l} className="goal">
                <div><span>{l}</span><span>{v}</span></div>
                <i><u style={{ width: `${p}%` }} /></i>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function Landing({ onEnter }: { onEnter: (demo: boolean) => void }) {
  const hero = useRef<HTMLElement>(null);
  const copy = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLParagraphElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const [s, setS] = useState<State | null>(null);

  useEffect(() => {
    api.state().then(setS).catch(() => {});
  }, []);

  useEffect(() => {
    const w = wrap.current!;
    const size = () => {
      const k = w.clientWidth / 1024;
      w.style.setProperty("--k", String(k));
      w.style.height = `${620 * k}px`;
    };
    const spans = Array.from(words.current?.querySelectorAll<HTMLSpanElement>("span.w") ?? []);
    const io = new IntersectionObserver((es) => es.forEach((e) => e.isIntersecting && e.target.classList.add("vis")), { threshold: 0.15 });
    root.current?.querySelectorAll(".reveal").forEach((el) => io.observe(el));
    const scalers = Array.from(root.current?.querySelectorAll<HTMLElement>(".sect .st, .sect > p, .three, .rules, .flow, .timeline, .split, .qin") ?? []);
    let raf = 0;
    const frame = () => {
      raf = 0;
      if (reduced()) {
        spans.forEach((sp) => { sp.style.opacity = "1"; sp.style.color = "#fff"; });
        return;
      }
      const h = hero.current!.getBoundingClientRect();
      const t = clamp(-h.top / h.height);
      copy.current!.style.transform = `translateY(${-200 * t}px)`;
      copy.current!.style.opacity = String(1 - clamp(t / 0.5));
      // hero card tucks in and rounds off as it scrolls away
      const wide = innerWidth > 640;
      card.current!.style.marginInline = `${(wide ? 40 : 14) * t}px`;
      card.current!.style.borderRadius = `${(wide ? 40 : 28) + 32 * t}px`;
      // the monitor grows from 60% to full size as it rises into view
      const st = stage.current!.getBoundingClientRect();
      const g = clamp((innerHeight - st.top) / (innerHeight * 0.75));
      w.style.transform = `translateY(${-250 * t}px) scale(${0.6 + 0.4 * g})`;
      // section blocks scale in as they reach the middle of the screen
      scalers.forEach((el) => {
        const r = el.getBoundingClientRect();
        const q = clamp((innerHeight - r.top) / (innerHeight / 2 + r.height / 2));
        el.style.transform = `scale(${0.86 + 0.14 * q})`;
        el.style.opacity = String(0.3 + 0.7 * clamp(q / 0.5));
      });
      const r = words.current!.getBoundingClientRect();
      let pr = clamp((innerHeight - r.top) / (innerHeight * 0.3 + r.height));
      if (scrollY + innerHeight >= document.documentElement.scrollHeight - 4) pr = 1;
      const n = spans.length;
      spans.forEach((sp, i) => {
        const l = clamp((pr - i / n) * n);
        sp.style.opacity = String(0.2 + 0.8 * l);
        sp.style.color = `hsl(0 0% ${35 + 65 * l}%)`;
      });
    };
    const on = () => { if (!raf) raf = requestAnimationFrame(frame); };
    const onResize = () => { size(); on(); };
    size(); frame();
    addEventListener("scroll", on, { passive: true });
    addEventListener("resize", onResize);
    return () => { removeEventListener("scroll", on); removeEventListener("resize", onResize); io.disconnect(); };
  }, []);

  const parts = QUOTE.split(/(\*[^*]+\*)/).flatMap((chunk) =>
    chunk.startsWith("*") ? chunk.slice(1, -1).split(" ").filter(Boolean).map((t) => ({ t, serif: true })) : chunk.split(" ").filter(Boolean).map((t) => ({ t, serif: false })),
  );

  return (
    <div className="landing" ref={root}>
      <section id="hero" ref={hero}>
        <div className="hcard" ref={card}>
        <div className="bg" aria-hidden="true">
          <div className="pin">
            <div className="vframe">
              <div className="fallback" />
              <video autoPlay muted loop playsInline preload="auto" poster="/assets/ribbons-poster.jpg">
                <source src="/assets/ribbons-loop-1080p.mp4" type="video/mp4" />
                <source src="/assets/ribbons-loop-1080p.webm" type="video/webm" />
              </video>
            </div>
          </div>
        </div>

        <nav className="lnav">
          <div className="lleft">
            <a className="lbrand" href="#hero"><Logo /> Rebal</a>
            <div className="links">
              <a href="#hero" aria-current="page">Home</a>
              <a href="#what">What it is</a>
              <a href="#how">How it works</a>
              <a href="#who">Who uses it</a>
              <a href="#proof">Proof</a>
            </div>
          </div>
          <div className="lright">
            <a className="ghostlink" href="#" onClick={(e) => { e.preventDefault(); onEnter(true); }}>Attack lab</a>
            <button className="signin" onClick={() => onEnter(false)}>Open app</button>
          </div>
        </nav>

        <div id="copy" ref={copy}>
          <a className="tag liquid-glass in" style={{ "--y": "10px", "--d": ".5s" } as React.CSSProperties} href="#what">
            <span className="new">Protocol</span><span>Live on Cardano preprod</span><Chev />
          </a>
          <h1 className="in" style={{ "--t": ".1s" } as React.CSSProperties}>
            Let an AI guard your loan.<br /><span className="serif">Without your keys.</span>
          </h1>
          <p className="subtitle in" style={{ "--t": ".2s" } as React.CSSProperties}>
            Rebal is an on-chain safety layer for AI agents that manage money. An agent tops up your loan before liquidation, and Cardano validators make sure it can only ever pay into your own position, in the right amount.
          </p>
          <div className="ctas in" style={{ "--t": ".3s" } as React.CSSProperties}>
            <button className="start" onClick={() => onEnter(false)}>Open live monitor <Arrow /></button>
            <button className="demo" onClick={() => onEnter(true)}>
              <span className="play"><svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 1l7 4-7 4z" fill="currentColor" /></svg></span>
              Try to hack it
            </button>
          </div>
          <div className="meta in" style={{ "--t": ".36s" } as React.CSSProperties}>
            <span><i>✓</i> 4 on-chain rules per payout</span><span><i>✓</i> Keeper fallback</span><span><i>✓</i> Owner can always withdraw</span>
          </div>
        </div>

        <div ref={stage} className="stagearea in" style={{ "--y": "40px", "--d": ".8s", "--t": ".4s" } as React.CSSProperties}>
          <div id="dashwrap" ref={wrap}>
            <div id="dashk"><Dash s={s} /></div>
          </div>
        </div>
        <div className="fade" />
        </div>
      </section>

      <section id="what" className="sect">
        <span className="eyebrow">What Rebal is</span>
        <h2 className="st">A vault your AI agent <span className="serif">can't rob.</span></h2>
        <p className="center mut">
          Rebal is an on-chain safety layer for AI agents that manage money. Instead of handing an agent your keys,
          you put a rescue reserve in a Cardano smart-contract vault. The agent can only <b>ask</b> the vault to pay,
          and the chain checks every request against your rules.
        </p>
        <div className="three">
          <div className="pcard liquid-glass"><div className="num">01</div><h3>Your loan</h3><p>A collateralised loan that gets liquidated if the ADA price falls too far.</p></div>
          <div className="pcard liquid-glass"><div className="num">02</div><h3>Your vault</h3><p>A reserve of ADA held by a validator, with your policy: when to act, how far to restore, how much per day.</p></div>
          <div className="pcard liquid-glass"><div className="num">03</div><h3>The agent</h3><p>An AI that watches the price 24/7 and requests a top-up. It holds a short-lived key, never your funds.</p></div>
        </div>
      </section>

      <section id="how" className="sect">
        <span className="eyebrow">How a save works</span>
        <h2 className="st">The agent asks. <span className="serif">The chain decides.</span></h2>
        <div className="rules steps">
          {[
            ["Price drops", "ADA falls and the loan's health slips below your trigger, say 1.20."],
            ["Agent asks", "The agent builds one transaction: exactly enough ADA from the vault to bring health back to 1.50."],
            ["Rules check", "Four rule scripts run inside the transaction. If any one fails, Cardano rejects the whole thing."],
            ["Loan saved", "The top-up lands in your loan and the agent earns a small fee from your pay-per-save escrow."],
          ].map(([t, d], i) => (
            <div key={t} className="rule liquid-glass"><div className="num">0{i + 1}</div><h3>{t}</h3><p>{d}</p></div>
          ))}
        </div>
        <div className="flow">
          <div className="node liquid-glass"><b>Your vault</b><small>reserve in ADA</small></div>
          <div className="lanes">
            <div className="lane good"><div className="track"><i /></div><span>✓ to your own loan, right amount</span></div>
            <div className="lane good"><div className="track"><i style={{ animationDelay: ".8s" }} /></div><span>✓ back to you, any time</span></div>
            <div className="lane bad"><div className="track"><i /><b className="wall">✕</b></div><span>✕ to an attacker's loan</span></div>
            <div className="lane bad"><div className="track"><i style={{ animationDelay: ".6s" }} /><b className="wall">✕</b></div><span>✕ more than the loan needs</span></div>
          </div>
          <div className="node liquid-glass"><b>Your loan</b><small>stays healthy</small></div>
        </div>
      </section>

      <section id="guards" className="sect">
        <span className="eyebrow">The rules</span>
        <h2 className="st">Four checks. <span className="serif">Every payout.</span></h2>
        <div className="rules">
          {[
            ["Direction", "Money may only go to the owner's own approved positions, or back to the owner."],
            ["Need bound", "Never more than the oracle price says the loan needs to reach its target, plus 2%."],
            ["Rate limit", "A cooldown between saves and a daily spending cap, tracked in the vault's datum."],
            ["Session", "The agent's key expires. After a grace period, a backup keeper is allowed to act."],
          ].map(([t, d], i) => (
            <div key={t} className="rule liquid-glass"><div className="num">0{i + 1}</div><h3>{t}</h3><p>{d}</p></div>
          ))}
        </div>
        <p className="center mut small">Each rule is its own Aiken "withdraw-0" script. Your policy lives in a contracts-library Settings instance, and loosening it goes through a propose → delay → apply cycle.</p>
      </section>

      <section id="wrong" className="sect">
        <span className="eyebrow">When things go wrong</span>
        <h2 className="st">Built for the <span className="serif">bad night.</span></h2>
        <div className="rules">
          {[
            ["Agent hijacked", "A prompt injection tells it to fund an attacker's loan, or dump the whole reserve. The rules reject it on-chain."],
            ["Agent offline", "After the grace period, a keeper runs the exact same checked save and earns the fee instead."],
            ["Crash too deep", "If the loan is liquidated anyway, collateral goes to a Grace Buyback vault so you can buy it back and keep your equity."],
            ["You want out", "The owner can withdraw the whole reserve at any time. No agent, keeper or rule can stop that."],
          ].map(([t, d]) => (
            <div key={t} className="rule liquid-glass"><h3>{t}</h3><p>{d}</p></div>
          ))}
        </div>
      </section>

      <section id="who" className="sect">
        <span className="eyebrow">Who uses it</span>
        <h2 className="st">Three roles, <span className="serif">one vault.</span></h2>
        <div className="three">
          <div className="pcard liquid-glass"><h3>Loan owners</h3><p>Open a shield on a loan, fund the reserve and the escrow, pick trigger, target and daily cap. Watch it in the monitor; withdraw any time.</p></div>
          <div className="pcard liquid-glass"><h3>Agent builders</h3><p>Point your agent at the SDK. It builds the save transaction; the vault enforces the rules, so a compromised agent can't lose user funds.</p></div>
          <div className="pcard liquid-glass"><h3>Keepers</h3><p>Run the fallback bot. When an agent goes silent past the grace period, perform the save and collect the per-save fee.</p></div>
        </div>
      </section>

      <section id="run" className="sect">
        <span className="eyebrow">Run it yourself</span>
        <h2 className="st">Clone, test, <span className="serif">break it.</span></h2>
        <div className="split">
          <div className="repo">
            {[
              ["on-chain/", "Aiken validators: vault, four rules, save escrow, Grace Buyback, mock lending and oracle. 477 checks."],
              ["off-chain/", "TypeScript SDK on MeshJS that builds every transaction, plus the AI agent, keeper and CLI."],
              ["frontend/", "This site and the app: live monitor, setup, activity log and attack lab."],
              ["devnet/", "Yaci DevKit local chain for the integration test."],
            ].map(([d, t]) => (
              <div key={d} className="ritem"><code>{d}</code><p>{t}</p></div>
            ))}
          </div>
          <Quickstart />
        </div>
      </section>

      <section id="proof" className="sect">
        <span className="eyebrow">Proof</span>
        <h2 className="st">Every scene, <span className="serif">on preprod.</span></h2>
        <div className="timeline">
          {PROOF.map(([what, res, tx], i) => (
            <div key={i} className="tl">
              <span className={`tl-dot ${tx ? "ok" : "block"}`}>{tx ? "✓" : "✕"}</span>
              <div>
                <b>{what}</b>
                <p>{res}{tx && <> · <a href={scan(tx)} target="_blank" rel="noreferrer">{tx.slice(0, 12)}… ↗</a></>}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section id="limits" className="sect">
        <span className="eyebrow">Honest scope</span>
        <h2 className="st">What's real, <span className="serif">what's mocked.</span></h2>
        <div className="split even">
          <div className="pcard liquid-glass"><h3>Real</h3><ul>
            <li>Vault, four rules, escrow and buyback validators, deployed on preprod</li>
            <li>The AI agent, keeper and SDK building real transactions</li>
            <li>Attacks rejected by the deployed scripts</li>
            <li>Policy changes through contracts-library Settings</li>
          </ul></div>
          <div className="pcard liquid-glass"><h3>Mocked for the demo</h3><ul>
            <li>The lending market: a small loan validator we wrote</li>
            <li>The price oracle: an operator-set price feed</li>
            <li>The SDK isn't published to npm yet; use it from the repo</li>
            <li>Not audited; testnet only</li>
          </ul></div>
        </div>
      </section>

      <section className="quote">
        <div className="qin">
          <div className="qmark serif">“</div>
          <p id="words" ref={words} aria-label={QUOTE.replace(/\*/g, "")}>
            {parts.map((p, i) => <span key={i} className={`w ${p.serif ? "serif" : ""}`} aria-hidden="true">{p.t}</span>)}
            <span className="serif closeq" aria-hidden="true">”</span>
          </p>
          <div className="ctas left">
            <button className="start" onClick={() => onEnter(false)}>Open live monitor <Arrow /></button>
            <button className="demo" onClick={() => onEnter(true)}>Open the attack lab</button>
          </div>
          <div className="stats">
            <div><b>4</b><span>On-chain rules per payout</span></div>
            <div><b>6 / 6</b><span>Demo scenes passed on preprod</span></div>
            <div><b>0 ₳</b><span>Lost to the simulated attacks</span></div>
          </div>
        </div>
      </section>

      <footer className="foot">
        <span>Rebal · Aiken, MeshJS and contracts-library on Cardano · testnet only, not audited</span>
        <nav aria-label="Footer"><a href="#what">What it is</a><a href="#run">Run it</a><a href="#proof">Proof</a><a href="https://github.com/Khalid-000-ME/rebal" target="_blank" rel="noreferrer">GitHub</a></nav>
      </footer>
    </div>
  );
}
