// Web のクライアントと同じ形で Tx1/Tx2 を作る（SPEC §5）。テスト専用

import { randomBytes } from "node:crypto"
import { Hash, type PrivateKey } from "@bsv/sdk"
import {
    concatBytes,
    encodeDataOutputScript,
    markerLockingScript,
    privateKeyFromBytes,
    publicKeyOf,
    serializeTx,
    type TxIn,
    type TxOut,
    type TxSkeleton,
    toHex,
    tx2SighashPreimage,
} from "@printhash/bsc"
import { internalTxid, parseStrict } from "../src/index"

export function rand(n: number): Uint8Array {
    return new Uint8Array(randomBytes(n))
}

export function randPriv(): PrivateKey {
    for (;;) {
        const k = privateKeyFromBytes(rand(32))
        if (k) return k
    }
}

export interface Parties {
    readonly issuer: PrivateKey
    readonly counterparty: PrivateKey
    readonly n: Uint8Array
    readonly markI: PrivateKey
    readonly markC: PrivateKey
}

/** 当事者を作り、BRC-42 でマーカー鍵を導く（SPEC §2・§5.1） */
export function newParties(): Parties {
    const issuer = randPriv()
    const counterparty = randPriv()
    const n = rand(16)
    const nh = toHex(n)
    const markI = issuer.deriveChild(counterparty.toPublicKey(), `besign-v1-marker-issuer-${nh}`)
    const markC = counterparty.deriveChild(issuer.toPublicKey(), `besign-v1-marker-counterparty-${nh}`)
    return { issuer, counterparty, n, markI, markC }
}

export function markerScript(p: Parties): Uint8Array {
    return markerLockingScript(publicKeyOf(p.markI), publicKeyOf(p.markC))
}

/** 形として正しい Payload_C（暗号化はしない。リレーは平文を見ない） */
export function contractPayload(p: Parties, ctLen: number): Uint8Array {
    return concatBytes(
        new TextEncoder().encode("BSGN"),
        Uint8Array.of(0x01, 0x01),
        p.n,
        publicKeyOf(randPriv()),
        rand(48),
        rand(48),
        rand(12),
        rand(ctLen),
    )
}

/** txid1（内部順）に結び付いた Payload_R */
export function responsePayload(txid1Internal: Uint8Array, ctLen: number): Uint8Array {
    return concatBytes(
        new TextEncoder().encode("BSGN"),
        Uint8Array.of(0x01, 0x02),
        txid1Internal,
        rand(12),
        rand(ctLen),
    )
}

export function tx1Skeleton(
    anchorTxid: string,
    anchorVout: number,
    payload: Uint8Array,
    marker: Uint8Array,
): TxSkeleton {
    return {
        version: 1,
        inputs: [
            {
                prevTxid: internalTxid(anchorTxid),
                prevVout: anchorVout,
                unlockingScript: new Uint8Array(0),
                sequence: 0xffffffff,
            },
        ],
        outputs: [
            { satoshis: 0, lockingScript: encodeDataOutputScript(payload) },
            { satoshis: 1, lockingScript: marker },
        ],
        lockTime: 0,
    }
}

/** 未署名のクライアント Tx1 */
export function buildTx1(anchorTxid: string, anchorVout: number, payload: Uint8Array, marker: Uint8Array): Uint8Array {
    return serializeTx(tx1Skeleton(anchorTxid, anchorVout, payload, marker))
}

/** tx1:1 を markPriv の 0xC3 署名で使う Tx2 */
export function buildTx2(tx1Raw: Uint8Array, markPriv: PrivateKey, payload: Uint8Array): Uint8Array {
    const tx1 = parseStrict(tx1Raw)
    const dataOutput = { satoshis: 0, lockingScript: encodeDataOutputScript(payload) }
    const pre = tx2SighashPreimage({ txid1: tx1.txid, markerScript: tx1.outputs[1]!.lockingScript, dataOutput })
    const sig = markPriv.sign(Hash.sha256(Array.from(pre)))
    const der = concatBytes(Uint8Array.from(sig.toDER() as number[]), Uint8Array.of(0xc3))
    return serializeTx({
        version: 1,
        inputs: [
            {
                prevTxid: tx1.txid,
                prevVout: 1,
                unlockingScript: concatBytes(Uint8Array.of(0x00, der.length), der),
                sequence: 0xffffffff,
            },
        ],
        outputs: [dataOutput],
        lockTime: 0,
    })
}

export function hexToBytes(s: string): Uint8Array {
    const out = new Uint8Array(s.length / 2)
    for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(s.slice(i * 2, i * 2 + 2), 16)
    return out
}

type MIn = { -readonly [K in keyof TxIn]: TxIn[K] }
type MOut = { -readonly [K in keyof TxOut]: TxOut[K] }
export interface MTx {
    version: number
    inputs: MIn[]
    outputs: MOut[]
    lockTime: number
}

/** 生 Tx を読んで書き換え、直列化し直す */
export function edit(raw: Uint8Array, f: (tx: MTx) => void): Uint8Array {
    const p = parseStrict(raw)
    const tx: MTx = {
        version: p.version,
        inputs: p.inputs.map((i) => ({ ...i })),
        outputs: p.outputs.map((o) => ({ ...o })),
        lockTime: p.lockTime,
    }
    f(tx)
    return serializeTx(tx)
}
