// SPEC §7.1 の HTTP API（Hono）。JSON、{"error":{code,message,spendingTxid?}}、規範の HTTP ステータス、
// クライアントごとの制限、IP を書かないログ

import { type BesignNetwork, fromHex, parsePrivateKeyInput, toHex } from "@printhash/bsc"
import type { McpApiKeyScope, RelayDb } from "@printhash/db"
import { ErrorCode, errorBody, isRelayError, RelayError } from "@printhash/error"
import { type Logger, logAccess } from "@printhash/log"
import { type Context, Hono } from "hono"
import type { ReadQuota } from "./core/reader"
import type { Relay } from "./core/relay"
import { generateRawApiKey, handleMcpRequest } from "./mcp"
import { isInjectKind, type MockChain } from "./mocknet/chain"
import type { Identifier, LimitClass, Limiter } from "./ratelimit"
import type { Clock, Ctx } from "./util"

/** HTTP の本文の上限（2.5 MiB、SPEC §7.2） */
export const MAX_BODY_BYTES = 2_621_440

/** Worker の入口が付ける、クライアントの IP のヘッダー */
export const CLIENT_IP_HEADER = "CF-Connecting-IP"

export interface HttpDeps {
    readonly relay: () => Relay
    /** 起動を待つ。失敗したら投げる */
    readonly ready: () => Promise<void>
    readonly db?: RelayDb
    readonly network?: BesignNetwork
    readonly identifier: Identifier
    readonly limiter: Limiter
    /** NETWORK=mock のときだけ。POST /v1/mock/inject を有効にする */
    readonly mock: (() => MockChain) | null
    readonly logger: Logger
    readonly now: Clock
}

type Env = { Variables: { route: string } }

function json(status: number, v: unknown, headers: Record<string, string> = {}): Response {
    return new Response(`${JSON.stringify(v)}\n`, {
        status,
        headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
    })
}

export function errorResponse(e: RelayError): Response {
    return json(e.status, errorBody(e.code, e.message, e.spendingTxid), { "Cache-Control": "no-store" })
}

/** 本文を上限付きで読む。超えたら TOO_LARGE */
export async function readBodyLimited(req: Request, max: number): Promise<Uint8Array> {
    const tooLarge = (): RelayError => new RelayError(ErrorCode.TooLarge, "request body exceeds 2.5 MB")
    const cl = req.headers.get("Content-Length")
    if (cl !== null && /^\d+$/.test(cl) && Number(cl) > max) throw tooLarge()
    if (req.body === null) return new Uint8Array(0)
    const reader = req.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.length
        if (total > max) {
            await reader.cancel().catch(() => {})
            throw tooLarge()
        }
        chunks.push(value)
    }
    const out = new Uint8Array(total)
    let off = 0
    for (const c of chunks) {
        out.set(c, off)
        off += c.length
    }
    return out
}

/** JSON のオブジェクトを読む。Go の json.Decoder で構造体に読むのと同じく、null は空のオブジェクトとして扱う */
async function decodeBody(req: Request): Promise<Record<string, unknown>> {
    const bytes = await readBodyLimited(req, MAX_BODY_BYTES)
    let v: unknown
    try {
        v = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
    } catch {
        throw new RelayError(ErrorCode.BadShape, "request body must be a JSON object")
    }
    if (v === null) return {}
    if (typeof v !== "object" || Array.isArray(v))
        throw new RelayError(ErrorCode.BadShape, "request body must be a JSON object")
    return v as Record<string, unknown>
}

/** 文字列か、なし（null・未指定）。それ以外の型は形の誤り */
function optString(o: Record<string, unknown>, k: string): string | null {
    const v = o[k]
    if (v === undefined || v === null) return null
    if (typeof v !== "string") throw new RelayError(ErrorCode.BadShape, "request body must be a JSON object")
    return v
}

export function decodeRawTx(s: string): Uint8Array {
    const t = s.trim()
    if (t === "" || t.length % 2 !== 0) throw new RelayError(ErrorCode.BadShape, "rawTx must be non-empty hex")
    const b = fromHex(t)
    if (b === null) throw new RelayError(ErrorCode.BadShape, "rawTx must be hex")
    return b
}

/** path の値を小文字にして ^[0-9a-f]{64}$ を求める */
export function hash64(v: string | undefined): string {
    const s = (v ?? "").toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(s)) throw new RelayError(ErrorCode.BadShape, "expected a 64-character hex hash")
    return s
}

/** 圧縮公開鍵（02/03 で始まる 66 桁の 16 進） */
export function pubkey66(v: string | undefined): string {
    const s = (v ?? "").toLowerCase()
    if (!/^0[23][0-9a-f]{64}$/.test(s))
        throw new RelayError(ErrorCode.BadShape, "expected a 66-character compressed public key")
    return s
}

