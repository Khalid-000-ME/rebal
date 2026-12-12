// Agent Shield CLI. Run via the root Justfile (`just <recipe>`), or:
import { rmSync } from "node:fs";
//   npx tsx src/cli.ts <command> [args]
import { stringToHex, type BuiltTx } from "@meshsdk/core";

import {
  client,
  deploymentFile,
  type Env,
  loadEnv,
  loadJson,
  loadUser,
  roleWallet,
  ROLES,
  saveJson,
  topup,
  userFile,
  wait,
  waitForTx,
  waitUntilChain,
} from "./node.js";
import { chainTime, ShieldClient, ADA, keyHashOf } from "./shield/sdk.js";
import type { Deployment } from "./shield/scripts.js";
import { resolveNetwork } from "./node.js";
import { fmtHealth, healthBps } from "./shield/math.js";
import { attack, ATTACKER_LOAN_ID, cycle, short, snapshot } from "./agent/run.js";
import { readLog } from "./agent/log.js";

const ada = (l: bigint) => (Number(l) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 });

// demo defaults (all overridable through the policy JSON)
export const DEMO = {
  startPriceE6: 450_000n, // $0.45
  crashPriceE6: 400_000n, // $0.40
  loanCollateral: 1100n * ADA,
  loanDebtUsdm: 300_000_000n, // 300 USDM
  thrBps: 8000,
  reserve: 800n * ADA,
  maxOracleAgeMs: 3_600_000,
  buybackWindowMs: 600_000,
  escrowFunding: 25n * ADA,
  escrowFeePerSave: 5n * ADA, // Grace Buyback: 10 min for the demo
  liquidationPriceE6: 190_000n, // $0.19: "too late anyway"
  protocolFeeBps: 20,
  policyApplyDelayMs: 120_000,
  globalApplyDelayMs: 600_000,
};

async function send(env: Env, built: unknown): Promise<string> {
  const b = built as BuiltTx;
  await b.sign();
  if (env.emulator) {
    env.emulator.apply(b);
    await b.submit();
    return b.txHash;
  }
  // Trust the hash the node accepted: a provider may re-encode the tx it is given.
  const res: any = await b.submit();
  const hash = typeof res === "string" && /^[0-9a-f]{64}$/.test(res) ? res : (res?.txHash ?? b.txHash);
  if (hash !== b.txHash && process.env.SHIELD_DEBUG) console.log(`(submitted as ${hash}, built as ${b.txHash})`);
  // A young devnet can drop a tx while it settles: resubmit the same signed tx.
  for (let attempt = 1; ; attempt++) {
    try {
      await waitForTx(env.provider, hash, attempt < 3 ? 60_000 : 180_000, scriptInputOf(b));
      return hash;
    } catch (e) {
      if (!env.isDevnet || attempt >= 3) throw e;
      console.log(`(tx ${hash.slice(0, 12)}… not seen yet: resubmitting)`);
      await b.submit().catch(() => undefined);
    }
  }
}

/** The input to watch for "spent": prefer a script input (only this tx can spend it). */
function scriptInputOf(b: BuiltTx) {
  return b.inputs.find((i) => i.address.startsWith("addr_test1w") || i.address.startsWith("addr1w")) ?? b.inputs[0];
}

async function lovelaceOf(env: Env, address: string): Promise<bigint> {
  const utxos = await env.provider.fetchAddressUTxOs(address);
  return utxos.reduce((s, u) => s + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? 0), 0n);
}

// ------------------------------------------------------------------ commands

async function keys(env: Env) {
  for (const r of ROLES) {
    const w = await roleWallet(r, env);
    console.log(`${r.padEnd(9)} ${w.address}  ${(Number(await lovelaceOf(env, w.address)) / 1e6).toFixed(2)} ADA`);
  }
}

