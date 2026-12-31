import { describe, expect, it } from "vitest"
import {
    buildDocDraftFromSpec,
    createContract,
    decodeDraftPromptParam,
    encodeDraftPromptParam,
    extractAmountYen,
    extractCommercialTermsFromDoc,
    Locale,
    parsePromptToContractSpec,
    privateKeyFromBytes,
    publicKeyOf,
} from "../src"

describe("prompt-contract", () => {
    it("extracts yen amounts from Japanese and English phrasing", () => {
        expect(extractAmountYen("カメラの撮影を15000円でお願いしました")).toBe(15_000)
        expect(extractAmountYen("1.5万円でお願いします")).toBe(15_000)
        expect(extractAmountYen("１万５千円の謝礼")).toBe(15_000)
        expect(extractAmountYen("報酬は ¥25,000（税込）")).toBe(25_000)
    })

    it("parses the corporate photography prompt into a structured contract spec", () => {
        const prompt =
            "業務委託のエンジニアメンバーの1人がカメラが得意で コーポレート用の写真撮影の依頼で カメラの撮影を15000円でお願いしました"
        const spec = parsePromptToContractSpec(prompt, {
            issuerName: "株式会社テスト",
            counterpartyName: "山田太郎",
        })
        expect(spec.locale).toBe(Locale.Ja)
        expect(spec.amountYen).toBe(15_000)
        expect(spec.title).toContain("コーポレート用写真撮影")
        expect(spec.workDescription).toContain("コーポレート用写真")
        expect(spec.paymentMethod).toBe("銀行振込")
        expect(spec.taxMode).toBe("tax_included")
    })

    it("builds a valid BSC1 DocDraft that passes createContract and round-trips commercial terms", async () => {
        const issuerPriv = privateKeyFromBytes(new Uint8Array(32).fill(1))!
        const counterpartyPriv = privateKeyFromBytes(new Uint8Array(32).fill(2))!
        const prompt =
            "業務委託のエンジニアメンバーの1人がカメラが得意で コーポレート用の写真撮影の依頼で カメラの撮影を15000円でお願いしました"
        const spec = parsePromptToContractSpec(prompt, {
            issuerName: "株式会社サンプル",
            counterpartyName: "エンジニアカメラマン",
        })
        const draft = buildDocDraftFromSpec({
            spec,
            issuerPub: publicKeyOf(issuerPriv),
            counterpartyPub: publicKeyOf(counterpartyPriv),
            createdAt: 1_760_000_000,
        })

        const created = await createContract({
            issuerPriv,
            doc: draft,
            reservation: {
                reservationId: "res-1",
                outpoint: { txid: new Uint8Array(32).fill(1), vout: 0 },
            },
        })
        expect(created.ok, created.ok ? "" : JSON.stringify(created.error)).toBe(true)
        if (!created.ok) return
        // 軽量なオンチェーンペイロードに収まること
        expect(created.value.payloadBytes).toBeLessThanOrEqual(4096)

        const terms = extractCommercialTermsFromDoc(created.value.doc)
        expect(terms.amountYen).toBe(15_000)
        expect(terms.workDescription).toContain("コーポレート用写真")
        expect(terms.paymentMethod).toBe("銀行振込")
        expect(terms.issuerName).toBe("株式会社サンプル")
        expect(terms.counterpartyName).toBe("エンジニアカメラマン")
    })

    it("round-trips draft URL parameter encoding", () => {
        const spec = parsePromptToContractSpec("カメラ撮影を15000円で依頼")
        const encoded = encodeDraftPromptParam(spec)
        const decoded = decodeDraftPromptParam(encoded)
        expect(decoded?.amountYen).toBe(15_000)
        expect(decoded?.title).toBe(spec.title)
    })
})
