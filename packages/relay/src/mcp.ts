// Streamable HTTP MCP サーバー（/mcp）。
// API キー（Authorization: Bearer ph_live_...）で認証し、AI エージェントから
// 自然文での契約書下書き生成、オンチェーン契約作成・応答・状態確認、請求書/領収書データ生成を実行できる。

import {
    type BesignNetwork,
    buildContractLines,
    buildDocDraftFromSpec,
    type ChainReader,
    type ChainResult,
    createContract,
    determineStatusCore,
    encodeDraftPromptParam,
    extractCommercialTermsFromDoc,
    formatYen,
    fromHex,
    type HeaderInfo,
    parseCounterpartyPub,
    parsePrivateKeyInput,
    parsePromptToContractSpec,
    respond,
    respondContextFromStatus,
    ResponseType,
    sha256,
    type SpentInfo,
    type TaxMode,
    taxModeLabel,
    toHex,
    type TscProof,
    txidHexToInternal,
    type TxStatusInfo,
} from "@printhash/bsc"
import type { McpApiKeyRow, RelayDb } from "@printhash/db"
import type { Relay } from "./core/relay"
import type { Clock, Ctx } from "./util"

export const MCP_PROTOCOL_VERSION = "2025-03-26"

export function hashApiKey(rawKey: string): string {
    return toHex(sha256(new TextEncoder().encode(rawKey)))
}

export function generateRawApiKey(): { readonly rawKey: string; readonly keyHash: string; readonly keyPrefix: string } {
    const bytes = new Uint8Array(24)
    crypto.getRandomValues(bytes)
    const rawKey = `ph_live_${toHex(bytes)}`
    return {
        rawKey,
        keyHash: hashApiKey(rawKey),
        keyPrefix: `${rawKey.slice(0, 14)}…`,
    }
}

interface JsonRpcRequest {
    readonly jsonrpc?: string
    readonly id?: string | number | null
    readonly method?: string
    readonly params?: Record<string, unknown>
}

function rpcResult(id: string | number | null | undefined, result: unknown, corsHeaders: Record<string, string>): Response {
    return new Response(
        `${JSON.stringify({ jsonrpc: "2.0", id: id ?? null, result })}\n`,
        {
            status: 200,
            headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...corsHeaders },
        },
    )
}

function rpcError(
    id: string | number | null | undefined,
    code: number,
    message: string,
    corsHeaders: Record<string, string>,
    httpStatus = 200,
): Response {
    return new Response(
        `${JSON.stringify({ jsonrpc: "2.0", id: id ?? null, error: { code, message } })}\n`,
        {
            status: httpStatus,
            headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...corsHeaders },
        },
    )
}

function toolText(v: unknown, isError = false): { content: Array<{ type: "text"; text: string }>; isError?: boolean } {
    return {
        content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }],
        ...(isError ? { isError: true } : {}),
    }
}

const MCP_TOOLS = [
    {
        name: "draft_contract_from_text",
        description:
            "Parse a natural-language Japanese or English message (e.g. a freelance photography request with fee) into a structured contract draft and a PrintHash /new draft link.",
        inputSchema: {
            type: "object",
            properties: {
                message: { type: "string", description: "Natural language description of the agreement and fee." },
                issuerName: { type: "string", description: "Optional issuer (client) display name." },
                counterpartyName: { type: "string", description: "Optional counterparty (contractor) display name." },
                counterpartyPubHex: { type: "string", description: "Optional 66-hex compressed public key of counterparty." },
            },
            required: ["message"],
        },
    },
    {
        name: "create_contract",
        description:
            "Generate a lightweight BSC1 contract directly from a natural-language message, sign it with the API key's delegated key, and broadcast it on-chain via PrintHash. Requires a 'full' scope API key.",
        inputSchema: {
            type: "object",
            properties: {
                message: { type: "string", description: "Natural language description of the agreement and fee." },
                counterpartyPubHex: { type: "string", description: "66-hex compressed public key of the counterparty." },
                issuerName: { type: "string", description: "Issuer (client) name." },
                counterpartyName: { type: "string", description: "Counterparty (contractor) name." },
                amountYen: { type: "number", description: "Optional fee override in JPY." },
                taxMode: { type: "string", enum: ["tax_included", "tax_excluded", "withholding"] },
            },
            required: ["message", "counterpartyPubHex"],
        },
    },
    {
        name: "get_contract",
        description:
            "Inspect an on-chain PrintHash contract by its 64-hex contract address (txid). Decrypts terms if the API key has signing access.",
        inputSchema: {
            type: "object",
            properties: {
                txid: { type: "string", description: "64-hex contract address (Tx1 txid)." },
            },
            required: ["txid"],
        },
    },
    {
        name: "respond_contract",
        description:
            "Submit an on-chain response (accept, decline, or cancel) to an existing PrintHash contract. Requires a 'full' scope API key.",
        inputSchema: {
            type: "object",
            properties: {
                txid: { type: "string", description: "64-hex contract address (Tx1 txid)." },
                action: { type: "string", enum: ["accept", "decline", "cancel"] },
                signerName: { type: "string", description: "Name to fill in text signature field when accepting." },
                reason: { type: "string", description: "Optional reason for decline or cancel." },
            },
            required: ["txid", "action"],
        },
    },
    {
        name: "generate_invoice_data",
        description:
            "Build structured invoice data (off-chain) from an on-chain contract txid or natural-language message.",
        inputSchema: {
            type: "object",
            properties: {
                txid: { type: "string", description: "Optional 64-hex contract address (Tx1 txid)." },
                message: { type: "string", description: "Optional natural-language message if txid is omitted." },
                bankInfo: { type: "string", description: "Optional bank account transfer details." },
                paymentDue: { type: "string", description: "Optional payment due date." },
            },
        },
    },
    {
        name: "generate_receipt_data",
        description:
            "Build structured receipt data (off-chain) after payment is completed for an on-chain contract txid or natural-language message.",
        inputSchema: {
            type: "object",
            properties: {
                txid: { type: "string", description: "Optional 64-hex contract address (Tx1 txid)." },
                message: { type: "string", description: "Optional natural-language message if txid is omitted." },
                paidDate: { type: "string", description: "Payment date in YYYY-MM-DD format (defaults to today)." },
            },
        },
    },
] as const

