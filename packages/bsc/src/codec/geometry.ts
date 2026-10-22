// Small geometry / identifier helpers shared by the UI and the tx/status modules.

import type { Outpoint } from "../model"
import { ByteWriter, reverseBytes, toHex, txidHexToInternal } from "./bytes"

/** besign UI field rectangle: percentages of the display viewport, top-left origin (SPEC §3.8). */
export interface PercentRect {
    readonly xPct: number
    readonly yPct: number
    readonly widthPct: number
    readonly heightPct: number
}

export interface FieldRectQ {
    readonly x_q: number
    readonly y_q: number
    readonly w_q: number
    readonly h_q: number
}

/**
 * SPEC §3.8 conversion from UI percentages to a bottom-left-origin q rectangle:
 * x_q = round(xPct·W/100), r = round((xPct+widthPct)·W/100), t = round(yPct·H/100),
 * b = round((yPct+heightPct)·H/100), y_q = H − b, w_q = r − x_q, h_q = b − t.
 */
export function fieldRectFromPercent(page: { readonly w_q: number; readonly h_q: number }, p: PercentRect): FieldRectQ {
    const W = page.w_q
    const H = page.h_q
    const x_q = Math.round((p.xPct * W) / 100)
    const r = Math.round(((p.xPct + p.widthPct) * W) / 100)
    const t = Math.round((p.yPct * H) / 100)
    const b = Math.round(((p.yPct + p.heightPct) * H) / 100)
    return { x_q, y_q: H - b, w_q: r - x_q, h_q: b - t }
}

/** Inverse of {@link fieldRectFromPercent} for display. */
export function fieldRectToPercent(page: { readonly w_q: number; readonly h_q: number }, f: FieldRectQ): PercentRect {
    const W = page.w_q
    const H = page.h_q
    return {
        xPct: (f.x_q / W) * 100,
        yPct: ((H - f.y_q - f.h_q) / H) * 100,
        widthPct: (f.w_q / W) * 100,
        heightPct: (f.h_q / H) * 100,
    }
}

/** SPEC §6 step 0: trim + lower-case; returns the 64-hex id or null (BAD_ID). */
export function normalizeContractId(input: string): string | null {
    const s = typeof input === "string" ? input.trim().toLowerCase() : ""
    return /^[0-9a-f]{64}$/.test(s) ? s : null
}

/** Outpoint from a display-order txid hex and vout (e.g. the relay's reserved anchor). */
export function outpointFromTxidHex(txidHex: string, vout: number): Outpoint | null {
    const txid = txidHexToInternal(txidHex)
    if (txid === null || !Number.isInteger(vout) || vout < 0 || vout > 0xffffffff) return null
    return { txid, vout }
}

/** 36-byte serialisation: txid (internal order) || u32le vout (META.anchor, tx inputs). */
export function encodeOutpoint(o: Outpoint): Uint8Array {
    if (o.txid.length !== 32) throw new RangeError("outpoint txid must be 32 bytes")
    const w = new ByteWriter(36)
    w.bytes(o.txid)
    w.u32le(o.vout)
    return w.toBytes()
}

/** Display-order txid hex of an outpoint. */
export function outpointTxidHex(o: Outpoint): string {
    return toHex(reverseBytes(o.txid))
}
