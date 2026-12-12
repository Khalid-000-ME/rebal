# Agent Shield: protocol specification

Agent Shield lets an AI agent defend a user's DeFi position around the clock
(by topping up collateral) while the chain guarantees that the agent can move
the user's reserve **only into the user's own approved positions or back to the
user**, at most by the amount the position needs, at a bounded rate, and only
while its session key is valid.

## Actors

| Actor | Key | Can do |
|---|---|---|
| Owner | `policy.owner` | Anything with the vault (`OwnerSpend`, never paused); propose/apply policy changes |
| Agent | `policy.agent` (session key, expires `agent_expires_at`) | `Save` (TopUp own position, ReturnToOwner) |
| Keeper | any of `policy.keepers` (anyone if empty) | `Save` TopUp only, after the grace period |
| Operator | global Settings key / oracle key | Publish prices (mock oracle); change global params through the Settings delay |
| Anyone | – | Add collateral to any loan; liquidate an unhealthy loan |

## Assets and UTxOs

- **Global Settings UTxO**: contracts-library `settings_typed` instance; NFT
  `(global_policy, "settings")`; `current = ShieldGlobal { params }`.
- **Policy Settings UTxO** (one per user): `settings_typed` instance keyed to
  the owner; `current = ShieldPolicySettings { policy }`. Changes go through
  propose → `applyDelay` → apply, so nobody can rush the owner into weaker rules.
- **Vault UTxO** at `shield_vault(global_policy, "settings")`: the reserve.
  `VaultDatum { policy_settings_policy, policy_settings_name, last_save_at, spent_today, day_start }`
  binds it to the owner's policy NFT.
- **Oracle UTxO** at `mock_oracle(operator)`, marked by the one-shot `oracle` NFT:
  `OracleDatum { price_e6, updated_at }` (micro-USD per ADA).
- **Loan UTxO** at `mock_lending(oracle_policy, oracle_name, max_age, buyback_hash, grace_window_ms)`:
  `LoanDatum { owner, owner_addr, collateral_lovelace, debt_usdm, liq_threshold_bps, loan_id }`.
- **Buyback UTxO** at `buyback_vault` (Grace Buyback): a liquidated loan's whole
  collateral, `BuybackDatum { owner, owner_addr, liquidator, liquidator_addr, price_lovelace, deadline, loan_id }`.
- **Escrow UTxO** at `save_escrow(vault_hash)` (pay per save): funded by the owner,
  `EscrowDatum { owner, policy_settings_policy, policy_settings_name, fee_per_save }`.

Why the rule hashes live in global Settings: the rules need the vault hash (to find
the vault input), so the vault can't take the rule hashes as parameters without
a cycle. The vault reads `params.rules` instead, and the global Settings delay
governs any change to that list.

## Health arithmetic (integer, `lib/shield/math.ak`)

- `health_bps = collateral · price_e6 · threshold_bps / (1e6 · debt)` (10000 = 1.0).
- `need = ceil((target · debt · 1e6 − collateral · price · threshold) / (price · threshold))`.
- `within_need(amount, need) ⇔ amount · 100 ≤ need · 102 + 99`, i.e. 2% slippage, rounded up.

## Validators

### `shield_vault.spend`
- `OwnerSpend`: `is_authorized(policy.owner)`. Reads only the policy reference
  input, never the global Settings, so it works while agent actions are paused
  or even if the global Settings is broken.
- `Save { action, actor, cont_ix, fee_ix, treasury_ix, decision_hash }`:
  1. exactly one input at the vault script, and it is this one;
  2. `!global.pause_agent_actions`; all four `global.rules` present as withdrawals;
  3. continuation at the same address, same policy binding, no reference script;
  4. value conservation: every non-ADA asset unchanged, lovelace decreased by
     exactly `amount + agent_fee + protocol_fee` (fees only on TopUp);
  5. the agent fee output pays the actor's credential `≥ fee`; the protocol
     fee output pays `global.treasury` `≥ fee`.

