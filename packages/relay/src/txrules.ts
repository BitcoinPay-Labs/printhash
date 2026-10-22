// SPEC §4.1・§5・§7.2 のバイト単位の規則。厳格な生 Tx の解析（EF 拒否・最短 varint・再直列化の一致）、
// データ出力、マーカーと P2PKH の検査、厳格なフラグでのスクリプト実行

import { LockingScript, Spend, UnlockingScript } from "@bsv/sdk"
import {
    bytesEqual,
    concatBytes,
    encodeDataOutputScript,
    isExtendedFormat,
    isValidCompressedPubKey,
    MARKER_SCRIPT_LENGTH,
    type ParsedTx,
    parseDataOutputScript,
    parseMarkerLockingScript,
    parseMarkerUnlockingScript,
    parseRawTx,
    serializeTx,
    serializeTxOut,
    sha256,
    type TxIn,
    type TxOut,
    type TxSkeleton,
    toHex,
} from "@printhash/bsc"
import { ErrorCode, RelayError } from "@printhash/error"
import { displayTxid, type Outpoint, outpointKey } from "./util"

export const FINAL_SEQUENCE = 0xffffffff
export const MAGIC = Uint8Array.of(0x42, 0x53, 0x47, 0x4e) // "BSGN"
export const PAYLOAD_VERSION = 0x01
export const KIND_CONTRACT = 0x01
export const KIND_RESPONSE = 0x02
export const MIN_PAYLOAD_LEN = 6
/** 先頭から iv まで */
export const CONTRACT_HEADER_LEN = 4 + 1 + 1 + 16 + 33 + 48 + 48 + 12
export const RESPONSE_HEADER_LEN = 4 + 1 + 1 + 32 + 12
export const GCM_TAG_LEN = 16
export const MIN_CONTRACT_PAYLOAD = CONTRACT_HEADER_LEN + GCM_TAG_LEN
export const MIN_RESPONSE_PAYLOAD = RESPONSE_HEADER_LEN + GCM_TAG_LEN
export const SIGHASH_SINGLE_ACP_FORKID = 0xc3

/**
 * go-sdk の WithForkID()・WithAfterGenesis()・WithFlags(VerifyMinimalData|VerifyLowS|VerifyDERSignatures|
 * StrictMultiSig|VerifyNullFail|VerifySigPushOnly|VerifyCleanStack|Bip16)（SPEC §7.2）に当たる @bsv/sdk の Spend のフラグ。
 * StrictMultiSig は NULLDUMMY、WithForkID は SIGHASH_FORKID（go-sdk は同時に STRICTENC を立てる）、
 * WithAfterGenesis は UTXO_AFTER_GENESIS、Bip16 は P2SH（Genesis 後は評価されない点も go-sdk と同じ）
 */
export const STRICT_VERIFY_FLAGS: readonly string[] = [
    "UTXO_AFTER_GENESIS",
    "SIGHASH_FORKID",
    "STRICTENC",
    "MINIMALDATA",
    "LOW_S",
    "DERSIG",
    "NULLDUMMY",
    "NULLFAIL",
    "SIGPUSHONLY",
    "CLEANSTACK",
    "P2SH",
]

export class TxRuleError extends Error {
    constructor(message: string) {
        super(message)
        this.name = "TxRuleError"
    }
}

function badShape(message: string): RelayError {
    return new RelayError(ErrorCode.BadShape, message)
}

export function isEF(raw: Uint8Array): boolean {
    return isExtendedFormat(raw)
}

/** 標準の直列化だけを受け付ける厳格な解析。失敗は TxRuleError */
export function parseStrict(raw: Uint8Array): ParsedTx {
    if (isEF(raw)) throw new TxRuleError("extended format transactions are not accepted")
    const r = parseRawTx(raw)
    if (!r.ok) throw new TxRuleError(`malformed transaction serialisation: ${r.error.message}`)
    return r.value
}

export function tryParseStrict(raw: Uint8Array): ParsedTx | null {
    try {
        return parseStrict(raw)
    } catch {
        return null
    }
}

export function txidHex(raw: Uint8Array): string {
    return parseTxidOf(raw)
}

