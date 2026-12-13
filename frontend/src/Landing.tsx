import { useEffect, useRef, useState, type CSSProperties } from "react";
import { api, type State } from "./api";
import "./landing.css";

const scan = (tx: string) => `https://preprod.cardanoscan.io/transaction/${tx}`;
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

const TX = {
  agentSave: "2609926c43847ccec75f7942a9ca8d00135fd3524df5de6f1b727317891c16cc",
  keeperSave: "c0c7a9141d01e39dc7832ed059220d89e812f694149d609575149234e10dff48",
  withdraw: "a650448abee19685e290f41b3719465a129910a07f33598c37b0b1342ed0db18",
  liquidate: "88fec00f02736ad2377fff45d246fffda09963a6f556d4355b7f25b47a674e0e",
  buyback: "4c228d12a4fb802333e98006998e5de63da42a47d45481c0aff1a1b034b1d20f",
};

const SECTIONS: [string, string][] = [
  ["top", "Overview"],
  ["flow", "Where money can go"],
  ["usual", "Usual way vs Rebal"],
  ["rules", "The four rules"],
  ["save", "How a save works"],
  ["night", "The bad night"],
  ["live", "Live monitor"],
  ["run", "Run it yourself"],
  ["faq", "Questions"],
];

/** Rebal mark: two half-discs knocked off-centre, then held in balance. */
export const Logo = ({ size = 28, ink = "#fff", bg = "#000" }: { size?: number; ink?: string; bg?: string }) => (
  <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden="true">
    <rect width="28" height="28" rx="8" fill={ink} />
    <path d="M5.5 13.2a6.5 6.5 0 0 1 13 0z" fill={bg} />
    <path d="M9.5 14.8a6.5 6.5 0 0 0 13 0z" fill={bg} />
  </svg>
);

const Arrow = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M3 8h10M9 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/* ---------------- hero: the health dial ---------------- */

const PHASES = [
  { h: 1.32, price: "0.45", chips: ["agent"], note: "Watching" },
  { h: 1.24, price: "0.42", chips: ["agent", "price"], note: "Price slipping" },
  { h: 1.17, price: "0.40", chips: ["price", "trigger"], note: "Below trigger" },
  { h: 1.17, price: "0.40", chips: ["ask", "rules"], note: "Agent asks the vault" },
  { h: 1.5, price: "0.40", chips: ["saved", "fee"], note: "Loan saved" },
];

function Dial() {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (reduced()) return setI(4);
    const id = setInterval(() => setI((x) => (x + 1) % PHASES.length), 2300);
    return () => clearInterval(id);
  }, []);
  const p = PHASES[i];
  const N = 96;
  const frac = clamp((p.h - 0.9) / 0.8);
  const danger = p.h < 1.2;
  const on = (k: string) => p.chips.includes(k);
  return (
    <div className="dial" aria-label={`Loan health ${p.h.toFixed(2)}: ${p.note}`} role="img">
      <svg viewBox="0 0 400 400" aria-hidden="true">
        {Array.from({ length: N }, (_, k) => {
          const a = (k / N) * Math.PI * 2 - Math.PI / 2;
          const lit = k / N <= frac;
          const r1 = 168, r2 = k % 8 === 0 ? 186 : 178;
          return (
            <line key={k} x1={200 + r1 * Math.cos(a)} y1={200 + r1 * Math.sin(a)} x2={200 + r2 * Math.cos(a)} y2={200 + r2 * Math.sin(a)}
              className={lit ? (danger ? "t red" : "t ink") : "t"} />
          );
        })}
        {[1.2, 1.5].map((v) => {
          const a = clamp((v - 0.9) / 0.8) * Math.PI * 2 - Math.PI / 2;
          return <circle key={v} cx={200 + 196 * Math.cos(a)} cy={200 + 196 * Math.sin(a)} r="3.5" className={v === 1.2 ? "mk red" : "mk"} />;
        })}
        <circle cx="200" cy="200" r="132" className="core" />
      </svg>
      <div className="dial-c">
        <span className="mono">Loan health</span>
        <b className={danger ? "red" : ""}>{p.h.toFixed(2)}</b>
        <span className="mono dim">ADA ${p.price} · {p.note}</span>
      </div>
      <div className={`chip c1 ${on("agent") ? "on" : ""}`}><i className="dot g" />Agent · watching every block</div>
      <div className={`chip c2 ${on("price") ? "on" : ""}`}><span className="mono">Oracle</span>ADA ${p.price}</div>
      <div className={`chip c3 ${on("trigger") ? "on" : ""}`}><i className="dot r" />Health under 1.20 trigger</div>
      <div className={`chip c4 dark ${on("ask") ? "on" : ""}`}><span className="mono">Save</span>Vault → loan · 306.25 ₳</div>
      <div className={`chip c5 ${on("rules") ? "on" : ""}`}><span className="mono">Rules</span>4 / 4 passed</div>
      <div className={`chip c6 ${on("saved") ? "on" : ""}`}><i className="dot g" />Health back to 1.50</div>
      <div className={`chip c7 ${on("fee") ? "on" : ""}`}><span className="mono">Escrow</span>Agent paid 5 ₳</div>
    </div>
  );
}