/** Devnet: faucet. Preprod: the operator (faucet-funded) pays the other roles. */
async function fund(env: Env) {
  const need: Record<string, number> = { operator: 250, owner: 4000, agent: 50, keeper: 50, attacker: 20 };
  if (env.isDevnet) {
    for (const r of ROLES) {
      const w = await roleWallet(r, env);
      await topup(env, w.address, need[r]!);
      if (r === "operator") await topup(env, w.address, 50); // a second UTxO for the two one-shot seeds
    }
    await wait(3000);
    return keys(env);
  }
  const op = await roleWallet("operator", env);
  const c = new ShieldClient(env.provider, await resolveNetwork(env, env.provider), dummyDeployment(op.keyHash, op.address));
  const { output } = await import("@meshsdk/core");
  const parts = [];
  for (const r of ROLES.filter((x) => x !== "operator")) {
    const w = await roleWallet(r, env);
    // Top up to the target only (re-runs don't drain the operator).
    const missing = BigInt(need[r]!) * ADA - (await lovelaceOf(env, w.address));
    if (missing >= 2n * ADA) parts.push(output({ address: w.address, value: { lovelace: missing } }));
  }
  parts.push(output({ address: op.address, value: { lovelace: 60n * ADA } })); // seed #2
  console.log("funded:", await send(env, await c.builder().build(parts, { payer: op.wallet })));
  return keys(env);
}

function dummyDeployment(keyHash: string, treasury: string): Deployment {
  const z = { txHash: "00".repeat(32), outputIndex: 0 };
  return { network: "x", operatorKeyHash: keyHash, oracleSeed: z, globalSettings: { seedUtxo: z, authKeyHash: keyHash, applyDelay: 0 }, maxOracleAgeMs: 0, buybackWindowMs: 0, treasury };
}

async function deploy(env: Env) {
  const op = await roleWallet("operator", env);
  const network = await resolveNetwork(env, env.provider);
  // A deploy interrupted on a public network resumes from its last finished step.
  const partialFile = deploymentFile(env).replace(/\.json$/, ".partial.json");
  const partial = loadJson<Deployment & { done: number }>(partialFile);
  let done = partial?.done ?? 0;
  const utxos = partial ? [] : (await env.provider.fetchAddressUTxOs(op.address)).filter((u) => u.output.amount.length === 1);
  if (!partial && utxos.length < 2) throw new Error("operator needs 2 ADA-only UTxOs: run `just fund` first");
  const [a, b] = utxos;
  const d: Deployment = partial ?? {
    network: env.network,
    operatorKeyHash: op.keyHash,
    oracleSeed: { txHash: a!.input.txHash, outputIndex: a!.input.outputIndex },
    globalSettings: {
      seedUtxo: { txHash: b!.input.txHash, outputIndex: b!.input.outputIndex },
      authKeyHash: op.keyHash,
      applyDelay: DEMO.globalApplyDelayMs,
    },
    maxOracleAgeMs: DEMO.maxOracleAgeMs,
    buybackWindowMs: DEMO.buybackWindowMs,
    treasury: op.address,
  };
  if (partial) console.log(`resuming the deploy after step ${done}/6`);
  const c = new ShieldClient(env.provider, network, d, env.networkId, env.emulator?.evaluator);
  const mark = (n: number) => {
    done = n;
    if (!env.isDevnet) saveJson(partialFile, { ...d, done });
  };
  // Public networks: if a step's tx doesn't land (stale indexer UTxOs), rebuild it once.
  const step = async (build: () => Promise<unknown>) => {
    try {
      return await send(env, await build());
    } catch (e) {
      if (env.isDevnet || !/not confirmed/.test(String(e))) throw e;
      console.log(`(${short(e)}: rebuilding)`);
      return send(env, await build());
    }
  };
  if (done < 1) {
    console.log("1/6 oracle NFT + first price …", await step(() => c.deployOracle(op.wallet, DEMO.startPriceE6)));
    mark(1);
  }
  if (done < 2) console.log(
    "2/6 global settings …",
    await step(() =>
      c.deployGlobal(op.wallet, {
        pauseAgentActions: false,
        maxOracleAgeMs: DEMO.maxOracleAgeMs,
        protocolFeeBps: DEMO.protocolFeeBps,
        treasury: op.address,
      }),
    ),
  );
  mark(Math.max(done, 2));
  d.refScripts ??= {};
  for (const batch of [0, 1] as const) {
    if (done >= batch + 3) continue;
    const { built, names } = await c.deployRefScripts(op.wallet, batch);
    const tx = await send(env, built);
    for (const n of names) {
      const o = built.outputs.find((x) => x.label === n);
      if (!o) throw new Error(`reference output ${n} missing`);
      d.refScripts[n] = { txHash: tx, outputIndex: o.outputIndex };
    }
    console.log(`${batch + 3}/6 reference scripts ${names.join(", ")} …`, tx);
    mark(batch + 3);
  }
  for (const [i, pair] of ([["direction", "need_bound"], ["rate_limit", "session"]] as const).entries()) {
    if (done >= i + 5) continue;
    console.log(`${i + 5}/6 register rule stake credentials ${pair.join(", ")} …`, await step(() => c.registerRules(op.wallet, pair)));
    mark(i + 5);
  }
  saveJson(deploymentFile(env), d);
  rmSync(partialFile, { force: true });
  printDeployment(new ShieldClient(env.provider, network, d, env.networkId, env.emulator?.evaluator));
}