function parseTxidOf(raw: Uint8Array): string {
    // reverse(H2(raw))
    return displayTxid(sha256(sha256(raw)))
}

/** nVersion = 1、nLockTime = 0、全入力 nSequence = 0xFFFFFFFF（SPEC §5） */
export function checkFixedFields(tx: TxSkeleton): string | null {
    if (tx.version !== 1) return `nVersion must be 1 (got ${tx.version})`
    if (tx.lockTime !== 0) return `nLockTime must be 0 (got ${tx.lockTime})`
    for (let i = 0; i < tx.inputs.length; i++) {
        if (tx.inputs[i]!.sequence !== FINAL_SEQUENCE) return `input ${i} nSequence must be 0xFFFFFFFF`
    }
    return null
}

export function inputOutpoint(input: TxIn): Outpoint {
    return { txid: displayTxid(input.prevTxid), vout: input.prevVout }
}

export function inputOutpointKey(input: TxIn): string {
    const o = inputOutpoint(input)
    return outpointKey(o.txid, o.vout)
}

/** META.anchor の並び: txid(32, 内部順) || u32le vout */
export function outpointBytes(input: TxIn): Uint8Array {
    const v = input.prevVout
    return concatBytes(input.prevTxid, Uint8Array.of(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff))
}

/** `00 6a <最短の push 1 個>`（SPEC §4.1）。push はスクリプトの末尾までちょうど続く */
export function parseDataOutput(script: Uint8Array): Uint8Array | null {
    return parseDataOutputScript(script)
}

export function buildDataOutput(payload: Uint8Array): Uint8Array {
    return encodeDataOutputScript(payload)
}

/** "BSGN" || 01 || kind と、固定ヘッダーと AEAD タグの最小長 */
export function checkPayloadHeader(p: Uint8Array, kind: number): string | null {
    if (p.length < 6 || !bytesEqual(p.subarray(0, 4), MAGIC) || p[4] !== PAYLOAD_VERSION || p[5] !== kind) {
        return `payload does not start with BSGN 01 ${kind.toString(16).padStart(2, "0")}`
    }
    const min = kind === KIND_RESPONSE ? MIN_RESPONSE_PAYLOAD : MIN_CONTRACT_PAYLOAD
    if (p.length < min) return `payload shorter than its fixed header (${p.length} < ${min})`
    return null
}

/** 33 バイト・02/03・x < p・曲線上・再符号化が一致 */
export function validCompressedPubKey(b: Uint8Array): boolean {
    return isValidCompressedPubKey(b)
}

/** `OP_1 <33B> <33B> OP_2 OP_CHECKMULTISIG`、2 鍵は昇順（したがって相異なる）で有効な点 */
export function parseMarker(s: Uint8Array): { m1: Uint8Array; m2: Uint8Array } | string {
    if (s.length !== MARKER_SCRIPT_LENGTH) return "marker script must be 71 bytes"
    if (s[0] !== 0x51 || s[1] !== 0x21 || s[35] !== 0x21 || s[69] !== 0x52 || s[70] !== 0xae)
        return "marker script is not 1-of-2 bare multisig"
    const m1 = s.subarray(2, 35)
    const m2 = s.subarray(36, 69)
    for (let i = 0; i < 33; i++) {
        if (m1[i]! < m2[i]!) break
        if (m1[i]! > m2[i]! || i === 32) return "marker keys must be strictly ascending"
    }
    if (parseMarkerLockingScript(s) === null) return "marker keys must be valid compressed points"
    return { m1: m1.slice(), m2: m2.slice() }
}

/** ちょうど `00 L sig`（0x09 ≤ L ≤ 0x49、sig の末尾 0xC3） */
export function parseMarkerUnlock(s: Uint8Array): Uint8Array | string {
    if (s.length < 2 || s[0] !== 0x00) return "unlocking script must start with OP_0"
    const l = s[1]!
    if (l < 0x09 || l > 0x49) return "signature push length out of range"
    if (s.length !== 2 + l) return "unlocking script must be exactly OP_0 <sig>"
    const sig = parseMarkerUnlockingScript(s, true)
    if (sig === null) return "signature must use SIGHASH_SINGLE|ANYONECANPAY|FORKID (0xC3)"
    return sig
}