/* ---------------- rule card illustrations ---------------- */

const RuleArt = ({ k }: { k: number }) => {
  if (k === 0)
    return (
      <div className="art a-dir">
        <div className="dest ok"><span className="mono">Owner's loan</span><b>✓</b></div>
        <div className="dest ok"><span className="mono">Owner's wallet</span><b>✓</b></div>
        <div className="dest no"><span className="mono">addr…9f3a</span><b>✕</b></div>
      </div>
    );
  if (k === 1)
    return (
      <div className="art a-need">
        <div className="bar"><u style={{ width: "38%" }} /><i style={{ left: "39%" }} /></div>
        <div className="row mono"><span>Needed 306 ₳</span><span>cap +2%</span></div>
        <div className="bar over"><u style={{ width: "100%" }} /><i style={{ left: "39%" }} /></div>
        <div className="row mono"><span className="red">Asked 800 ₳</span><span className="red">rejected</span></div>
      </div>
    );
  if (k === 2)
    return (
      <div className="art a-rate">
        <div className="days">{[30, 0, 0, 55, 0, 20, 0].map((h, d) => <i key={d} style={{ height: `${8 + h}%` }} className={h ? "u" : ""} />)}</div>
        <div className="row mono"><span>Cooldown 4:00</span><span>cap 800 ₳ / day</span></div>
      </div>
    );
  return (
    <div className="art a-sess">
      <div className="key"><span className="mono">Agent key</span><b>expires 18:00</b></div>
      <div className="grace"><span className="mono">Agent silent</span><div className="gbar"><u /></div><span className="mono">Keeper may act</span></div>
    </div>
  );
};

/* ---------------- the transaction stepper ---------------- */

const STEPS = [
  { t: "Price drops", d: "The oracle price falls and the loan's health slips under the owner's trigger. The agent notices within a block." },
  { t: "Agent asks", d: "It builds one transaction that takes exactly enough from the vault to restore health to target. Nothing else." },
  { t: "Rules check", d: "Four withdraw-0 scripts run inside that same transaction. One failure and Cardano rejects all of it." },
  { t: "Loan saved", d: "The top-up lands in the owner's loan and the agent earns its fee from the pay-per-save escrow." },
];

