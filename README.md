# Rebal

**The safety layer between your AI agent and your money.**

**[Pitch deck (PDF)](docs/pitch/Rebal-pitch.pdf)** · **[Live app on preprod](https://rebal.luffyy.tech)** · [Attack lab](https://rebal.luffyy.tech/?demo=1#app)

Rebal is an on-chain safety layer for AI agents that manage money. Rebal lets an AI agent defend your DeFi position 24/7 (top up collateral when the price drops) while the blockchain guarantees that the agent can move your reserve **only into your own positions or back to you**, never anywhere else. That holds however the agent is prompted, hacked or wrong.

Built for the Cardano DevX Hackathon (alwaystrue × Input Output), DeFi track. Scaffolded with `cardano-init --contracts-library -d yaci`.

## Why

- AI agents holding keys get drained: prompt injection has cost agents six figures.
- Liquidations are where borrowers lose the most, and Cardano lending has no automatic margin protection.
- Today's agent wallets cap *how much* an agent can spend. A capped drain is still a drain. Rebal locks *where* the money can go, and *how much the position actually needs*.

## How it works

```
             ┌─────────────── one Save transaction ───────────────┐
 reserve ──▶ │ shield_vault  ──(+amount)──▶  your loan (approved) │
             │   requires 4 withdraw-0 rule scripts to pass:      │
             │   rule_direction   only own positions / owner      │
             │   rule_need_bound  ≤ oracle-computed need · 1.02   │
             │   rule_rate_limit  cooldown + daily cap            │
             │   rule_session     agent key valid / keeper grace  │
             └────────────────────────────────────────────────────┘
```

| Layer | What it does |
|---|---|
| **Destination lock** | A fully compromised agent can at worst move your money *into your own loan*. |
| **Need bound** | The amount can't exceed what the oracle says the position needs to reach your target health (+2%). |
| **Never alone** | If the agent is offline, a keeper can perform the same bounded save after a grace period. |
| **Accountable** | The agent is paid only for a successful save, from an escrow that only unlocks alongside a real save on this owner's vault; every save carries a decision hash (in the redeemer and in CIP-20 metadata). |
| **Grace Buyback** | If a loan is liquidated anyway, the collateral waits in a buyback vault: the owner can buy it back for the debt's value + 5% before the liquidator may take it. |
| **Owner first** | The owner can always withdraw, even when agent actions are paused. Loosening a policy goes through a propose → delay → apply cycle. |

Full protocol, invariants and threat model: [`spec/agent-shield.md`](spec/agent-shield.md).

### ContractsLibrary usage

- **Settings** (`settings_typed`): the protocol-wide `ShieldGlobal` instance, plus **one Settings instance per user** holding their `ShieldPolicy`. That gives every policy change a delay.
- **Authorization** (`is_authorized`): owner, agent and keeper credentials can be keys *or* scripts.
- **Smart-wallet withdraw-0 pattern** (`withdraw_zero.accept_registration`): four new rule scripts in the same style as the shipped rules.

## Repository layout

```
on-chain/validators/   shield_vault, rule_{direction,need_bound,rate_limit,session},
                       save_escrow, buyback_vault,
                       mock_lending, mock_oracle, one_shot
on-chain/lib/shield/   types, math, save (all rule logic), fixtures, scenarios (tests)
off-chain/src/shield/  SDK: datum codecs, script derivation, every transaction
off-chain/src/agent/   deterministic policy engine, optional Claude explanations,
                       agent/keeper loop, attack lab, decision log
off-chain/src/emulator.ts  in-memory chain + real script evaluation (tests)
off-chain/src/server.ts    local API for the web app (also runs agent + keeper)
off-chain/prompts/     runtime prompts for the product's own agent
frontend/              Vite + React: live monitor, setup, activity log, policy, attack lab
spec/                  protocol specification
```

## Quick start

Requirements: Aiken v1.1.24, Node ≥ 22, `just`. For the devnet test you also need Yaci DevKit (`npm i -g @bloxbean/yaci-devkit`; on Apple Silicon without Rosetta it runs in native Yano-only mode).

```bash
just build
just test       # Aiken unit + property tests, off-chain unit tests,
                # the full 6-scene demo on an in-memory chain (real script evaluation),
                # then the same demo on a Yaci devnet
```

No API keys are needed for `just test`: the agent runs deterministically.

### Run the demo on preprod

```bash
cp off-chain/.env.example off-chain/.env.local    # uses the keyless Koios API (Blockfrost optional)
just -f off-chain/Justfile keys                   # shows the operator address; fund it from the preprod faucet
just fund                                         # operator pays the other demo roles
just deploy                                       # oracle, global Settings, reference scripts, rule registration
just demo                                         # the 6 scenes, end to end
```

Or step by step: `just loan-open`, `just shield-create`, `just oracle-set 0.40`, `just agent`, `just attack inject|overreact|foreign`, `just keeper`, `just owner-withdraw`, `just oracle-set 0.19`, `just liquidate`, `just buyback-exercise` (or, after the window, `just buyback-claim`), `just escrow-refund`, `just policy-propose 1000`, `just policy-apply`.

### Web app

```bash
just serve      # terminal 1: local API + agent loop on :8787
just frontend   # terminal 2: http://localhost:5173
```

- `http://localhost:5173/` is the landing page: what Rebal is, how a save works, the four rules, the "bad night" routes, the preprod proof and a FAQ (including what is mocked).
- `http://localhost:5173/#app` is the app: live monitor (health dial, reserve, defenders, escrow, last save), activity log (every decision with its hash and the agent's reasoning), policy (with pending changes), and setup.
- `http://localhost:5173/?demo=1#app` adds the attack lab: launch the three attacks, move the oracle price, switch the agent off.

Copy `frontend/.env.example` to `frontend/.env` if the API isn't on `localhost:8787`.

**Provider outages.** On preprod the API reads the chain through the public Koios API. If Koios stops answering, the API keeps serving the last good reading (saved in `off-chain/.cache/`) and the app shows a banner instead of a wrong "no shield" message. To demo without any public provider, run everything on a local devnet:

```bash
just -f devnet/Justfile dev     # terminal 1: persistent Yaci devnet; writes INDEXER_URL into .env
just fund && just deploy && just loan-open && just shield-create
just serve                      # terminal 2 (picks the devnet up from .env)
just frontend                   # terminal 3
```

### Hosting the web app

The hosted demo is one Vercel project with Root Directory `frontend`: the static app plus a serverless API (`frontend/api/rebal.ts`), which reuses the local server's handlers (`off-chain/src/api.ts`) against preprod through Koios. There is no always-on loop: each fresh `/api/state` read runs one agent (or keeper) pass first, and a 20-second CDN cache bounds how often that happens. Set these as Vercel environment variables, never in the frontend:

- `SHIELD_KEY_OPERATOR`, `SHIELD_KEY_OWNER`, `SHIELD_KEY_AGENT`, `SHIELD_KEY_KEEPER`, `SHIELD_KEY_ATTACKER`: the role mnemonics (space-separated)
- `SHIELD_USER_JSON`: the contents of `off-chain/shield-user.preprod.json`
- `SHIELD_API_TOKEN`: locks the write endpoints; the app asks for it on the first rejected write
- optional: `KOIOS_TOKEN` (free key from koios.rest, raises the daily request cap), `ANTHROPIC_API_KEY` or `NVIDIA_API_KEY`

Limits: the decision log lives in the function's temporary storage, so the Activity page shows only recent entries; the agent switch is kept per viewer.

### Screenshots

| Landing | Live monitor |
|---|---|
| ![Landing](docs/screenshots/landing.png) | ![Live monitor](docs/screenshots/monitor.png) |
| **Attack lab** | **Activity** |
| ![Attack lab](docs/screenshots/attack-lab.png) | ![Activity](docs/screenshots/activity.png) |

### Optional: LLM explanations

Set `ANTHROPIC_API_KEY` or `NVIDIA_API_KEY` in `off-chain/.env.local` and the agent explains each save in two sentences for the owner (model via `AGENT_LLM_MODEL`). The LLM never chooses amounts or destinations: the deterministic engine decides, and the chain enforces.

## Demo scenes

1. **Prompt injection.** The compromised agent "tops up" a loan the attacker owns. The market accepts collateral from anyone; **`rule_direction` rejects it**. *The AI was fooled; the money wasn't.*
2. **Over-reaction.** The agent tries to dump the whole reserve into the loan. **`rule_need_bound` rejects it.** A "return funds" to a fake owner is rejected by `rule_direction`.
3. **Crash saved.** The price drops to $0.40 and health falls to 1.17. The agent tops up exactly 306.25 ADA and health returns to 1.50. The agent is paid 5 ADA from the owner's pay-per-save escrow, in the same transaction.
4. **Agent offline.** A second crash hits. The keeper is refused during the grace period, then saves to 1.50 and is paid from the escrow too.
5. **Escape hatch.** The owner withdraws the remaining reserve.
6. **Too late anyway.** The price crashes to $0.19 with no reserve left and the loan is liquidated. The collateral (1,875 ADA) goes to the Grace Buyback vault, not to the liquidator. Within the 10-minute window the owner buys it back for the debt's value plus 5% (1,657.89 ADA), keeping 217 ADA of equity a plain liquidation would have taken.

## Preprod deployment


| Script | Hash / policy ID | Address |
|---|---|---|
| shield_vault | `77102087a165be487aeb70b31fe57aed54274d53d5cdfae36cc3dfd9` | `addr_test1wpm3qgy859jmujr6adctx8l90tk4gf6d202um7hrdnpalkgm6n9f9` |
| rule_direction | `3808e07aa72d7c9156556379f8dcc150d40081f3e979aa63d587f458` | stake credential |
| rule_need_bound | `f3f10f9064504a009b25f74f06af28782a4b4b1c5783acf6f18eb632` | stake credential |
| rule_rate_limit | `6e867c403a6f79951dcd25fb1da8f71200dc39c870e7d18b3e82fc67` | stake credential |
| rule_session | `6041327e023996b6a85460293b624204dc1ae511b88d9ecdad395267` | stake credential |
| save_escrow | `8d072305639f0de48a638332c9ac4e441af1d131c840e9654012af58` | `addr_test1wzxswgc9vw0smey2vwpn9jdvfezp4uw3x8yyp6t9gqf27kqy36u0h` |
| buyback_vault | `146b8b09594c9a7ee6a48a14d8b03a14ec93d18e8b6be7b7a261cc62` | `addr_test1wq2xhzcft9xf5lhx5j9pfk9s8g2wey73369kheah5fsuccsezzaw0` |
| mock_lending | `48c88860609be3674a3dc4cd18cde7bd4072ebb27eb2b11e9ce32706` | `addr_test1wpyv3zrqvzd7xe628hzv6xxdu775quhtkflt9vg7nn3jwps5x4wrv` |
| mock_oracle | `71a63aa0cdec0cd4c36b1d79583ac4d9e8331e3f891714d1b8e0d041` | `addr_test1wpc6vw4qehkqe4xrdvwhjkp6cnv7svc787y3w9x3hrsdqsgyj9rmd` |
| oracle NFT policy | `dc97dde0e3e5d5763ff31e60692074cfbe2248bdf40ffd9300b97110` | – |
| global Settings NFT policy | `529065dcab20b9443290c2a8fb8f1cf7d0e1f27534c4c27b2775b5bb` | `addr_test1wpffqewu4vstj3pjjrp237u0rnmapc0jw56vfsnmya6mtwckws0cu` |

Demo run on preprod (view on any preprod explorer):

| Scene | Result | Tx |
|---|---|---|
| 1 Prompt injection | rejected by `rule_direction` | (never reaches the chain) |
| 2 Over-reaction | rejected by `rule_need_bound` | (never reaches the chain) |
| 2b Fake owner | rejected by `rule_direction` | (never reaches the chain) |
| 3 Agent save, 306.25 ADA, 1.173 → 1.500; agent paid 5 ADA from the escrow | ✅ | `2609926c43847ccec75f7942a9ca8d00135fd3524df5de6f1b727317891c16cc` |
| 4 Keeper save after grace, 468.75 ADA, 1.125 → 1.500; keeper paid 5 ADA | ✅ | `c0c7a9141d01e39dc7832ed059220d89e812f694149d609575149234e10dff48` |
| 5 Owner withdraw | ✅ | `a650448abee19685e290f41b3719465a129910a07f33598c37b0b1342ed0db18` |
| 6a Liquidation at $0.19 → Grace Buyback vault | ✅ | `88fec00f02736ad2377fff45d246fffda09963a6f556d4355b7f25b47a674e0e` |
| 6b Owner buys back 1,875 ADA for 1,657.89 ADA (keeps 217 ADA) | ✅ | `4c228d12a4fb802333e98006998e5de63da42a47d45481c0aff1a1b034b1d20f` |

The full deployment (seeds, reference-script UTxOs) is in `off-chain/deployment.preprod.json`.

## Honest limits

- Adding collateral isn't risk-free: if the price keeps falling, the added collateral can be liquidated too. That trade-off is the owner's policy choice.
- The markets are mocks (lending and oracle). Each real protocol (Liqwid, Indigo, Strike…) needs an adapter.
- The keeper grace uses the oracle's publish time as the "agent silent since" signal. An on-chain alert UTxO would be stronger.
- A save is timestamped with its validity upper bound (up to 3 min ahead), so cooldown and keeper grace effectively start a few minutes after the save lands. That is conservative, never early.
- Preprod uses the public Koios API (Blockfrost no longer accepts sign-ups); scripts are evaluated locally with the same evaluator as the tests.
- The web app talks to a local API that holds the demo role keys. A production frontend would sign owner actions with a CIP-30 wallet (the SDK is browser-safe).
- Not built: perps adapter, on-chain alert UTxO, dual-oracle guard.
- On Apple Silicon without Rosetta, the devnet (test and `dev`) runs Yaci in its native Yano-only mode (chosen automatically).
- The live preprod web app depends on the public Koios API being up; during an outage it shows the last good reading.

## Team

- **Khalid** ([@Khalid-000-ME](https://github.com/Khalid-000-ME)): solo builder: protocol design, validators, SDK, agent, web app.

## Third-party code

- Scaffold: [cardano-init](https://github.com/input-output-hk/cardano-init) (first commit, unmodified).
- [contracts-library-aiken](https://github.com/input-output-hk/contracts-library) v0.1.0 and `@contracts-library/meshjs` 0.2.0 (Settings, authorization, withdraw-0 helpers).
- [aiken-lang/stdlib](https://github.com/aiken-lang/stdlib) v4.0.0, [aiken-lang/fuzz](https://github.com/aiken-lang/fuzz) v2.2.0.
- [MeshJS](https://meshjs.dev) 2.0.1, [Yaci DevKit](https://devkit.yaci.xyz), React, Vite, `@anthropic-ai/sdk`.
- Fonts: Geist and Geist Mono (SIL OFL), loaded from Google Fonts.
- The background video was rendered by `frontend/scripts/render-ribbons.mjs` (our own code).

License: Apache-2.0.
