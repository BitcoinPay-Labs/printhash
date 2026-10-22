// モックのチェーン（SPEC §7.4）。ブロードキャストした Tx、使用の索引、regtest 難易度（bits 0x207fffff）で
// 実際に採掘した 80 バイトのヘッダー、TSC 証明を SQLite に持つ。アンカーと資金はブロック 1 の疑似 UTXO

import { concatBytes, type ParsedTx, serializeTx, sha256d, type TxOut, type TxSkeleton, toHex } from "@printhash/bsc"
import type { MockBlockRow, RelayDb } from "@printhash/db"
import type { Logger } from "@printhash/log"
import { parseStrict, txidHex, verifyInput } from "../txrules"
import { bytesOfHex, type Clock, displayTxid, internalTxid, outpointKey } from "../util"

export const REGTEST_BITS = 0x207fffff

export const InjectKind = {
    Conflict: "conflict",
    Timeout: "timeout",
    Submitted: "submitted",
} as const

export type InjectKind = (typeof InjectKind)[keyof typeof InjectKind]

export function isInjectKind(v: unknown): v is InjectKind {
    return v === "conflict" || v === "timeout" || v === "submitted"
}

export interface MockChainOptions {
    /** 疑似 UTXO を受け取るスクリプト */
    readonly sponsorScript: Uint8Array
    readonly anchorSats: number
    readonly anchors: number
    readonly fundingSats: number
    readonly funding: number
    readonly now: Clock
    readonly logger?: Logger
}

export type AcceptKind = "ok" | "known" | "double_spend" | "missing_inputs" | "invalid"

export interface AcceptResult {
    readonly kind: AcceptKind
    readonly txid: string
    readonly competing?: string
    readonly reason?: string
}

const INJECT_META = "mock.inject"

function u32le(n: number): Uint8Array {
    return Uint8Array.of(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff)
}

/** compact 形式の難易度を目標値にする */
export function compactTarget(bits: number): bigint {
    const exp = bits >>> 24
    const mant = BigInt(bits & 0x007fffff)
    if (exp <= 3) return mant >> BigInt(8 * (3 - exp))
    return mant << BigInt(8 * (exp - 3))
}

/** 内部順のハッシュを数として読む（表示順 hex と同じ） */
export function hashToBig(internal: Uint8Array): bigint {
    return BigInt(`0x${displayTxid(internal)}`)
}

/** Bitcoin の Merkle 根（内部順） */
export function merkleRoot(ids: readonly Uint8Array[]): Uint8Array {
    if (ids.length === 0) return new Uint8Array(32)
    let level = ids.slice()
    while (level.length > 1) {
        if (level.length % 2 === 1) level.push(level[level.length - 1]!)
        const next: Uint8Array[] = []
        for (let i = 0; i < level.length; i += 2) next.push(sha256d(concatBytes(level[i]!, level[i + 1]!)))
        level = next
    }
    return level[0]!
}

/** TSC 証明のノード（表示順 hex。自分と同じ値を重ねる段は "*"） */
export function tscNodes(ids: readonly Uint8Array[], index: number): string[] {
    const nodes: string[] = []
    let level = ids.slice()
    let idx = index
    while (level.length > 1) {
        const sib = idx ^ 1
        nodes.push(sib >= level.length ? "*" : displayTxid(level[sib]!))
        if (level.length % 2 === 1) level.push(level[level.length - 1]!)
        const next: Uint8Array[] = []
        for (let i = 0; i < level.length; i += 2) next.push(sha256d(concatBytes(level[i]!, level[i + 1]!)))
        level = next
        idx >>= 1
    }
    return nodes
}

function coinbaseTx(height: number, outs: readonly TxOut[]): TxSkeleton {
    let hb = Array.from(u32le(height))
    while (hb.length > 1 && hb[hb.length - 1] === 0 && (hb[hb.length - 2]! & 0x80) === 0) hb = hb.slice(0, -1)
    const tag = new TextEncoder().encode("besign-mock")
    const sig = concatBytes(Uint8Array.of(hb.length), Uint8Array.from(hb), Uint8Array.of(tag.length), tag)
    return {
        version: 1,
        inputs: [{ prevTxid: new Uint8Array(32), prevVout: 0xffffffff, unlockingScript: sig, sequence: 0xffffffff }],
        outputs: outs,
        lockTime: 0,
    }
}

function burnScript(text: string): Uint8Array {
    return concatBytes(Uint8Array.of(0x00, 0x6a), new TextEncoder().encode(text))
}