function TxCard({ step }: { step: number }) {
  return (
    <div className="txcard">
      <div className="tx-h"><Logo size={18} ink="#111" bg="#f3f2ef" /><b>Rebal</b><span className="mono">save · preprod</span><span className="mono rec"><i className="dot r" />live</span></div>
      <div className={`tx-b s${step}`}>
        {step === 0 && (
          <>
            <div className="mono lbl">Oracle · ADA/USD</div>
            <svg viewBox="0 0 420 120" className="spark" aria-hidden="true">
              <path d="M0 30 C60 28 100 34 150 40 S240 70 290 86 S360 96 420 100" />
              <line x1="0" x2="420" y1="78" y2="78" className="trig" />
            </svg>
            <div className="kvl"><span>Health</span><b className="red">1.17</b><span>Trigger</span><b>1.20</b><span>Target</span><b>1.50</b></div>
          </>
        )}
        {step === 1 && (
          <>
            <div className="mono lbl">Draft transaction</div>
            <div className="io"><span className="mono">in</span><span>Vault reserve</span><b>800.00 ₳</b></div>
            <div className="io"><span className="mono">out</span><span>Owner's loan · top-up</span><b>+306.25 ₳</b></div>
            <div className="io"><span className="mono">out</span><span>Vault · change</span><b>493.75 ₳</b></div>
            <div className="io"><span className="mono">out</span><span>Escrow → agent</span><b>5.00 ₳</b></div>
            <div className="io"><span className="mono">meta</span><span>Decision hash · CIP-20</span><b className="mono">label 674</b></div>
          </>
        )}
        {step === 2 && (
          <>
            <div className="mono lbl">Withdraw-0 rule scripts</div>
            {["rule_direction", "rule_need_bound", "rule_rate_limit", "rule_session"].map((r, k) => (
              <div key={r} className="rl" style={{ "--k": k } as CSSProperties}><span className="mono">{r}</span><i /><b>pass</b></div>
            ))}
          </>
        )}
        {step === 3 && (
          <>
            <div className="mono lbl">Confirmed on preprod</div>
            <div className="big"><span>1.17</span><Arrow /><b>1.50</b></div>
            <a className="mono hash" href={scan(TX.agentSave)} target="_blank" rel="noreferrer">{TX.agentSave.slice(0, 24)}… ↗</a>
          </>
        )}
      </div>
    </div>
  );
}

/* ---------------- live monitor (real preprod numbers when the API is up) ---------------- */

function Live({ s }: { s: State | null }) {
  const up = !!s && !s.closed;
  const health = up ? (Number(s!.healthBps) / 10000).toFixed(2) : "1.50";
  const reserve = s?.vault ? Math.round(Number(s.vault.lovelace) / 1e6).toLocaleString() : "493";
  const price = s ? (Number(s.priceE6) / 1e6).toFixed(2) : "0.40";
  const escrow = s?.escrow ? Math.round(Number(s.escrow.lovelace) / 1e6) : 20;
  return (
    <div className="livecard">
      <aside>
        <div className="lv-brand"><Logo size={18} ink="#111" bg="#fff" />Rebal</div>
        {["Monitor", "Activity", "Policy", "Attack lab"].map((t, i) => <div key={t} className={`nv ${i ? "" : "on"}`}>{t}</div>)}
        <div className="mono grp">Safety nets</div>
        <div className="nv">Escrow</div><div className="nv">Buyback</div>
      </aside>
      <div className="lv-main">
        <div className="lv-top"><b>Live monitor</b><span className="mono">{up ? "preprod · live" : "preprod · sample"}</span><span className="pill"><i className="dot g" />agent online</span></div>
        <div className="kpis">
          {[["Loan health", health], ["Shield reserve", `${reserve} ₳`], ["ADA price", `$${price}`], ["Escrow", `${escrow} ₳`]].map(([l, v]) => (
            <div key={l}><span className="mono">{l}</span><b>{v}</b></div>
          ))}
        </div>
        <div className="lv-rules">
          {["Direction", "Need bound", "Rate limit", "Session"].map((r) => <div key={r}><span>{r}</span><i className="dot g" /><span className="mono">enforced</span></div>)}
        </div>
      </div>
    </div>
  );
}

/* ---------------- quickstart ---------------- */

const SNIPPETS = {
  CLI: [
    ["git clone https://github.com/Khalid-000-ME/rebal && cd rebal", ""],
    ["just build && just test", "validators, SDK, devnet smoke test"],
    ["just deploy && just demo", "attacks, saves, keeper, buyback"],
    ["just serve", "API + agent loop for the web app"],
  ],
  SDK: [
    ['import { ShieldClient } from "./off-chain/src/shield/sdk";', ""],
    ['const rebal = new ShieldClient(provider, "preprod", deployment);', ""],
    ["const vault = await rebal.vaultUtxo(user);", "reserve + policy"],
    ["const tx = await rebal.ownerWithdraw(owner, user);", "always yours"],
  ],
} as const;

