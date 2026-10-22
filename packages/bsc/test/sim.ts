// Test-only simulation helpers: a relay that funds and signs (SIGHASH_ALL|FORKID),
// script validation with @bsv/sdk Spend, an independent BIP143 pre-image, mock
// (regtest-difficulty) block mining with TSC proofs, an in-memory ChainReader,
// and raw payload sealing that bypasses the builders' own validation.

import {
    Hash,
    LockingScript,
    type PrivateKey,
    Spend,
    type TransactionInput,
    type TransactionOutput,
    TransactionSignature,
    UnlockingScript,
} from "@bsv/sdk"
import {
    aeadEncrypt,
    asciiBytes,
    blockHashHex,
    type ChainError,
    type ChainReader,
    type ChainResult,
    type CrossCheckHeader,
    compareBytes,
    compress,
    concatBytes,
    deriveKek,
    deriveResponseKey,
    ecdh,
    type HeaderInfo,
    merkleParent,
    PAYLOAD_MAGIC,
    type ParsedTx,
    type PubKey33,
    pad,
    parseRawTx,
    privateKeyFromBytes,
    publicKeyOf,
    type Result,
    reverseBytes,
    type SpentInfo,
    serializeBlockHeader,
    serializeTx,
    serializeTxOut,
    sha256,
    sha256d,
    T_WRAP,
    type TscProof,
    type TxIn,
    type TxOut,
    type TxSkeleton,
    type TxStatusInfo,
    targetFromBits,
    toHex,
    txidHexToInternal,
    txidInternalToHex,
} from "../src/index"

// ---------------------------------------------------------------------------
// Scripts and signing

export function hash160(b: Uint8Array): Uint8Array {
    return Uint8Array.from(Hash.hash160(Array.from(b)))
}

/** 76 a9 14 <hash160(pub)> 88 ac */
export function p2pkhScript(pub33: PubKey33): Uint8Array {
    return concatBytes(Uint8Array.of(0x76, 0xa9, 0x14), hash160(pub33), Uint8Array.of(0x88, 0xac))
}

export interface Utxo {
    /** internal order */
    readonly txid: Uint8Array
    readonly vout: number
    readonly satoshis: number
    readonly lockingScript: Uint8Array
}

function sdkOutputs(tx: TxSkeleton): TransactionOutput[] {
    return tx.outputs.map((o) => ({
        satoshis: o.satoshis,
        lockingScript: new LockingScript([], o.lockingScript.slice(), undefined, false),
    }))
}

function sdkOtherInputs(tx: TxSkeleton, inputIndex: number): TransactionInput[] {
    return tx.inputs
        .filter((_, i) => i !== inputIndex)
        .map((i) => ({
            sourceTXID: toHex(reverseBytes(i.prevTxid)),
            sourceOutputIndex: i.prevVout,
            sequence: i.sequence,
        }))
}

/** P2PKH unlocking script `<DER||0x41> <pub33>` for input `inputIndex`. */
export function signP2pkh(tx: TxSkeleton, inputIndex: number, source: Utxo, priv: PrivateKey): Uint8Array {
    const input = tx.inputs[inputIndex]!
    const pre = TransactionSignature.format({
        sourceTXID: toHex(reverseBytes(input.prevTxid)),
        sourceOutputIndex: input.prevVout,
        sourceSatoshis: source.satoshis,
        transactionVersion: tx.version,
        otherInputs: sdkOtherInputs(tx, inputIndex),
        outputs: sdkOutputs(tx),
        inputIndex,
        subscript: new LockingScript([], source.lockingScript.slice(), undefined, false),
        inputSequence: input.sequence,
        lockTime: tx.lockTime,
        scope: 0x41,
    })
    const sig = priv.sign(Hash.sha256(pre))
    const der = Uint8Array.from(sig.toDER() as number[])
    const pub = publicKeyOf(priv)
    return concatBytes(Uint8Array.of(der.length + 1), der, Uint8Array.of(0x41), Uint8Array.of(0x21), pub)
}