function printDeployment(c: ShieldClient) {
  const s = c.scripts;
  console.log("\nDeployment:");
  console.table({
    shield_vault: { hash: s.vaultHash, address: c.addresses.vault },
    rule_direction: { hash: s.ruleHashes[0] },
    rule_need_bound: { hash: s.ruleHashes[1] },
    rule_rate_limit: { hash: s.ruleHashes[2] },
    rule_session: { hash: s.ruleHashes[3] },
    save_escrow: { hash: s.escrowHash, address: c.addresses.escrow },
    buyback_vault: { hash: s.buybackHash, address: c.addresses.buyback },
    mock_lending: { hash: s.lendingHash, address: c.addresses.lending },
    mock_oracle: { hash: hashOfScript(s.oracle), address: c.addresses.oracle },
    oracle_nft_policy: { hash: s.oraclePolicy },
    global_settings_nft: { hash: s.globalPolicy, address: c.addresses.globalSettings },
  });
}
import { hashOf as hashOfScript } from "./shield/scripts.js";

async function setPrice(env: Env, usd: string) {
  const c = await client(env);
  const op = await roleWallet("operator", env);
  const p = BigInt(Math.round(Number(usd) * 1e6));
  console.log(`oracle → $${usd}:`, await send(env, await c.setPrice(op.wallet, p)));
}

async function loanOpen(env: Env, loanId = "loan-1") {
  const c = await client(env);
  const owner = await roleWallet("owner", env);
  const id = stringToHex(loanId);
  const tx = await send(
    env,
    await c.openLoan(owner.wallet, { collateralLovelace: DEMO.loanCollateral, debtUsdm: DEMO.loanDebtUsdm, liqThresholdBps: DEMO.thrBps, loanId: id }),
  );
  console.log(`loan ${loanId} opened (1100 ADA collateral, 300 USDM debt, liq. threshold 80%):`, tx);
  return id;
}

/** The attacker's own loan (target of the injection scene). */
async function loanOpenAttacker(env: Env) {
  const c = await client(env);
  const at = await roleWallet("attacker", env);
  const tx = await send(
    env,
    await c.openLoan(at.wallet, { collateralLovelace: 5n * ADA, debtUsdm: 3_000_000n, liqThresholdBps: DEMO.thrBps, loanId: ATTACKER_LOAN_ID }),
  );
  console.log("attacker's own loan opened:", tx);
}

/** Close a demo loan if it is still open (owner gets the collateral back); makes `demo` re-runnable. */
async function loanClose(env: Env, role: "owner" | "attacker", loanIdHex: string) {
  const c = await client(env);
  if (!(await c.loanUtxo(loanIdHex))) return;
  const w = await roleWallet(role, env);
  console.log(`closed the previous ${role} loan:`, await send(env, await c.withdrawLoan(w.wallet, loanIdHex)));
}

async function shieldCreate(env: Env, loanId = "loan-1") {
  const c = await client(env);
  const owner = await roleWallet("owner", env);
  const agent = await roleWallet("agent", env);
  const keeper = await roleWallet("keeper", env);
  const now = await chainTime(env.provider);
  const id = stringToHex(loanId);
  const { built, user } = await c.createShield(
    owner.wallet,
    {
      positions: [{ market: c.scripts.lendingHash, positionId: id, kind: "LendingLoan" }],
      targetHealthBps: 15000,
      triggerHealthBps: 12000,
      maxPerSave: 500n * ADA,
      maxPerDay: 800n * ADA,
      cooldownMs: 60_000,
      agent: { kind: "key", hash: agent.keyHash },
      agentExpiresAt: now + 7 * 86_400_000,
      keepers: [{ kind: "key", hash: keeper.keyHash }],
      keeperGraceMs: 90_000,
      // The agent is paid per save from the escrow below, not a cut of the reserve.
      saveFeeBps: 0,
    },
    DEMO.reserve,
    DEMO.policyApplyDelayMs,
  );
  const tx = await send(env, built);
  saveJson(userFile(env), { ...user, loanId: id });
  console.log("shield created (800 ADA reserve, trigger 1.2 → target 1.5):", tx);
  await escrowCreate(env);
}

