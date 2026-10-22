// SPEC §4.1 data outputs, §5 transactions (Tx1 / Tx2, 0xC3 signature), §6 step 1
// shape checks, §7.1 client verification of relay POST responses.
//
// Raw transactions are parsed with a strict local parser (canonical varints, no
// trailing bytes, EF rejected) and re-serialised both locally and through
// @bsv/sdk; the bytes must be identical. Building uses @bsv/sdk 2.1.4
// `Transaction` objects with explicit scripts, and the Tx2 signature follows the
// SPEC reference implementation (`TransactionSignature.format` +
// `markPriv.sign(Hash.sha256(pre))`). Nothing here broadcasts.

import {
    Hash,
    LockingScript,
    type PrivateKey,
    type PublicKey,
    Signature,
    Transaction,
    type TransactionInput,
    type TransactionOutput,
    TransactionSignature,
    UnlockingScript,
} from "@bsv/sdk"
import { bytesEqual, concatBytes, fromHex, reverseBytes, toHex, txidHexToInternal } from "./codec/bytes"
import { encodeOutpoint } from "./codec/geometry"
import { err, ok, type Result } from "./codec/result"
import { sha256d } from "./crypto/hash"
import { bytesToBigInt, publicKeyFromBytes, publicKeyOf, SECP256K1_N } from "./crypto/keys"
import { parseMarkerLockingScript } from "./crypto/marker"
import { isStrictDerSignature } from "./crypto/sign"
import {
    type BscTxInspector,
    isPayloadCPrefix,
    isPayloadRPrefix,
    MAX_PAYLOAD_BYTES,
    MAX_RESPONSE_PAYLOAD_BYTES,
    PAYLOAD_C_HEADER_BYTES,
    PAYLOAD_R_HEADER_BYTES,
    parsePayloadRHeader,
} from "./envelope"
import type { Outpoint, PubKey33 } from "./model"

// ---------------------------------------------------------------------------
// Constants (SPEC §5)

export const TX_VERSION = 1
export const TX_LOCKTIME = 0
export const TX_SEQUENCE_FINAL = 0xffffffff
/** Tx1 vout1 marker value. */
export const MARKER_OUTPUT_SATOSHIS = 1
/** Data outputs carry 0 satoshis. */
export const DATA_OUTPUT_SATOSHIS = 0
/** SIGHASH_ALL | FORKID (relay inputs). */
export const SIGHASH_ALL_FORKID = 0x41
/** SIGHASH_SINGLE | ANYONECANPAY | FORKID (Tx2 vin0). */
export const SIGHASH_SINGLE_ACP_FORKID = 0xc3
/** Minimum data-output payload length (SPEC §4.1: L ≥ 6). */
export const MIN_DATA_PAYLOAD_BYTES = 6
/** AES-GCM tag appended to every payload ciphertext. */
const GCM_TAG_BYTES = 16
/** Consensus MAX_MONEY (21e6 BSV in satoshis). */
export const MAX_MONEY_SATOSHIS = 2_100_000_000_000_000

const OP_0 = 0x00
const OP_RETURN = 0x6a
const OP_PUSHDATA1 = 0x4c
const OP_PUSHDATA2 = 0x4d
const OP_PUSHDATA4 = 0x4e

// ---------------------------------------------------------------------------
// Transaction model

export interface TxIn {
    /** Previous txid, internal byte order (32 bytes). */
    readonly prevTxid: Uint8Array
    readonly prevVout: number
    readonly unlockingScript: Uint8Array
    readonly sequence: number
}

export interface TxOut {
    readonly satoshis: number
    readonly lockingScript: Uint8Array
}

/** Fields that determine a transaction's serialisation. */
export interface TxSkeleton {
    readonly version: number
    readonly inputs: ReadonlyArray<TxIn>
    readonly outputs: ReadonlyArray<TxOut>
    readonly lockTime: number
}

export interface ParsedTx extends TxSkeleton {
    /** The exact raw bytes (re-serialisation verified). */
    readonly raw: Uint8Array
    /** H2(raw), internal byte order. */
    readonly txid: Uint8Array
    /** Display-order lower-case txid (the contract address for Tx1). */
    readonly txidHex: string
}

export type TxParseErrorCode =
    | "EMPTY"
    | "EF_FORMAT"
    | "MALFORMED"
    | "NON_CANONICAL"
    | "TRAILING_BYTES"
    | "NO_INPUTS"
    | "NO_OUTPUTS"

export interface TxParseError {
    readonly code: TxParseErrorCode
    readonly message: string
}

class TxParseFailure extends Error {
    constructor(
        readonly code: TxParseErrorCode,
        message: string,
    ) {
        super(message)
    }
}

class RawTxReader {
    pos = 0
    constructor(private readonly b: Uint8Array) {}

    get remaining(): number {
        return this.b.length - this.pos
    }

    need(n: number, what: string): void {
        if (n > this.remaining) throw new TxParseFailure("MALFORMED", `truncated ${what}`)
    }

