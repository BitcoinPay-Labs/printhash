// 自然文メッセージから単発業務委託契約書の構造化ドラフト・BSC1 Doc・請求書/領収書用データを生成する純粋モジュール。
// ブラウザ UI、@printhash/pdf、Cloudflare Workers（MCP）のすべてから共通で使える。

import { sha256 } from "./crypto/hash"
import {
    type Doc,
    type Field,
    FieldType,
    type Graphic,
    GraphicKind,
    Locale,
    type Page,
    Party,
    type PubKey33,
    type Source,
    type TextRun,
} from "./model"
import type { DocDraft } from "./flows"

export type TaxMode = "tax_included" | "tax_excluded" | "withholding"

export interface ContractPromptSpec {
    readonly title: string
    readonly workDescription: string
    readonly amountYen: number
    readonly taxMode: TaxMode
    readonly paymentMethod: string
    readonly deliveryDue: string
    readonly paymentDue: string
    readonly rightsClause: string
    readonly issuerName: string
    readonly counterpartyName: string
    readonly locale: Locale
    readonly rawPrompt: string
}

export interface CommercialTerms {
    readonly title: string
    readonly workDescription: string
    readonly amountYen: number | null
    readonly taxMode: TaxMode
    readonly paymentMethod: string
    readonly issuerName: string
    readonly counterpartyName: string
    readonly locale: Locale
}

export interface ContractDocumentLine {
    readonly kind: "title" | "heading" | "body" | "meta" | "blank"
    readonly text: string
}

export const A4_W_Q = 5953
export const A4_H_Q = 8419

function toHalfWidthDigits(s: string): string {
    return s.replace(/[０-９．，]/g, (ch) => {
        if (ch === "．") return "."
        if (ch === "，") return ","
        return String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
    })
}

/** 日本語・英語の自然文から金額（円）を抽出する。見つからなければ 0 を返す */
export function extractAmountYen(input: string): number {
    const s = toHalfWidthDigits(input).replace(/\s+/g, " ")

    // 「1万5千円」「１万５千円」のような漢数字混在
    const kanjiManSen = s.match(/(\d+(?:\.\d+)?)\s*万\s*(\d+)\s*千\s*円?/)
    if (kanjiManSen) {
        const man = Number(kanjiManSen[1])
        const sen = Number(kanjiManSen[2])
        if (Number.isFinite(man) && Number.isFinite(sen)) return Math.round(man * 10_000 + sen * 1_000)
    }

    // 「1.5万円」「15万円」
    const man = s.match(/(\d+(?:\.\d+)?)\s*万\s*円?/)
    if (man) {
        const n = Number(man[1])
        if (Number.isFinite(n) && n > 0) return Math.round(n * 10_000)
    }

    // 「15千円」
    const sen = s.match(/(\d+(?:\.\d+)?)\s*千\s*円/)
    if (sen) {
        const n = Number(sen[1])
        if (Number.isFinite(n) && n > 0) return Math.round(n * 1_000)
    }

    // 「15,000円」「15000円」「¥15,000」「JPY 15,000」「15000 JPY」
    const yen =
        s.match(/(?:¥|￥|JPY\s*)\s*(\d{1,3}(?:,\d{3})+|\d+)/i) ??
        s.match(/(\d{1,3}(?:,\d{3})+|\d+)\s*(?:円|JPY)/i)
    if (yen) {
        const n = Number((yen[1] ?? "").replace(/,/g, ""))
        if (Number.isFinite(n) && n > 0) return Math.round(n)
    }

    return 0
}

function detectLocale(input: string): Locale {
    return /[\u3040-\u30ff\u3400-\u9fff]/.test(input) ? Locale.Ja : Locale.En
}

function detectTaxMode(input: string): TaxMode {
    if (/源泉徴収|源泉税|withholding/i.test(input)) return "withholding"
    if (/税抜|税別|外税|tax\s*excluded|\+tax/i.test(input)) return "tax_excluded"
    return "tax_included"
}

function detectPaymentMethod(input: string, locale: Locale): string {
    if (/クレジットカード|カード決済|credit\s*card/i.test(input)) {
        return locale === Locale.Ja ? "クレジットカード決済" : "Credit card"
    }
    if (/現金|cash/i.test(input)) {
        return locale === Locale.Ja ? "現金支払" : "Cash"
    }
    return locale === Locale.Ja ? "銀行振込" : "Bank transfer"
}

interface WorkInference {
    readonly title: string
    readonly workDescription: string
    readonly rightsClause: string
}

