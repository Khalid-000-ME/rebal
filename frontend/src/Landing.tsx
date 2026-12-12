import { useEffect, useRef, useState } from "react";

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

/** Adds .in to elements with .reveal once they scroll into view. */
function useReveal() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const els = ref.current?.querySelectorAll(".reveal") ?? [];
    const io = new IntersectionObserver(
      (es) => es.forEach((e) => e.isIntersecting && e.target.classList.add("in")),
      { threshold: 0.15 },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);
  return ref;
}

/** A looping story: price falls, health drops, the agent tops up, health recovers. */
function StoryGauge() {
  const frames = [
    { price: 0.45, health: 1.32, msg: "All good. The agent is watching." },
    { price: 0.42, health: 1.24, msg: "ADA price is slipping…" },
    { price: 0.4, health: 1.17, msg: "Health below 1.20. Danger zone!" },
    { price: 0.4, health: 1.17, msg: "Agent asks the vault for 306 ADA…" },
    { price: 0.4, health: 1.5, msg: "Saved. Health back to 1.50 ✓" },
  ];
  const [i, setI] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setI((x) => (x + 1) % frames.length), 2200);
    return () => clearInterval(id);
  }, []);
  const f = frames[i];
  const pct = Math.min(100, ((f.health - 0.8) / 1.0) * 100);
  const zone = f.health < 1.2 ? "danger" : f.health < 1.5 ? "warn" : "ok";
  return (
    <div className="story">
      <div className="story-top">
        <div><small>ADA price</small><b>${f.price.toFixed(2)}</b></div>
        <div><small>Loan health</small><b className={zone}>{f.health.toFixed(2)}</b></div>
      </div>
      <div className="bar"><div className={`fill ${zone}`} style={{ width: `${pct}%` }} />
        <div className="mark liqmark" style={{ left: "20%" }} />
        <div className="mark" style={{ left: "40%" }} />
        <div className="mark target" style={{ left: "70%" }} />
      </div>
      <div className="legend"><span>1.0 liquidated</span><span>1.2 act</span><span>1.5 target</span></div>
      <p key={i} className="story-msg">{f.msg}</p>
      {i === 3 && <div className="coin-fly">₳</div>}
    </div>
  );
}

