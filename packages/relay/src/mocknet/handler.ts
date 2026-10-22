// モックのチェーンを WhatsOnChain と ARC の形で返す fetch。リレーは testnet と同じクライアントのコードで読む。
// "timeout" の注入は、次の ARC ブロードキャストの通信のタイムアウトとして起こす

import { concatBytes, sha256d, toHex } from "@printhash/bsc"
import { p2pkhScriptFromAddress } from "../keys"
import type { Fetcher } from "../upstream/woc"
import { bytesOfHex, displayTxid, internalTxid, isHex64, outpointKey } from "../util"
import { type AcceptResult, InjectKind, type MockChain, parseAny, REGTEST_BITS, tscNodes } from "./chain"

export const MOCK_HOST = "mocknet.internal"
export const MOCK_WOC_BASE = `http://${MOCK_HOST}/woc/v1/bsv/test`
export const MOCK_ARC_BASE = `http://${MOCK_HOST}/arc/v1`
const WOC_PREFIX = "/woc/v1/bsv/test/"
const ARC_PREFIX = "/arc/v1/"
const INJECT_HEADER = "X-Mock-Inject"

function json(status: number, v: unknown): Response {
    return new Response(`${JSON.stringify(v)}\n`, { status, headers: { "Content-Type": "application/json" } })
}

function text(status: number, s: string): Response {
    return new Response(s, { status, headers: { "Content-Type": "text/plain" } })
}

function hash(s: string | undefined): string | null {
    return s !== undefined && isHex64(s) ? s.toLowerCase() : null
}

/** モックのチェーンを裏に持つ fetch。ソケットは使わない */
export function mockFetcher(chain: MockChain, now: () => number): Fetcher {
    return async (req: Request): Promise<Response> => {
        const url = new URL(req.url)
        if (url.host !== MOCK_HOST) throw new TypeError(`mocknet: unknown host ${url.host}`)
        if (req.signal.aborted) throw req.signal.reason
        const body = req.method === "POST" ? new Uint8Array(await req.arrayBuffer()) : new Uint8Array(0)
        let inject: InjectKind | null = null
        if (req.method === "POST" && url.pathname === `${ARC_PREFIX}tx`) {
            inject = chain.takeInject()
            if (inject === InjectKind.Timeout) {
                try {
                    chain.store.mockSetFlag("woc_fail", parseAny(body).txidHex, true)
                } catch {
                    // 解析できない本文は ARC が 463 で返すので、ここでは何もしない
                }
                throw new DOMException("mocknet: injected timeout", "TimeoutError")
            }
        }
        const p = url.pathname
        if (p.startsWith(WOC_PREFIX)) return serveWoc(chain, req.method, p.slice(WOC_PREFIX.length).split("/"), body)
        if (p.startsWith(ARC_PREFIX)) {
            const headers = new Headers(req.headers)
            if (inject !== null) headers.set(INJECT_HEADER, inject)
            return serveArc(chain, req.method, p.slice(ARC_PREFIX.length).split("/"), body, headers, now)
        }
        return text(404, "Not Found")
    }
}

function serveWoc(chain: MockChain, method: string, seg: string[], body: Uint8Array): Response {
    const db = chain.store
    const [a, b, c, d] = seg
    if (method === "GET" && seg.length === 3 && a === "tx" && b === "hash") return wocTxStatus(chain, c)
    if (method === "GET" && seg.length === 3 && a === "tx" && c === "hex") {
        const id = hash(b)
        if (id === null) return text(400, "bad txid")
        const e = db.mockTx(id)
        return e === null ? text(404, "Not Found") : text(200, toHex(e.raw))
    }
    if (method === "GET" && seg.length === 4 && a === "tx" && c === "proof" && d === "tsc") return wocProof(chain, b)
    if (method === "GET" && seg.length === 4 && a === "tx" && d === "spent") return wocSpent(chain, b, c)
    if (method === "GET" && seg.length === 3 && a === "block" && c === "header") return wocHeader(chain, b ?? "")
    if (method === "GET" && seg.length === 2 && a === "chain" && b === "info") {
        const tip = db.mockTip()
        if (tip === null) return text(500, "empty chain")
        return json(200, {
            chain: "test",
            blocks: tip.height,
            headers: tip.height,
            bestblockhash: tip.hash,
            mediantime: tip.time,
        })
    }
    if (method === "GET" && seg.length === 4 && a === "address" && c === "unspent" && d === "all")
        return wocUnspent(chain, b ?? "")
    if (method === "POST" && seg.length === 2 && a === "tx" && b === "raw") return wocBroadcast(chain, body)
    return text(404, "Not Found")
}

function confirmations(chain: MockChain, height: number): number {
    return height < 0 ? 0 : chain.blockCount() - height
}

