import { privateKeyFromBytes, publicKeyOf, toHex, toTestnetWif } from "@printhash/bsc"
import { describe, expect, it } from "vitest"
import { Harness } from "./harness"

async function rpc(app: { fetch(req: Request): Promise<Response> | Response }, apiKey: string, method: string, params?: unknown) {
    const res = await app.fetch(
        new Request("https://printhash.ai/mcp", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        }),
    )
    expect(res.status).toBe(200)
    return (await res.json()) as { result?: Record<string, unknown>; error?: { code: number; message: string } }
}

describe("MCP endpoint & API keys", () => {
    it("issues API key, drafts & broadcasts contract from one message, accepts, and builds invoice/receipt", async () => {
        const h = await Harness.create()
        const issuerPriv = privateKeyFromBytes(new Uint8Array(32).fill(11))!
        const counterpartyPriv = privateKeyFromBytes(new Uint8Array(32).fill(22))!
        const issuerPubHex = toHex(publicKeyOf(issuerPriv))
        const counterpartyPubHex = toHex(publicKeyOf(counterpartyPriv))

        // 1. 依頼者の full スコープ API キーを発行
        const issueRes = await h.rt.app.fetch(
            new Request("https://printhash.ai/v1/mcp-keys", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    pubHex: issuerPubHex,
                    label: "Antigravity",
                    scope: "full",
                    agentWif: toTestnetWif(issuerPriv),
                }),
            }),
        )
        expect(issueRes.status).toBe(200)
        const issued = (await issueRes.json()) as { apiKey: string; keyHash: string }
        expect(issued.apiKey.startsWith("ph_live_")).toBe(true)

        // 相手方の API キーも発行
        const cpIssueRes = await h.rt.app.fetch(
            new Request("https://printhash.ai/v1/mcp-keys", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    pubHex: counterpartyPubHex,
                    label: "Photographer",
                    scope: "full",
                    agentWif: toTestnetWif(counterpartyPriv),
                }),
            }),
        )
        const cpIssued = (await cpIssueRes.json()) as { apiKey: string }

        // 2. initialize & tools/list
        const init = await rpc(h.rt.app, issued.apiKey, "initialize", {})
        expect(init.result?.protocolVersion).toBe("2025-03-26")
        const list = await rpc(h.rt.app, issued.apiKey, "tools/list", {})
        expect(Array.isArray(list.result?.tools)).toBe(true)

        // 3. ワンメッセージで契約書を作成してオンチェーン送信
        const prompt =
            "業務委託のエンジニアメンバーの1人がカメラが得意で コーポレート用の写真撮影の依頼で カメラの撮影を15000円でお願いしました"
        const created = await rpc(h.rt.app, issued.apiKey, "tools/call", {
            name: "create_contract",
            arguments: {
                message: prompt,
                counterpartyPubHex,
                issuerName: "株式会社テスト",
                counterpartyName: "カメラマン田中",
            },
        })
        const createdText = (created.result?.content as Array<{ text: string }>)[0]!.text
        const createdData = JSON.parse(createdText) as { txid: string; amountYen: number; contractUrl: string }
        expect(createdData.txid).toMatch(/^[0-9a-f]{64}$/)
        expect(createdData.amountYen).toBe(15_000)

        // 4. 相手方が MCP 経由で合意
        const accepted = await rpc(h.rt.app, cpIssued.apiKey, "tools/call", {
            name: "respond_contract",
            arguments: { txid: createdData.txid, action: "accept", signerName: "カメラマン田中" },
        })
        const acceptedText = (accepted.result?.content as Array<{ text: string }>)[0]!.text
        expect(accepted.result?.isError, acceptedText).not.toBe(true)
        const acceptedData = JSON.parse(acceptedText) as {
            txid2: string
        }
        expect(acceptedData.txid2).toMatch(/^[0-9a-f]{64}$/)

        // 5. 請求書と領収書データを取得
        const inv = await rpc(h.rt.app, issued.apiKey, "tools/call", {
            name: "generate_invoice_data",
            arguments: { txid: createdData.txid },
        })
        const invData = JSON.parse((inv.result?.content as Array<{ text: string }>)[0]!.text) as {
            documentType: string
            amountYen: number
        }
        expect(invData.documentType).toBe("invoice")
        expect(invData.amountYen).toBe(15_000)

        const rcp = await rpc(h.rt.app, issued.apiKey, "tools/call", {
            name: "generate_receipt_data",
            arguments: { txid: createdData.txid, paidDate: "2026-12-31" },
        })
        const rcpData = JSON.parse((rcp.result?.content as Array<{ text: string }>)[0]!.text) as {
            documentType: string
            amountYen: number
            date: string
        }
        expect(rcpData.documentType).toBe("receipt")
        expect(rcpData.amountYen).toBe(15_000)
        expect(rcpData.date).toBe("2026-12-31")

        // 6. API キーを削除すると 401 になる
        const delRes = await h.rt.app.fetch(
            new Request("https://printhash.ai/v1/mcp-keys/delete", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ keyHash: issued.keyHash, pubHex: issuerPubHex }),
            }),
        )
        expect(delRes.status).toBe(200)
        const rejected = await h.rt.app.fetch(
            new Request("https://printhash.ai/mcp", {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${issued.apiKey}` },
                body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
            }),
        )
        expect(rejected.status).toBe(401)
    })
})