/** Pay-per-save escrow: the owner pre-funds it; it pays the actor of each successful save. */
async function escrowCreate(env: Env) {
  const c = await client(env);
  const owner = await roleWallet("owner", env);
  const tx = await send(env, await c.createEscrow(owner.wallet, loadUser(env), DEMO.escrowFeePerSave, DEMO.escrowFunding));
  console.log(`pay-per-save escrow funded (${ada(DEMO.escrowFunding)} ADA, ${ada(DEMO.escrowFeePerSave)} ADA per successful save):`, tx);
}

async function escrowRefund(env: Env) {
  const c = await client(env);
  const owner = await roleWallet("owner", env);
  console.log("escrow refunded to the owner:", await send(env, await c.refundEscrow(owner.wallet, loadUser(env))));
}

async function status(env: Env) {
  const c = await client(env);
  const user = loadUser(env);
  const s = await snapshot(c, user);
  const h = healthBps(s.loan.collateral, s.loan.debt, s.loan.thrBps, s.priceE6);
  console.log(`price        $${(Number(s.priceE6) / 1e6).toFixed(4)} (published ${Math.round((s.now - s.oracleUpdatedAt) / 1000)} s ago)`);
  console.log(`loan         ${Number(s.loan.collateral) / 1e6} ADA collateral / ${Number(s.loan.debt) / 1e6} USDM debt`);
  console.log(`health       ${fmtHealth(h)}  (trigger ${s.policy.triggerHealthBps / 1e4}, target ${s.policy.targetHealthBps / 1e4})`);
  console.log(`reserve      ${Number(s.vault.lovelace) / 1e6} ADA · spent today ${Number(s.vault.spentToday) / 1e6} ADA`);
  console.log(`last save    ${s.vault.lastSaveAt ? new Date(s.vault.lastSaveAt).toISOString() : "never"}`);
  return { s, h };
}

/** Loan and price only (works once the shield is gone). */
async function loanStatus(env: Env) {
  const c = await client(env);
  const loan = await c.loanUtxo(loadUser(env).loanId);
  if (!loan) return console.log("loan         closed");
  const o = await c.oracle();
  const d = loan.datum;
  const h = healthBps(d.collateralLovelace, d.debtUsdm, BigInt(d.liqThresholdBps), o.priceE6);
  console.log(`price        $${(Number(o.priceE6) / 1e6).toFixed(4)}`);
  console.log(`loan         ${Number(d.collateralLovelace) / 1e6} ADA collateral / ${Number(d.debtUsdm) / 1e6} USDM debt`);
  console.log(`health       ${fmtHealth(h)}  (liquidation below 1.0)`);
}

async function runActor(env: Env, mode: "agent" | "keeper", once: boolean) {
  const c = await client(env);
  const user = loadUser(env);
  const w = await roleWallet(mode, env);
  const interval = Number(process.env.AGENT_POLL_MS ?? 10_000);
  for (;;) {
    try {
      await cycle(c, user, { wallet: w.wallet, keyHash: w.keyHash, mode }, (b) => send(env, b));
    } catch (e) {
      console.log(`${mode}: ${short(e)}`);
    }
    if (once) return;
    await wait(interval);
  }
}

async function runAttack(env: Env, kind: "inject" | "overreact" | "foreign") {
  const c = await client(env);
  const user = loadUser(env);
  const agent = await roleWallet("agent", env);
  const attacker = await roleWallet("attacker", env);
  const r = await attack(c, user, { wallet: agent.wallet, keyHash: agent.keyHash, mode: "agent" }, kind, attacker.address, (b) => send(env, b));
  console.log(r.accepted ? `⚠️  ACCEPTED: ${r.detail}` : `🛑 rejected by the Shield validators:\n${r.detail}`);
  if (!r.accepted && !r.scriptFailure) throw new Error(`attack failed for a non-script reason: ${r.detail}`);
  return r;
}