### Rule scripts (withdraw-0, params `vault_hash, global_policy, global_name`)
Each finds the single vault input and its `Save` redeemer in `tx.redeemers`,
and reads the policy, global Settings and (where needed) the oracle from
reference inputs. Every rule has a `publish` handler that accepts only
`RegisterCredential` (`contracts_library/withdraw_zero`), so its stake
credential can be registered once and never deregistered.

| Rule | TopUp | ReturnToOwner |
|---|---|---|
| `rule_direction` | position ∈ `policy.positions`; market ∈ `approved_markets`; kind = LendingLoan; position input at `pos_in_ix` sits at `market`, its datum `owner = policy.owner`, `loan_id = position_id`; output `pos_out_ix` at the same address with datum = input datum with `collateral += amount` and lovelace `+= amount` exactly | output `out_ix` to `policy.owner_addr` with `≥ amount` |
| `rule_need_bound` | fresh oracle; current health `< trigger`; `amount ≤ need·1.02`; `amount ≤ max_per_save`; health after `≥ target`, unless the amount hits `max_per_save` or the daily cap (partial save) | passes |
| `rule_rate_limit` | `last_save_at = 0` or `lower ≥ last_save_at + cooldown`; day rollover at `day_start + 24h`; `spent + amount ≤ max_per_day`; continuation datum records `last_save_at = upper`, the new `spent_today` and `day_start` | continuation datum unchanged |
| `rule_session` | Agent: signed by `policy.agent` and `upper < agent_expires_at`. Keeper: listed (or list empty), signed, fresh oracle, `lower ≥ max(last_save_at, oracle.updated_at) + keeper_grace_ms` | Agent only |

Time: both validity bounds must be finite and at most 1 hour apart. Bounds that
must hold "at any time in the window" use the worse bound: `upper` for expiry and
oracle age, `lower` for cooldown and grace.

