//// Agent Shield — shared on-chain types.

use aiken/crypto.{ScriptHash}
use cardano/address.{Address, Credential}
use cardano/assets.{AssetName, PolicyId}

// ------------------------------- Global settings -----------------------------

/// Protocol-wide parameters, stored in a contracts-library Settings UTxO.
pub type ShieldGlobalParams {
  /// Pauses agent / keeper saves. Owner actions are never paused.
  pause_agent_actions: Bool,
  /// Max age of the oracle price (ms) relative to the tx upper bound.
  max_oracle_age_ms: Int,
  /// Protocol fee on each save, in bps of the moved amount.
  protocol_fee_bps: Int,
  /// Where the protocol fee goes.
  treasury: Address,
  /// Script hashes of supported position validators (adapters).
  approved_markets: List<ScriptHash>,
  /// The oracle UTxO is the reference input holding this NFT.
  oracle_policy: PolicyId,
  oracle_name: AssetName,
  /// The four rule scripts every Save must invoke as withdraw-0:
  /// direction, need bound, rate limit, session. Held here (not as vault
  /// parameters) so the vault hash and rule hashes don't depend on each other.
  rules: List<ScriptHash>,
}

/// Single-field record: the shape `settings_typed` requires (`Constr 0 [_]`).
pub type ShieldGlobal {
  params: ShieldGlobalParams,
}

// ------------------------------- Per-user policy -----------------------------

pub type PositionKind {
  LendingLoan
  PerpsMargin
  CdpVault
}

pub type PositionRef {
  /// Script hash of the position validator (must be an approved market).
  market: ScriptHash,
  position_id: ByteArray,
  kind: PositionKind,
}

pub type ShieldPolicy {
  owner: Credential,
  owner_addr: Address,
  positions: List<PositionRef>,
  /// Restore health to this (bps; 15000 = 1.5).
  target_health_bps: Int,
  /// Act only below this (bps; 12000 = 1.2).
  trigger_health_bps: Int,
  max_per_save: Int,
  max_per_day: Int,
  cooldown_ms: Int,
  /// The agent's session credential.
  agent: Credential,
  agent_expires_at: Int,
  /// Fallback keepers; empty = anyone.
  keepers: List<Credential>,
  /// Keepers may act only once the current (unhealthy) oracle price has been
  /// published for this long without a save.
  keeper_grace_ms: Int,
  /// Paid to the actor per successful save, bps of the moved amount.
  save_fee_bps: Int,
}

/// Single-field record for the per-user Settings instance.
pub type ShieldPolicySettings {
  policy: ShieldPolicy,
}

// ----------------------------------- Vault -----------------------------------

pub type VaultDatum {
  /// Identity of the user's own Settings instance (its NFT).
  policy_settings_policy: PolicyId,
  policy_settings_name: AssetName,
  /// Upper bound of the last save's validity range (0 = never).
  last_save_at: Int,
  spent_today: Int,
  day_start: Int,
}

pub type Actor {
  /// The policy's agent session key.
  AgentActor
  /// A fallback keeper, identified by its credential.
  KeeperActor { keeper: Credential }
}

pub type SaveAction {
  /// Add `amount` lovelace of collateral to an own position.
  TopUp { position: PositionRef, amount: Int, pos_in_ix: Int, pos_out_ix: Int }
  /// Send `amount` lovelace back to the policy owner (agent only, no fee).
  ReturnToOwner { amount: Int, out_ix: Int }
}

pub type VaultRedeemer {
  /// The owner can do anything: the escape hatch, never paused.
  OwnerSpend
  Save {
    action: SaveAction,
    actor: Actor,
    /// Vault continuation output.
    cont_ix: Int,
    /// Output paying the actor's fee (ignored when the fee is 0).
    fee_ix: Int,
    /// Output paying the protocol fee (ignored when it is 0).
    treasury_ix: Int,
    /// Hash of the agent's off-chain decision record (action log).
    decision_hash: ByteArray,
  }
}

// ------------------------------ Mock markets ---------------------------------

/// Price of 1 ADA in micro-USD (USDM has 6 decimals): 450_000 = $0.45.
pub type OracleDatum {
  price_e6: Int,
  updated_at: Int,
}

pub type LoanDatum {
  owner: Credential,
  owner_addr: Address,
  collateral_lovelace: Int,
  /// Debt in USDM base units (6 decimals).
  debt_usdm: Int,
  /// Liquidation threshold, bps (8000 = 80%).
  liq_threshold_bps: Int,
  loan_id: ByteArray,
}

/// Grace Buyback: a liquidated loan's collateral, held for its former owner.
/// Until `deadline` only the owner may take it, by paying `price_lovelace`
/// (the debt's ADA value at liquidation, plus the liquidation bonus) to the
/// liquidator; after `deadline` the liquidator claims it.
pub type BuybackDatum {
  owner: Credential,
  owner_addr: Address,
  liquidator: Credential,
  liquidator_addr: Address,
  price_lovelace: Int,
  deadline: Int,
  loan_id: ByteArray,
}

pub type BuybackRedeemer {
  /// The owner buys the collateral back: `pay_ix` pays the liquidator.
  Exercise { pay_ix: Int }
  /// The deadline passed: the liquidator takes the collateral.
  Claim
}

/// Pay-per-save escrow: the owner pre-funds it; it pays `fee_per_save` to the
/// actor of a successful Save on *this owner's* vault (bound by the vault's
/// policy Settings identity), and nothing otherwise.
pub type EscrowDatum {
  owner: Credential,
  policy_settings_policy: PolicyId,
  policy_settings_name: AssetName,
  fee_per_save: Int,
}

pub type EscrowRedeemer {
  /// Pay the actor of the Save in this tx: `pay_ix` pays, `cont_ix` continues.
  Payout { pay_ix: Int, cont_ix: Int }
  /// The owner takes the escrow back.
  Refund
}