export interface FundOptions {
    /** Inputs of the client tx that the relay signs (Tx1 vin0 anchor). Map input index → source. */
    readonly relaySignedClientInputs: ReadonlyMap<number, Utxo>
    /** Source info for client inputs that are already signed (Tx2 vin0 marker). */
    readonly presignedClientInputs: ReadonlyMap<number, Utxo>
    /** Funding UTXOs appended after the client inputs (P2PKH to the sponsor). */
    readonly funding: ReadonlyArray<Utxo>
    readonly sponsorPriv: PrivateKey
    readonly feeSatPerKb?: number
}

export interface FundedTx {
    readonly parsed: ParsedTx
    readonly fee: number
    readonly change: number
    /** Source of every input, by index. */
    readonly sources: ReadonlyArray<Utxo>
}

/**
 * Relay simulation (SPEC §5.2, §5.3, §7.2): append funding inputs and one
 * P2PKH change output, fee = ceil(size/1000·rate), sign relay inputs with
 * SIGHASH_ALL|FORKID. Client inputs/outputs are never changed or reordered.
 */
export function fundAndSign(client: TxSkeleton, opts: FundOptions): FundedTx {
    const rate = opts.feeSatPerKb ?? 10
    const sponsorPub = publicKeyOf(opts.sponsorPriv)
    const changeScript = p2pkhScript(sponsorPub)
    const sources: Utxo[] = []
    client.inputs.forEach((_, i) => {
        const s = opts.relaySignedClientInputs.get(i) ?? opts.presignedClientInputs.get(i)
        if (s === undefined) throw new Error(`no source for client input ${i}`)
        sources.push(s)
    })
    for (const f of opts.funding) sources.push(f)
    const totalIn = sources.reduce((a, s) => a + s.satoshis, 0)
    const totalOut = client.outputs.reduce((a, o) => a + o.satoshis, 0)
    let fee = 0
    for (let iter = 0; iter < 8; iter++) {
        const change = totalIn - totalOut - fee
        if (change < 1) throw new Error("insufficient funds")
        const inputs: TxIn[] = [
            ...client.inputs.map((i) => ({ ...i })),
            ...opts.funding.map((f) => ({
                prevTxid: f.txid,
                prevVout: f.vout,
                unlockingScript: new Uint8Array(0),
                sequence: 0xffffffff,
            })),
        ]
        const outputs: TxOut[] = [...client.outputs, { satoshis: change, lockingScript: changeScript }]
        let tx: TxSkeleton = { version: client.version, inputs, outputs, lockTime: client.lockTime }
        const signed = inputs.map((inp, i) => {
            const isFunding = i >= client.inputs.length
            if (isFunding || opts.relaySignedClientInputs.has(i)) return signP2pkh(tx, i, sources[i]!, opts.sponsorPriv)
            return inp.unlockingScript
        })
        tx = { ...tx, inputs: inputs.map((inp, i) => ({ ...inp, unlockingScript: signed[i]! })) }
        const raw = serializeTx(tx)
        const needed = Math.ceil((raw.length / 1000) * rate)
        if (needed === fee) {
            const parsed = parseRawTx(raw)
            if (!parsed.ok) throw new Error(parsed.error.message)
            return { parsed: parsed.value, fee, change, sources }
        }
        fee = needed
    }
    throw new Error("fee did not converge")
}

export const STRICT_FLAGS = [
    "UTXO_AFTER_GENESIS",
    "SIGHASH_FORKID",
    "MINIMALDATA",
    "LOW_S",
    "DERSIG",
    "STRICTENC",
    "NULLFAIL",
    "NULLDUMMY",
    "SIGPUSHONLY",
    "CLEANSTACK",
]