    u32(what: string): number {
        this.need(4, what)
        const b = this.b
        const p = this.pos
        this.pos += 4
        return (b[p]! | (b[p + 1]! << 8) | (b[p + 2]! << 16)) + b[p + 3]! * 0x1000000
    }

    satoshis(what: string): number {
        const lo = this.u32(what)
        const hi = this.u32(what)
        const v = hi * 0x100000000 + lo
        if (hi > 0x1fffff || v > MAX_MONEY_SATOSHIS) throw new TxParseFailure("MALFORMED", `${what} exceeds MAX_MONEY`)
        return v
    }

    /** Bitcoin CompactSize; non-minimal encodings are rejected. */
    varint(what: string): number {
        this.need(1, what)
        const first = this.b[this.pos++]!
        if (first < 0xfd) return first
        if (first === 0xfd) {
            this.need(2, what)
            const v = this.b[this.pos]! | (this.b[this.pos + 1]! << 8)
            this.pos += 2
            if (v < 0xfd) throw new TxParseFailure("NON_CANONICAL", `non-minimal varint for ${what}`)
            return v
        }
        if (first === 0xfe) {
            const v = this.u32(what)
            if (v <= 0xffff) throw new TxParseFailure("NON_CANONICAL", `non-minimal varint for ${what}`)
            return v
        }
        const lo = this.u32(what)
        const hi = this.u32(what)
        if (hi === 0) throw new TxParseFailure("NON_CANONICAL", `non-minimal varint for ${what}`)
        // Any 9-byte length exceeds every realistic buffer; treat as truncation.
        throw new TxParseFailure("MALFORMED", `${what} length ${hi * 0x100000000 + lo} is too large`)
    }

    bytes(n: number, what: string): Uint8Array {
        this.need(n, what)
        const out = this.b.slice(this.pos, this.pos + n)
        this.pos += n
        return out
    }
}

/** True iff raw[4:10] == 00 00 00 00 00 EF (Extended Format, rejected by SPEC §7.2). */
export function isExtendedFormat(raw: Uint8Array): boolean {
    return (
        raw.length >= 10 &&
        raw[4] === 0 &&
        raw[5] === 0 &&
        raw[6] === 0 &&
        raw[7] === 0 &&
        raw[8] === 0 &&
        raw[9] === 0xef
    )
}

function writeVarint(parts: number[], n: number): void {
    if (n < 0xfd) parts.push(n)
    else if (n <= 0xffff) parts.push(0xfd, n & 0xff, (n >>> 8) & 0xff)
    else parts.push(0xfe, n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff)
}

function u32le(n: number): number[] {
    return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]
}

function u64le(n: number): number[] {
    const lo = n % 0x100000000
    const hi = Math.floor(n / 0x100000000)
    return [...u32le(lo), ...u32le(hi)]
}

/** Serialise one output: u64le value || varint len || script. */
export function serializeTxOut(o: TxOut): Uint8Array {
    if (!Number.isSafeInteger(o.satoshis) || o.satoshis < 0 || o.satoshis > MAX_MONEY_SATOSHIS)
        throw new RangeError("output value out of range")
    const head: number[] = u64le(o.satoshis)
    writeVarint(head, o.lockingScript.length)
    return concatBytes(Uint8Array.from(head), o.lockingScript)
}

/** Standard (non-EF) transaction serialisation. */
export function serializeTx(tx: TxSkeleton): Uint8Array {
    const parts: Uint8Array[] = []
    const head: number[] = u32le(tx.version >>> 0)
    writeVarint(head, tx.inputs.length)
    parts.push(Uint8Array.from(head))
    for (const i of tx.inputs) {
        if (i.prevTxid.length !== 32) throw new RangeError("prevTxid must be 32 bytes")
        const mid: number[] = u32le(i.prevVout >>> 0)
        writeVarint(mid, i.unlockingScript.length)
        parts.push(i.prevTxid, Uint8Array.from(mid), i.unlockingScript, Uint8Array.from(u32le(i.sequence >>> 0)))
    }
    const oc: number[] = []
    writeVarint(oc, tx.outputs.length)
    parts.push(Uint8Array.from(oc))
    for (const o of tx.outputs) parts.push(serializeTxOut(o))
    parts.push(Uint8Array.from(u32le(tx.lockTime >>> 0)))
    return concatBytes(...parts)
}

/** A fresh @bsv/sdk Transaction (no cached bytes) with exactly these fields and scripts. */
export function toSdkTransaction(tx: TxSkeleton): Transaction {
    const inputs: TransactionInput[] = tx.inputs.map((i) => ({
        sourceTXID: toHex(reverseBytes(i.prevTxid)),
        sourceOutputIndex: i.prevVout,
        unlockingScript: new UnlockingScript([], i.unlockingScript.slice(), undefined, false),
        sequence: i.sequence,
    }))
    const outputs: TransactionOutput[] = tx.outputs.map((o) => ({
        satoshis: o.satoshis,
        lockingScript: new LockingScript([], o.lockingScript.slice(), undefined, false),
    }))
    return new Transaction(tx.version, inputs, outputs, tx.lockTime)
}