/** Relay の内部リーダーを @printhash/bsc の ChainReader インターフェースへ変換する */
function relayAsChainReader(relay: Relay, ctx: Ctx): ChainReader {
    const allowAll = () => true
    const wrap = async <T>(fn: () => Promise<T>): Promise<ChainResult<T>> => {
        try {
            return { ok: true, value: await fn() }
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e)
            const notFound = /not found/i.test(msg)
            return { ok: false, error: { code: notFound ? "NOT_FOUND" : "UPSTREAM", message: msg, source: "relay" } }
        }
    }
    return {
        getTx: (txid) =>
            wrap(async () => {
                const hex = await relay.reader.txHex(ctx, txid, allowAll)
                const bytes = fromHex(hex)
                if (bytes === null) throw new Error("invalid tx hex")
                return bytes
            }),
        getSpent: (txid, vout) =>
            wrap(async (): Promise<SpentInfo> => {
                const r = await relay.reader.spent(ctx, txid, vout, allowAll)
                if (!r.spent || !r.txid) return { spent: false }
                return {
                    spent: true,
                    txid: r.txid,
                    vin: r.vin ?? 0,
                    status: r.status === "confirmed" ? "confirmed" : "unconfirmed",
                }
            }),
        getTxStatus: (txid) =>
            wrap(async (): Promise<TxStatusInfo> => {
                const s = await relay.reader.txStatus(ctx, txid, allowAll)
                return {
                    confirmations: s.confirmations,
                    blockHeight: s.blockHeight ?? null,
                    blockHash: s.blockHash ?? null,
                }
            }),
        getProof: (txid) =>
            wrap(async (): Promise<TscProof> => {
                const p = await relay.reader.proof(ctx, txid, allowAll)
                return {
                    index: p.index,
                    txOrId: p.txOrId,
                    target: p.target,
                    nodes: p.nodes,
                }
            }),
        getHeader: (hash) =>
            wrap(async (): Promise<HeaderInfo> => {
                const h = await relay.reader.headerByHash(ctx, hash, allowAll)
                const raw = fromHex(h.raw)
                if (raw === null || raw.length !== 80) throw new Error("invalid header raw")
                return { hash: h.hash, height: h.height, raw, nextBlockHash: h.nextblockhash, source: "relay" }
            }),
    }
}

export interface McpDeps {
    readonly relay: () => Promise<Relay>
    readonly db: RelayDb
    readonly now: Clock
    readonly network: BesignNetwork
}