class Reader {
    pos = 0
    constructor(private readonly b: Uint8Array) {}
    take(n: number): Uint8Array {
        if (this.pos + n > this.b.length) throw new RangeError("truncated")
        const out = this.b.subarray(this.pos, this.pos + n)
        this.pos += n
        return out
    }
    u32(): number {
        const x = this.take(4)
        return (x[0]! | (x[1]! << 8) | (x[2]! << 16)) + x[3]! * 0x1000000
    }
    u64(): number {
        const lo = this.u32()
        const hi = this.u32()
        return hi * 0x100000000 + lo
    }
    varint(): number {
        const f = this.take(1)[0]!
        if (f < 0xfd) return f
        if (f === 0xfd) {
            const x = this.take(2)
            return x[0]! | (x[1]! << 8)
        }
        if (f === 0xfe) return this.u32()
        return this.u64()
    }
}

/** EF（Extended Format）を標準の直列化にする。ARC への本文は EF なので */
export function efToStandard(ef: Uint8Array): Uint8Array {
    const r = new Reader(ef)
    const version = r.u32()
    r.take(6)
    const nIn = r.varint()
    const inputs = []
    for (let i = 0; i < nIn; i++) {
        const prevTxid = r.take(32).slice()
        const prevVout = r.u32()
        const unlockingScript = r.take(r.varint()).slice()
        const sequence = r.u32()
        r.u64()
        r.take(r.varint())
        inputs.push({ prevTxid, prevVout, unlockingScript, sequence })
    }
    const nOut = r.varint()
    const outputs = []
    for (let i = 0; i < nOut; i++) {
        const satoshis = r.u64()
        outputs.push({ satoshis, lockingScript: r.take(r.varint()).slice() })
    }
    const lockTime = r.u32()
    if (r.pos !== ef.length) throw new RangeError("trailing bytes")
    return serializeTx({ version, inputs, outputs, lockTime })
}

/** 標準か EF のバイト列を読む。モックはリレー自身からしか呼ばれないので、厳格な解析でよい */
export function parseAny(b: Uint8Array): ParsedTx {
    if (b.length < 10) throw new RangeError("not a transaction")
    const std =
        b[4] === 0 && b[5] === 0 && b[6] === 0 && b[7] === 0 && b[8] === 0 && b[9] === 0xef ? efToStandard(b) : b
    return parseStrict(std)
}

export class MockChain {
    private readonly db: RelayDb
    private readonly o: MockChainOptions

    constructor(db: RelayDb, o: MockChainOptions) {
        this.db = db
        this.o = o
    }

    /** チェーンが空なら、genesis と疑似 UTXO を払うブロック 1 を作る */
    init(): void {
        if (this.db.mockBlockCount() > 0) return
        this.db.transaction(() => {
            this.mine([{ satoshis: 0, lockingScript: burnScript("besign mock genesis") }])
            const outs: TxOut[] = []
            for (let i = 0; i < this.o.anchors; i++)
                outs.push({ satoshis: this.o.anchorSats, lockingScript: this.o.sponsorScript })
            for (let i = 0; i < this.o.funding; i++)
                outs.push({ satoshis: this.o.fundingSats, lockingScript: this.o.sponsorScript })
            if (outs.length === 0) outs.push({ satoshis: 0, lockingScript: burnScript("besign mock genesis") })
            this.mine(outs)
        })
    }

    /** メモリプール全体で 1 ブロック採掘する */
    mineBlock(): { hash: string; height: number } {
        const b = this.db.transaction(() => this.mine(null))
        this.o.logger?.debug("mock block mined", { height: b.height, hash: b.hash })
        return { hash: b.hash, height: b.height }
    }

    private mine(coinbaseOuts: TxOut[] | null): MockBlockRow {
        const height = this.db.mockBlockCount()
        const outs = coinbaseOuts ?? [{ satoshis: 0, lockingScript: burnScript(`besign mock block ${height}`) }]
        const cb = coinbaseTx(height, outs)
        const cbRaw = serializeTx(cb)
        const cbId = txidHex(cbRaw)
        this.db.mockInsertTx(
            { txid: cbId, raw: cbRaw, height, idx: 0 },
            outs.map((o) => ({ script: toHex(o.lockingScript), sats: o.satoshis })),
            [],
        )
        const ids = [cbId, ...this.db.mockMempool()]
        ids.forEach((id, i) => {
            if (i > 0) this.db.mockSetTxBlock(id, height, i)
        })
        let prev: Uint8Array = new Uint8Array(32)
        let prevTime = 0
        if (height > 0) {
            const pb = this.db.mockBlockAt(height - 1)
            if (pb === null) throw new Error("mock chain is missing a block")
            prev = internalTxid(pb.hash)
            prevTime = pb.time
        }
        let time = Math.floor(this.o.now() / 1000)
        if (time <= prevTime) time = prevTime + 1
        const internalIds = ids.map((id) => internalTxid(id))
        const merkle = merkleRoot(internalIds)
        const hdr = new Uint8Array(80)
        hdr.set(u32le(0x20000000), 0)
        hdr.set(prev, 4)
        hdr.set(merkle, 36)
        hdr.set(u32le(time), 68)
        hdr.set(u32le(REGTEST_BITS), 72)
        const target = compactTarget(REGTEST_BITS)
        let nonce = 0
        let h: Uint8Array
        for (;;) {
            hdr.set(u32le(nonce), 76)
            h = sha256d(hdr)
            if (hashToBig(h) <= target) break
            nonce = (nonce + 1) >>> 0
        }
        const row: MockBlockRow = {
            height,
            hash: displayTxid(h),
            header: hdr,
            merkle: displayTxid(merkle),
            time,
            nonce,
            txids: ids,
        }
        this.db.mockInsertBlock(row)
        return row
    }