/** Validate one input with @bsv/sdk Spend (scripts only). Throws on failure. */
export function validateInput(tx: TxSkeleton, inputIndex: number, source: Utxo, strict = true): true {
    const input = tx.inputs[inputIndex]!
    const spend = new Spend({
        sourceTXID: toHex(reverseBytes(input.prevTxid)),
        sourceOutputIndex: input.prevVout,
        sourceSatoshis: source.satoshis,
        lockingScript: new LockingScript([], source.lockingScript.slice(), undefined, false),
        transactionVersion: tx.version,
        otherInputs: sdkOtherInputs(tx, inputIndex),
        outputs: sdkOutputs(tx),
        unlockingScript: new UnlockingScript([], input.unlockingScript.slice(), undefined, false),
        inputSequence: input.sequence,
        inputIndex,
        lockTime: tx.lockTime,
        ...(strict ? { verifyFlags: STRICT_FLAGS } : {}),
    })
    if (!spend.validate()) throw new Error(`input ${inputIndex} failed`)
    return true
}

/** Validate every input (default and strict flag sets). */
export function validateAllInputs(tx: TxSkeleton, sources: ReadonlyArray<Utxo>): void {
    tx.inputs.forEach((_, i) => {
        validateInput(tx, i, sources[i]!, false)
        validateInput(tx, i, sources[i]!, true)
    })
}

function u32le(n: number): Uint8Array {
    return Uint8Array.of(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff)
}

function varint(n: number): Uint8Array {
    if (n < 0xfd) return Uint8Array.of(n)
    if (n <= 0xffff) return Uint8Array.of(0xfd, n & 0xff, n >>> 8)
    return concatBytes(Uint8Array.of(0xfe), u32le(n))
}

/**
 * Independent BIP143/FORKID pre-image (no SDK) for ANYONECANPAY|SINGLE|FORKID.
 */
export function bip143PreimageC3(params: {
    txid: Uint8Array
    vout: number
    scriptCode: Uint8Array
    amount: number
    sequence: number
    output: TxOut
    version?: number
    lockTime?: number
}): Uint8Array {
    const amount = new Uint8Array(8)
    let a = params.amount
    for (let i = 0; i < 8; i++) {
        amount[i] = a % 256
        a = Math.floor(a / 256)
    }
    return concatBytes(
        u32le(params.version ?? 1),
        new Uint8Array(32),
        new Uint8Array(32),
        params.txid,
        u32le(params.vout),
        varint(params.scriptCode.length),
        params.scriptCode,
        amount,
        u32le(params.sequence),
        sha256d(serializeTxOut(params.output)),
        u32le(params.lockTime ?? 0),
        u32le(0xc3),
    )
}

// ---------------------------------------------------------------------------
// Mock blocks (regtest difficulty 0x207fffff) and TSC proofs

export interface MockBlock {
    readonly raw: Uint8Array
    readonly hash: string
    readonly height: number
    readonly txids: string[]
    readonly time: number
}

/** Merkle root over display txids (internal-order fold, last node duplicated). */
export function merkleRootOf(txids: ReadonlyArray<string>): Uint8Array {
    let level = txids.map((t) => txidHexToInternal(t)!)
    if (level.length === 0) throw new Error("no txids")
    while (level.length > 1) {
        const next: Uint8Array[] = []
        for (let i = 0; i < level.length; i += 2) next.push(merkleParent(level[i]!, level[i + 1] ?? level[i]!))
        level = next
    }
    return level[0]!
}

/** TSC proof nodes for txids[index] ("*" where the node is duplicated). */
export function tscProofFor(txids: ReadonlyArray<string>, index: number, blockHash: string): TscProof {
    let level = txids.map((t) => txidHexToInternal(t)!)
    let pos = index
    const nodes: string[] = []
    while (level.length > 1) {
        const isRight = pos % 2 === 1
        const sibPos = isRight ? pos - 1 : pos + 1
        nodes.push(sibPos < level.length ? txidInternalToHex(level[sibPos]!) : "*")
        const next: Uint8Array[] = []
        for (let i = 0; i < level.length; i += 2) next.push(merkleParent(level[i]!, level[i + 1] ?? level[i]!))
        level = next
        pos = Math.floor(pos / 2)
    }
    return { index, txOrId: txids[index]!, target: blockHash, nodes }
}