/** `<push sig> <push 33B pubkey>`（直接 push） */
export function parseP2PKHUnlock(s: Uint8Array): { sig: Uint8Array; pub: Uint8Array } | null {
    if (s.length < 2) return null
    const l = s[0]!
    if (l < 0x09 || l > 0x49 || s.length < 1 + l + 1) return null
    const sig = s.subarray(1, 1 + l)
    const rest = s.subarray(1 + l)
    if (rest.length !== 34 || rest[0] !== 0x21) return null
    return { sig: sig.slice(), pub: rest.slice(1) }
}

export function isP2PKH(s: Uint8Array): boolean {
    return s.length === 25 && s[0] === 0x76 && s[1] === 0xa9 && s[2] === 0x14 && s[23] === 0x88 && s[24] === 0xac
}

/** 検査済みの Tx1（POST /v1/contracts） */
export interface ContractTx {
    readonly tx: ParsedTx
    readonly raw: Uint8Array
    /** 未署名のクライアント Tx の txid（参考） */
    readonly txid: string
    readonly anchor: Outpoint
    readonly payload: Uint8Array
    /** "C" || hex(H(vout0.lockingScript)) */
    readonly idemKey: string
    /** hex(H(anchor36 || vout0 || vout1))。リレーが足す入出力に関係なくクライアントの部分を表す */
    readonly clientPartHash: string
}

/** 検査済みの Tx2（POST /v1/responses） */
export interface ResponseTx {
    readonly tx: ParsedTx
    readonly raw: Uint8Array
    readonly txid: string
    /** vin0 の出力点（= txid1:1） */
    readonly marker: Outpoint
    /** 内部順 */
    readonly contractTxid: Uint8Array
    readonly payload: Uint8Array
    /** "R" || txid1:1 */
    readonly idemKey: string
    /** hex(H(vin0.unlockingScript || vout0.lockingScript)) */
    readonly clientPartHash: string
}

function parseCommon(raw: Uint8Array): ParsedTx {
    if (raw.length === 0) throw badShape("rawTx is empty")
    if (isEF(raw)) throw badShape("extended format (EF) transactions are not accepted")
    let tx: ParsedTx
    try {
        tx = parseStrict(raw)
    } catch (e) {
        throw badShape(e instanceof Error ? e.message : "malformed transaction serialisation")
    }
    const fixed = checkFixedFields(tx)
    if (fixed !== null) throw badShape(fixed)
    return tx
}

function dataPayload(o: TxOut, maxPayload: number, kind: number): Uint8Array {
    if (o.satoshis !== 0) throw badShape("data output must carry 0 satoshis")
    const p = parseDataOutput(o.lockingScript)
    if (p === null) throw badShape("not a canonical data output")
    if (p.length > maxPayload)
        throw new RelayError(ErrorCode.TooLarge, `payload is ${p.length} bytes (max ${maxPayload})`)
    const h = checkPayloadHeader(p, kind)
    if (h !== null) throw badShape(h)
    return p
}

function sha256Hex(...parts: Uint8Array[]): string {
    return toHex(sha256(concatBytes(...parts)))
}

export function contractIdemKey(vout0Script: Uint8Array): string {
    return `C${sha256Hex(vout0Script)}`
}

export function responseIdemKey(marker: Outpoint): string {
    return `R${outpointKey(marker.txid, marker.vout)}`
}

/** /v1/contracts の形の規則（予約の照合はリレーの状態が要るので別） */
export function validateContract(raw: Uint8Array, maxPayload: number): ContractTx {
    const tx = parseCommon(raw)
    if (tx.inputs.length !== 1 || tx.outputs.length !== 2) {
        throw badShape(`Tx1 must have exactly 1 input and 2 outputs (got ${tx.inputs.length}/${tx.outputs.length})`)
    }
    const in0 = tx.inputs[0]!
    if (in0.unlockingScript.length !== 0) throw badShape("Tx1 vin0 unlocking script must be empty")
    const out0 = tx.outputs[0]!
    const out1 = tx.outputs[1]!
    const payload = dataPayload(out0, maxPayload, KIND_CONTRACT)
    if (out1.satoshis !== 1) throw badShape("Tx1 vout1 must carry exactly 1 satoshi")
    const m = parseMarker(out1.lockingScript)
    if (typeof m === "string") throw badShape(`Tx1 vout1: ${m}`)
    return {
        tx,
        raw,
        txid: tx.txidHex,
        anchor: inputOutpoint(in0),
        payload,
        idemKey: contractIdemKey(out0.lockingScript),
        clientPartHash: sha256Hex(outpointBytes(in0), serializeTxOut(out0), serializeTxOut(out1)),
    }
}

