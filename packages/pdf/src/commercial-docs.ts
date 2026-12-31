// 自然文ドラフトからの契約書 PDF 生成、および締結済み契約からの請求書 PDF・領収書 PDF 生成。
// 同梱フォント（BesignJP）と @cantoo/pdf-lib を用いてブラウザ内で完結して描画する。

import fontkit from "@cantoo/fontkit"
import { PDFDocument, type PDFFont, type PDFPage, rgb } from "@cantoo/pdf-lib"
import {
    buildContractLines,
    type ContractPromptSpec,
    formatYen,
    Locale,
    type TaxMode,
    taxModeLabel,
    wrapTextByEm,
} from "@printhash/bsc"
import { RENDER_PRODUCER } from "./constants"
import { type FontInput, verifyFontBytes } from "./font"

const A4_WIDTH = 595.28
const A4_HEIGHT = 841.89
const MARGIN = 56
const CONTENT_WIDTH = A4_WIDTH - MARGIN * 2

const INK = rgb(0.08, 0.09, 0.1)
const MUTED = rgb(0.38, 0.41, 0.45)
const RULE = rgb(0.8, 0.83, 0.86)
const SURFACE = rgb(0.96, 0.97, 0.98)

async function createDocWithFont(font: FontInput, title: string): Promise<{ pdf: PDFDocument; page: PDFPage; embeddedFont: PDFFont }> {
    const verified = await verifyFontBytes(font)
    const pdf = await PDFDocument.create()
    pdf.registerFontkit(fontkit)
    pdf.setTitle(title)
    pdf.setProducer(RENDER_PRODUCER)
    pdf.setCreator(RENDER_PRODUCER)
    const embeddedFont = await pdf.embedFont(verified.bytes, { subset: true })
    const page = pdf.addPage([A4_WIDTH, A4_HEIGHT])
    return { pdf, page, embeddedFont }
}

/** 契約ドラフト仕様から A4 1ページの軽量な契約書 PDF を生成する（extractPdf で警告ゼロ） */
export async function renderPromptContractPdf(spec: ContractPromptSpec, font: FontInput): Promise<Uint8Array> {
    const { pdf, page, embeddedFont } = await createDocWithFont(font, spec.title)
    const lines = buildContractLines(spec)

    let y = A4_HEIGHT - 64
    for (const line of lines) {
        if (line.kind === "blank") {
            y -= 10
            continue
        }
        const size = line.kind === "title" ? 15 : line.kind === "heading" ? 10.5 : 9.5
        const leading = size * 1.55
        const maxEm = Math.floor(CONTENT_WIDTH / size)
        const wrapped = wrapTextByEm(line.text, maxEm)
        for (const seg of wrapped) {
            if (y < 165) break
            page.drawText(seg, {
                x: MARGIN,
                y,
                size,
                font: embeddedFont,
                color: INK,
            })
            y -= leading
        }
    }

    // 署名欄の区切り線と当事者ラベル
    page.drawLine({
        start: { x: MARGIN, y: 152 },
        end: { x: A4_WIDTH - MARGIN, y: 152 },
        thickness: 0.6,
        color: RULE,
    })

    const issuerLabel = spec.locale === Locale.Ja ? `甲: ${spec.issuerName}` : `Client: ${spec.issuerName}`
    const counterpartyLabel =
        spec.locale === Locale.Ja ? `乙: ${spec.counterpartyName}` : `Contractor: ${spec.counterpartyName}`

    page.drawText(issuerLabel, { x: MARGIN, y: 134, size: 9, font: embeddedFont, color: INK })
    page.drawText(counterpartyLabel, { x: 319, y: 134, size: 9, font: embeddedFont, color: INK })

    return pdf.save({ useObjectStreams: false })
}