/** H2(raw) in internal byte order. */
export function txidOfRaw(raw: Uint8Array): Uint8Array {
    return sha256d(raw)
}

/** reverse(H2(raw)) as lower-case hex — the display txid. */
export function txidHexOfRaw(raw: Uint8Array): string {
    return toHex(reverseBytes(sha256d(raw)))
}

/**
 * Strictly parse a standard raw transaction: canonical varints, ≥ 1 input,
 * ≥ 1 output, values ≤ MAX_MONEY, no trailing bytes, EF rejected; then
 * re-serialise locally and via @bsv/sdk and require byte equality.
 * Never throws.
 */
export function parseRawTx(raw: Uint8Array): Result<ParsedTx, TxParseError> {
    try {
        if (raw.length === 0) return err({ code: "EMPTY", message: "empty transaction" })
        if (isExtendedFormat(raw))
            return err({ code: "EF_FORMAT", message: "Extended Format transactions are not accepted" })
        const r = new RawTxReader(raw)
        const version = r.u32("version")
        const nIn = r.varint("input count")
        if (nIn === 0) return err({ code: "NO_INPUTS", message: "transaction has no inputs" })
        if (nIn > r.remaining / 41) throw new TxParseFailure("MALFORMED", "input count exceeds data")
        const inputs: TxIn[] = []
        for (let i = 0; i < nIn; i++) {
            const prevTxid = r.bytes(32, `vin[${i}].txid`)
            const prevVout = r.u32(`vin[${i}].vout`)
            const len = r.varint(`vin[${i}].script length`)
            const unlockingScript = r.bytes(len, `vin[${i}].script`)
            const sequence = r.u32(`vin[${i}].sequence`)
            inputs.push({ prevTxid, prevVout, unlockingScript, sequence })
        }
        const nOut = r.varint("output count")
        if (nOut === 0) return err({ code: "NO_OUTPUTS", message: "transaction has no outputs" })
        if (nOut > r.remaining / 9) throw new TxParseFailure("MALFORMED", "output count exceeds data")
        const outputs: TxOut[] = []
        for (let i = 0; i < nOut; i++) {
            const satoshis = r.satoshis(`vout[${i}].value`)
            const len = r.varint(`vout[${i}].script length`)
            const lockingScript = r.bytes(len, `vout[${i}].script`)
            outputs.push({ satoshis, lockingScript })
        }
        const lockTime = r.u32("locktime")
        if (r.remaining !== 0) return err({ code: "TRAILING_BYTES", message: `${r.remaining} trailing byte(s)` })
        const skeleton: TxSkeleton = { version, inputs, outputs, lockTime }
        if (!bytesEqual(serializeTx(skeleton), raw))
            return err({ code: "NON_CANONICAL", message: "re-serialisation differs from the input" })
        if (!bytesEqual(toSdkTransaction(skeleton).toUint8Array(), raw))
            return err({ code: "NON_CANONICAL", message: "@bsv/sdk re-serialisation differs from the input" })
        const txid = sha256d(raw)
        return ok({ ...skeleton, raw: raw.slice(), txid, txidHex: toHex(reverseBytes(txid)) })
    } catch (e) {
        if (e instanceof TxParseFailure) return err({ code: e.code, message: e.message })
        return err({ code: "MALFORMED", message: e instanceof Error ? e.message : "malformed transaction" })
    }
}

/** {@link parseRawTx} on a hex string (strict hex). */
export function parseRawTxHex(hex: string): Result<ParsedTx, TxParseError> {
    const raw = fromHex(hex)
    if (raw === null) return err({ code: "MALFORMED", message: "rawTx is not valid hex" })
    return parseRawTx(raw)
}

// ---------------------------------------------------------------------------
// Outpoints

/** True iff the input spends txid:vout (txid internal order). */
export function inputSpends(input: TxIn, txid: Uint8Array, vout: number): boolean {
    return input.prevVout === vout && bytesEqual(input.prevTxid, txid)
}

/** Indices of the inputs spending txid:vout. */
export function findInputsSpending(tx: TxSkeleton, txid: Uint8Array, vout: number): number[] {
    const out: number[] = []
    tx.inputs.forEach((inp, i) => {
        if (inputSpends(inp, txid, vout)) out.push(i)
    })
    return out
}

/** SPEC §6 step 5: the unique input spending txid1:1, or null if there is none or more than one. */
export function findMarkerInput(tx: TxSkeleton, txid1: Uint8Array): number | null {
    const found = findInputsSpending(tx, txid1, 1)
    return found.length === 1 ? found[0]! : null
}

/** 36-byte outpoint of an input (txid internal || u32le vout). */
export function inputOutpointBytes(input: TxIn): Uint8Array {
    return encodeOutpoint({ txid: input.prevTxid, vout: input.prevVout })
}