function inferWorkJa(raw: string): WorkInference {
    const text = raw.replace(/\s+/g, " ").trim()

    if (/写真|撮影|カメラ|フォト/.test(text)) {
        const purpose = /コーポレート|会社|企業/.test(text)
            ? "コーポレート用写真"
            : /プロフィール|宣材/.test(text)
              ? "プロフィール写真"
              : /商品|プロダクト/.test(text)
                ? "商品写真"
                : /イベント/.test(text)
                  ? "イベント写真"
                  : "写真"
        return {
            title: `${purpose}撮影業務委託契約書`,
            workDescription: `${purpose}の撮影および撮影データの納品`,
            rightsClause:
                "本業務により制作された写真データについて、乙は甲に対し、甲のコーポレートサイト、広報資料、採用媒体その他事業活動において期間の定めなく利用することを許諾する。",
        }
    }

    if (/動画|映像|ムービー|編集/.test(text)) {
        return {
            title: "動画制作・編集業務委託契約書",
            workDescription: "動画コンテンツの撮影・編集およびデータ納品",
            rightsClause:
                "本業務により制作された動画データの著作権は、報酬の完済をもって乙から甲へ移転し、甲は自社媒体および広報活動において自由に利用できるものとする。",
        }
    }

    if (/デザイン|ロゴ|バナー|UI|UX|イラスト/.test(text)) {
        return {
            title: "デザイン制作業務委託契約書",
            workDescription: "デザインデータの制作および納品",
            rightsClause:
                "本業務により制作されたデザイン成果物の著作権は、報酬の完済をもって乙から甲へ移転するものとする。",
        }
    }

    if (/記事|執筆|ライティング|原稿|ブログ/.test(text)) {
        return {
            title: "記事執筆業務委託契約書",
            workDescription: "記事原稿の執筆およびデータ納品",
            rightsClause:
                "本業務により制作された原稿の著作権は、報酬の完済をもって乙から甲へ移転するものとする。",
        }
    }

    if (/翻訳|通訳|英訳|和訳/.test(text)) {
        return {
            title: "翻訳業務委託契約書",
            workDescription: "指定文書の翻訳および納品",
            rightsClause:
                "本業務により制作された翻訳成果物の利用権および著作権は、報酬の完済をもって甲に帰属するものとする。",
        }
    }

    if (/開発|実装|プログラミング|システム|アプリ|Webサイト|LP/.test(text)) {
        return {
            title: "システム開発業務委託契約書",
            workDescription: "ソフトウェアの設計・開発および成果物の納品",
            rightsClause:
                "本業務により制作されたプログラムその他成果物の著作権は、報酬の完済をもって乙から甲へ移転するものとする。",
        }
    }

    if (/コンサル|相談|アドバイザ|監修|レビュー/.test(text)) {
        return {
            title: "業務アドバイザリー契約書",
            workDescription: "専門知見に基づく助言・レビュー業務の提供",
            rightsClause:
                "本業務の過程で乙が甲に提供した資料・助言内容について、甲は自社業務の範囲内で自由に利用できるものとする。",
        }
    }

    // 汎用フォールバック
    const cleaned = text
        .replace(/[「」『』]/g, "")
        .replace(/(?:を|で)?\s*(?:\d+(?:\.\d+)?\s*万|\d[\d,]*\s*千|\d[\d,]*)\s*円.*$/, "")
        .trim()
    const summary = cleaned.length > 0 && cleaned.length <= 40 ? cleaned : "単発業務委託"
    return {
        title: `${summary.replace(/の依頼$|をお願い.*$/, "")}業務委託契約書`,
        workDescription: cleaned.length > 0 ? cleaned.slice(0, 120) : "甲が指定する単発業務の遂行および成果物の納品",
        rightsClause:
            "本業務により生じた成果物について、乙は甲に対し、甲の事業目的の範囲内で期間の定めなく利用することを許諾する。",
    }
}

function inferWorkEn(raw: string): WorkInference {
    const text = raw.replace(/\s+/g, " ").trim()
    if (/photo|camera|shoot/i.test(text)) {
        return {
            title: "Photography Services Agreement",
            workDescription: "Corporate photography session and delivery of edited photo files",
            rightsClause:
                "Upon full payment, Contractor grants Client a perpetual, royalty-free license to use the delivered photographs for corporate, website, and promotional purposes.",
        }
    }
    return {
        title: "Freelance Services Agreement",
        workDescription: text.length > 0 ? text.slice(0, 120) : "Completion and delivery of the agreed services",
        rightsClause:
            "Upon full payment, all rights to use the deliverables for Client's business purposes are granted to Client.",
    }
}

