// An in-memory relay speaking the SPEC §7.1 HTTP API through an injected fetch,
// backed by FakeChain. It funds and signs like the real relay (§7.2) and runs
// every input through @bsv/sdk Spend before "broadcasting".

import type { PrivateKey } from "@bsv/sdk"
import {
    extractTx1,
    type FetchLike,
    findMarkerInput,
    fromHex,
    parseMarkerUnlockingScript,
    parseRawTx,
    privateKeyFromBytes,
    publicKeyOf,
    RelayClient,
    serializeTx,
    sha256,
    toHex,
    txidInternalToHex,
} from "../src/index"
import { det, FakeChain, fundAndSign, p2pkhScript, type Utxo, validateAllInputs } from "./sim"

interface Reservation {
    id: string
    anchor: Utxo
    expiresAt: number
    used: boolean
}

export class FakeRelay {
    readonly chain = new FakeChain()
    readonly sponsorPriv: PrivateKey
    private readonly reservations = new Map<string, Reservation>()
    private nextAnchor = 0
    private nextFunding = 0
    now = 1_780_000_000
    /** Client part hash per marker outpoint (idempotency, §7.2). */
    private readonly responseParts = new Map<string, { part: string; txid: string }>()

    constructor(label = "fake-relay") {
        this.sponsorPriv = privateKeyFromBytes(det(`${label}/sponsor`))!
    }

    private sponsorScript(): Uint8Array {
        return p2pkhScript(publicKeyOf(this.sponsorPriv))
    }

    private newUtxo(kind: "anchor" | "funding", satoshis: number): Utxo {
        const n = kind === "anchor" ? this.nextAnchor++ : this.nextFunding++
        return { txid: det(`${kind}-${n}`), vout: n % 3, satoshis, lockingScript: this.sponsorScript() }
    }

    private json(status: number, body: unknown) {
        return { status, text: async () => JSON.stringify(body) }
    }

    private error(status: number, code: string, message: string, spendingTxid?: string) {
        return this.json(status, { error: { code, message, ...(spendingTxid ? { spendingTxid } : {}) } })
    }

