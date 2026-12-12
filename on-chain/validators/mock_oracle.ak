//// Mock price oracle: an NFT-marked UTxO holding `OracleDatum`, updated by a
//// single operator key. For demos only.

use aiken/crypto.{VerificationKeyHash}
use aiken/collection/list
use cardano/assets
use cardano/transaction.{InlineDatum, OutputReference, Transaction, find_input}
use shield/types.{OracleDatum}

pub type OracleRedeemer {
  Update { out_ix: Int }
  Close
}

validator mock_oracle(operator: VerificationKeyHash) {
  spend(
    _d: Option<OracleDatum>,
    redeemer: OracleRedeemer,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    let signed = list.has(tx.extra_signatories, operator)
    when redeemer is {
      Update { out_ix } -> {
        expect Some(own) = find_input(tx.inputs, own_ref)
        expect Some(out) = list.at(tx.outputs, out_ix)
        expect InlineDatum(raw) = out.datum
        expect new: OracleDatum = raw
        and {
          signed,
          out.address == own.output.address,
          assets.match(out.value, own.output.value, >=),
          new.price_e6 > 0,
        }
      }
      Close -> signed
    }
  }

  else(_) {
    fail
  }
}

