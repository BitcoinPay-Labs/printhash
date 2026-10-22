// ジャーナルのメモリ上の索引（冪等キー、使用済みの出力点、未承認の深さ）

import type { TxSkeleton } from "@printhash/bsc"
import { type JournalRecord, JournalState } from "@printhash/db"
import { inputOutpointKey, parseStrict, txidHex } from "../txrules"

export type MutableRecord = { -readonly [K in keyof JournalRecord]: JournalRecord[K] }

/** ジャーナルの 1 件と、そこから導いた値 */
export interface Entry {
    rec: MutableRecord
    readonly raw: Uint8Array
    /** 入力の出力点（入力の順） */
    readonly inputs: readonly string[]
    /** 出力の金額（出力の順） */
    readonly outSats: readonly number[]
    changeAdded: boolean
    lastChecked: number
    lastResendAt: number
}

export interface SpendRef {
    readonly txid: string
    readonly vin: number
}

export function newEntry(rec: JournalRecord, raw: Uint8Array, tx: TxSkeleton): Entry {
    return {
        rec: { ...rec },
        raw,
        inputs: tx.inputs.map(inputOutpointKey),
        outSats: tx.outputs.map((o) => o.satoshis),
        changeAdded: false,
        lastChecked: 0,
        lastResendAt: 0,
    }
}

export function entryFromRow(rec: JournalRecord, raw: Uint8Array): Entry {
    if (raw.length === 0) throw new Error(`journal record ${rec.txid}: missing raw transaction`)
    if (txidHex(raw) !== rec.txid) throw new Error(`journal record ${rec.txid}: raw does not hash to txid`)
    return newEntry(rec, raw, parseStrict(raw))
}

export class Ledger {
    readonly byTxid = new Map<string, Entry>()
    readonly byIdem = new Map<string, string[]>()
    /** 出力点 → 使用 Tx（FAILED 以外） */
    readonly spentBy = new Map<string, SpendRef>()

    add(e: Entry): void {
        this.byTxid.set(e.rec.txid, e)
        if (e.rec.idemKey !== "") {
            const ids = this.byIdem.get(e.rec.idemKey) ?? []
            ids.push(e.rec.txid)
            this.byIdem.set(e.rec.idemKey, ids)
        }
        if (e.rec.state !== JournalState.Failed) {
            e.inputs.forEach((op, i) => {
                this.spentBy.set(op, { txid: e.rec.txid, vin: i })
            })
        }
    }

    remove(txid: string): void {
        const e = this.byTxid.get(txid)
        if (!e) return
        this.byTxid.delete(txid)
        for (const op of e.inputs) {
            if (this.spentBy.get(op)?.txid === txid) this.spentBy.delete(op)
        }
        const ids = this.byIdem.get(e.rec.idemKey)
        if (ids) {
            const out = ids.filter((id) => id !== txid)
            if (out.length === 0) this.byIdem.delete(e.rec.idemKey)
            else this.byIdem.set(e.rec.idemKey, out)
        }
    }

    /** 冪等キーの最新の FAILED でない記録 */
    active(idem: string): Entry | null {
        const ids = this.byIdem.get(idem) ?? []
        for (let i = ids.length - 1; i >= 0; i--) {
            const e = this.byTxid.get(ids[i]!)
            if (e && e.rec.state !== JournalState.Failed) return e
        }
        return null
    }

    /** 台帳から返してよい Tx（FAILED は返さない） */
    served(txid: string): Entry | null {
        const e = this.byTxid.get(txid)
        return e && e.rec.state !== JournalState.Failed ? e : null
    }

    dropSpends(e: Entry): void {
        for (const op of e.inputs) {
            if (this.spentBy.get(op)?.txid === e.rec.txid) this.spentBy.delete(op)
        }
    }

    /**
     * txid の出力の未承認祖先の深さ。承認済みなら 0、そうでなければ 1 + 親の最大。
     * 台帳にない外部の親は ext[txid] が true なら 0、そうでなければ 1
     */
    depth(txid: string, ext: ReadonlyMap<string, boolean>, memo: Map<string, number>): number {
        const m = memo.get(txid)
        if (m !== undefined) return m
        memo.set(txid, 1)
        const e = this.byTxid.get(txid)
        let d: number
        if (!e) d = ext.get(txid) === true ? 0 : 1
        else if (e.rec.state === JournalState.Mined) d = 0
        else {
            let mx = 0
            for (const p of e.rec.parentTxids) mx = Math.max(mx, this.depth(p, ext, memo))
            d = mx + 1
        }
        memo.set(txid, d)
        return d
    }
}