/** /v1/responses の形の規則（親とスクリプトの検査は別） */
export function validateResponse(raw: Uint8Array, maxPayload: number): ResponseTx {
    const tx = parseCommon(raw)
    if (tx.inputs.length !== 1 || tx.outputs.length !== 1) {
        throw badShape(`Tx2 must have exactly 1 input and 1 output (got ${tx.inputs.length}/${tx.outputs.length})`)
    }
    const in0 = tx.inputs[0]!
    const unlock = in0.unlockingScript
    const mu = parseMarkerUnlock(unlock)
    if (typeof mu === "string") throw badShape(`Tx2 vin0: ${mu}`)
    const marker = inputOutpoint(in0)
    if (marker.vout !== 1) throw badShape("Tx2 vin0 must spend output 1 of the contract transaction")
    const out0 = tx.outputs[0]!
    const payload = dataPayload(out0, maxPayload, KIND_RESPONSE)
    const ctxid = payload.slice(6, 38)
    if (!bytesEqual(ctxid, in0.prevTxid))
        throw badShape("Payload_R contractTxid does not match the spent contract transaction")
    return {
        tx,
        raw,
        txid: tx.txidHex,
        marker,
        contractTxid: ctxid,
        payload,
        idemKey: responseIdemKey(marker),
        clientPartHash: sha256Hex(unlock, out0.lockingScript),
    }
}

/** 任意の Tx の入力 i と出力 i からクライアント部分のハッシュを作る（上流で見つけた使用 Tx 用） */
export function responseClientPartHash(tx: TxSkeleton, i: number): string | null {
    if (i < 0 || i >= tx.inputs.length || i >= tx.outputs.length) return null
    return sha256Hex(tx.inputs[i]!.unlockingScript, tx.outputs[i]!.lockingScript)
}

export const PARENT_NOT_OURS = "parent contract transaction was not sponsored by this relay"

/**
 * 取得した親 Tx1 の検査。txid との対応、vout0 の契約ペイロード、vout1 の 1 sat マーカー、
 * vin0 がリレーのスポンサー鍵で署名した P2PKH の使用であること
 */
export function validateParent(parentRaw: Uint8Array, expectedTxid: string, sponsorPub33: Uint8Array): ParsedTx {
    if (txidHex(parentRaw) !== expectedTxid.toLowerCase()) {
        throw new RelayError(ErrorCode.Upstream, "parent transaction bytes do not hash to the requested txid")
    }
    let tx: ParsedTx
    try {
        tx = parseStrict(parentRaw)
    } catch (e) {
        throw badShape(`parent transaction: ${e instanceof Error ? e.message : "malformed"}`)
    }
    if (tx.outputs.length < 2 || tx.inputs.length < 1) throw badShape("parent is not a contract transaction")
    const o0 = tx.outputs[0]!
    const o1 = tx.outputs[1]!
    if (o0.satoshis !== 0) throw badShape("parent vout0 is not a contract payload")
    const p = parseDataOutput(o0.lockingScript)
    if (p === null || checkPayloadHeader(p, KIND_CONTRACT) !== null)
        throw badShape("parent vout0 is not a contract payload")
    if (o1.satoshis !== 1) throw badShape("parent vout1 is not a 1-satoshi marker")
    const m = parseMarker(o1.lockingScript)
    if (typeof m === "string") throw badShape(`parent vout1 is not a marker: ${m}`)
    const u = parseP2PKHUnlock(tx.inputs[0]!.unlockingScript)
    if (u === null || !bytesEqual(u.pub, sponsorPub33)) throw badShape(PARENT_NOT_OURS)
    return tx
}