function wocTxStatus(chain: MockChain, id0: string | undefined): Response {
    const id = hash(id0)
    if (id === null) return text(400, "bad txid")
    const e = chain.store.mockTx(id)
    if (e === null) return text(404, "Not Found")
    const out: Record<string, unknown> = { txid: id, hash: id, size: e.raw.length, version: 1, locktime: 0 }
    if (e.height >= 0) {
        const b = chain.store.mockBlockAt(e.height)
        if (b !== null) {
            out.blockhash = b.hash
            out.blockheight = b.height
            out.blocktime = b.time
            out.time = b.time
            out.confirmations = confirmations(chain, e.height)
        }
    }
    return json(200, out)
}

function wocSpent(chain: MockChain, id0: string | undefined, voutS: string | undefined): Response {
    const id = hash(id0)
    if (id === null || voutS === undefined || !/^\d{1,10}$/.test(voutS) || Number(voutS) > 0xffffffff)
        return text(400, "bad request")
    const vout = Number(voutS)
    const db = chain.store
    if (db.mockTxHeight(id) === null || db.mockOutput(id, vout) === null) return text(400, "unknown output")
    const sp = db.mockSpender(outpointKey(id, vout))
    if (sp === null) return text(404, "Not Found")
    const h = db.mockTxHeight(sp.txid)
    return json(200, { txid: sp.txid, vin: sp.vin, status: h !== null && h >= 0 ? "confirmed" : "unconfirmed" })
}

function wocProof(chain: MockChain, id0: string | undefined): Response {
    const id = hash(id0)
    if (id === null) return text(400, "bad txid")
    const e = chain.store.mockTx(id)
    if (e === null) return text(404, "Not Found")
    if (e.height < 0) return json(200, null)
    const b = chain.store.mockBlockAt(e.height)
    if (b === null) return text(500, "missing block")
    return json(200, [
        {
            index: e.idx,
            txOrId: id,
            target: b.hash,
            nodes: tscNodes(
                b.txids.map((t) => internalTxid(t)),
                e.idx,
            ),
            targetType: "hash",
        },
    ])
}

function wocHeader(chain: MockChain, id: string): Response {
    const db = chain.store
    const h = hash(id)
    let b = h !== null ? db.mockBlockByHash(h) : null
    if (b === null && h === null && /^\d{1,10}$/.test(id) && Number(id) < 2 ** 31) b = db.mockBlockAt(Number(id))
    if (b === null) return text(404, "Not Found")
    const count = db.mockBlockCount()
    const out: Record<string, unknown> = {
        hash: b.hash,
        confirmations: count - b.height,
        size: 80,
        height: b.height,
        version: 0x20000000,
        versionHex: "20000000",
        merkleroot: b.merkle,
        time: b.time,
        mediantime: b.time,
        nonce: b.nonce,
        bits: REGTEST_BITS.toString(16).padStart(8, "0"),
        difficulty: 4.656542373906925e-10,
        chainwork: (2 * (b.height + 1)).toString(16).padStart(64, "0"),
        txcount: b.txids.length,
    }
    if (b.height > 0) {
        const pb = db.mockBlockAt(b.height - 1)
        if (pb !== null) out.previousblockhash = pb.hash
    }
    if (b.height + 1 < count) {
        const nb = db.mockBlockAt(b.height + 1)
        if (nb !== null) out.nextblockhash = nb.hash
    }
    return json(200, out)
}

function wocUnspent(chain: MockChain, addr: string): Response {
    const lock = p2pkhScriptFromAddress(addr)
    if (lock === null) return text(400, "bad address")
    const db = chain.store
    const script = toHex(lock)
    const items: Record<string, unknown>[] = []
    for (const o of db.mockOutputsByScript(script)) {
        const height = db.mockTxHeight(o.txid)
        if (height === null) continue
        let inMempool = false
        const sp = db.mockSpender(outpointKey(o.txid, o.vout))
        if (sp !== null) {
            const sh = db.mockTxHeight(sp.txid)
            if (sh !== null && sh >= 0) continue
            inMempool = true
        }
        items.push({
            height: height >= 0 ? height : 0,
            tx_pos: o.vout,
            tx_hash: o.txid,
            value: o.sats,
            isSpentInMempoolTx: inMempool,
            status: height >= 0 ? "confirmed" : "unconfirmed",
        })
    }
    return json(200, { address: addr, script, result: items, error: "" })
}