export function Landing({ onEnter }: { onEnter: (demo: boolean) => void }) {
  const ref = useReveal();
  return (
    <div className="landing" ref={ref}>
      <div className="orb o1" /><div className="orb o2" />
      <nav className="lnav">
        <div className="brand"><span className="logo pulse">◆</span> Agent Shield</div>
        <div className="lnav-r">
          <a href="#how">How it works</a><a href="#proof">Proof</a>
          <button onClick={() => onEnter(false)}>Open the app →</button>
        </div>
      </nav>

      <section className="hero">
        <div className="hero-l">
          <span className="pill">Cardano · Aiken · Plutus V3 · live on preprod</span>
          <h1>Let an AI guard your loan.<br /><span className="grad">It can save your money, never take it.</span></h1>
          <p className="lead">
            Crypto loans get liquidated when prices crash, often at 3 a.m. Agent Shield lets an AI agent
            top up your collateral automatically, while Cardano smart contracts make sure the agent
            can <b>only</b> send your reserve to <b>your own</b> loan, in the <b>right amount</b>.
          </p>
          <div className="cta">
            <button onClick={() => onEnter(false)}>See it live</button>
            <button className="ghost" onClick={() => onEnter(true)}>Try to hack it 🛡</button>
          </div>
        </div>
        <div className="hero-r"><StoryGauge /></div>
      </section>

      <section className="sect reveal">
        <h2 className="st">The problem in one picture</h2>
        <div className="three">
          <div className="pcard"><div className="emoji">📉</div><h3>Prices crash fast</h3><p>A 15% drop can push a healthy loan to liquidation before you wake up.</p></div>
          <div className="pcard"><div className="emoji">🤖</div><h3>Bots could help…</h3><p>An AI agent can watch 24/7 and react in seconds.</p></div>
          <div className="pcard"><div className="emoji">🔓</div><h3>…but bots get hacked</h3><p>Give an AI your keys and one bad prompt can drain your wallet.</p></div>
        </div>
      </section>

      <section id="how" className="sect reveal">
        <h2 className="st">How Agent Shield fixes it</h2>
        <p className="center mut">Your reserve sits in a vault. The agent can ask it to pay, but the blockchain decides.</p>
        <div className="flow">
          <div className="node vault">🏦<span>Your vault<br /><small>800 ADA reserve</small></span></div>
          <div className="lanes">
            <div className="lane good"><div className="track"><i /></div><span>✅ to your own loan, right amount</span></div>
            <div className="lane good"><div className="track"><i style={{ animationDelay: ".8s" }} /></div><span>✅ back to you, any time</span></div>
            <div className="lane bad"><div className="track"><i /><b className="wall">⛔</b></div><span>❌ to an attacker's loan</span></div>
            <div className="lane bad"><div className="track"><i style={{ animationDelay: ".6s" }} /><b className="wall">⛔</b></div><span>❌ more than the loan needs</span></div>
          </div>
          <div className="node loan">💳<span>Your loan<br /><small>stays healthy</small></span></div>
        </div>
      </section>

      <section className="sect reveal">
        <h2 className="st">Four guards check every move</h2>
        <div className="rules">
          {[
            ["🧭", "Direction", "Money may only go to the owner's own positions, or back to the owner."],
            ["📏", "Need bound", "Never more than the oracle says the loan needs to reach its target (+2%)."],
            ["⏱", "Rate limit", "A cooldown between saves, and a daily spending cap."],
            ["🔑", "Session", "The agent's key expires. If the agent goes silent, a backup keeper may act."],
          ].map(([e, t, d], i) => (
            <div key={t} className="rule" style={{ animationDelay: `${i * 0.12}s` }}>
              <div className="rule-ico">{e}</div><h3>{t}</h3><p>{d}</p>
            </div>
          ))}
        </div>
        <p className="center mut small">Each guard is a separate Aiken "withdraw-0" script. All four must pass or the transaction is rejected, whatever the AI says.</p>
      </section>

      <section className="sect reveal">
        <h2 className="st">Safety nets on top</h2>
        <div className="three">
          <div className="pcard"><div className="emoji">🛟</div><h3>Keeper fallback</h3><p>If the AI is offline, anyone can perform the same tightly-checked save after a grace period.</p></div>
          <div className="pcard"><div className="emoji">💸</div><h3>Pay per save</h3><p>The agent or keeper earns a small fee from an escrow, only for a successful save.</p></div>
          <div className="pcard"><div className="emoji">⏳</div><h3>Grace Buyback</h3><p>Even if liquidated, your collateral waits in a vault so you can buy it back at a fair price and keep your equity.</p></div>
        </div>
      </section>

      <section id="proof" className="sect reveal">
        <h2 className="st">Proven on Cardano preprod</h2>
        <div className="timeline">
          {PROOF.map(([what, res, tx], i) => (
            <div key={i} className="tl" style={{ animationDelay: `${i * 0.1}s` }}>
              <span className={`tl-dot ${tx ? "ok" : "block"}`}>{tx ? "✓" : "⛔"}</span>
              <div>
                <b>{what}</b>
                <p>{res}{tx && <> · <a href={scan(tx)} target="_blank" rel="noreferrer">{tx.slice(0, 12)}… ↗</a></>}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="sect reveal final">
        <h2>The AI was fooled. The money wasn't.</h2>
        <div className="cta center">
          <button onClick={() => onEnter(false)}>Open the live monitor</button>
          <button className="ghost" onClick={() => onEnter(true)}>Open the attack lab</button>
        </div>
      </section>
      <footer className="lfoot">Agent Shield · built with Aiken, MeshJS and contracts-library on Cardano</footer>
    </div>
  );
}