    readonly fetch: FetchLike = async (url, init) => {
        const path = new URL(url).pathname
        const body = init.body ? (JSON.parse(init.body) as Record<string, unknown>) : {}
        let m: RegExpMatchArray | null
        if (init.method === "POST" && path === "/v1/contracts/reserve") {
            const anchor = this.newUtxo("anchor", 5000)
            const id = `res-${this.reservations.size + 1}`
            this.reservations.set(id, { id, anchor, expiresAt: this.now + 600, used: false })
            return this.json(200, {
                reservationId: id,
                anchor: {
                    txid: txidInternalToHex(anchor.txid),
                    vout: anchor.vout,
                    satoshis: anchor.satoshis,
                    lockingScriptHex: toHex(anchor.lockingScript),
                },
                expiresAt: this.now + 600,
            })
        }
        if (init.method === "POST" && path === "/v1/contracts") {
            const res = this.reservations.get(String(body["reservationId"]))
            const raw = fromHex(String(body["rawTx"]))
            if (raw === null) return this.error(400, "BAD_SHAPE", "hex")
            const p = parseRawTx(raw)
            if (!p.ok) return this.error(400, "BAD_SHAPE", p.error.message)
            if (res === undefined || res.used || res.expiresAt <= this.now)
                return this.error(409, "RESERVATION_INVALID", "reservation")
            const vin0 = p.value.inputs[0]!
            if (
                p.value.inputs.length !== 1 ||
                p.value.outputs.length !== 2 ||
                txidInternalToHex(vin0.prevTxid) !== txidInternalToHex(res.anchor.txid) ||
                vin0.prevVout !== res.anchor.vout ||
                vin0.unlockingScript.length !== 0
            )
                return this.error(400, "BAD_SHAPE", "shape")
            if (!extractTx1(p.value).ok) return this.error(400, "BAD_SHAPE", "not a contract")
            const funded = fundAndSign(p.value, {
                relaySignedClientInputs: new Map([[0, res.anchor]]),
                presignedClientInputs: new Map(),
                funding: [],
                sponsorPriv: this.sponsorPriv,
            })
            validateAllInputs(funded.parsed, funded.sources)
            res.used = true
            this.chain.add(funded.parsed.raw)
            return this.json(200, { txid: funded.parsed.txidHex, rawTx: toHex(funded.parsed.raw), state: "SEEN" })
        }
        if (init.method === "POST" && path === "/v1/responses") {
            const raw = fromHex(String(body["rawTx"]))
            if (raw === null) return this.error(400, "BAD_SHAPE", "hex")
            const p = parseRawTx(raw)
            if (!p.ok || p.value.inputs.length !== 1 || p.value.outputs.length !== 1)
                return this.error(400, "BAD_SHAPE", "shape")
            const vin0 = p.value.inputs[0]!
            if (vin0.prevVout !== 1 || parseMarkerUnlockingScript(vin0.unlockingScript) === null)
                return this.error(400, "BAD_SHAPE", "vin0")
            const parentId = txidInternalToHex(vin0.prevTxid)
            const parentRaw = this.chain.txs.get(parentId)
            if (parentRaw === undefined) return this.error(400, "BAD_SHAPE", "unknown parent")
            const parent = parseRawTx(parentRaw)
            if (!parent.ok) return this.error(400, "BAD_SHAPE", "parent")
            const shape = extractTx1(parent.value)
            if (!shape.ok) return this.error(400, "BAD_SHAPE", "parent is not a contract")
            const key = `${parentId}:1`
            const part = toHex(sha256(serializeTx({ ...p.value, inputs: [vin0] })))
            const prev = this.responseParts.get(key)
            if (prev !== undefined) {
                if (prev.part === part) {
                    const existing = this.chain.txs.get(prev.txid)!
                    return this.json(200, { txid: prev.txid, rawTx: toHex(existing), state: "SEEN" })
                }
                return this.error(409, "CONFLICT", "already responded", prev.txid)
            }
            const marker: Utxo = { txid: vin0.prevTxid, vout: 1, satoshis: 1, lockingScript: shape.value.markerScript }
            try {
                validateAllInputs(p.value, [marker])
            } catch {
                return this.error(400, "SCRIPT_FAILED", "vin0 script")
            }
            const funded = fundAndSign(p.value, {
                relaySignedClientInputs: new Map(),
                presignedClientInputs: new Map([[0, marker]]),
                funding: [this.newUtxo("funding", 20_000)],
                sponsorPriv: this.sponsorPriv,
            })
            validateAllInputs(funded.parsed, funded.sources)
            if (findMarkerInput(funded.parsed, vin0.prevTxid) !== 0) throw new Error("relay reordered inputs")
            this.chain.add(funded.parsed.raw)
            this.responseParts.set(key, { part, txid: funded.parsed.txidHex })
            return this.json(200, { txid: funded.parsed.txidHex, rawTx: toHex(funded.parsed.raw), state: "SEEN" })
        }
        if (init.method === "GET" && (m = path.match(/^\/v1\/tx\/([0-9a-f]{64})\/hex$/))) {
            const r = await this.chain.getTx(m[1]!)
            return r.ok ? this.json(200, { hex: toHex(r.value) }) : this.error(404, "NOT_FOUND", "tx")
        }
        if (init.method === "GET" && (m = path.match(/^\/v1\/tx\/([0-9a-f]{64})\/out\/(\d+)\/spent$/))) {
            if (!this.chain.txs.has(m[1]!)) return this.error(404, "NOT_FOUND", "tx")
            const r = await this.chain.getSpent(m[1]!, Number(m[2]))
            return r.ok ? this.json(200, r.value) : this.error(502, "UPSTREAM", "x")
        }
        if (init.method === "GET" && (m = path.match(/^\/v1\/tx\/([0-9a-f]{64})\/status$/))) {
            const r = await this.chain.getTxStatus(m[1]!)
            if (!r.ok) return this.error(404, "NOT_FOUND", "tx")
            return this.json(200, {
                confirmations: r.value.confirmations,
                ...(r.value.blockHash ? { blockHash: r.value.blockHash, blockHeight: r.value.blockHeight } : {}),
            })
        }
        if (init.method === "GET" && (m = path.match(/^\/v1\/tx\/([0-9a-f]{64})\/proof$/))) {
            const r = await this.chain.getProof(m[1]!)
            return r.ok ? this.json(200, r.value) : this.error(404, "NOT_FOUND", "proof")
        }
        if (init.method === "GET" && (m = path.match(/^\/v1\/header\/([0-9a-f]{64})$/))) {
            const r = await this.chain.getHeader(m[1]!)
            return r.ok
                ? this.json(200, {
                      hash: r.value.hash,
                      height: r.value.height,
                      raw: toHex(r.value.raw),
                      nextblockhash: r.value.nextBlockHash,
                  })
                : this.error(404, "NOT_FOUND", "header")
        }
        return this.error(404, "NOT_FOUND", `no route ${init.method} ${path}`)
    }

    /**
     * A RelayClient talking to this relay. `deviceNow` (UNIX seconds) is the
     * client's own clock; it defaults to the relay clock (no skew).
     */
    client(opts: { readonly deviceNow?: () => number } = {}): RelayClient {
        const deviceNow = opts.deviceNow ?? (() => this.now)
        return new RelayClient({ baseUrl: "https://relay.test", fetch: this.fetch, now: () => deviceNow() * 1000 })
    }
}