function wocBroadcast(chain: MockChain, body: Uint8Array): Response {
    let txhex: unknown
    try {
        txhex = (JSON.parse(new TextDecoder().decode(body)) as { txhex?: unknown }).txhex
    } catch {
        return text(400, "unexpected response code 400: invalid json")
    }
    let tx: ReturnType<typeof parseAny>
    try {
        tx = parseAny(bytesOfHex(String(txhex)))
    } catch {
        return text(400, "unexpected response code 400: TX decode failed")
    }
    const db = chain.store
    if (db.mockHasFlag("woc_fail", tx.txidHex)) {
        db.mockSetFlag("woc_fail", tx.txidHex, false)
        return text(500, "unexpected response code 500: internal error")
    }
    const res = chain.accept(tx)
    switch (res.kind) {
        case "ok":
            return json(200, res.txid)
        case "known":
            return text(400, "unexpected response code 500: 257: txn-already-known")
        case "double_spend":
            return text(400, "unexpected response code 500: 258: txn-mempool-conflict")
        case "missing_inputs":
            return text(400, "unexpected response code 500: Missing inputs")
        default:
            return text(400, `unexpected response code 500: 16: ${res.reason ?? ""}`)
    }
}

function arcBody(
    txid: string,
    status: number,
    title: string,
    txStatus: string,
    now: () => number,
): Record<string, unknown> {
    return {
        blockHash: "",
        blockHeight: 0,
        extraInfo: "",
        status,
        timestamp: new Date(now()).toISOString(),
        title,
        txStatus,
        txid,
    }
}

function arcStatusOf(chain: MockChain, txid: string, now: () => number): Record<string, unknown> | null {
    const e = chain.store.mockTx(txid)
    if (e === null) return null
    if (e.height >= 0) {
        const b = chain.store.mockBlockAt(e.height)
        const m = arcBody(txid, 200, "OK", "MINED", now)
        m.blockHash = b?.hash ?? ""
        m.blockHeight = e.height
        return m
    }
    return arcBody(txid, 200, "OK", "SEEN_ON_NETWORK", now)
}

/** 擬似的な競合 txid（決定的）。H2("besign-mock-competing" || txid 内部順) の表示順 */
function competingFor(txid: string): string {
    return displayTxid(sha256d(concatBytes(new TextEncoder().encode("besign-mock-competing"), internalTxid(txid))))
}

function serveArc(
    chain: MockChain,
    method: string,
    seg: string[],
    body: Uint8Array,
    headers: Headers,
    now: () => number,
): Response {
    const db = chain.store
    if (method === "GET" && seg.length === 1 && seg[0] === "policy") {
        return json(200, {
            policy: {
                maxscriptsizepolicy: 100000000,
                maxtxsizepolicy: 100000000,
                miningFee: { satoshis: 1, bytes: 1000 },
            },
            timestamp: new Date(now()).toISOString(),
        })
    }
    if (method === "GET" && seg.length === 2 && seg[0] === "tx") {
        const h = hash(seg[1])
        if (h === null) return json(400, { status: 400, title: "Bad request" })
        const st = arcStatusOf(chain, h, now)
        if (st !== null) return json(200, st)
        if (db.mockHasFlag("rejected", h)) return json(200, arcBody(h, 200, "OK", "REJECTED", now))
        return json(404, { status: 404, title: "Not found", txid: h })
    }
    if (method === "POST" && seg.length === 1 && seg[0] === "tx") return arcBroadcast(chain, body, headers, now)
    return json(404, { status: 404, title: "Not found" })
}

function arcBroadcast(chain: MockChain, body: Uint8Array, headers: Headers, now: () => number): Response {
    let tx: ReturnType<typeof parseAny>
    try {
        tx = parseAny(body)
    } catch (e) {
        return json(463, {
            status: 463,
            title: "Malformed transaction",
            detail: e instanceof Error ? e.message : String(e),
        })
    }
    const id = tx.txidHex
    const inject = headers.get(INJECT_HEADER)
    if (inject === InjectKind.Conflict) {
        chain.store.mockSetFlag("rejected", id, true)
        const m = arcBody(id, 200, "OK", "DOUBLE_SPEND_ATTEMPTED", now)
        m.competingTxs = [competingFor(id)]
        m.extraInfo = "injected conflict"
        return json(200, m)
    }
    if (inject === InjectKind.Submitted) {
        const res = chain.accept(tx)
        if (res.kind === "ok" || res.kind === "known") return json(200, arcBody(id, 200, "OK", "STORED", now))
        return arcReject(id, res, now)
    }
    const res = chain.accept(tx)
    if (res.kind === "ok" || res.kind === "known") {
        const st = arcStatusOf(chain, id, now)
        return json(200, st ?? arcBody(id, 200, "OK", "SEEN_ON_NETWORK", now))
    }
    return arcReject(id, res, now)
}

function arcReject(id: string, res: AcceptResult, now: () => number): Response {
    if (res.kind === "double_spend") {
        const m = arcBody(id, 200, "OK", "DOUBLE_SPEND_ATTEMPTED", now)
        m.competingTxs = [res.competing ?? ""]
        return json(200, m)
    }
    if (res.kind === "missing_inputs") return json(200, arcBody(id, 200, "OK", "SEEN_IN_ORPHAN_MEMPOOL", now))
    const m = arcBody(id, 461, "Malformed transaction", "REJECTED", now)
    m.detail = res.reason ?? ""
    return json(461, m)
}