export function formatYen(amountYen: number, locale: Locale = Locale.Ja): string {
    const formatted = Math.max(0, Math.round(amountYen)).toLocaleString("en-US")
    return locale === Locale.Ja ? `¥${formatted}` : `JPY ${formatted}`
}

export function taxModeLabel(mode: TaxMode, locale: Locale = Locale.Ja): string {
    if (locale === Locale.En) {
        if (mode === "tax_excluded") return "tax excluded"
        if (mode === "withholding") return "withholding tax applied"
        return "tax included"
    }
    if (mode === "tax_excluded") return "税抜"
    if (mode === "withholding") return "税込・源泉徴収あり"
    return "税込"
}

export interface ParsePromptOptions {
    readonly issuerName?: string
    readonly counterpartyName?: string
    readonly locale?: Locale
}

/** 自然文メッセージから単発業務委託契約書の仕様ドラフトを生成する */
export function parsePromptToContractSpec(prompt: string, opts: ParsePromptOptions = {}): ContractPromptSpec {
    const rawPrompt = prompt.trim()
    const locale = opts.locale ?? detectLocale(rawPrompt)
    const amountYen = extractAmountYen(rawPrompt)
    const taxMode = detectTaxMode(rawPrompt)
    const paymentMethod = detectPaymentMethod(rawPrompt, locale)
    const work = locale === Locale.Ja ? inferWorkJa(rawPrompt) : inferWorkEn(rawPrompt)

    return {
        title: work.title,
        workDescription: work.workDescription,
        amountYen,
        taxMode,
        paymentMethod,
        deliveryDue: locale === Locale.Ja ? "契約締結日から 14 日以内" : "Within 14 days from signing",
        paymentDue: locale === Locale.Ja ? "納品月の翌月末日" : "End of the month following delivery",
        rightsClause: work.rightsClause,
        issuerName: opts.issuerName?.trim() || (locale === Locale.Ja ? "依頼者（甲）" : "Client"),
        counterpartyName: opts.counterpartyName?.trim() || (locale === Locale.Ja ? "受託者（乙）" : "Contractor"),
        locale,
        rawPrompt,
    }
}

/** 契約書の本文行を生成する。請求書・領収書へ復元しやすい定型行を含む */
export function buildContractLines(spec: ContractPromptSpec): ContractDocumentLine[] {
    const amountText = `${formatYen(spec.amountYen, spec.locale)}（${taxModeLabel(spec.taxMode, spec.locale)}）`

    if (spec.locale === Locale.En) {
        return [
            { kind: "title", text: spec.title },
            { kind: "blank", text: "" },
            {
                kind: "body",
                text: `${spec.issuerName} ("Client") and ${spec.counterpartyName} ("Contractor") agree to the following single-project services agreement.`,
            },
            { kind: "blank", text: "" },
            { kind: "heading", text: "1. Scope of Work" },
            { kind: "meta", text: `Work: ${spec.workDescription}` },
            { kind: "meta", text: `Delivery: ${spec.deliveryDue}` },
            { kind: "blank", text: "" },
            { kind: "heading", text: "2. Fee and Payment" },
            { kind: "meta", text: `Fee: ${formatYen(spec.amountYen, Locale.En)} (${taxModeLabel(spec.taxMode, Locale.En)})` },
            { kind: "meta", text: `Payment Method: ${spec.paymentMethod}` },
            { kind: "meta", text: `Payment Due: ${spec.paymentDue}` },
            { kind: "blank", text: "" },
            { kind: "heading", text: "3. Delivery and Acceptance" },
            {
                kind: "body",
                text: "Contractor shall deliver the deliverables by the delivery date. Client shall inspect the deliverables within 5 business days.",
            },
            { kind: "blank", text: "" },
            { kind: "heading", text: "4. Rights and Usage" },
            { kind: "body", text: spec.rightsClause },
            { kind: "blank", text: "" },
            { kind: "heading", text: "5. Confidentiality" },
            {
                kind: "body",
                text: "Both parties shall keep confidential any non-public information obtained through this agreement.",
            },
            { kind: "blank", text: "" },
            { kind: "body", text: "IN WITNESS WHEREOF, the parties execute this agreement electronically on PrintHash." },
        ]
    }

    return [
        { kind: "title", text: spec.title },
        { kind: "blank", text: "" },
        {
            kind: "body",
            text: `${spec.issuerName}（以下「甲」という）と${spec.counterpartyName}（以下「乙」という）は、以下のとおり単発業務委託契約を締結する。`,
        },
        { kind: "blank", text: "" },
        { kind: "heading", text: "第1条（委託業務の内容）" },
        { kind: "meta", text: `業務内容: ${spec.workDescription}` },
        { kind: "meta", text: `納品期限: ${spec.deliveryDue}` },
        { kind: "blank", text: "" },
        { kind: "heading", text: "第2条（報酬および支払方法）" },
        { kind: "meta", text: `報酬金額: ${amountText}` },
        { kind: "meta", text: `支払方法: ${spec.paymentMethod}` },
        { kind: "meta", text: `支払期日: ${spec.paymentDue}` },
        { kind: "body", text: "振込手数料は甲の負担とする。" },
        { kind: "blank", text: "" },
        { kind: "heading", text: "第3条（納品および検収）" },
        {
            kind: "body",
            text: "乙は納品期限までに成果物を甲へ納品する。甲は納品後 5 営業日以内に検収を行い、不備がない場合は検収完了とする。",
        },
        { kind: "blank", text: "" },
        { kind: "heading", text: "第4条（権利の帰属および利用）" },
        { kind: "body", text: spec.rightsClause },
        { kind: "blank", text: "" },
        { kind: "heading", text: "第5条（秘密保持および協議事項）" },
        {
            kind: "body",
            text: "甲および乙は、本業務に関して知り得た相手方の秘密情報を第三者に開示しない。本契約に定めのない事項は誠意をもって協議する。",
        },
        { kind: "blank", text: "" },
        { kind: "body", text: "以上の合意を証するため、甲および乙は本電子契約に署名する。" },
    ]
}

