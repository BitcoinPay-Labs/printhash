import { extractCommercialTermsFromDoc, Locale, parsePromptToContractSpec } from "@printhash/bsc"
import { describe, expect, it } from "vitest"
import { extractPdf, renderInvoicePdf, renderPromptContractPdf, renderReceiptPdf } from "../src"
import { bundledFontBytes, nodePdfjsAssets } from "./helpers"

const fontBytes = bundledFontBytes()

describe("commercial-docs", () => {
    it("renders contract, invoice, and receipt PDFs from a single prompt", async () => {
        const prompt =
            "業務委託のエンジニアメンバーの1人がカメラが得意で コーポレート用の写真撮影の依頼で カメラの撮影を15000円でお願いしました"
        const spec = parsePromptToContractSpec(prompt, {
            issuerName: "株式会社サンプル",
            counterpartyName: "山田エンジニア",
        })

        const contractPdf = await renderPromptContractPdf(spec, fontBytes)
        expect(contractPdf.length).toBeGreaterThan(1000)
        expect(new TextDecoder().decode(contractPdf.slice(0, 5))).toBe("%PDF-")

        // extractPdf に通してもエラー・警告ゼロで取引条件を復元できること
        const extracted = await extractPdf(contractPdf, {
            font: fontBytes,
            fileName: `${spec.title}.pdf`,
            assets: nodePdfjsAssets(),
        })
        expect(extracted.quality.errors).toEqual([])
        expect(extracted.quality.warnings).toEqual([])
        const terms = extractCommercialTermsFromDoc({
            meta: {
                title: spec.title,
                createdAt: 0,
                issuerPub: new Uint8Array(33),
                counterpartyPub: new Uint8Array(33),
                issuerName: spec.issuerName,
                counterpartyName: spec.counterpartyName,
                expiresAt: 0,
                locale: Locale.Ja,
                renderProfile: 1,
                anchor: { txid: new Uint8Array(32), vout: 0 },
            },
            text: extracted.text,
        })
        expect(terms.amountYen).toBe(15_000)
        expect(terms.workDescription).toContain("コーポレート用写真")

        const invoicePdf = await renderInvoicePdf(
            {
                title: spec.title,
                workDescription: spec.workDescription,
                amountYen: spec.amountYen,
                taxMode: spec.taxMode,
                issuerName: spec.issuerName,
                counterpartyName: spec.counterpartyName,
                issueDate: "2026-12-31",
                paymentDue: "2027-01-31",
                bankInfo: "テスト銀行 渋谷支店 普通 1234567 ヤマダエンジニア",
                txid1: "a".repeat(64),
                txid2: "b".repeat(64),
                locale: Locale.Ja,
            },
            fontBytes,
        )
        expect(invoicePdf.length).toBeGreaterThan(1000)
        expect(new TextDecoder().decode(invoicePdf.slice(0, 5))).toBe("%PDF-")

        const receiptPdf = await renderReceiptPdf(
            {
                title: spec.title,
                workDescription: spec.workDescription,
                amountYen: spec.amountYen,
                taxMode: spec.taxMode,
                issuerName: spec.issuerName,
                counterpartyName: spec.counterpartyName,
                paidDate: "2026-12-31",
                paymentMethod: spec.paymentMethod,
                txid1: "a".repeat(64),
                txid2: "b".repeat(64),
                locale: Locale.Ja,
            },
            fontBytes,
        )
        expect(receiptPdf.length).toBeGreaterThan(1000)
        expect(new TextDecoder().decode(receiptPdf.slice(0, 5))).toBe("%PDF-")
    })
})
