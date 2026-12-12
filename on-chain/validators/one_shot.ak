//// One-shot NFT minting policy (oracle NFT). Unique because the
//// parameterised UTxO can only be spent once.

use aiken/collection/dict
use aiken/collection/list
use cardano/assets.{PolicyId}
use cardano/assets
use cardano/transaction.{OutputReference, Transaction}

validator one_shot(token_name: ByteArray, utxo_ref: OutputReference) {
  mint(_r: Data, policy_id: PolicyId, tx: Transaction) {
    expect [Pair(name, qty)] =
      dict.to_pairs(assets.tokens(tx.mint, policy_id))
    if qty > 0 {
      qty == 1 && name == token_name && list.any(
        tx.inputs,
        fn(i) { i.output_reference == utxo_ref },
      )
    } else {
      True
    }
  }

  else(_) {
    fail
  }
}