// ---------------------------------------------------------------------------
// §4.1 data outputs

/** `00 6a` + one minimal push of the payload (same bytes as @bsv/sdk `writeBin`). L ≥ 6. */
export function encodeDataOutputScript(payload: Uint8Array): Uint8Array {
    const L = payload.length
    if (L < MIN_DATA_PAYLOAD_BYTES) throw new RangeError("data payload must be at least 6 bytes")
    let prefix: number[]
    if (L <= 75) prefix = [L]
    else if (L <= 0xff) prefix = [OP_PUSHDATA1, L]
    else if (L <= 0xffff) prefix = [OP_PUSHDATA2, L & 0xff, L >>> 8]
    else if (L <= 0xffffffff) prefix = [OP_PUSHDATA4, ...u32le(L)]
    else throw new RangeError("data payload too large")
    return concatBytes(Uint8Array.of(OP_0, OP_RETURN, ...prefix), payload)
}

/**
 * Strict §4.1 parse on raw bytes: script[0]=0x00, script[1]=0x6a, one minimal
 * push (L ≥ 6) that ends the script exactly. Returns the payload or null.
 */
export function parseDataOutputScript(script: Uint8Array): Uint8Array | null {
    if (script.length < 3 || script[0] !== OP_0 || script[1] !== OP_RETURN) return null
    const op = script[2]!
    let L: number
    let prefix: number
    if (op >= 0x01 && op <= 0x4b) {
        L = op
        prefix = 1
    } else if (op === OP_PUSHDATA1) {
        if (script.length < 4) return null
        L = script[3]!
        prefix = 2
        if (L < 76) return null
    } else if (op === OP_PUSHDATA2) {
        if (script.length < 5) return null
        L = script[3]! | (script[4]! << 8)
        prefix = 3
        if (L < 256) return null
    } else if (op === OP_PUSHDATA4) {
        if (script.length < 7) return null
        L = (script[3]! | (script[4]! << 8) | (script[5]! << 16)) + script[6]! * 0x1000000
        prefix = 5
        if (L < 65536) return null
    } else {
        return null
    }
    if (L < MIN_DATA_PAYLOAD_BYTES) return null
    if (2 + prefix + L !== script.length) return null
    return script.slice(2 + prefix)
}

/** A §4.1 data output: 0 satoshis and a strict data script. Returns the payload or null. */
export function parseDataOutput(out: TxOut): Uint8Array | null {
    if (out.satoshis !== DATA_OUTPUT_SATOSHIS) return null
    return parseDataOutputScript(out.lockingScript)
}

/** Tx1 vout1: 1 satoshi and the strict 1-of-2 marker script (ascending, distinct, valid keys). */
export function parseMarkerOutput(out: TxOut): { readonly m1: PubKey33; readonly m2: PubKey33 } | null {
    if (out.satoshis !== MARKER_OUTPUT_SATOSHIS) return null
    return parseMarkerLockingScript(out.lockingScript)
}

// ---------------------------------------------------------------------------
// Tx1 (SPEC §5.2, §6 step 1)

export interface Tx1Contents {
    /** Payload_C pushed by vout0. */
    readonly payloadC: Uint8Array
    /** vout1 locking script (the marker). */
    readonly markerScript: Uint8Array
    readonly m1: PubKey33
    readonly m2: PubKey33
    /** vin0 outpoint (compare with META.anchor). */
    readonly anchor: Outpoint
}

export type Tx1ShapeProblem = "NO_INPUT" | "NO_DATA_OUTPUT" | "NOT_PAYLOAD_C" | "NO_MARKER"

/**
 * SPEC §6 step 1 NOT_A_CONTRACT checks on a parsed Tx1: vout0 is a §4.1 data
 * output whose payload starts with `BSGN 01 01` (and holds the 163-byte header),
 * vout1 is the 1-satoshi 1-of-2 marker.
 */
export function extractTx1(
    tx: ParsedTx | TxSkeleton,
): Result<Tx1Contents, { readonly code: Tx1ShapeProblem; readonly message: string }> {
    const out0 = tx.outputs[0]
    const out1 = tx.outputs[1]
    const payload = out0 === undefined ? null : parseDataOutput(out0)
    if (payload === null) return err({ code: "NO_DATA_OUTPUT", message: "vout0 is not a §4.1 data output" })
    if (!isPayloadCPrefix(payload) || payload.length < PAYLOAD_C_HEADER_BYTES)
        return err({ code: "NOT_PAYLOAD_C", message: "vout0 does not carry a Payload_C" })
    const marker = out1 === undefined ? null : parseMarkerOutput(out1)
    if (marker === null || out1 === undefined)
        return err({ code: "NO_MARKER", message: "vout1 is not a 1-satoshi 1-of-2 marker" })
    const vin0 = tx.inputs[0]
    if (vin0 === undefined) return err({ code: "NO_INPUT", message: "transaction has no inputs" })
    return ok({
        payloadC: payload,
        markerScript: out1.lockingScript.slice(),
        m1: marker.m1,
        m2: marker.m2,
        anchor: { txid: vin0.prevTxid.slice(), vout: vin0.prevVout },
    })
}