/** 概算文字幅（em単位）で 1 行を折り返す */
export function wrapTextByEm(text: string, maxEm: number): string[] {
    if (text === "") return [""]
    const lines: string[] = []
    let cur = ""
    let width = 0
    for (const ch of text) {
        const w = ch.charCodeAt(0) <= 0x7f ? 0.56 : 1.0
        if (width + w > maxEm && cur.length > 0) {
            lines.push(cur)
            cur = ch
            width = w
        } else {
            cur += ch
            width += w
        }
    }
    if (cur.length > 0) lines.push(cur)
    return lines
}

function approxWidthQ(text: string, sizePt: number): number {
    let em = 0
    for (const ch of text) em += ch.charCodeAt(0) <= 0x7f ? 0.56 : 1.0
    return Math.max(10, Math.round(em * sizePt * 10))
}

/**
 * 契約仕様から直接 BSC1 の DocDraft（1ページ・軽量・署名欄付き）を構築する。
 * Worker 側（MCP の create_contract）で pdf-lib なしにそのままオンチェーン送信できる。
 */
export function buildDocDraftFromSpec(input: {
    readonly spec: ContractPromptSpec
    readonly issuerPub: PubKey33
    readonly counterpartyPub: PubKey33
    readonly createdAt: number
    readonly expiresAt?: number
}): DocDraft {
    const { spec } = input
    const lines = buildContractLines(spec)
    const marginQ = 560 // 56pt
    const maxW = A4_W_Q - marginQ * 2 // 4833 q = 483.3pt

    const runs: TextRun[] = []
    let yQ = A4_H_Q - 640 // 上余白 64pt

    for (const line of lines) {
        if (line.kind === "blank") {
            yQ -= 100
            continue
        }
        const sizePt = line.kind === "title" ? 15 : line.kind === "heading" ? 10.5 : 9.5
        const sizeQq = Math.round(sizePt * 4)
        const lineHeightQ = Math.round(sizePt * 1.55 * 10)
        const maxEm = Math.floor(maxW / (sizePt * 10))
        const wrapped = wrapTextByEm(line.text, maxEm)
        for (const seg of wrapped) {
            if (yQ < 1650) break
            const wq = Math.min(maxW, approxWidthQ(seg, sizePt))
            runs.push({
                page: 1,
                x_q: marginQ,
                y_q: yQ,
                size_qq: sizeQq,
                width_q: wq,
                orientation: { kind: "quarter", k: 0 },
                boldGuess: line.kind === "title" || line.kind === "heading",
                text: seg,
            })
            yQ -= lineHeightQ
        }
    }

    // 署名欄ラベル
    runs.push(
        {
            page: 1,
            x_q: 560,
            y_q: 1360,
            size_qq: 36,
            width_q: 1600,
            orientation: { kind: "quarter", k: 0 },
            boldGuess: true,
            text: spec.locale === Locale.Ja ? `甲: ${spec.issuerName}` : `Client: ${spec.issuerName}`,
        },
        {
            page: 1,
            x_q: 3190,
            y_q: 1360,
            size_qq: 36,
            width_q: 1600,
            orientation: { kind: "quarter", k: 0 },
            boldGuess: true,
            text: spec.locale === Locale.Ja ? `乙: ${spec.counterpartyName}` : `Contractor: ${spec.counterpartyName}`,
        },
    )

    const graphics: Graphic[] = [
        {
            page: 1,
            kind: GraphicKind.Line,
            x1_q: marginQ,
            y1_q: 1520,
            x2_q: A4_W_Q - marginQ,
            y2_q: 1520,
            strokeW_q: 6,
        },
    ]

    const fields: Field[] = [
        {
            type: FieldType.Text,
            assignee: Party.Issuer,
            page: 1,
            x_q: 560,
            y_q: 740,
            w_q: 2200,
            h_q: 540,
            fontSize_qq: 0,
            required: true,
            label: spec.locale === Locale.Ja ? "甲の署名" : "Client signature",
        },
        {
            type: FieldType.Text,
            assignee: Party.Counterparty,
            page: 1,
            x_q: 3190,
            y_q: 740,
            w_q: 2200,
            h_q: 540,
            fontSize_qq: 0,
            required: true,
            label: spec.locale === Locale.Ja ? "乙の署名" : "Contractor signature",
        },
    ]

    const pages: Page[] = [{ w_q: A4_W_Q, h_q: A4_H_Q }]
    const sourceText = new TextEncoder().encode(lines.map((l) => l.text).join("\n"))
    const source: Source = {
        pdfSha256: sha256(sourceText),
        pdfSize: sourceText.length,
        fileName: `${spec.title}.pdf`,
    }

    return {
        version: 1,
        meta: {
            title: spec.title,
            createdAt: input.createdAt,
            issuerPub: input.issuerPub,
            counterpartyPub: input.counterpartyPub,
            issuerName: spec.issuerName,
            counterpartyName: spec.counterpartyName,
            expiresAt: input.expiresAt ?? 0,
            locale: spec.locale,
            renderProfile: 1,
        },
        source,
        pages,
        text: runs,
        graphics,
        fields,
        fills: [{ fieldIndex: 0, kind: "text", value: spec.issuerName }],
    }
}