export interface InvoicePdfInput {
    readonly title: string
    readonly workDescription: string
    readonly amountYen: number
    readonly taxMode: TaxMode
    readonly issuerName: string
    readonly counterpartyName: string
    readonly issueDate: string
    readonly paymentDue: string
    readonly bankInfo?: string
    readonly txid1: string
    readonly txid2?: string | null
    readonly locale?: Locale
}

/** 締結済み契約からオフチェーン保存用の請求書 PDF を生成する */
export async function renderInvoicePdf(input: InvoicePdfInput, font: FontInput): Promise<Uint8Array> {
    const locale = input.locale ?? Locale.Ja
    const ja = locale === Locale.Ja
    const docTitle = ja ? `請求書 - ${input.title}` : `Invoice - ${input.title}`
    const { pdf, page, embeddedFont } = await createDocWithFont(font, docTitle)

    const invNo = `INV-${input.txid1.slice(0, 8).toUpperCase()}`

    // ヘッダ
    page.drawText(ja ? "請 求 書" : "INVOICE", {
        x: MARGIN,
        y: A4_HEIGHT - 74,
        size: 20,
        font: embeddedFont,
        color: INK,
    })
    page.drawText(`${ja ? "請求番号" : "Invoice No."}: ${invNo}`, {
        x: A4_WIDTH - MARGIN - 180,
        y: A4_HEIGHT - 64,
        size: 9,
        font: embeddedFont,
        color: MUTED,
    })
    page.drawText(`${ja ? "発行日" : "Issue Date"}: ${input.issueDate}`, {
        x: A4_WIDTH - MARGIN - 180,
        y: A4_HEIGHT - 79,
        size: 9,
        font: embeddedFont,
        color: MUTED,
    })

    // 請求先（依頼者）と請求元（受託者）
    const clientLine = ja ? `${input.issuerName} 御中` : `Bill To: ${input.issuerName}`
    page.drawText(clientLine, { x: MARGIN, y: A4_HEIGHT - 126, size: 12, font: embeddedFont, color: INK })
    page.drawLine({
        start: { x: MARGIN, y: A4_HEIGHT - 134 },
        end: { x: MARGIN + 230, y: A4_HEIGHT - 134 },
        thickness: 0.8,
        color: INK,
    })

    page.drawText(ja ? "請求元" : "From", { x: 340, y: A4_HEIGHT - 114, size: 8.5, font: embeddedFont, color: MUTED })
    page.drawText(input.counterpartyName, { x: 340, y: A4_HEIGHT - 130, size: 11, font: embeddedFont, color: INK })

    // 金額ボックス
    const boxY = A4_HEIGHT - 220
    page.drawRectangle({
        x: MARGIN,
        y: boxY,
        width: CONTENT_WIDTH,
        height: 54,
        color: SURFACE,
        borderColor: RULE,
        borderWidth: 0.8,
    })
    page.drawText(ja ? "ご請求金額" : "Total Amount Due", {
        x: MARGIN + 16,
        y: boxY + 22,
        size: 10,
        font: embeddedFont,
        color: MUTED,
    })
    const amountLabel = `${formatYen(input.amountYen, locale)} (${taxModeLabel(input.taxMode, locale)})`
    page.drawText(amountLabel, {
        x: MARGIN + 140,
        y: boxY + 19,
        size: 16,
        font: embeddedFont,
        color: INK,
    })

    // 明細テーブル
    let y = boxY - 36
    page.drawText(ja ? "件名" : "Subject", { x: MARGIN, y, size: 9, font: embeddedFont, color: MUTED })
    page.drawText(input.title, { x: MARGIN + 80, y, size: 10, font: embeddedFont, color: INK })

    y -= 24
    page.drawText(ja ? "お支払期日" : "Payment Due", { x: MARGIN, y, size: 9, font: embeddedFont, color: MUTED })
    page.drawText(input.paymentDue, { x: MARGIN + 80, y, size: 10, font: embeddedFont, color: INK })

    y -= 34
    page.drawRectangle({ x: MARGIN, y: y - 6, width: CONTENT_WIDTH, height: 24, color: SURFACE })
    page.drawText(ja ? "内容" : "Description", { x: MARGIN + 10, y: y + 2, size: 9, font: embeddedFont, color: MUTED })
    page.drawText(ja ? "金額" : "Amount", { x: A4_WIDTH - MARGIN - 110, y: y + 2, size: 9, font: embeddedFont, color: MUTED })

    y -= 28
    const descLines = wrapTextByEm(input.workDescription, 34)
    for (let i = 0; i < descLines.length; i++) {
        page.drawText(descLines[i] ?? "", { x: MARGIN + 10, y: y - i * 15, size: 10, font: embeddedFont, color: INK })
    }
    page.drawText(formatYen(input.amountYen, locale), {
        x: A4_WIDTH - MARGIN - 110,
        y,
        size: 10,
        font: embeddedFont,
        color: INK,
    })

    y -= Math.max(24, descLines.length * 15 + 14)
    page.drawLine({ start: { x: MARGIN, y }, end: { x: A4_WIDTH - MARGIN, y }, thickness: 0.6, color: RULE })

    // 振込先（入力がある場合）
    if (input.bankInfo && input.bankInfo.trim() !== "") {
        y -= 30
        page.drawText(ja ? "お振込先" : "Bank Details", { x: MARGIN, y, size: 9, font: embeddedFont, color: MUTED })
        y -= 16
        for (const rawLine of input.bankInfo.trim().split(/\r?\n/)) {
            for (const seg of wrapTextByEm(rawLine, 50)) {
                page.drawText(seg, { x: MARGIN, y, size: 9.5, font: embeddedFont, color: INK })
                y -= 14
            }
        }
    }

    // オンチェーン契約の根拠
    const footerY = 96
    page.drawLine({ start: { x: MARGIN, y: footerY + 26 }, end: { x: A4_WIDTH - MARGIN, y: footerY + 26 }, thickness: 0.6, color: RULE })
    page.drawText(ja ? "根拠となる PrintHash オンチェーン契約" : "PrintHash On-Chain Contract Reference", {
        x: MARGIN,
        y: footerY + 10,
        size: 8.5,
        font: embeddedFont,
        color: MUTED,
    })
    page.drawText(`Contract TxID: ${input.txid1}`, { x: MARGIN, y: footerY - 5, size: 8, font: embeddedFont, color: MUTED })
    if (input.txid2) {
        page.drawText(`Agreement TxID: ${input.txid2}`, { x: MARGIN, y: footerY - 18, size: 8, font: embeddedFont, color: MUTED })
    }

    return pdf.save({ useObjectStreams: false })
}