export type TxBuildErrorCode =
    | "BAD_ANCHOR"
    | "BAD_PAYLOAD"
    | "TOO_LARGE"
    | "BAD_MARKER"
    | "BAD_TXID"
    | "KEY_NOT_IN_MARKER"
    | "SIGN_FAILED"

export interface TxBuildError {
    readonly code: TxBuildErrorCode
    readonly message: string
}

export interface BuiltTx {
    /** Serialised once; send exactly these bytes (resend the same bytes on transient errors). */
    readonly raw: Uint8Array
    readonly hex: string
    readonly parsed: ParsedTx
    /** The @bsv/sdk object the bytes were produced from. Do not mutate its scripts. */
    readonly tx: Transaction
}

export interface UnsignedTx1Params {
    /** META.anchor (the reserved outpoint). */
    readonly anchor: Outpoint
    readonly payloadC: Uint8Array
    /** markerLockingScript(markIPub, markCPub). */
    readonly markerScript: Uint8Array
}

function finishBuild(tx: Transaction): BuiltTx {
    const raw = tx.toUint8Array().slice()
    const parsed = parseRawTx(raw)
    if (!parsed.ok) throw new Error(`internal: built transaction does not parse (${parsed.error.code})`)
    return { raw, hex: toHex(raw), parsed: parsed.value, tx }
}

/**
 * SPEC §5.2 unsigned Tx1: version 1, locktime 0; vin0 = anchor with an explicit
 * empty UnlockingScript and sequence 0xFFFFFFFF; vout0 = 0-sat data output
 * (Payload_C); vout1 = 1-sat sorted 1-of-2 marker.
 */
export function buildUnsignedTx1(params: UnsignedTx1Params): Result<BuiltTx, TxBuildError> {
    const { anchor, payloadC, markerScript } = params
    if (anchor.txid.length !== 32 || !Number.isInteger(anchor.vout) || anchor.vout < 0 || anchor.vout > 0xffffffff)
        return err({ code: "BAD_ANCHOR", message: "anchor must be a 32-byte txid and a u32 vout" })
    if (!isPayloadCPrefix(payloadC) || payloadC.length < PAYLOAD_C_HEADER_BYTES + GCM_TAG_BYTES)
        return err({ code: "BAD_PAYLOAD", message: "payload is not a Payload_C" })
    if (payloadC.length > MAX_PAYLOAD_BYTES)
        return err({ code: "TOO_LARGE", message: `Payload_C exceeds ${MAX_PAYLOAD_BYTES} bytes` })
    if (parseMarkerLockingScript(markerScript) === null)
        return err({ code: "BAD_MARKER", message: "invalid marker locking script" })
    const tx = new Transaction(
        TX_VERSION,
        [
            {
                sourceTXID: toHex(reverseBytes(anchor.txid)),
                sourceOutputIndex: anchor.vout,
                unlockingScript: new UnlockingScript(),
                sequence: TX_SEQUENCE_FINAL,
            },
        ],
        [
            {
                satoshis: DATA_OUTPUT_SATOSHIS,
                lockingScript: new LockingScript([], encodeDataOutputScript(payloadC), undefined, false),
            },
            {
                satoshis: MARKER_OUTPUT_SATOSHIS,
                lockingScript: new LockingScript([], markerScript.slice(), undefined, false),
            },
        ],
        TX_LOCKTIME,
    )
    return ok(finishBuild(tx))
}

// ---------------------------------------------------------------------------
// Tx2 (SPEC §5.3)

/**
 * BIP143/FORKID pre-image for Tx2 vin0 with sighash 0xC3 via the SDK reference:
 * prevout = (txid1, 1), scriptCode = the whole Tx1 vout1 locking script,
 * amount = 1, nSequence = 0xFFFFFFFF, hashPrevouts = hashSequence = 0,
 * hashOutputs = H2(serialised vout0), nVersion 1, nLockTime 0.
 */
export function tx2SighashPreimage(params: {
    readonly txid1: Uint8Array
    readonly markerScript: Uint8Array
    readonly dataOutput: TxOut
}): Uint8Array {
    if (params.txid1.length !== 32) throw new RangeError("txid1 must be 32 bytes")
    const pre = TransactionSignature.format({
        sourceTXID: toHex(reverseBytes(params.txid1)),
        sourceOutputIndex: 1,
        sourceSatoshis: MARKER_OUTPUT_SATOSHIS,
        transactionVersion: TX_VERSION,
        otherInputs: [],
        outputs: [
            {
                satoshis: params.dataOutput.satoshis,
                lockingScript: new LockingScript([], params.dataOutput.lockingScript.slice(), undefined, false),
            },
        ],
        inputIndex: 0,
        subscript: new LockingScript([], params.markerScript.slice(), undefined, false),
        inputSequence: TX_SEQUENCE_FINAL,
        lockTime: TX_LOCKTIME,
        scope: SIGHASH_SINGLE_ACP_FORKID,
    })
    return Uint8Array.from(pre)
}