export interface PrevOut {
    readonly satoshis: number
    readonly lockingScript: Uint8Array
}

// 生バイトを保ったまま渡す（再直列化で形が変わらないように）
function lockingOf(b: Uint8Array): LockingScript {
    return new LockingScript([], b.slice(), undefined, false)
}

function sdkInput(i: TxIn): { sourceTXID: string; sourceOutputIndex: number; sequence: number } {
    return { sourceTXID: displayTxid(i.prevTxid), sourceOutputIndex: i.prevVout, sequence: i.sequence }
}

/**
 * 入力 idx を prevOut に対して厳格なフラグで実行する。失敗は TxRuleError。
 * 他の入力の元の出力は使わない（BIP143 の前像は自分の金額だけを使う）
 */
export function verifyInput(tx: TxSkeleton, idx: number, prevOut: PrevOut): void {
    const input = tx.inputs[idx]
    if (input === undefined) throw new TxRuleError(`input ${idx} out of range`)
    try {
        const spend = new Spend({
            sourceTXID: displayTxid(input.prevTxid),
            sourceOutputIndex: input.prevVout,
            sourceSatoshis: prevOut.satoshis,
            lockingScript: lockingOf(prevOut.lockingScript),
            transactionVersion: tx.version,
            otherInputs: tx.inputs.filter((_, i) => i !== idx).map(sdkInput),
            outputs: tx.outputs.map((o) => ({
                satoshis: o.satoshis,
                lockingScript: lockingOf(o.lockingScript),
            })),
            inputIndex: idx,
            unlockingScript: new UnlockingScript([], input.unlockingScript.slice(), undefined, false),
            inputSequence: input.sequence,
            lockTime: tx.lockTime,
            verifyFlags: [...STRICT_VERIFY_FLAGS],
        })
        if (!spend.validate()) throw new TxRuleError(`input ${idx}: script evaluated to false`)
    } catch (e) {
        if (e instanceof TxRuleError) throw e
        throw new TxRuleError(`input ${idx}: ${e instanceof Error ? e.message : String(e)}`)
    }
}

/** 全入力を、それぞれの元の出力に対して検証する */
export function verifyAllInputs(tx: TxSkeleton, prevOuts: readonly PrevOut[]): void {
    if (prevOuts.length !== tx.inputs.length) throw new TxRuleError("source outputs do not match the inputs")
    for (let i = 0; i < tx.inputs.length; i++) verifyInput(tx, i, prevOuts[i]!)
}

export function serialize(tx: TxSkeleton): Uint8Array {
    return serializeTx(tx)
}

function varint(n: number): Uint8Array {
    if (n < 0xfd) return Uint8Array.of(n)
    if (n <= 0xffff) return Uint8Array.of(0xfd, n & 0xff, n >>> 8)
    return Uint8Array.of(0xfe, n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff)
}

function u32(n: number): Uint8Array {
    return Uint8Array.of(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff)
}

function u64(n: number): Uint8Array {
    return concatBytes(u32(n % 0x100000000), u32(Math.floor(n / 0x100000000)))
}

/** EF（BRC-30）の直列化。全入力に元の出力が要る（ARC へ送る本文） */
export function buildEF(tx: TxSkeleton, prevOuts: readonly PrevOut[]): Uint8Array {
    if (prevOuts.length !== tx.inputs.length) throw new TxRuleError("every input needs its source output for EF")
    const parts: Uint8Array[] = [u32(tx.version), Uint8Array.of(0, 0, 0, 0, 0, 0xef), varint(tx.inputs.length)]
    tx.inputs.forEach((i, k) => {
        const p = prevOuts[k]!
        parts.push(i.prevTxid, u32(i.prevVout), varint(i.unlockingScript.length), i.unlockingScript, u32(i.sequence))
        parts.push(u64(p.satoshis), varint(p.lockingScript.length), p.lockingScript)
    })
    parts.push(varint(tx.outputs.length))
    for (const o of tx.outputs) parts.push(serializeTxOut(o))
    parts.push(u32(tx.lockTime))
    return concatBytes(...parts)
}