function Quickstart() {
  const [tab, setTab] = useState<keyof typeof SNIPPETS>("CLI");
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(SNIPPETS[tab].map(([c]) => c).join("\n"));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="term">
      <div className="term-h">
        <div role="tablist">
          {(Object.keys(SNIPPETS) as (keyof typeof SNIPPETS)[]).map((k) => (
            <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{k}</button>
          ))}
        </div>
        <button className="cp" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
      </div>
      <pre>{SNIPPETS[tab].map(([c, n], i) => (
        <span key={i}>{tab === "CLI" && <i>$ </i>}{c}{n && <em>{tab === "CLI" ? "  # " : "  // "}{n}</em>}{"\n"}</span>
      ))}</pre>
    </div>
  );
}

/* ---------------- particle wordmark ---------------- */

function Wordmark() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!, g = c.getContext("2d")!;
    let W = 0, H = 0, dpr = 1;
    let pts: { x: number; y: number; ox: number; oy: number; vx: number; vy: number; hot: number }[] = [];
    const mouse = { x: -9999, y: -9999 };
    const build = () => {
      dpr = Math.min(2, devicePixelRatio || 1);
      W = c.clientWidth; H = c.clientHeight;
      c.width = W * dpr; c.height = H * dpr;
      const o = document.createElement("canvas"); o.width = W; o.height = H;
      const og = o.getContext("2d")!;
      og.fillStyle = "#000";
      og.font = `600 ${Math.floor(H * 0.95)}px Geist, Inter, sans-serif`;
      og.textAlign = "center"; og.textBaseline = "middle";
      og.fillText("REBAL", W / 2, H * 0.55, W * 0.98);
      const d = og.getImageData(0, 0, W, H).data;
      const step = Math.max(4, Math.round(W / 280));
      pts = [];
      for (let y = 0; y < H; y += step) for (let x = 0; x < W; x += step) if (d[(y * W + x) * 4 + 3] > 128) pts.push({ x, y, ox: x, oy: y, vx: 0, vy: 0, hot: 0 });
    };
    let raf = 0;
    const draw = () => {
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      for (const p of pts) {
        const dx = p.x - mouse.x, dy = p.y - mouse.y, d2 = dx * dx + dy * dy;
        if (d2 < 9000) { const f = (9000 - d2) / 9000, d = Math.sqrt(d2 + 1); p.vx += (dx / d) * f * 2.4; p.vy += (dy / d) * f * 2.4; p.hot = 1; }
        p.vx += (p.ox - p.x) * 0.05; p.vy += (p.oy - p.y) * 0.05;
        p.vx *= 0.84; p.vy *= 0.84; p.x += p.vx; p.y += p.vy; p.hot *= 0.985;
        g.fillStyle = p.hot > 0.05 ? `rgba(226,59,46,${0.35 + 0.65 * p.hot})` : "rgba(17,17,17,.3)";
        g.fillRect(p.x, p.y, 1.8, 1.8);
      }
    };
    const loop = () => { draw(); raf = requestAnimationFrame(loop); };
    const move = (e: PointerEvent) => { const r = c.getBoundingClientRect(); mouse.x = e.clientX - r.left; mouse.y = e.clientY - r.top; };
    const leave = () => { mouse.x = mouse.y = -9999; };
    // only animate while the footer is on screen
    const io = new IntersectionObserver(([e]) => { cancelAnimationFrame(raf); if (e.isIntersecting && !reduced()) loop(); else draw(); });
    document.fonts.ready.then(() => { build(); draw(); io.observe(c); });
    const onResize = () => { build(); draw(); };
    addEventListener("resize", onResize);
    c.addEventListener("pointermove", move); c.addEventListener("pointerleave", leave);
    return () => { cancelAnimationFrame(raf); io.disconnect(); removeEventListener("resize", onResize); c.removeEventListener("pointermove", move); c.removeEventListener("pointerleave", leave); };
  }, []);
  return <canvas ref={ref} className="wordmark" aria-label="Rebal" role="img" />;
}