    /** ノードのメモリプールのように検査して保存する。入力が存在し未使用であること、厳格なフラグでスクリプトが通ること、入力が出力を賄うこと */
    accept(tx: ParsedTx): AcceptResult {
        const raw = serializeTx(tx)
        const txid = txidHex(raw)
        if (this.db.mockTx(txid) !== null) return { kind: "known", txid }
        if (tx.lockTime !== 0) return { kind: "invalid", txid, reason: "non-final transaction" }
        let inSum = 0
        const prevOuts: { satoshis: number; lockingScript: Uint8Array }[] = []
        const spends: string[] = []
        for (const input of tx.inputs) {
            const ptxid = displayTxid(input.prevTxid)
            const op = outpointKey(ptxid, input.prevVout)
            if (this.db.mockTxHeight(ptxid) === null) return { kind: "missing_inputs", txid, reason: "missing inputs" }
            const po = this.db.mockOutput(ptxid, input.prevVout)
            if (po === null) return { kind: "invalid", txid, reason: "bad-txns-inputs-missingorspent" }
            const sp = this.db.mockSpender(op)
            if (sp !== null && sp.txid !== txid) {
                return { kind: "double_spend", txid, competing: sp.txid, reason: "txn-mempool-conflict" }
            }
            const lockingScript = bytesOfHex(po.script)
            prevOuts.push({ satoshis: po.sats, lockingScript })
            inSum += po.sats
            spends.push(op)
        }
        const outSum = tx.outputs.reduce((s, o) => s + o.satoshis, 0)
        if (outSum > inSum) return { kind: "invalid", txid, reason: "bad-txns-in-belowout" }
        for (let i = 0; i < tx.inputs.length; i++) {
            try {
                verifyInput(tx, i, prevOuts[i]!)
            } catch (e) {
                return {
                    kind: "invalid",
                    txid,
                    reason: `mandatory-script-verify-flag-failed: ${e instanceof Error ? e.message : String(e)}`,
                }
            }
        }
        this.db.transaction(() => {
            this.db.mockSetFlag("rejected", txid, false)
            this.db.mockInsertTx(
                { txid, raw, height: -1, idx: 0 },
                tx.outputs.map((o) => ({ script: toHex(o.lockingScript), sats: o.satoshis })),
                spends,
            )
        })
        return { kind: "ok", txid }
    }

    /** 標準か EF のバイト列を直接受け付ける（テスト用） */
    submit(b: Uint8Array): void {
        const r = this.accept(parseAny(b))
        if (r.kind === "ok" || r.kind === "known") return
        if (r.kind === "double_spend") throw new Error(`double spend (competing ${r.competing})`)
        throw new Error(r.reason ?? r.kind)
    }

    /** 次の ARC ブロードキャストに 1 回だけ失敗を仕込む */
    inject(kind: InjectKind): void {
        this.db.setMeta(INJECT_META, kind)
    }

    takeInject(): InjectKind | null {
        const k = this.db.getMeta(INJECT_META)
        if (k === null) return null
        this.db.deleteMeta(INJECT_META)
        return isInjectKind(k) ? k : null
    }

    tip(): { height: number; hash: string } {
        const b = this.db.mockTip()
        if (b === null) throw new Error("mock chain is empty")
        return { height: b.height, hash: b.hash }
    }

    hasTx(txid: string): boolean {
        return this.db.mockTx(txid.toLowerCase()) !== null
    }

    mempoolSize(): number {
        return this.db.mockMempool().length
    }

    blockCount(): number {
        return this.db.mockBlockCount()
    }

    get store(): RelayDb {
        return this.db
    }
}