/** Mine a header at the given bits (only feasible for regtest-like targets). */
export function mineBlock(params: {
    prevHash: string
    txids: string[]
    height: number
    time: number
    bits?: number
}): MockBlock {
    const bits = params.bits ?? 0x207fffff
    const target = targetFromBits(bits)
    for (let nonce = 0; nonce < 1_000_000; nonce++) {
        const raw = serializeBlockHeader({
            version: 0x20000000,
            prevHash: txidHexToInternal(params.prevHash)!,
            merkleRoot: merkleRootOf(params.txids),
            time: params.time,
            bits,
            nonce,
        })
        const hash = blockHashHex(raw)
        if (BigInt("0x" + hash) <= target)
            return { raw, hash, height: params.height, txids: params.txids, time: params.time }
    }
    throw new Error("could not mine")
}

// ---------------------------------------------------------------------------
// In-memory chain

type Failure = Partial<Record<keyof ChainReader, ChainError>>

export class FakeChain implements ChainReader {
    readonly txs = new Map<string, Uint8Array>()
    readonly spends = new Map<string, { txid: string; vin: number }>()
    readonly blocks: MockBlock[] = []
    readonly txBlock = new Map<string, MockBlock>()
    /** Per-method forced failures. */
    fail: Failure = {}
    /** Override answers (e.g. a lying spent oracle). */
    spentOverride: ((txid: string, vout: number) => ChainResult<SpentInfo> | undefined) | null = null
    calls: string[] = []
    tipHeight = 100

    /** Add a tx to the mempool; records which outpoints it spends. */
    add(raw: Uint8Array): string {
        const p = parseRawTx(raw)
        if (!p.ok) throw new Error(p.error.message)
        const id = p.value.txidHex
        this.txs.set(id, raw)
        p.value.inputs.forEach((inp, vin) => {
            this.spends.set(`${txidInternalToHex(inp.prevTxid)}:${inp.prevVout}`, { txid: id, vin })
        })
        return id
    }

    /** Put an arbitrary raw blob under a txid (to simulate lying sources). */
    putRaw(txid: string, raw: Uint8Array): void {
        this.txs.set(txid, raw)
    }

    /** Mine the given txids into a new mock block. */
    mine(txids: string[], time: number): MockBlock {
        const prev = this.blocks.length > 0 ? this.blocks[this.blocks.length - 1]!.hash : "00".repeat(32)
        const height = this.blocks.length > 0 ? this.blocks[this.blocks.length - 1]!.height + 1 : 1000
        const b = mineBlock({ prevHash: prev, txids, height, time })
        this.blocks.push(b)
        for (const t of txids) this.txBlock.set(t, b)
        return b
    }

    private err(code: ChainError["code"], message = code): { ok: false; error: ChainError } {
        return { ok: false, error: { code, message, source: "relay" } }
    }

    async getTx(txid: string): Promise<ChainResult<Uint8Array>> {
        this.calls.push(`getTx:${txid}`)
        if (this.fail.getTx) return { ok: false, error: this.fail.getTx }
        const raw = this.txs.get(txid)
        return raw === undefined ? this.err("NOT_FOUND") : { ok: true, value: raw }
    }

    async getSpent(txid: string, vout: number): Promise<ChainResult<SpentInfo>> {
        this.calls.push(`getSpent:${txid}:${vout}`)
        if (this.fail.getSpent) return { ok: false, error: this.fail.getSpent }
        const o = this.spentOverride?.(txid, vout)
        if (o !== undefined) return o
        const s = this.spends.get(`${txid}:${vout}`)
        if (s === undefined) return { ok: true, value: { spent: false } }
        const mined = this.txBlock.has(s.txid)
        return {
            ok: true,
            value: { spent: true, txid: s.txid, vin: s.vin, status: mined ? "confirmed" : "unconfirmed" },
        }
    }

    async getTxStatus(txid: string): Promise<ChainResult<TxStatusInfo>> {
        this.calls.push(`getTxStatus:${txid}`)
        if (this.fail.getTxStatus) return { ok: false, error: this.fail.getTxStatus }
        if (!this.txs.has(txid)) return this.err("NOT_FOUND")
        const b = this.txBlock.get(txid)
        if (b === undefined) return { ok: true, value: { confirmations: 0, blockHeight: null, blockHash: null } }
        const tip = this.blocks[this.blocks.length - 1]!
        return {
            ok: true,
            value: { confirmations: tip.height - b.height + 1, blockHeight: b.height, blockHash: b.hash },
        }
    }