/** `00 <push(sig)>` with a direct push. */
export function markerUnlockingScript(sigWithHashType: Uint8Array): Uint8Array {
    const L = sigWithHashType.length
    if (L < 0x09 || L > 0x49) throw new RangeError("signature length out of range")
    return concatBytes(Uint8Array.of(OP_0, L), sigWithHashType)
}

/**
 * Parse `00 <L> sig` exactly (0x09 ≤ L ≤ 0x49). With `requireC3`, the last
 * signature byte must be 0xC3 (SPEC §7.2). Returns the signature incl. hash type.
 */
export function parseMarkerUnlockingScript(script: Uint8Array, requireC3 = true): Uint8Array | null {
    if (script.length < 2 || script[0] !== OP_0) return null
    const L = script[1]!
    if (L < 0x09 || L > 0x49 || script.length !== 2 + L) return null
    const sig = script.slice(2)
    if (requireC3 && sig[sig.length - 1] !== SIGHASH_SINGLE_ACP_FORKID) return null
    return sig
}

const HALF_N = SECP256K1_N >> 1n

export interface Tx2Params {
    /** txid1, internal byte order. */
    readonly txid1: Uint8Array
    /** Tx1 vout1 locking script, exactly as on chain. */
    readonly markerScript: Uint8Array
    readonly payloadR: Uint8Array
    /** markC_priv (ACCEPT/DECLINE) or markI_priv (CANCEL). */
    readonly markPriv: PrivateKey
}

export interface BuiltTx2 extends BuiltTx {
    /** DER || 0xC3. */
    readonly signature: Uint8Array
    readonly preimage: Uint8Array
}

/**
 * SPEC §5.3 Tx2: vin0 = txid1:1 with unlocking exactly `[OP_0, push(DER || 0xC3)]`,
 * sequence 0xFFFFFFFF; vout0 = 0-sat data output (Payload_R); version 1,
 * locktime 0. The signature is `markPriv.sign(Hash.sha256(pre))` (ECDSA over
 * H2(pre), RFC 6979, low-S) and is self-verified before returning.
 */
export function buildTx2(params: Tx2Params): Result<BuiltTx2, TxBuildError> {
    const { txid1, markerScript, payloadR, markPriv } = params
    if (txid1.length !== 32) return err({ code: "BAD_TXID", message: "txid1 must be 32 bytes" })
    const header = parsePayloadRHeader(payloadR)
    if (!isPayloadRPrefix(payloadR) || header === null || payloadR.length < PAYLOAD_R_HEADER_BYTES + GCM_TAG_BYTES)
        return err({ code: "BAD_PAYLOAD", message: "payload is not a Payload_R" })
    if (!bytesEqual(header.contractTxid, txid1))
        return err({ code: "BAD_PAYLOAD", message: "Payload_R contractTxid differs from txid1" })
    if (payloadR.length > MAX_RESPONSE_PAYLOAD_BYTES)
        return err({ code: "TOO_LARGE", message: `Payload_R exceeds ${MAX_RESPONSE_PAYLOAD_BYTES} bytes` })
    const marker = parseMarkerLockingScript(markerScript)
    if (marker === null) return err({ code: "BAD_MARKER", message: "invalid marker locking script" })
    const markPub33 = publicKeyOf(markPriv)
    if (!bytesEqual(markPub33, marker.m1) && !bytesEqual(markPub33, marker.m2))
        return err({ code: "KEY_NOT_IN_MARKER", message: "marker private key is not one of the marker keys" })

    const dataOutput: TxOut = { satoshis: DATA_OUTPUT_SATOSHIS, lockingScript: encodeDataOutputScript(payloadR) }
    const preimage = tx2SighashPreimage({ txid1, markerScript, dataOutput })
    const sig = markPriv.sign(Hash.sha256(Array.from(preimage)))
    const der = Uint8Array.from(sig.toDER() as number[])
    const s = bytesToBigInt(Uint8Array.from(sig.s.toArray("be", 32)))
    const markPub = publicKeyFromBytes(markPub33) as PublicKey
    if (
        !isStrictDerSignature(der) ||
        s > HALF_N ||
        !markPub.verify(Hash.sha256(Array.from(preimage)), Signature.fromDER(Array.from(der)))
    ) {
        return err({ code: "SIGN_FAILED", message: "Tx2 signature self-check failed" })
    }
    const signature = concatBytes(der, Uint8Array.of(SIGHASH_SINGLE_ACP_FORKID))
    const tx = new Transaction(
        TX_VERSION,
        [
            {
                sourceTXID: toHex(reverseBytes(txid1)),
                sourceOutputIndex: 1,
                unlockingScript: new UnlockingScript([], markerUnlockingScript(signature), undefined, false),
                sequence: TX_SEQUENCE_FINAL,
            },
        ],
        [
            {
                satoshis: DATA_OUTPUT_SATOSHIS,
                lockingScript: new LockingScript([], dataOutput.lockingScript, undefined, false),
            },
        ],
        TX_LOCKTIME,
    )
    return ok({ ...finishBuild(tx), signature, preimage })
}

