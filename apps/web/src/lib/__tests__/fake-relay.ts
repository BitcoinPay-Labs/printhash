// 流れのテスト用のメモリ上のリレー（SPEC §7.1 の形）。予約、/v1/contracts と /v1/responses への POST
// （§7.1 の照合が許すとおりクライアントのトランザクションをそのまま返す）、tx の hex、spent、status を読む。
// 失敗は窓口ごとに差し込める。テスト専用

import {
    type FetchLike,
    parseRawTx,
    RelayClient,
    type ResponseLike,
    toHex,
    txidHexOfRaw,
    txidInternalToHex,
} from "@printhash/bsc"

export interface FakeRelayOptions {
    /* 予約の期限に使う UNIX 秒 */
    readonly now?: () => number
    readonly reservationTtl?: number
}

type Injected = { readonly status: number; readonly body: unknown }

export class FakeRelay {
    readonly txs = new Map<string, Uint8Array>()
    /* "txid:vout" から使ったトランザクションの txid */
    readonly spent = new Map<string, string>()
    readonly posts: Array<{ readonly path: string; readonly body: Record<string, unknown> }> = []
    readonly reservations: string[] = []
    /* 窓口ごとの強制する答えの列（"POST /v1/contracts"、"GET spent" など） */
    readonly inject = new Map<string, Injected[]>()
    /* true なら POST /v1/responses は受けるが spent の索引を更新しない（伝播の遅れ） */
    lagSpent = false
    confirmations = 0
    private counter = 0

    constructor(private readonly opts: FakeRelayOptions = {}) {}

    private now(): number {
        return this.opts.now ? this.opts.now() : Math.floor(Date.now() / 1000)
    }

    queue(key: string, status: number, body: unknown, times = 1): void {
        const list = this.inject.get(key) ?? []
        for (let i = 0; i < times; i++) list.push({ status, body })
        this.inject.set(key, list)
    }

    client(): RelayClient {
        return new RelayClient({ baseUrl: "http://relay.test", fetch: this.fetch })
    }

    /* 誰かが送ったものとしてトランザクションを置く */
    addTx(raw: Uint8Array): string {
        const txid = txidHexOfRaw(raw)
        this.txs.set(txid, raw)
        return txid
    }

    readonly fetch: FetchLike = async (url, init) => {
        const path = url.replace("http://relay.test", "")
        const method = init.method ?? "GET"
        const body = init.body ? (JSON.parse(init.body) as Record<string, unknown>) : {}
        if (method === "POST") this.posts.push({ path, body })
        const key = `${method} ${path.replace(/[0-9a-f]{64}/g, ":id")}`
        const forced = this.inject.get(key)?.shift()
        if (forced) return respond(forced.status, forced.body)
        return this.route(method, path, body)
    }

    private route(method: string, path: string, body: Record<string, unknown>): ResponseLike {
        if (method === "GET" && path === "/v1/health") {
            return respond(200, {
                network: "mock",
                sponsorAddress: "mock",
                balanceSat: 1,
                feeSatPerKb: 10,
                maxPayloadBytes: 1048576,
                maxResponsePayloadBytes: 262144,
            })
        }
        if (method === "POST" && path === "/v1/contracts/reserve") {
            this.counter += 1
            const txid = this.counter.toString(16).padStart(2, "0").repeat(32)
            const reservationId = `r${this.counter}`
            this.reservations.push(reservationId)
            return respond(200, {
                reservationId,
                anchor: { txid, vout: 0, satoshis: 5000, lockingScriptHex: `76a914${"ab".repeat(20)}88ac` },
                expiresAt: this.now() + (this.opts.reservationTtl ?? 600),
            })
        }
        if (method === "POST" && (path === "/v1/contracts" || path === "/v1/responses")) {
            const raw = fromHexStrict(String(body.rawTx ?? ""))
            const p = parseRawTx(raw)
            if (!p.ok) return respond(400, { error: { code: "BAD_SHAPE", message: "bad tx" } })
            const txid = txidHexOfRaw(raw)
            if (path === "/v1/responses") {
                const vin0 = p.value.inputs[0]
                if (vin0 === undefined) return respond(400, { error: { code: "BAD_SHAPE", message: "no input" } })
                const outpoint = `${txidInternalToHex(vin0.prevTxid)}:${vin0.prevVout}`
                const prev = this.spent.get(outpoint)
                if (prev !== undefined && prev !== txid) {
                    return respond(409, { error: { code: "CONFLICT", message: "already spent", spendingTxid: prev } })
                }
                this.txs.set(txid, raw)
                if (!this.lagSpent) this.spent.set(outpoint, txid)
            } else {
                this.txs.set(txid, raw)
            }
            return respond(200, { txid, rawTx: toHex(raw), state: "SEEN" })
        }
        const hex = /^\/v1\/tx\/([0-9a-f]{64})\/hex$/.exec(path)
        if (method === "GET" && hex) {
            const raw = this.txs.get(hex[1] as string)
            return raw
                ? respond(200, { hex: toHex(raw) })
                : respond(404, { error: { code: "NOT_FOUND", message: "unknown tx" } })
        }
        const sp = /^\/v1\/tx\/([0-9a-f]{64})\/out\/(\d+)\/spent$/.exec(path)
        if (method === "GET" && sp) {
            const by = this.spent.get(`${sp[1] as string}:${sp[2] as string}`)
            return respond(200, by ? { spent: true, txid: by, vin: 0, status: "unconfirmed" } : { spent: false })
        }
        const st = /^\/v1\/tx\/([0-9a-f]{64})\/status$/.exec(path)
        if (method === "GET" && st) {
            return this.txs.has(st[1] as string)
                ? respond(200, { confirmations: this.confirmations })
                : respond(404, { error: { code: "NOT_FOUND", message: "unknown tx" } })
        }
        return respond(404, { error: { code: "NOT_FOUND", message: `no route ${method} ${path}` } })
    }
}

function respond(status: number, body: unknown): ResponseLike {
    const text = JSON.stringify(body)
    return { status, text: async () => text }
}

function fromHexStrict(hex: string): Uint8Array {
    const out = new Uint8Array(hex.length / 2)
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
    return out
}