    async getProof(txid: string): Promise<ChainResult<TscProof>> {
        this.calls.push(`getProof:${txid}`)
        if (this.fail.getProof) return { ok: false, error: this.fail.getProof }
        const b = this.txBlock.get(txid)
        if (b === undefined) return this.err("NOT_FOUND")
        return { ok: true, value: tscProofFor(b.txids, b.txids.indexOf(txid), b.hash) }
    }

    async getHeader(hash: string): Promise<ChainResult<HeaderInfo>> {
        this.calls.push(`getHeader:${hash}`)
        if (this.fail.getHeader) return { ok: false, error: this.fail.getHeader }
        const i = this.blocks.findIndex((b) => b.hash === hash)
        if (i < 0) return this.err("NOT_FOUND")
        const b = this.blocks[i]!
        const next = this.blocks[i + 1]?.hash ?? null
        return { ok: true, value: { hash: b.hash, height: b.height, raw: b.raw, nextBlockHash: next, source: "relay" } }
    }

    /** A WoC-like cross-check answering from the same blocks. */
    crossCheck = async (hash: string): Promise<Result<CrossCheckHeader, { code: string; message: string }>> => {
        const b = this.blocks.find((x) => x.hash === hash)
        if (b === undefined) return { ok: false, error: { code: "NOT_FOUND", message: "unknown block" } }
        return {
            ok: true,
            value: { hash: b.hash, height: b.height, merkleRoot: txidInternalToHex(merkleRootOf(b.txids)) },
        }
    }
}

// ---------------------------------------------------------------------------
// Raw payload sealing (bypasses builder validation, for negative tests)

export async function sealPayloadCRaw(
    contractPlainBytes: Uint8Array,
    recipients: ReadonlyArray<PubKey33>,
    secrets: { n: Uint8Array; e: Uint8Array; k: Uint8Array; iv: Uint8Array },
): Promise<Uint8Array> {
    const ePriv = privateKeyFromBytes(secrets.e)!
    const E = publicKeyOf(ePriv)
    const wraps: Uint8Array[] = []
    for (const p of recipients) {
        const kek = deriveKek(ecdh(ePriv, p), secrets.n, E, p)
        wraps.push(await aeadEncrypt(kek, new Uint8Array(12), concatBytes(T_WRAP, secrets.n), secrets.k))
    }
    wraps.sort(compareBytes)
    const header = concatBytes(PAYLOAD_MAGIC, Uint8Array.of(1, 1), secrets.n, E, wraps[0]!, wraps[1]!, secrets.iv)
    const ct = await aeadEncrypt(secrets.k, secrets.iv, header, pad(compress(contractPlainBytes), "contract"))
    return concatBytes(header, ct)
}

export async function sealPayloadRRaw(
    responseBytes: Uint8Array,
    ctx: { k: Uint8Array; n: Uint8Array; contractTxid: Uint8Array },
    iv: Uint8Array,
    headerTxid: Uint8Array = ctx.contractTxid,
): Promise<Uint8Array> {
    const kR = deriveResponseKey(ctx.k, ctx.n, ctx.contractTxid)
    const header = concatBytes(PAYLOAD_MAGIC, Uint8Array.of(1, 2), headerTxid, iv)
    const ct = await aeadEncrypt(kR, iv, header, pad(compress(responseBytes), "response"))
    return concatBytes(header, ct)
}

/** Deterministic 32-byte value from a label. */
export function det(label: string, len = 32): Uint8Array {
    const out = new Uint8Array(len)
    let i = 0
    let ctr = 0
    while (i < len) {
        const h = sha256(asciiBytes(`${label}#${ctr++}`))
        out.set(h.subarray(0, Math.min(32, len - i)), i)
        i += 32
    }
    return out
}