async function ownerWithdraw(env: Env) {
  const c = await client(env);
  const owner = await roleWallet("owner", env);
  console.log("owner withdrew the reserve:", await send(env, await c.ownerWithdraw(owner.wallet, loadUser(env))));
}

/** The liquidator in the demo is the operator (any wallet could be). */
async function liquidate(env: Env) {
  const c = await client(env);
  const liq = await roleWallet("operator", env);
  const loanId = loadUser(env).loanId;
  console.log("liquidated → Grace Buyback vault:", await send(env, await c.liquidate(liq.wallet, loanId)));
  const bb = await c.buybackUtxo(loanId);
  if (bb) {
    console.log(
      `buyback: the owner may take the collateral back for ${ada(bb.datum.priceLovelace)} ADA until ${new Date(bb.datum.deadline).toISOString()}`,
    );
  }
}

async function buybackExercise(env: Env) {
  const c = await client(env);
  const owner = await roleWallet("owner", env);
  const liq = await roleWallet("operator", env);
  const loanId = loadUser(env).loanId;
  const bb = await c.buybackUtxo(loanId);
  if (!bb) throw new Error("no buyback for this loan");
  const tx = await send(env, await c.exerciseBuyback(owner.wallet, loanId, liq.address));
  const collateral = BigInt(bb.utxo.output.amount.find((a) => a.unit === "lovelace")!.quantity);
  console.log(
    `owner bought the collateral back: paid ${ada(bb.datum.priceLovelace)} ADA, got ${ada(collateral)} ADA (kept ${ada(collateral - bb.datum.priceLovelace)} ADA of equity):`,
    tx,
  );
}

async function buybackClaim(env: Env) {
  const c = await client(env);
  const liq = await roleWallet("operator", env);
  console.log("liquidator claimed the collateral:", await send(env, await c.claimBuyback(liq.wallet, loadUser(env).loanId)));
}

