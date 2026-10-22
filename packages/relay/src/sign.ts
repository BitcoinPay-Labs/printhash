// スポンサー入力の SIGHASH_ALL|FORKID 署名（P2PKH）

import { Hash, LockingScript, TransactionSignature } from "@bsv/sdk"
import { concatBytes, type TxSkeleton } from "@printhash/bsc"
import type { SponsorKey } from "./keys"
import type { PrevOut } from "./txrules"
import { displayTxid } from "./util"

export const SIGHASH_ALL_FORKID = 0x41

function lockingOf(b: Uint8Array): LockingScript {
    return new LockingScript([], b.slice(), undefined, false)
}

function pushData(b: Uint8Array): Uint8Array {
    if (b.length > 0x4b) throw new RangeError("push too long for a direct push")
    return concatBytes(Uint8Array.of(b.length), b)
}

/** BIP143/FORKID の前像（sighash 0x41） */
export function allForkIdPreimage(tx: TxSkeleton, idx: number, prev: PrevOut): Uint8Array {
    const input = tx.inputs[idx]
    if (input === undefined) throw new RangeError(`input ${idx} out of range`)
    const pre = TransactionSignature.format({
        sourceTXID: displayTxid(input.prevTxid),
        sourceOutputIndex: input.prevVout,
        sourceSatoshis: prev.satoshis,
        transactionVersion: tx.version,
        otherInputs: tx.inputs
            .filter((_, i) => i !== idx)
            .map((i) => ({ sourceTXID: displayTxid(i.prevTxid), sourceOutputIndex: i.prevVout, sequence: i.sequence })),
        outputs: tx.outputs.map((o) => ({ satoshis: o.satoshis, lockingScript: lockingOf(o.lockingScript) })),
        inputIndex: idx,
        subscript: lockingOf(prev.lockingScript),
        inputSequence: input.sequence,
        lockTime: tx.lockTime,
        scope: SIGHASH_ALL_FORKID,
    })
    return Uint8Array.from(pre)
}

/** `<sig||0x41> <pub33>`。ECDSA は z = H2(前像)、RFC 6979、low-S */
export function p2pkhUnlockingScript(tx: TxSkeleton, idx: number, prev: PrevOut, key: SponsorKey): Uint8Array {
    const pre = allForkIdPreimage(tx, idx, prev)
    const sig = key.priv.sign(Hash.sha256(Array.from(pre)))
    const der = Uint8Array.from(sig.toDER() as number[])
    return concatBytes(pushData(concatBytes(der, Uint8Array.of(SIGHASH_ALL_FORKID))), pushData(key.pub33))
}