### Mock markets
- `mock_lending`: one loan input per tx. `AddCollateral { out_ix }` (anyone; the
  datum is unchanged except collateral, which grows exactly by the lovelace added);
  `Withdraw` (owner); `Liquidate { out_ix, liquidator, liquidator_addr }` (anyone,
  fresh oracle, health `< 1.0`). A liquidation never pays the liquidator directly:
  output `out_ix` must hold all the collateral at `buyback_vault`, with a datum the
  market recomputes itself: the loan's owner fields, `price_lovelace =
  ceil(debt_usdm · 10⁶ / price_e6 · 1.05)` (debt value + 5% bonus) and `deadline =
  upper + grace_window_ms`. (The buyback script can't see how its output was made,
  so this check lives in the market.)

### `buyback_vault.spend` (Grace Buyback)
One buyback input per tx (one payment can't settle two).
- `Exercise { pay_ix }`: `upper ≤ deadline`, owner authorized, output `pay_ix`
  pays `liquidator_addr` at least `price_lovelace`. The owner keeps the
  collateral minus the price: their equity above the debt.
- `Claim`: `lower > deadline`, liquidator authorized.

### `save_escrow.spend` (pay per save)
- `Payout { pay_ix, cont_ix }`: exactly one escrow input and one `shield_vault`
  input; the vault input is spent with a `Save` redeemer and its datum names the
  escrow's policy Settings instance (so a save on another vault, even a dust vault
  the agent controls, can't unlock it). The payee is the Save's actor: the keeper
  credential from `KeeperActor`, or `policy.agent` read from the owner's policy
  Settings reference input. Output `pay_ix`'s payment credential is the payee and
  holds `≥ fee_per_save`; output `cont_ix` keeps the address, the datum and
  `≥ value − fee_per_save`. The vault and its 4 rules run in the same tx, so the
  save itself is fully checked. Rules read outputs by index, so the extra outputs
  don't affect them.
- `Refund`: owner authorized.
With an escrow, the demo policy sets `save_fee_bps = 0`: the agent is paid a flat
fee per successful save from the escrow, never a cut of the reserve.
- `mock_oracle`: `Update { out_ix }` signed by the operator keeps the NFT at the
  same address; `Close` signed by the operator.
- `one_shot`: one-shot NFT mint (oracle NFT).

## Transactions

| Tx | Spends | References | Outputs | Other |
|---|---|---|---|---|
| Deploy 1 | operator seed | – | oracle UTxO + NFT | mint `one_shot` |
| Deploy 2 | operator seed | – | global Settings UTxO | Settings mint; 4 × stake registration (publish) |
| Open loan | owner | – | loan UTxO | – |
| Create shield | owner seed | – | policy Settings UTxO, vault UTxO | Settings mint |
| Save (TopUp) | vault (Save), loan (AddCollateral) | global, policy, oracle, 6 reference scripts | loan', vault', fee, treasury | 4 × withdraw-0; signer = actor; validity ≤ 10 min; metadata 674 `{decision hash, model, reason}` |
| Save (Return) | vault (Save) | global, policy, oracle | owner, vault' | 4 × withdraw-0; signer = agent |
| Save + escrow | as Save (TopUp), plus escrow (Payout) | as Save | as Save, plus actor fee, escrow' | – |
| Owner withdraw | vault (OwnerSpend) | policy | anything | signer = owner |
| Liquidate | loan (Liquidate) | oracle | buyback UTxO (all collateral) | validity ≤ 1 h |
| Buyback exercise | buyback (Exercise) | – | liquidator ≥ price, rest to owner | signer = owner; upper ≤ deadline |
| Buyback claim | buyback (Claim) | – | anything | signer = liquidator; lower > deadline |
| Fund / refund escrow | owner / escrow (Refund) | – | escrow / anything | refund: signer = owner |
| Propose / apply policy | policy Settings | – | policy Settings' | contracts-library Settings, owner key, delay |

Deployment also parks the vault, the four rules, the lending and escrow scripts as
**reference scripts** (at the one-shot policy's address, which can never be
spent): with inline scripts a Save would be about 20 KB, over the 16 KB limit.

## Invariants (tested in `on-chain/lib/shield/scenarios.ak`)

- **I1** Under any `Save`, vault value leaves only to: the owner's own position
  (by exactly `amount`), `policy.owner_addr`, capped fees, and the continuation.
- **I2** A save never exceeds `min(need·1.02, max_per_save, max_per_day − spent_today)`.
- **I3** An expired agent key can't act; a keeper can't act before the grace period.
- **I4** The owner can always withdraw (`OwnerSpend`), even when paused.
- **I5** Policy changes only via the Settings propose → delay → apply cycle
  (enforced by the contracts-library Settings validator).

## Threat model

| Threat | Mitigation |
|---|---|
| Prompt injection / stolen agent key tries to drain | `rule_direction` + value conservation: the most a compromised agent can do is move the owner's money into the owner's own loan |
| Agent over-reacts or is manipulated into dumping the reserve | `rule_need_bound` (oracle-computed need), per-save and daily caps, cooldown |
| Oracle manipulation to trigger saves | Freshness; any damage is bounded to "moved into the owner's own position" |
| Agent offline | Keeper fallback after the grace period |
| Keeper acts early | Grace rule; keepers face the same bounds as the agent and can't use ReturnToOwner |
| Attacker rushes the owner into loosening the policy | Settings apply delay |
| Forged position with `owner = victim` | It only ever receives the victim's own money, and only the owner can withdraw from an approved market. **The approved market's owner-only withdraw is the trust anchor**, which is why markets must be on the governed `approved_markets` list |
| Attacker funds the position themselves and takes the vault's ADA elsewhere | Net effect equals a legitimate save: the victim's loan gains exactly `amount` and the vault loses exactly `amount` (+ capped fees) |
| Fee siphon | Fees in bps of the moved amount, only on TopUp, paid to the actor's own credential / the treasury |
| Double satisfaction | One vault input and one loan input per tx |
| Owner locked out | `OwnerSpend` never reads the global Settings |
| Dust vault naming the victim's policy, to distract the agent | Off-chain: the agent always picks the largest vault UTxO bound to the policy; a dust vault holds only the griefer's money |

**Honest limits.** Adding collateral is not risk-free: if the price keeps
falling, the added collateral can be liquidated too. That's a choice the owner
makes in the policy. Markets are mocks; each real protocol needs its own adapter.
The keeper grace uses the oracle's publish time as the "agent silent since"
signal (P0); an on-chain alert UTxO would be stronger (P1).