/** 10 桁以内の 10 進数で max 以下 */
export function decimal(v: string | undefined, max: number): number | null {
    if (v === undefined || v === "" || v.length > 10 || !/^\d+$/.test(v)) return null
    const n = Number(v)
    return n > max ? null : n
}

export function createHttpApp(d: HttpDeps): Hono<Env> {
    const app = new Hono<Env>()

    app.use("*", async (c, next) => {
        const start = d.now()
        c.set("route", c.req.method)
        await next()
        c.res.headers.set("X-Content-Type-Options", "nosniff")
        logAccess(d.logger, { route: c.get("route"), status: c.res.status, ms: d.now() - start })
    })

    app.onError((err, _c) => {
        if (isRelayError(err)) return errorResponse(err)
        d.logger.error("panic in handler", { err: err instanceof Error ? err.message : String(err) })
        return errorResponse(new RelayError(ErrorCode.Upstream, "internal error"))
    })

    app.notFound(() => errorResponse(new RelayError(ErrorCode.NotFound, "no such endpoint")))

    const clientKey = (c: Context<Env>): string => d.identifier.keyForIp(c.req.header(CLIENT_IP_HEADER))

    const allow = (c: Context<Env>, cls: LimitClass): string => {
        const key = clientKey(c)
        if (!d.limiter.allow(key, cls))
            throw new RelayError(ErrorCode.RateLimited, "too many requests; try again later")
        return key
    }

    /** 公開の読み取りのクライアントごとの枠。キャッシュ外で WoC に行くときだけ数える */
    const quota = (c: Context<Env>): ReadQuota => {
        const key = clientKey(c)
        return () => d.limiter.allow(key, "read")
    }

    const ctxOf = (c: Context<Env>): Ctx => ({ signal: c.req.raw.signal })

    const ready = async (): Promise<Relay> => {
        try {
            await d.ready()
        } catch (e) {
            d.logger.error("relay start failed", { err: e instanceof Error ? e.message : String(e) })
            throw new RelayError(ErrorCode.Upstream, "relay is not ready; try again shortly")
        }
        return d.relay()
    }

    const route = (method: "GET" | "POST", path: string, h: (c: Context<Env>) => Promise<Response>): void => {
        const name = `${method} ${path}`
        const handler = async (c: Context<Env>): Promise<Response> => {
            c.set("route", name)
            return h(c)
        }
        if (method === "GET") app.get(path, handler)
        else app.post(path, handler)
    }

    route("GET", "/v1/health", async () => {
        const r = await ready()
        return json(200, r.health(), { "Cache-Control": "no-store" })
    })

    route("POST", "/v1/contracts/reserve", async (c) => {
        const r = await ready()
        const client = allow(c, "write")
        // 本文は使わないが読み切る（Durable Object へ転送した本文の流れを残さない）
        await readBodyLimited(c.req.raw, MAX_BODY_BYTES)
        return json(200, r.reserve(client), { "Cache-Control": "no-store" })
    })

    route("POST", "/v1/contracts", async (c) => {
        const r = await ready()
        const client = allow(c, "write")
        const body = await decodeBody(c.req.raw)
        const reservationId = optString(body, "reservationId")
        const rawTx = optString(body, "rawTx")
        if (reservationId === null || rawTx === null)
            throw new RelayError(ErrorCode.BadShape, "reservationId and rawTx are required")
        const raw = decodeRawTx(rawTx)
        const res = await r.submitContract(ctxOf(c), client, reservationId.trim(), raw)
        return json(200, res, { "Cache-Control": "no-store" })
    })

    route("POST", "/v1/responses", async (c) => {
        const r = await ready()
        const client = allow(c, "response")
        const body = await decodeBody(c.req.raw)
        const rawTx = optString(body, "rawTx")
        if (rawTx === null) throw new RelayError(ErrorCode.BadShape, "rawTx is required")
        const raw = decodeRawTx(rawTx)
        const res = await r.submitResponse(ctxOf(c), client, raw)
        return json(200, res, { "Cache-Control": "no-store" })
    })

    route("GET", "/v1/tx/:txid/hex", async (c) => {
        const r = await ready()
        const txid = hash64(c.req.param("txid"))
        return json(200, { hex: await r.reader.txHex(ctxOf(c), txid, quota(c)) })
    })

    route("GET", "/v1/tx/:txid/out/:vout/spent", async (c) => {
        const r = await ready()
        const txid = hash64(c.req.param("txid"))
        const vout = decimal(c.req.param("vout"), 0xffffffff)
        if (vout === null) throw new RelayError(ErrorCode.BadShape, "vout must be a non-negative 32-bit integer")
        const res = await r.reader.spent(ctxOf(c), txid, vout, quota(c))
        return json(200, res, res.spent ? {} : { "Cache-Control": "no-store" })
    })

    route("GET", "/v1/tx/:txid/status", async (c) => {
        const r = await ready()
        const txid = hash64(c.req.param("txid"))
        return json(200, await r.reader.txStatus(ctxOf(c), txid, quota(c)))
    })

    route("GET", "/v1/tx/:txid/proof", async (c) => {
        const r = await ready()
        const txid = hash64(c.req.param("txid"))
        return json(200, await r.reader.proof(ctxOf(c), txid, quota(c)))
    })

    route("GET", "/v1/header/height/:h", async (c) => {
        const r = await ready()
        const h = decimal(c.req.param("h"), 2 ** 31 - 1)
        if (h === null) throw new RelayError(ErrorCode.BadShape, "height must be a non-negative integer")
        return json(200, await r.reader.headerByHeight(ctxOf(c), h, quota(c)))
    })

    route("GET", "/v1/header/:hash", async (c) => {
        const r = await ready()
        const hash = hash64(c.req.param("hash"))
        return json(200, await r.reader.headerByHash(ctxOf(c), hash, quota(c)))
    })

    route("GET", "/v1/chain/tip", async (c) => {
        const r = await ready()
        return json(200, await r.reader.chainTip(ctxOf(c), quota(c)), { "Cache-Control": "no-store" })
    })

    if (d.db !== undefined) {
        const db = d.db

        route("GET", "/v1/vault/passkey/:prfHash", async (c) => {
            allow(c, "read")
            const prfHash = hash64(c.req.param("prfHash"))
            const links = db.passkeyLinksByPrfHash(prfHash)
            const profiles: Record<string, { encProfile: string; iv: string; updatedAt: number }> = {}
            for (const link of links) {
                const p = db.accountProfile(link.pubHex)
                if (p !== null) profiles[link.pubHex] = { encProfile: p.encProfile, iv: p.iv, updatedAt: p.updatedAt }
            }
            return json(200, { links, profiles }, { "Cache-Control": "no-store" })
        })

        route("GET", "/v1/vault/account/:pubHex", async (c) => {
            allow(c, "read")
            const pubHex = pubkey66(c.req.param("pubHex"))
            const passkeys = db.passkeyLinksByPubHex(pubHex).map((l) => ({
                prfHash: l.prfHash,
                credId: l.credId,
                label: l.label,
                createdAt: l.createdAt,
            }))
            const p = db.accountProfile(pubHex)
            const profile = p ? { encProfile: p.encProfile, iv: p.iv, updatedAt: p.updatedAt } : null
            const ct = db.accountContacts(pubHex)
            const contacts = ct ? { encContacts: ct.encContacts, iv: ct.iv, updatedAt: ct.updatedAt } : null
            return json(200, { passkeys, profile, contacts }, { "Cache-Control": "no-store" })
        })

        route("POST", "/v1/vault/passkey", async (c) => {
            allow(c, "write")
            const body = await decodeBody(c.req.raw)
            const prfHash = hash64(optString(body, "prfHash") ?? undefined)
            const pubHex = pubkey66(optString(body, "pubHex") ?? undefined)
            const credId = optString(body, "credId") ?? ""
            const label = (optString(body, "label") ?? "").slice(0, 120)
            const wrappedPriv = optString(body, "wrappedPriv")
            const iv = optString(body, "iv")
            if (
                wrappedPriv === null ||
                iv === null ||
                wrappedPriv.length === 0 ||
                wrappedPriv.length > 512 ||
                iv.length === 0 ||
                iv.length > 64 ||
                credId.length > 512
            ) {
                throw new RelayError(ErrorCode.BadShape, "invalid passkey link payload")
            }
            const createdAt = d.now()
            db.upsertPasskeyLink({ prfHash, pubHex, credId, label, wrappedPriv, iv, createdAt })
            return json(200, { ok: true, createdAt }, { "Cache-Control": "no-store" })
        })

        route("POST", "/v1/vault/passkey/delete", async (c) => {
            allow(c, "write")
            const body = await decodeBody(c.req.raw)
            const prfHash = hash64(optString(body, "prfHash") ?? undefined)
            const pubHex = pubkey66(optString(body, "pubHex") ?? undefined)
            const deleted = db.deletePasskeyLink(prfHash, pubHex)
            return json(200, { ok: true, deleted }, { "Cache-Control": "no-store" })
        })

        route("POST", "/v1/vault/profile", async (c) => {
            allow(c, "write")
            const body = await decodeBody(c.req.raw)
            const pubHex = pubkey66(optString(body, "pubHex") ?? undefined)
            const encProfile = optString(body, "encProfile")
            const iv = optString(body, "iv")
            if (
                encProfile === null ||
                iv === null ||
                encProfile.length === 0 ||
                encProfile.length > 4096 ||
                iv.length === 0 ||
                iv.length > 64
            ) {
                throw new RelayError(ErrorCode.BadShape, "invalid profile payload")
            }
            const updatedAt = d.now()
            db.upsertAccountProfile({ pubHex, encProfile, iv, updatedAt })
            return json(200, { ok: true, updatedAt }, { "Cache-Control": "no-store" })
        })

        route("POST", "/v1/vault/contacts", async (c) => {
            allow(c, "write")
            const body = await decodeBody(c.req.raw)
            const pubHex = pubkey66(optString(body, "pubHex") ?? undefined)
            const encContacts = optString(body, "encContacts")
            const iv = optString(body, "iv")
            if (
                encContacts === null ||
                iv === null ||
                encContacts.length === 0 ||
                encContacts.length > 262_144 ||
                iv.length === 0 ||
                iv.length > 64
            ) {
                throw new RelayError(ErrorCode.BadShape, "invalid contacts payload")
            }
            const updatedAt = d.now()
            db.upsertAccountContacts({ pubHex, encContacts, iv, updatedAt })
            return json(200, { ok: true, updatedAt }, { "Cache-Control": "no-store" })
        })

        // MCP API キーの管理（一覧・発行・削除）
        route("GET", "/v1/mcp-keys/:pubHex", async (c) => {
            allow(c, "read")
            const pubHex = pubkey66(c.req.param("pubHex"))
            const keys = db.listMcpApiKeysByPubHex(pubHex).map((k) => ({
                keyHash: k.keyHash,
                keyPrefix: k.keyPrefix,
                label: k.label,
                scope: k.scope,
                createdAt: k.createdAt,
                lastUsedAt: k.lastUsedAt,
            }))
            return json(200, { keys }, { "Cache-Control": "no-store" })
        })

        route("POST", "/v1/mcp-keys", async (c) => {
            allow(c, "write")
            const body = await decodeBody(c.req.raw)
            const pubHex = pubkey66(optString(body, "pubHex") ?? undefined)
            const label = (optString(body, "label") ?? "MCP").trim().slice(0, 80) || "MCP"
            const scopeRaw = optString(body, "scope") ?? "draft"
            const scope: McpApiKeyScope = scopeRaw === "full" ? "full" : "draft"
            const agentWif = optString(body, "agentWif")
            if (scope === "full") {
                if (!agentWif) throw new RelayError(ErrorCode.BadShape, "agentWif is required for full scope")
                const parsed = parsePrivateKeyInput(agentWif)
                if (!parsed.ok || toHex(parsed.value.pub33) !== pubHex) {
                    throw new RelayError(ErrorCode.BadShape, "agentWif does not match pubHex")
                }
            }
            const { rawKey, keyHash, keyPrefix } = generateRawApiKey()
            const createdAt = d.now()
            db.insertMcpApiKey({
                keyHash,
                keyPrefix,
                pubHex,
                label,
                scope,
                agentWif: scope === "full" ? agentWif : null,
                createdAt,
                lastUsedAt: null,
            })
            return json(
                200,
                { apiKey: rawKey, keyHash, keyPrefix, label, scope, createdAt },
                { "Cache-Control": "no-store" },
            )
        })

        route("POST", "/v1/mcp-keys/delete", async (c) => {
            allow(c, "write")
            const body = await decodeBody(c.req.raw)
            const keyHash = hash64(optString(body, "keyHash") ?? undefined)
            const pubHex = pubkey66(optString(body, "pubHex") ?? undefined)
            const deleted = db.deleteMcpApiKey(keyHash, pubHex)
            return json(200, { ok: true, deleted }, { "Cache-Control": "no-store" })
        })

        // Streamable HTTP MCP エンドポイント
        const mcpHandler = async (c: Context<Env>): Promise<Response> => {
            c.set("route", `${c.req.method} /mcp`)
            return handleMcpRequest(c.req.raw, {
                relay: ready,
                db,
                now: d.now,
                network: d.network ?? "test",
            })
        }
        app.all("/mcp", mcpHandler)
        app.all("/mcp/*", mcpHandler)
    }

    const mock = d.mock
    if (mock !== null) {
        route("POST", "/v1/mock/inject", async (c) => {
            await ready()
            const body = await decodeBody(c.req.raw)
            const next = optString(body, "next")
            if (!isInjectKind(next))
                throw new RelayError(ErrorCode.BadShape, 'next must be "conflict", "timeout" or "submitted"')
            mock().inject(next)
            return json(200, { ok: true, next }, { "Cache-Control": "no-store" })
        })
    }

    return app
}