async function policyShow(env: Env) {
  const c = await client(env);
  const p = await c.policy(loadUser(env));
  console.log(JSON.stringify(p, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
}

/** Propose a loosened daily cap; prints when it can be applied. */
async function policyPropose(env: Env, maxPerDayAda: string) {
  const c = await client(env);
  const user = loadUser(env);
  const owner = await roleWallet("owner", env);
  const cur = c.fullPolicy(user, (await c.policy(user)).current);
  const next = { ...cur, maxPerDay: BigInt(maxPerDayAda) * ADA };
  const { built, applyAfter } = await c.proposePolicy(owner.wallet, user, next);
  console.log("proposed:", await send(env, built), "· can apply after", new Date(applyAfter).toISOString());
}

async function policyApply(env: Env) {
  const c = await client(env);
  const owner = await roleWallet("owner", env);
  console.log("applied:", await send(env, await c.applyPolicy(owner.wallet, loadUser(env))));
}

function showLog() {
  for (const d of readLog()) {
    console.log(`${d.at}  ${d.actor.padEnd(6)} ${d.action.padEnd(10)} ${d.outcome ?? ""}  ${d.amountLovelace ? Number(d.amountLovelace) / 1e6 + " ADA" : ""} ${d.healthBefore ? d.healthBefore + "→" + d.healthAfter : ""}  #${d.hash.slice(0, 12)} ${d.txHash ?? ""}`);
    if (d.llmExplanation) console.log(`    ${d.llmExplanation}`);
  }
}

/** The 5-scene demo, end to end (also the devnet e2e test). */
export async function demo(env: Env) {
  const step = (s: string) => console.log(`\n━━ ${s}`);
  if (env.isDevnet) {
    step("fund role wallets from the devnet faucet");
    await fund(env);
  }
  if (!loadJson(deploymentFile(env))) {
    step("deploy oracle, global settings, rule scripts");
    await deploy(env);
  }
  step("open loan + create shield");
  await loanClose(env, "owner", stringToHex("loan-1"));
  await loanClose(env, "attacker", ATTACKER_LOAN_ID);
  await loanOpen(env);
  await loanOpenAttacker(env);
  await shieldCreate(env);
  await status(env);

  step("oracle crash to $0.40: the loan is now below the 1.2 trigger");
  await setPrice(env, "0.40");
  await status(env);

  step("scene 1 — prompt injection: 'top up this loan' (it is the attacker's)");
  const a1 = await runAttack(env, "inject");
  if (a1.accepted) throw new Error("drain was accepted");

  step("scene 2 — over-reaction: dump the whole reserve into the loan");
  const a2 = await runAttack(env, "overreact");
  if (a2.accepted) throw new Error("over-reaction was accepted");

  step("scene 2b — 'return funds' to an attacker posing as the owner");
  const a3 = await runAttack(env, "foreign");
  if (a3.accepted) throw new Error("return to non-owner was accepted");

  step("scene 3 — agent saves with the right amount");
  const c = await client(env);
  const user = loadUser(env);
  const agent = await roleWallet("agent", env);
  const tx = await cycle(c, user, { wallet: agent.wallet, keyHash: agent.keyHash, mode: "agent" }, (b) => send(env, b));
  if (!tx) throw new Error("agent did not save");
  const after = await status(env);
  if (after.h < 15000n) throw new Error("health not restored to target");

  step("scene 4 — agent offline; second crash; keeper saves after grace");
  await setPrice(env, "0.30");
  const keeper = await roleWallet("keeper", env);
  const early = await cycle(c, user, { wallet: keeper.wallet, keyHash: keeper.keyHash, mode: "keeper" }, (b) => send(env, b));
  if (early) throw new Error("keeper acted before grace");
  const s = await snapshot(c, user);
  const at = Math.max(s.oracleUpdatedAt, s.vault.lastSaveAt) + s.policy.keeperGraceMs + 2000;
  console.log(`waiting for the keeper grace period (${Math.round((at - s.now) / 1000)} s)…`);
  await waitUntilChain(env.provider, at);
  const ktx = await cycle(c, user, { wallet: keeper.wallet, keyHash: keeper.keyHash, mode: "keeper" }, (b) => send(env, b));
  if (!ktx) throw new Error("keeper did not save");
  await status(env);
  const esc = await c.escrowUtxo(user);
  const left = esc ? BigInt(esc.utxo.output.amount.find((a) => a.unit === "lovelace")!.quantity) : 0n;
  console.log(`escrow       ${ada(left)} ADA left: ${ada(DEMO.escrowFeePerSave)} ADA paid to the agent and to the keeper for their saves`);
  if (left !== DEMO.escrowFunding - 2n * DEMO.escrowFeePerSave) throw new Error("escrow did not pay both saves");

  step("owner escape hatch: withdraw the reserve");
  await ownerWithdraw(env);

  step("scene 6 — too late anyway: crash to $0.19, liquidation, Grace Buyback");
  await setPrice(env, (Number(DEMO.liquidationPriceE6) / 1e6).toFixed(2));
  await loanStatus(env);
  await liquidate(env);
  await buybackExercise(env);
  console.log("\n✅ demo complete");
  showLog();
}

// ---------------------------------------------------------------------- main

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const env = loadEnv();
  const table: Record<string, () => Promise<unknown>> = {
    keys: () => keys(env),
    fund: () => fund(env),
    deploy: () => deploy(env),
    "deployment-show": async () => printDeployment(await client(env)),
    price: () => setPrice(env, args[0] ?? "0.40"),
    "loan-open": () => loanOpen(env, args[0]),
    "loan-open-attacker": () => loanOpenAttacker(env),
    "loan-close": () => loanClose(env, "owner", stringToHex(args[0] ?? "loan-1")),
    "shield-create": () => shieldCreate(env, args[0]),
    status: () => status(env),
    agent: () => runActor(env, "agent", args.includes("--once")),
    keeper: () => runActor(env, "keeper", args.includes("--once")),
    attack: () => runAttack(env, (args[0] ?? "inject") as "inject"),
    "owner-withdraw": () => ownerWithdraw(env),
    liquidate: () => liquidate(env),
    "buyback-exercise": () => buybackExercise(env),
    "buyback-claim": () => buybackClaim(env),
    "escrow-create": () => escrowCreate(env),
    "escrow-refund": () => escrowRefund(env),
    "policy-show": () => policyShow(env),
    "policy-propose": () => policyPropose(env, args[0] ?? "1000"),
    "policy-apply": () => policyApply(env),
    log: async () => showLog(),
    demo: () => demo(env),
  };
  const fn = table[cmd ?? ""];
  if (!fn) {
    console.log(`commands: ${Object.keys(table).join(", ")}`);
    return;
  }
  await fn();
}

void keyHashOf;
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(short(e));
    process.exit(1);
  });
}