/**
 * Optional UI annotation for INVALID_RESPONSE (SPEC §6): which marker key's
 * signature satisfies vin[inputIndex] of a Tx2 (any sighash type). Returns
 * 'issuer' (markI_pub), 'counterparty' (markC_pub) or null. Never throws.
 */
export function identifyMarkerSigner(
    tx2: TxSkeleton,
    inputIndex: number,
    markerScript: Uint8Array,
    markIPub: PubKey33,
    markCPub: PubKey33,
): "issuer" | "counterparty" | null {
    try {
        const input = tx2.inputs[inputIndex]
        if (input === undefined) return null
        const sig = parseMarkerUnlockingScript(input.unlockingScript, false)
        if (sig === null) return null
        const scope = sig[sig.length - 1]!
        const der = sig.slice(0, -1)
        const otherInputs: TransactionInput[] = tx2.inputs
            .filter((_, i) => i !== inputIndex)
            .map((i) => ({
                sourceTXID: toHex(reverseBytes(i.prevTxid)),
                sourceOutputIndex: i.prevVout,
                sequence: i.sequence,
            }))
        const outputs: TransactionOutput[] = tx2.outputs.map((o) => ({
            satoshis: o.satoshis,
            lockingScript: new LockingScript([], o.lockingScript.slice(), undefined, false),
        }))
        const params = {
            sourceTXID: toHex(reverseBytes(input.prevTxid)),
            sourceOutputIndex: input.prevVout,
            sourceSatoshis: MARKER_OUTPUT_SATOSHIS,
            transactionVersion: tx2.version,
            otherInputs,
            outputs,
            inputIndex,
            subscript: new LockingScript([], markerScript.slice(), undefined, false),
            inputSequence: input.sequence,
            lockTime: tx2.lockTime,
            scope,
        }
        if (TransactionSignature.usesOtdaSingleBug(params)) return null
        const digestInput = Hash.sha256(TransactionSignature.format(params))
        const signature = Signature.fromDER(Array.from(der))
        for (const [who, pub33] of [
            ["issuer", markIPub],
            ["counterparty", markCPub],
        ] as const) {
            const pub = publicKeyFromBytes(pub33)
            if (pub !== null && pub.verify(digestInput, signature)) return who
        }
        return null
    } catch {
        return null
    }
}

// ---------------------------------------------------------------------------
// Relay POST response verification (SPEC §7.1)

export type SubmitState = "SEEN" | "SUBMITTED"

export interface VerifiedSubmission {
    /** Locally computed H2(rawTx), internal order. Use only this value from now on. */
    readonly txid: Uint8Array
    readonly txidHex: string
    readonly raw: Uint8Array
    readonly rawHex: string
    readonly parsed: ParsedTx
    readonly state: SubmitState
}

export type SubmitVerifyErrorCode =
    | "BAD_BODY"
    | "BAD_RAW_TX"
    | "TXID_MISMATCH"
    | "BAD_TX_RULES"
    | "CLIENT_PART_CHANGED"
    | "BAD_SENT_TX"

export interface SubmitVerifyError {
    readonly code: SubmitVerifyErrorCode
    readonly message: string
}

function isRecord(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null && !Array.isArray(v)
}

/** SPEC §5: nVersion = 1, nLockTime = 0, every nSequence = 0xFFFFFFFF. */
export function checkTxRules(tx: TxSkeleton): string | null {
    if (tx.version !== TX_VERSION) return "nVersion must be 1"
    if (tx.lockTime !== TX_LOCKTIME) return "nLockTime must be 0"
    for (let i = 0; i < tx.inputs.length; i++)
        if (tx.inputs[i]!.sequence !== TX_SEQUENCE_FINAL) return `vin[${i}] nSequence must be 0xFFFFFFFF`
    return null
}

function verifySubmissionCommon(
    sentRaw: Uint8Array,
    body: unknown,
): Result<{ sent: ParsedTx; got: ParsedTx; state: SubmitState }, SubmitVerifyError> {
    const sent = parseRawTx(sentRaw)
    if (!sent.ok) return err({ code: "BAD_SENT_TX", message: `sent rawTx invalid: ${sent.error.message}` })
    if (!isRecord(body)) return err({ code: "BAD_BODY", message: "response body is not an object" })
    const { txid, rawTx, state } = body
    if (typeof txid !== "string" || txidHexToInternal(txid) === null)
        return err({ code: "BAD_BODY", message: "txid must be 64 hex characters" })
    if (typeof rawTx !== "string" || rawTx.length === 0)
        return err({ code: "BAD_BODY", message: "rawTx must be a hex string" })
    if (state !== "SEEN" && state !== "SUBMITTED")
        return err({ code: "BAD_BODY", message: "state must be SEEN or SUBMITTED" })
    const got = parseRawTxHex(rawTx)
    if (!got.ok) return err({ code: "BAD_RAW_TX", message: `returned rawTx invalid: ${got.error.message}` })
    if (got.value.txidHex !== txid.toLowerCase())
        return err({ code: "TXID_MISMATCH", message: "txid != reverse(H2(rawTx))" })
    const rules = checkTxRules(got.value)
    if (rules !== null) return err({ code: "BAD_TX_RULES", message: rules })
    return ok({ sent: sent.value, got: got.value, state })
}