export interface ReceiptPdfInput {
    readonly title: string
    readonly workDescription: string
    readonly amountYen: number
    readonly taxMode: TaxMode
    readonly issuerName: string
    readonly counterpartyName: string
    readonly paidDate: string
    readonly paymentMethod: string
    readonly txid1: string
    readonly txid2?: string | null
    readonly locale?: Locale
}

/** 支払い完了後にオフチェーン保存用の領収書 PDF を生成する */
export async function renderReceiptPdf(input: ReceiptPdfInput, font: FontInput): Promise<Uint8Array> {
    const locale = input.locale ?? Locale.Ja
    const ja = locale === Locale.Ja
    const docTitle = ja ? `領収書 - ${input.title}` : `Receipt - ${input.title}`
    const { pdf, page, embeddedFont } = await createDocWithFont(font, docTitle)

    const recNo = `RCP-${input.txid1.slice(0, 8).toUpperCase()}`

    // ヘッダ
    page.drawText(ja ? "領 収 書" : "RECEIPT", {
        x: MARGIN,
        y: A4_HEIGHT - 74,
        size: 20,
        font: embeddedFont,
        color: INK,
    })
    page.drawText(`${ja ? "領収番号" : "Receipt No."}: ${recNo}`, {
        x: A4_WIDTH - MARGIN - 180,
        y: A4_HEIGHT - 64,
        size: 9,
        font: embeddedFont,
        color: MUTED,
    })
    page.drawText(`${ja ? "領収日" : "Payment Date"}: ${input.paidDate}`, {
        x: A4_WIDTH - MARGIN - 180,
        y: A4_HEIGHT - 79,
        size: 9,
        font: embeddedFont,
        color: MUTED,
    })

    // 宛名
    const toLine = ja ? `${input.issuerName} 様` : `Received From: ${input.issuerName}`
    page.drawText(toLine, { x: MARGIN, y: A4_HEIGHT - 128, size: 13, font: embeddedFont, color: INK })
    page.drawLine({
        start: { x: MARGIN, y: A4_HEIGHT - 136 },
        end: { x: MARGIN + 260, y: A4_HEIGHT - 136 },
        thickness: 0.8,
        color: INK,
    })

    // 領収金額ボックス
    const boxY = A4_HEIGHT - 228
    page.drawRectangle({
        x: MARGIN,
        y: boxY,
        width: CONTENT_WIDTH,
        height: 62,
        color: SURFACE,
        borderColor: INK,
        borderWidth: 1,
    })
    page.drawText(ja ? "金額" : "Amount Received", {
        x: MARGIN + 18,
        y: boxY + 25,
        size: 10,
        font: embeddedFont,
        color: MUTED,
    })
    const amountText = `${formatYen(input.amountYen, locale)}- (${taxModeLabel(input.taxMode, locale)})`
    page.drawText(amountText, {
        x: MARGIN + 120,
        y: boxY + 21,
        size: 18,
        font: embeddedFont,
        color: INK,
    })

    // 但し書き・支払方法
    let y = boxY - 38
    const proviso = ja ? `但し、${input.workDescription}代として` : `For: ${input.workDescription}`
    for (const seg of wrapTextByEm(proviso, 46)) {
        page.drawText(seg, { x: MARGIN, y, size: 10.5, font: embeddedFont, color: INK })
        y -= 16
    }

    y -= 8
    page.drawText(ja ? "上記正に領収いたしました。" : "Payment has been received in full.", {
        x: MARGIN,
        y,
        size: 10,
        font: embeddedFont,
        color: INK,
    })

    y -= 28
    page.drawText(`${ja ? "支払方法" : "Payment Method"}: ${input.paymentMethod}`, {
        x: MARGIN,
        y,
        size: 9.5,
        font: embeddedFont,
        color: MUTED,
    })

    // 発行者
    y -= 48
    page.drawText(ja ? "発行者（受託者）" : "Issued By (Contractor)", {
        x: 320,
        y,
        size: 8.5,
        font: embeddedFont,
        color: MUTED,
    })
    page.drawText(input.counterpartyName, {
        x: 320,
        y: y - 18,
        size: 11.5,
        font: embeddedFont,
        color: INK,
    })

    // オンチェーン契約の根拠
    const footerY = 96
    page.drawLine({ start: { x: MARGIN, y: footerY + 26 }, end: { x: A4_WIDTH - MARGIN, y: footerY + 26 }, thickness: 0.6, color: RULE })
    page.drawText(ja ? "根拠となる PrintHash オンチェーン契約" : "PrintHash On-Chain Contract Reference", {
        x: MARGIN,
        y: footerY + 10,
        size: 8.5,
        font: embeddedFont,
        color: MUTED,
    })
    page.drawText(`Contract TxID: ${input.txid1}`, { x: MARGIN, y: footerY - 5, size: 8, font: embeddedFont, color: MUTED })
    if (input.txid2) {
        page.drawText(`Agreement TxID: ${input.txid2}`, { x: MARGIN, y: footerY - 18, size: 8, font: embeddedFont, color: MUTED })
    }

    return pdf.save({ useObjectStreams: false })
}