/* ---------------- page ---------------- */

const FAQ: [string, string][] = [
  ["What is Rebal, in one line?", "An on-chain safety layer for AI agents that manage money: the agent can request a payout, but Cardano validators decide whether it is allowed."],
  ["How is this different from an agent wallet with a spending cap?", "A cap limits how much an agent can lose for you; a capped drain is still a drain. Rebal limits where the money can go (only the owner's own positions, or back to the owner) and how much each save may move, computed from the oracle."],
  ["What is real and what is mocked?", "Real on preprod: the vault, four rule scripts, save escrow and Grace Buyback validators, the AI agent, keeper and SDK building real transactions, and policy changes through contracts-library Settings. Mocked for the demo: the lending market (a small loan validator we wrote) and the price oracle (an operator-set feed)."],
  ["Can the owner always get their money out?", "Yes. The owner can withdraw the whole reserve at any time; no agent, keeper or rule can block that path."],
  ["What happens if the agent is offline?", "After the owner's grace period, a keeper may perform the exact same checked save, and earns the per-save fee instead of the agent."],
  ["Is it audited? Can I use it on mainnet?", "No. It is a hackathon build, tested with 477 on-chain checks, an emulator suite and a devnet integration test, and run end-to-end on preprod. Treat it as testnet-only."],
  ["How do I use the SDK?", "Clone the repo and import ShieldClient from off-chain/src/shield/sdk. It is not published to npm yet."],
];