function outputsEqual(a: TxOut | undefined, b: TxOut | undefined): boolean {
    return a !== undefined && b !== undefined && bytesEqual(serializeTxOut(a), serializeTxOut(b))
}

function toVerified(got: ParsedTx, state: SubmitState): VerifiedSubmission {
    return { txid: got.txid, txidHex: got.txidHex, raw: got.raw, rawHex: toHex(got.raw), parsed: got, state }
}

/**
 * Verify the POST /v1/contracts answer against the unsigned Tx1 that was sent:
 * strict parse + re-serialisation, txid == reverse(H2(rawTx)), SPEC §5 rules,
 * vin0 outpoint and sequence, vout0 and vout1 byte-identical, at most one
 * change output appended.
 */
export function verifyContractSubmission(
    sentRaw: Uint8Array,
    body: unknown,
): Result<VerifiedSubmission, SubmitVerifyError> {
    const c = verifySubmissionCommon(sentRaw, body)
    if (!c.ok) return c
    const { sent, got, state } = c.value
    const s0 = sent.inputs[0]!
    const g0 = got.inputs[0]!
    if (!bytesEqual(inputOutpointBytes(s0), inputOutpointBytes(g0)) || s0.sequence !== g0.sequence)
        return err({ code: "CLIENT_PART_CHANGED", message: "vin0 outpoint changed" })
    if (!outputsEqual(sent.outputs[0], got.outputs[0]) || !outputsEqual(sent.outputs[1], got.outputs[1]))
        return err({ code: "CLIENT_PART_CHANGED", message: "vout0 / vout1 changed" })
    if (got.outputs.length > sent.outputs.length + 1)
        return err({ code: "CLIENT_PART_CHANGED", message: "more than one output appended" })
    return ok(toVerified(got, state))
}

/**
 * Verify the POST /v1/responses answer against the Tx2 that was sent: strict
 * parse + re-serialisation, txid == reverse(H2(rawTx)), SPEC §5 rules, vin0
 * (outpoint, unlocking script, sequence) and vout0 byte-identical, at most one
 * change output appended.
 */
export function verifyResponseSubmission(
    sentRaw: Uint8Array,
    body: unknown,
): Result<VerifiedSubmission, SubmitVerifyError> {
    const c = verifySubmissionCommon(sentRaw, body)
    if (!c.ok) return c
    const { sent, got, state } = c.value
    const s0 = sent.inputs[0]!
    const g0 = got.inputs[0]!
    if (
        !bytesEqual(inputOutpointBytes(s0), inputOutpointBytes(g0)) ||
        !bytesEqual(s0.unlockingScript, g0.unlockingScript) ||
        s0.sequence !== g0.sequence
    )
        return err({ code: "CLIENT_PART_CHANGED", message: "vin0 changed" })
    if (!outputsEqual(sent.outputs[0], got.outputs[0]))
        return err({ code: "CLIENT_PART_CHANGED", message: "vout0 changed" })
    if (got.outputs.length > sent.outputs.length + 1)
        return err({ code: "CLIENT_PART_CHANGED", message: "more than one output appended" })
    return ok(toVerified(got, state))
}

// ---------------------------------------------------------------------------
// .bsc inspector (envelope.openBscFile)

/** Payload_R of the output paired with the unique input of tx2 spending txid1:1 (strict §4.1). */
export function extractPayloadR(tx2: TxSkeleton, txid1: Uint8Array): Uint8Array | null {
    const i = findMarkerInput(tx2, txid1)
    if (i === null) return null
    const out = tx2.outputs[i]
    if (out === undefined) return null
    return parseDataOutput(out)
}

/** The {@link BscTxInspector} implementation used with `openBscFile`. */
export const bscTxInspector: BscTxInspector = {
    payloadC(rawTx1: Uint8Array): Uint8Array | null {
        const p = parseRawTx(rawTx1)
        if (!p.ok) return null
        const c = extractTx1(p.value)
        return c.ok ? c.value.payloadC : null
    },
    payloadR(rawTx2: Uint8Array, txid1: Uint8Array): Uint8Array | null {
        const p = parseRawTx(rawTx2)
        if (!p.ok) return null
        const payload = extractPayloadR(p.value, txid1)
        return payload !== null && isPayloadRPrefix(payload) ? payload : null
    },
}