/**
 * オンチェーンから復号した Doc から、請求書・領収書の生成に必要な取引条件を抽出する。
 * 自動生成された契約書だけでなく、通常のアップロード PDF からも金額と件名を最大限読み取る。
 */
export function extractCommercialTermsFromDoc(doc: Pick<Doc, "meta" | "text">): CommercialTerms {
    const fullText = doc.text.map((r) => r.text).join("\n")
    const locale = doc.meta.locale

    const workMatch =
        fullText.match(/業務内容[:：]\s*([^\n]+)/) ?? fullText.match(/Work[:：]\s*([^\n]+)/i)
    const amountLineMatch =
        fullText.match(/報酬金額[:：]\s*([^\n]+)/) ?? fullText.match(/Fee[:：]\s*([^\n]+)/i)
    const methodMatch =
        fullText.match(/支払方法[:：]\s*([^\n]+)/) ?? fullText.match(/Payment Method[:：]\s*([^\n]+)/i)

    const amountSource = amountLineMatch?.[1] ?? fullText
    const extractedAmount = extractAmountYen(amountSource)

    return {
        title: doc.meta.title,
        workDescription: workMatch?.[1]?.trim() || doc.meta.title,
        amountYen: extractedAmount > 0 ? extractedAmount : null,
        taxMode: detectTaxMode(amountSource),
        paymentMethod: methodMatch?.[1]?.trim() || (locale === Locale.Ja ? "銀行振込" : "Bank transfer"),
        issuerName: doc.meta.issuerName,
        counterpartyName: doc.meta.counterpartyName,
        locale,
    }
}

/** URL の ?draft= パラメータ用にドラフト仕様を Base64URL エンコード・デコードする */
export function encodeDraftPromptParam(spec: Pick<ContractPromptSpec, "rawPrompt" | "title" | "workDescription" | "amountYen" | "taxMode" | "paymentMethod" | "deliveryDue" | "paymentDue" | "counterpartyName">): string {
    const json = JSON.stringify(spec)
    const bytes = new TextEncoder().encode(json)
    let bin = ""
    for (const b of bytes) bin += String.fromCharCode(b)
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

export function decodeDraftPromptParam(param: string): Partial<ContractPromptSpec> | null {
    try {
        const norm = param.replace(/-/g, "+").replace(/_/g, "/")
        const pad = norm.length % 4 === 0 ? "" : "=".repeat(4 - (norm.length % 4))
        const bin = atob(norm + pad)
        const bytes = new Uint8Array(bin.length)
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
        const v: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
        if (typeof v !== "object" || v === null || Array.isArray(v)) return null
        return v as Partial<ContractPromptSpec>
    } catch {
        return null
    }
}