export function Landing({ onEnter }: { onEnter: (demo: boolean) => void }) {
  const [s, setS] = useState<State | null>(null);
  const [cur, setCur] = useState("Overview");
  const [menu, setMenu] = useState(false);
  const [step, setStep] = useState(0);
  const [rebal, setRebal] = useState(false);
  const [open, setOpen] = useState<number | null>(0);
  const stepper = useRef<HTMLElement>(null);
  const usual = useRef<HTMLElement>(null);

  useEffect(() => {
    document.body.classList.add("paper");
    const load = () => api.state().then(setS).catch(() => {});
    void load();
    const id = setInterval(load, 8000);
    return () => { document.body.classList.remove("paper"); clearInterval(id); };
  }, []);

  useEffect(() => {
    let raf = 0;
    const frame = () => {
      raf = 0;
      const mid = innerHeight * 0.4;
      let label = SECTIONS[0][1];
      for (const [id, name] of SECTIONS) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= mid) label = name;
      }
      setCur(label);
      const st = stepper.current?.getBoundingClientRect();
      if (st) setStep(Math.min(3, Math.floor(clamp(-st.top / (st.height - innerHeight)) * 4)));
      const u = usual.current?.getBoundingClientRect();
      if (u) setRebal(clamp(-u.top / (u.height - innerHeight)) > 0.5);
    };
    const on = () => { if (!raf) raf = requestAnimationFrame(frame); };
    frame();
    addEventListener("scroll", on, { passive: true });
    addEventListener("resize", on);
    return () => { removeEventListener("scroll", on); removeEventListener("resize", on); };
  }, []);

  const go = (id: string) => { setMenu(false); document.getElementById(id)?.scrollIntoView({ behavior: "smooth" }); };
  const jumpStep = (k: number) => {
    const el = stepper.current!;
    scrollTo({ top: el.offsetTop + ((el.offsetHeight - innerHeight) * (k + 0.5)) / 4, behavior: "smooth" });
  };

  return (
    <div className="L">
      <a className="skip" href="#flow">Skip to content</a>
      <a className="wm-chip" href="#top" onClick={(e) => { e.preventDefault(); go("top"); }}><Logo size={22} ink="#111" bg="#f3f2ef" /><b>Rebal</b><span>on Cardano</span></a>
      <nav className={`capsule ${menu ? "open" : ""}`} aria-label="Sections">
        <button className="cap-bar" onClick={() => setMenu(!menu)} aria-expanded={menu}>
          <i className="dot r pulse" /><span className="mono">now</span><span className="cap-cur">{cur}</span>
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d={menu ? "M4 4l8 8M12 4l-8 8" : "M3 5h10M3 8h10M3 11h10"} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
        </button>
        {menu && (
          <div className="cap-menu">
            {SECTIONS.map(([id, name]) => <button key={id} className={cur === name ? "on" : ""} onClick={() => go(id)}>{name}</button>)}
            <button className="cap-cta mono" onClick={() => onEnter(false)}>Open the live app <Arrow /></button>
          </div>
        )}
      </nav>
      <button className="top-cta mono" onClick={() => onEnter(false)}>Open app</button>
      <button className="float-cta mono" onClick={() => onEnter(true)}><i className="dot r pulse" />Attack lab · live</button>

      {/* hero */}
      <section id="top" className="hero">
        <div className="hero-l">
          <span className="mono eyebrow"><i className="dot r" />Rebal · on-chain safety layer</span>
          <h1>The safety layer between your AI agent and your money.</h1>
          <p>An AI agent tops up your Cardano loan before it gets liquidated. It never holds your funds: a vault does, and four on-chain rules decide where every ADA may go.</p>
          <div className="btns">
            <button className="btn dark mono" onClick={() => onEnter(false)}>Open live monitor</button>
            <button className="btn ghost" onClick={() => onEnter(true)}>▸ Try to hack it</button>
          </div>
        </div>
        <Dial />
      </section>
      <div className="marquee" aria-hidden="true">
        <div>
          {[0, 1].map((r) => (
            <span key={r}>
              {["Only into your own positions", "Never more than the loan needs", "Cooldown and daily cap", "Expiring agent keys", "Keeper fallback", "Pay per successful save", "Grace Buyback after liquidation", "Owner can always withdraw"].map((t) => <em key={t}><i className="dot r" />{t}</em>)}
            </span>
          ))}
        </div>
      </div>

      {/* flow */}
      <section id="flow" className="sec">
        <span className="mono eyebrow c">Where the money can go</span>
        <h2>Four exits. <span className="g">Two are walled off.</span></h2>
        <div className="flow2">
          <div className="fnode"><span className="mono">Vault</span><b>800 ₳</b><small>owner's reserve</small></div>
          <div className="ftracks">
            {([["Owner's loan", "top-up, exact amount", true], ["Owner's wallet", "withdraw, any time", true], ["Attacker's loan", "prompt injection", false], ["Owner's loan, all 800 ₳", "over-reaction", false]] as const).map(([t, d, ok], k) => (
              <div key={k} className={`ft ${ok ? "ok" : "no"}`}>
                <div className="lane"><i style={{ animationDelay: `${k * 0.45}s` }} />{!ok && <b className="x">✕</b>}</div>
                <div className="dst"><b>{t}</b><span className="mono">{ok ? "allowed" : "rejected on-chain"} · {d}</span></div>
              </div>
            ))}
            <div className="gate" aria-hidden="true"><span className="mono">4 rules</span></div>
          </div>
        </div>
      </section>

      {/* usual vs rebal */}
      <section id="usual" ref={usual} className="usual">
        <div className="us-pin">
          <video autoPlay muted loop playsInline preload="auto" poster="/assets/ribbons-poster.jpg" aria-hidden="true">
            <source src="/assets/ribbons-loop-1080p.mp4" type="video/mp4" />
            <source src="/assets/ribbons-loop-1080p.webm" type="video/webm" />
          </video>
          <div className="seg" role="tablist">
            <button role="tab" aria-selected={!rebal} className={!rebal ? "on" : ""} onClick={() => setRebal(false)}>The usual way</button>
            <button role="tab" aria-selected={rebal} className={rebal ? "on" : ""} onClick={() => setRebal(true)}>With Rebal</button>
          </div>
          <p className="us-line" key={String(rebal)}>
            {rebal
              ? <>The agent holds a request, not your keys. A poisoned prompt gets it <span className="gr">rejected by the chain</span>, and your loan still gets saved.</>
              : <>You give a bot your keys so it can save your loan. One poisoned prompt, and it <span className="rd">sends everything to someone else.</span></>}
          </p>
          <div className="us-cards">
            <div className={`uc bad ${!rebal ? "on" : ""}`}><span className="mono"><i className="dot r" />Bot with keys</span><b>Wallet drained</b><small>A spending cap only limits how much you lose.</small></div>
            <div className={`uc good ${rebal ? "on" : ""}`}><span className="mono"><i className="dot g" />Agent behind a vault</span><b>Loan saved</b><small>Money moves to your position, or nowhere.</small></div>
          </div>
          <span className="mono hint">scroll to compare</span>
        </div>
      </section>

      {/* rules */}
      <section id="rules" className="sec">
        <span className="mono eyebrow c">The rules</span>
        <h2>Four checks, <span className="g">one transaction.</span></h2>
        <p className="lead c">Each rule is its own Aiken withdraw-0 script. A save spends the vault and must satisfy all four, whatever the agent was told.</p>
        <div className="rcards">
          {[
            ["Direction", "Only to the owner's approved positions, or back to the owner."],
            ["Need bound", "Never more than the oracle says the loan needs to reach target, plus 2%."],
            ["Rate limit", "A cooldown between saves and a daily cap, kept in the vault's datum."],
            ["Session", "Agent keys expire. After a grace period, a keeper may act instead."],
          ].map(([t, d], k) => (
            <article key={t} className="rcard">
              <RuleArt k={k} />
              <span className="mono">0{k + 1} · rule_{t.toLowerCase().replace(" ", "_")}</span>
              <h3>{t}</h3>
              <p>{d}</p>
            </article>
          ))}
        </div>
      </section>

      {/* stepper */}
      <section id="save" ref={stepper} className="stepper">
        <div className="st-pin">
          <div className="st-l">
            <span className="mono eyebrow"><i className="dot r" />How a save works · 0{step + 1} / 04</span>
            <h2 key={step} className="st-h">{STEPS[step].t}.</h2>
            <p>{STEPS[step].d}</p>
          </div>
          <TxCard step={step} />
          <div className="st-tabs">
            {STEPS.map((x, k) => (
              <button key={k} className={k === step ? "on" : k < step ? "done" : ""} onClick={() => jumpStep(k)}>
                <u /><span className="mono">0{k + 1}</span>{x.t}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* bad night */}
      <section id="night" className="sec">
        <span className="mono eyebrow c">When things go wrong</span>
        <h2>One crash at 03:00. <span className="g">Three ways it ends well.</span></h2>
        <div className="tree">
          <div className="root mono"><i className="dot r" />03:00 · ADA falls · health under trigger</div>
          <svg viewBox="0 0 1000 90" preserveAspectRatio="none" aria-hidden="true">
            <path d="M500 0 C500 45 167 45 167 90" /><path d="M500 0 L500 90" /><path d="M500 0 C500 45 833 45 833 90" />
          </svg>
          <div className="routes">
            {[
              ["Route A · agent online", "Saved in one transaction", "The agent tops up 306.25 ₳. Health 1.17 → 1.50, agent paid 5 ₳.", TX.agentSave],
              ["Route B · agent silent", "The keeper steps in", "After the grace period a keeper runs the same checked save: 468.75 ₳, 1.125 → 1.50.", TX.keeperSave],
              ["Route C · too deep", "Grace Buyback", "Liquidated at $0.19, the collateral waits in a buyback vault. The owner buys it back and keeps 217 ₳.", TX.buyback],
            ].map(([k, t, d, tx]) => (
              <article key={k} className="route">
                <span className="mono">{k}</span>
                <h3>{t}</h3>
                <p>{d}</p>
                <a className="mono" href={scan(tx)} target="_blank" rel="noreferrer">{tx.slice(0, 16)}… ↗</a>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* live */}
      <section id="live" className="sec split">
        <div>
          <span className="mono eyebrow"><i className="dot g" />Live on preprod</span>
          <h2 className="l">The monitor, <span className="g">running now.</span></h2>
          <p className="lead">These numbers come from the deployed contracts. Owners, agent builders and keepers each work with the same vault from their side.</p>
          <ul className="roles">
            <li><b>Loan owners</b><span>Open a shield, fund the reserve and escrow, set trigger, target and daily cap. Withdraw any time.</span></li>
            <li><b>Agent builders</b><span>Let the SDK build the save. A compromised agent can't lose user funds.</span></li>
            <li><b>Keepers</b><span>Run the fallback bot and earn the per-save fee when an agent goes quiet.</span></li>
          </ul>
          <button className="btn dark mono" onClick={() => onEnter(false)}>Open the live app</button>
        </div>
        <Live s={s} />
      </section>

      {/* run it */}
      <section id="run" className="sec">
        <div className="darkcard">
          <div className="dc-top">
            <div>
              <span className="mono eyebrow"><i className="dot r" />Run it yourself</span>
              <h2 className="l">Clone it. Test it. <span className="g">Try to break it.</span></h2>
            </div>
            <ul className="toggles">
              {["477 on-chain checks pass", "SDK tested on an in-memory emulator", "Devnet integration test", "All six demo scenes run on preprod"].map((t) => <li key={t}><i className="tg" />{t}</li>)}
            </ul>
          </div>
          <Quickstart />
          <div className="proofline">
            <span className="mono">Proof · preprod</span>
            <div className="pl">
              {([["Attacks", null, "rejected"], ["Agent save", TX.agentSave, "306 ₳"], ["Keeper save", TX.keeperSave, "469 ₳"], ["Withdraw", TX.withdraw, "owner"], ["Liquidation", TX.liquidate, "$0.19"], ["Buyback", TX.buyback, "+217 ₳"]] as const).map(([t, tx, v]) => (
                <div key={t} className="pt">
                  <i />
                  {tx ? <a href={scan(tx)} target="_blank" rel="noreferrer"><b>{t}</b><span className="mono">{v} ↗</span></a> : <span><b>{t}</b><span className="mono">{v}</span></span>}
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* faq */}
      <section id="faq" className="sec faq">
        <div>
          <span className="mono eyebrow">Questions</span>
          <h2 className="l">Before you <span className="g">open the app.</span></h2>
          <p className="lead">Plain answers, including what is mocked.</p>
        </div>
        <div className="qa">
          {FAQ.map(([q, a], k) => (
            <div key={q} className={`qi ${open === k ? "on" : ""}`}>
              <button onClick={() => setOpen(open === k ? null : k)} aria-expanded={open === k}>{q}<span>{open === k ? "−" : "+"}</span></button>
              {open === k && <p>{a}</p>}
            </div>
          ))}
        </div>
      </section>

      {/* footer */}
      <footer className="foot2">
        <div className="f-cols">
          <div className="f-brand">
            <Logo size={26} ink="#111" bg="#f3f2ef" />
            <p>The safety layer between your AI agent and your money.</p>
            <button className="btn dark mono" onClick={() => onEnter(false)}>Open the app</button>
          </div>
          <div><span className="mono">Product</span>{SECTIONS.slice(1, 6).map(([id, n]) => <a key={id} href={`#${id}`} onClick={(e) => { e.preventDefault(); go(id); }}>{n}</a>)}</div>
          <div><span className="mono">Build</span><a href="https://github.com/Khalid-000-ME/rebal" target="_blank" rel="noreferrer">GitHub</a><a href="#run" onClick={(e) => { e.preventDefault(); go("run"); }}>Quickstart</a><a href="#faq" onClick={(e) => { e.preventDefault(); go("faq"); }}>Questions</a></div>
          <div><span className="mono">Stack</span><span>Aiken · Plutus V3</span><span>MeshJS</span><span>contracts-library</span><span>Yaci DevKit</span></div>
        </div>
        <div className="f-meta mono"><span>Rebal · preprod · testnet only, not audited</span><span>Cardano DevX Hackathon · 2026</span></div>
        <Wordmark />
      </footer>
    </div>
  );
}