function todayIso(nowMs: number): string {
    const d = new Date(nowMs)
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`
}

export async function handleMcpRequest(req: Request, deps: McpDeps): Promise<Response> {
    const cors: Record<string, string> = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id",
    }

    if (req.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: cors })
    }

    if (req.method === "GET") {
        return new Response(
            JSON.stringify({
                name: "printhash-mcp",
                version: "1.0.0",
                protocolVersion: MCP_PROTOCOL_VERSION,
                transport: "streamable-http",
                auth: "Authorization: Bearer <api-key>",
            }),
            { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", ...cors } },
        )
    }

    // Bearer API キー認証
    const authHeader = req.headers.get("Authorization") ?? ""
    const match = authHeader.match(/^Bearer\s+(.+)$/i)
    const rawKey = match?.[1]?.trim() ?? ""
    if (!rawKey) {
        return rpcError(null, -32001, "Missing Authorization: Bearer <API_KEY>", cors, 401)
    }

    const keyRow: McpApiKeyRow | null = deps.db.findMcpApiKeyByHash(hashApiKey(rawKey))
    if (keyRow === null) {
        return rpcError(null, -32001, "Invalid or revoked API key", cors, 401)
    }
    deps.db.touchMcpApiKey(keyRow.keyHash, deps.now())

    let body: JsonRpcRequest
    try {
        body = (await req.json()) as JsonRpcRequest
    } catch {
        return rpcError(null, -32700, "Parse error", cors, 400)
    }

    const id = body.id
    const method = body.method ?? ""
    const params = body.params ?? {}
    const origin = new URL(req.url).origin

    if (method === "initialize") {
        return rpcResult(
            id,
            {
                protocolVersion: MCP_PROTOCOL_VERSION,
                capabilities: { tools: {} },
                serverInfo: { name: "printhash", version: "1.0.0" },
            },
            cors,
        )
    }

    if (method === "notifications/initialized" || method === "ping") {
        return rpcResult(id, {}, cors)
    }

    if (method === "tools/list") {
        return rpcResult(id, { tools: MCP_TOOLS }, cors)
    }

    if (method !== "tools/call") {
        return rpcError(id, -32601, `Method not found: ${method}`, cors)
    }

    const toolName = typeof params.name === "string" ? params.name : ""
    const args = (typeof params.arguments === "object" && params.arguments !== null
        ? params.arguments
        : {}) as Record<string, unknown>

    const ctx: Ctx = { signal: req.signal }

    try {
        if (toolName === "draft_contract_from_text") {
            const message = typeof args.message === "string" ? args.message.trim() : ""
            if (!message) return rpcResult(id, toolText("message is required", true), cors)
            const spec = parsePromptToContractSpec(message, {
                issuerName: typeof args.issuerName === "string" ? args.issuerName : undefined,
                counterpartyName: typeof args.counterpartyName === "string" ? args.counterpartyName : undefined,
            })
            const draftParam = encodeDraftPromptParam(spec)
            const toParam = typeof args.counterpartyPubHex === "string" && args.counterpartyPubHex.trim()
                ? `&to=${encodeURIComponent(args.counterpartyPubHex.trim())}`
                : ""
            const draftUrl = `${origin}/new?draft=${draftParam}${toParam}`
            return rpcResult(
                id,
                toolText({
                    spec,
                    draftUrl,
                    documentLines: buildContractLines(spec).map((l) => l.text).filter(Boolean),
                }),
                cors,
            )
        }

        if (toolName === "create_contract") {
            if (keyRow.scope !== "full" || !keyRow.agentWif) {
                return rpcResult(
                    id,
                    toolText("This API key has 'draft' scope only. Issue a 'full' scope API key to sign and send on-chain.", true),
                    cors,
                )
            }
            const message = typeof args.message === "string" ? args.message.trim() : ""
            const cpInput = typeof args.counterpartyPubHex === "string" ? args.counterpartyPubHex.trim() : ""
            if (!message || !cpInput) {
                return rpcResult(id, toolText("message and counterpartyPubHex are required", true), cors)
            }
            const parsedPriv = parsePrivateKeyInput(keyRow.agentWif)
            if (!parsedPriv.ok) return rpcResult(id, toolText("Stored agent key is invalid", true), cors)
            const parsedCp = parseCounterpartyPub(cpInput, parsedPriv.value.pub33)
            if (!parsedCp.ok) return rpcResult(id, toolText(`Invalid counterpartyPubHex: ${parsedCp.error.message}`, true), cors)

            const baseSpec = parsePromptToContractSpec(message, {
                issuerName: typeof args.issuerName === "string" ? args.issuerName : undefined,
                counterpartyName: typeof args.counterpartyName === "string" ? args.counterpartyName : undefined,
            })
            const spec = {
                ...baseSpec,
                ...(typeof args.amountYen === "number" && args.amountYen >= 0 ? { amountYen: Math.round(args.amountYen) } : {}),
                ...(args.taxMode === "tax_included" || args.taxMode === "tax_excluded" || args.taxMode === "withholding"
                    ? { taxMode: args.taxMode as TaxMode }
                    : {}),
            }

            const relay = await deps.relay()
            const clientKey = `mcp:${keyRow.keyHash.slice(0, 16)}`
            const reservation = relay.reserve(clientKey)
            const anchorTxid = txidHexToInternal(reservation.anchor.txid)
            if (!anchorTxid) return rpcResult(id, toolText("Invalid reservation txid", true), cors)

            const docDraft = buildDocDraftFromSpec({
                spec,
                issuerPub: parsedPriv.value.pub33,
                counterpartyPub: parsedCp.value.pub33,
                createdAt: Math.floor(deps.now() / 1000),
            })
            const created = await createContract({
                issuerPriv: parsedPriv.value.priv,
                doc: docDraft,
                reservation: {
                    reservationId: reservation.reservationId,
                    outpoint: { txid: anchorTxid, vout: reservation.anchor.vout },
                },
            })
            if (!created.ok) {
                return rpcResult(id, toolText(`Failed to build contract: ${created.error.message}`, true), cors)
            }
            const submitted = await relay.submitContract(ctx, clientKey, reservation.reservationId, created.value.tx1.raw)
            return rpcResult(
                id,
                toolText({
                    txid: submitted.txid,
                    contractUrl: `${origin}/c#${submitted.txid}`,
                    title: spec.title,
                    amountYen: spec.amountYen,
                    payloadBytes: created.value.payloadBytes,
                }),
                cors,
            )
        }

        if (toolName === "get_contract") {
            const txid = typeof args.txid === "string" ? args.txid.trim().toLowerCase() : ""
            if (!/^[0-9a-f]{64}$/.test(txid)) {
                return rpcResult(id, toolText("txid must be 64 lowercase hex characters", true), cors)
            }
            const relay = await deps.relay()
            const reader = relayAsChainReader(relay, ctx)
            if (!keyRow.agentWif) {
                const status = await relay.reader.txStatus(ctx, txid, () => true)
                const spent = await relay.reader.spent(ctx, txid, 1, () => true)
                return rpcResult(
                    id,
                    toolText({
                        txid,
                        contractUrl: `${origin}/c#${txid}`,
                        tx1Status: status,
                        markerSpent: spent,
                    }),
                    cors,
                )
            }
            const parsedPriv = parsePrivateKeyInput(keyRow.agentWif)
            if (!parsedPriv.ok) return rpcResult(id, toolText("Stored agent key is invalid", true), cors)
            const report = await determineStatusCore({
                id: txid,
                chain: reader,
                network: deps.network,
                crossCheck: null,
                checkInclusion: false,
                key: { kind: "priv", priv: parsedPriv.value.priv },
            })
            const terms = report.contract ? extractCommercialTermsFromDoc(report.contract.doc) : null
            return rpcResult(
                id,
                toolText({
                    txid,
                    txid2: report.txid2 ?? null,
                    status: report.status,
                    role: report.role,
                    contractUrl: `${origin}/c#${txid}`,
                    terms,
                }),
                cors,
            )
        }

        if (toolName === "respond_contract") {
            if (keyRow.scope !== "full" || !keyRow.agentWif) {
                return rpcResult(
                    id,
                    toolText("This API key has 'draft' scope only. Issue a 'full' scope API key to respond on-chain.", true),
                    cors,
                )
            }
            const txid = typeof args.txid === "string" ? args.txid.trim().toLowerCase() : ""
            const action = typeof args.action === "string" ? args.action : ""
            if (!/^[0-9a-f]{64}$/.test(txid)) return rpcResult(id, toolText("Invalid txid", true), cors)
            const typeMap: Record<string, ResponseType> = {
                accept: ResponseType.Accept,
                decline: ResponseType.Decline,
                cancel: ResponseType.Cancel,
            }
            const respType = typeMap[action]
            if (respType === undefined) return rpcResult(id, toolText("action must be accept, decline, or cancel", true), cors)

            const parsedPriv = parsePrivateKeyInput(keyRow.agentWif)
            if (!parsedPriv.ok) return rpcResult(id, toolText("Stored agent key is invalid", true), cors)
            const relay = await deps.relay()
            const reader = relayAsChainReader(relay, ctx)
            const report = await determineStatusCore({
                id: txid,
                chain: reader,
                network: deps.network,
                crossCheck: null,
                checkInclusion: false,
                key: { kind: "priv", priv: parsedPriv.value.priv },
            })
            const respondCtx = respondContextFromStatus(report)
            if (!respondCtx) {
                return rpcResult(id, toolText(`Contract cannot be responded to (status: ${report.status})`, true), cors)
            }

            const signerName =
                (typeof args.signerName === "string" && args.signerName.trim()) ||
                report.contract?.doc.meta.counterpartyName ||
                "Signed via MCP"
            const fills =
                respType === ResponseType.Accept
                    ? respondCtx.contract.doc.fields
                          .map((f, index) => ({ f, index }))
                          .filter(({ f }) => f.assignee === 1 && f.type === 2)
                          .map(({ index }) => ({ fieldIndex: index, kind: "text" as const, value: signerName }))
                    : []

            const prepared = await respond({
                priv: parsedPriv.value.priv,
                ...respondCtx,
                type: respType,
                signedAt: Math.floor(deps.now() / 1000),
                fills,
                reason: typeof args.reason === "string" ? args.reason : "",
                chain: reader,
            })
            if (!prepared.ok) {
                return rpcResult(id, toolText(`Failed to build response: ${prepared.error.message}`, true), cors)
            }
            const clientKey = `mcp:${keyRow.keyHash.slice(0, 16)}`
            const submitted = await relay.submitResponse(ctx, clientKey, prepared.value.tx2.raw)
            return rpcResult(
                id,
                toolText({
                    txid1: txid,
                    txid2: submitted.txid,
                    action,
                    contractUrl: `${origin}/c#${txid}`,
                }),
                cors,
            )
        }

        if (toolName === "generate_invoice_data" || toolName === "generate_receipt_data") {
            const txid = typeof args.txid === "string" ? args.txid.trim().toLowerCase() : ""
            const message = typeof args.message === "string" ? args.message.trim() : ""
            let terms = message ? parsePromptToContractSpec(message) : null
            let txid2: string | null = null

            if (txid && /^[0-9a-f]{64}$/.test(txid) && keyRow.agentWif) {
                const parsedPriv = parsePrivateKeyInput(keyRow.agentWif)
                if (parsedPriv.ok) {
                    const relay = await deps.relay()
                    const reader = relayAsChainReader(relay, ctx)
                    const report = await determineStatusCore({
                        id: txid,
                        chain: reader,
                        network: deps.network,
                        crossCheck: null,
                        checkInclusion: false,
                        key: { kind: "priv", priv: parsedPriv.value.priv },
                    })
                    txid2 = report.txid2 ?? null
                    if (report.contract) {
                        const extracted = extractCommercialTermsFromDoc(report.contract.doc)
                        terms = {
                            title: extracted.title,
                            workDescription: extracted.workDescription,
                            amountYen: extracted.amountYen ?? 0,
                            taxMode: extracted.taxMode,
                            paymentMethod: extracted.paymentMethod,
                            deliveryDue: "",
                            paymentDue: typeof args.paymentDue === "string" ? args.paymentDue : "納品月の翌月末日",
                            rightsClause: "",
                            issuerName: extracted.issuerName,
                            counterpartyName: extracted.counterpartyName,
                            locale: extracted.locale,
                            rawPrompt: "",
                        }
                    }
                }
            }

            if (!terms) {
                return rpcResult(id, toolText("Provide a message or an accessible contract txid", true), cors)
            }

            const date = typeof args.paidDate === "string" && args.paidDate ? args.paidDate : todayIso(deps.now())
            const docKind = toolName === "generate_invoice_data" ? "invoice" : "receipt"
            return rpcResult(
                id,
                toolText({
                    documentType: docKind,
                    number: `${docKind === "invoice" ? "INV" : "RCP"}-${(txid || "DRAFT000").slice(0, 8).toUpperCase()}`,
                    date,
                    title: terms.title,
                    workDescription: terms.workDescription,
                    amountYen: terms.amountYen,
                    amountFormatted: `${formatYen(terms.amountYen, terms.locale)} (${taxModeLabel(terms.taxMode, terms.locale)})`,
                    paymentMethod: terms.paymentMethod,
                    ...(docKind === "invoice"
                        ? {
                              paymentDue: typeof args.paymentDue === "string" ? args.paymentDue : terms.paymentDue,
                              bankInfo: typeof args.bankInfo === "string" ? args.bankInfo : "",
                          }
                        : { proviso: `${terms.workDescription}代として` }),
                    client: terms.issuerName,
                    contractor: terms.counterpartyName,
                    contractTxid: txid || null,
                    agreementTxid: txid2,
                    downloadPageUrl: txid ? `${origin}/c#${txid}` : `${origin}/new`,
                }),
                cors,
            )
        }

        return rpcResult(id, toolText(`Unknown tool: ${toolName}`, true), cors)
    } catch (e) {
        return rpcResult(id, toolText(e instanceof Error ? e.message : String(e), true), cors)
    }
}
