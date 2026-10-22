// RenderInput → PDF (SPEC §9.2, render profile v1 — normative).
//
// The output is a pure function of (RenderInput, font file, @cantoo/pdf-lib
// 2.11.1): no clock, no viewer state, no randomness, no /ID. Any change that
// alters output bytes requires a new renderProfile value; keep this v1 renderer.
// All certificate / watermark strings live in this file on purpose (SPEC §9.2:
// "文字列は render.ts 内の定数（i18n 辞書を使わない）").

import fontkit from "@cantoo/fontkit"
import {
    clip,
    degrees,
    endPath,
    grayscale,
    LineCapStyle,
    LineJoinStyle,
    lineTo,
    moveTo,
    PDFDocument,
    type PDFFont,
    PDFName,
    type PDFOperator,
    type PDFPage,
    popGraphicsState,
    pushGraphicsState,
    rectangle,
    rgb,
    setCharacterSpacing,
    setCharacterSqueeze,
    setLineCap,
    setLineJoin,
    setLineWidth,
    setStrokingRgbColor,
    stroke,
} from "@cantoo/pdf-lib"
import {
    type ContractStatus,
    type Field,
    FieldType,
    type Fill,
    type Graphic,
    GraphicKind,
    type Inclusion,
    Locale,
    Party,
    type RenderInput,
    type RenderMode,
    type Response,
    ResponseType,
    type TextRun,
} from "@printhash/bsc"

import { scalarLength, toHex } from "./chars"
import { RENDER_PRODUCER, RENDER_PROFILE_V1 } from "./constants"
import { type FontInput, sha256, verifyFontBytes } from "./font"

export interface RenderOptions {
    /** Bundled font bytes; the SHA-256 is verified on every call (mismatch → FontIntegrityError). */
    readonly font: FontInput
    /**
     * On-screen view only: do not draw the 「記録未確認 / NOT VERIFIED」 watermark
     * of `EXECUTED_UNCONFIRMED` (both signatures are in; the page states the
     * inclusion problem in words). Files offered for download keep the watermark.
     * No effect on any other mode.
     */
    readonly omitAwaitingBlockWatermark?: boolean
}

export type RenderInputErrorCode =
    | "UNSUPPORTED_PROFILE"
    | "NO_PAGES"
    | "BAD_PAGE_REF"
    | "BAD_FIELD_REF"
    | "FILL_KIND_MISMATCH"

/** The RenderInput violates an invariant the strict decoder guarantees. */
export class RenderInputError extends Error {
    readonly code: RenderInputErrorCode
    constructor(code: RenderInputErrorCode, message: string) {
        super(message)
        this.name = "RenderInputError"
        this.code = code
    }
}

// ---------------------------------------------------------------------------
// Profile v1 constants
// ---------------------------------------------------------------------------

const FONT_NAME = "BesignJP"
const FONT_NAME_VERTICAL = "BesignJPV"

const BLACK = rgb(0, 0, 0)
const FILL_TEXT_COLOR = rgb(15 / 255, 15 / 255, 15 / 255) // #0F0F0F
const SIGNATURE_RGB: readonly [number, number, number] = [0, 0, 0] // #000000
const STAMP_RGB: readonly [number, number, number] = [0xd7 / 255, 0x26 / 255, 0x1e / 255] // #D7261E
const INK_WIDTH = 1.2

const WATERMARK_SIZE = 48
const WATERMARK_ANGLE = 45
const WATERMARK_COLOR = rgb(0.5, 0.5, 0.5)
const WATERMARK_OPACITY = 0.25
/** Vertical centre of the em box of the bundled font (ascender 0.88, descender −0.12). */
const EM_CENTER = 0.38
/** Vertical-writing origin offset (SPEC §9.2: y/10 − 0.88·s − i·adv). */
const VERTICAL_ASCENT = 0.88

const A4_WIDTH = 595.28
const A4_HEIGHT = 841.89
const CERT_MARGIN = 56
const CERT_BODY = 9
const CERT_HEX = 8
const CERT_HEADING = 14
const CERT_HEX_CHUNK = 64
const CERT_INDENT = 10
const CERT_LEADING = 1.4
const CERT_SECTION_GAP = 5
const CERT_LABEL_COLOR = rgb(0.32, 0.32, 0.32)

type Lang = "ja" | "en"

const WATERMARK_TEXT: Readonly<Record<Exclude<RenderMode, "EXECUTED">, Readonly<Record<Lang, string>>>> = {
    PREVIEW: { ja: "プレビュー", en: "PREVIEW" },
    PENDING: { ja: "未締結", en: "NOT EXECUTED" },
    EXPIRED: { ja: "未締結", en: "NOT EXECUTED" },
    SUBMITTED: { ja: "未締結", en: "NOT EXECUTED" },
    LATE_ACCEPT: { ja: "未締結", en: "NOT EXECUTED" },
    INVALID: { ja: "未締結", en: "NOT EXECUTED" },
    EXECUTED_UNCONFIRMED: { ja: "記録未確認", en: "NOT VERIFIED" },
    DECLINED: { ja: "辞退", en: "DECLINED" },
    CANCELLED: { ja: "取り下げ", en: "CANCELLED" },
}

const MODE_LABEL: Readonly<Record<RenderMode, Readonly<Record<Lang, string>>>> = {
    PREVIEW: { ja: "プレビュー（未送信）", en: "Preview (not submitted)" },
    PENDING: { ja: "未締結（相手の応答待ち）", en: "Not executed (awaiting response)" },
    EXPIRED: { ja: "期限切れ（未締結）", en: "Expired (not executed)" },
    SUBMITTED: {
        ja: "応答送信済み・ネットワーク反映待ち（未締結）",
        en: "Response submitted, awaiting network (not executed)",
    },
    EXECUTED_UNCONFIRMED: {
        ja: "締結（チェーン記録を確認できない）",
        en: "Executed (chain record could not be verified)",
    },
    EXECUTED: { ja: "締結", en: "Executed" },
    LATE_ACCEPT: { ja: "期限後の同意（未締結）", en: "Accepted after expiry (not executed)" },
    DECLINED: { ja: "辞退", en: "Declined" },
    CANCELLED: { ja: "取り下げ", en: "Cancelled" },
    INVALID: { ja: "無効（未締結）", en: "Invalid (not executed)" },
}

const RESPONSE_LABEL: Readonly<Record<ResponseType, Readonly<Record<Lang, string>>>> = {
    [ResponseType.Accept]: { ja: "同意（ACCEPT）", en: "Accept (ACCEPT)" },
    [ResponseType.Decline]: { ja: "辞退（DECLINE）", en: "Decline (DECLINE)" },
    [ResponseType.Cancel]: { ja: "取り下げ（CANCEL）", en: "Cancel (CANCEL)" },
}

const CERT_TEXT = {
    ja: {
        heading: "契約証明書 — PrintHash on BSV（TESTNET）",
        testnet: "BSV testnet 上の実験的な記録です。法的効力はありません。",
        title: "タイトル",
        status: "状態",
        issuer: "発行者",
        counterparty: "相手",
        selfDeclared: "（表示名は自己申告）",
        name: "表示名",
        pubkey: "公開鍵",
        fpLong: "指紋（fpLong）",
        chain: "チェーン上の記録",
        integrity: "ダイジェストと署名",
        txid1: "契約アドレス（Tx1 txid）",
        anchor: "アンカー outpoint（Tx1 vin0）",
        txid2: "応答 Tx（Tx2 txid）",
        block: "Tx2 のブロック高と確認レベル",
        unconfirmed: "未承認",
        blockConfirmed: (h: number) => `ブロック ${h} に記録（リレー＋WhatsOnChain で確認）`,
        blockRelayOnly: (h: number) => `ブロック ${h}（リレー報告のみ・未確認）`,
        blockFailed: "ブロック記録を検証できません",
        blockMock: (h: number) => `ブロック ${h}（MOCK ネットワーク）`,
        expires: "期限",
        digest: "文書ダイジェスト D = SHA-256(Doc)",
        source: "元 PDF の SHA-256（発行者申告・合意内容ではない）",
        sourceMeta: (size: number, name: string) => `サイズ ${size} バイト${name ? `・ファイル名 ${name}` : ""}`,
        sigI: "発行者署名 sigI（DER, hex）",
        response: "応答",
        reason: "理由",
        sigR: (signer: string) => `応答署名 sigR（${signer}, DER, hex）`,
        signerIssuer: "発行者",
        signerCounterparty: "相手",
        createdAt: "作成日時（発行者申告）",
        signedAt: "応答日時（署名者申告）",
        none: "なし",
        notSubmitted: "未送信",
        howToVerify: "検証方法",
        verify: [
            "合意内容は本 PDF の各ページ（描画プロファイル v1 による Doc の描画）です。元 PDF にあって描画に現れない内容（画像・ロゴなど）は含まれません。PDF のバイト列は検証に使いません。",
            'D = SHA-256(Doc)。sigI は前像 "besign/v1/issuer-sign" || D に対する secp256k1 ECDSA 署名（z = SHA-256(前像)）で、発行者公開鍵で検証します。署名は最短 DER・末尾余剰なし・1 ≤ r ≤ n−1・1 ≤ s ≤ n/2（high-S は拒否）を満たす場合のみ有効です（仕様 §2 VERIFY）。',
            'sigR は前像 "besign/v1/response-sign" || txid1（内部バイト順）|| D || SHA-256(sigI) || R に対する同じ規則の署名で、応答者の公開鍵で検証します。',
            "契約アドレス txid1 で BSV testnet を照会し、Tx1 の出力 1 を使う Tx2 と、その記録ブロックを確認してください。",
        ],
    },
    en: {
        heading: "Contract certificate — PrintHash on BSV (TESTNET)",
        testnet: "Experimental record on BSV testnet. It has no legal effect.",
        title: "Title",
        status: "Status",
        issuer: "Issuer",
        counterparty: "Counterparty",
        selfDeclared: " (display names are self-declared)",
        name: "Display name",
        pubkey: "Public key",
        fpLong: "Fingerprint (fpLong)",
        chain: "On-chain record",
        integrity: "Digests and signatures",
        txid1: "Contract address (Tx1 txid)",
        anchor: "Anchor outpoint (Tx1 vin0)",
        txid2: "Response transaction (Tx2 txid)",
        block: "Tx2 block height and confirmation level",
        unconfirmed: "Unconfirmed",
        blockConfirmed: (h: number) => `Recorded in block ${h} (confirmed via relay + WhatsOnChain)`,
        blockRelayOnly: (h: number) => `Block ${h} (relay report only, unverified)`,
        blockFailed: "The block record could not be verified",
        blockMock: (h: number) => `Block ${h} (MOCK network)`,
        expires: "Expires",
        digest: "Document digest D = SHA-256(Doc)",
        source: "SHA-256 of the original PDF (issuer declaration, not part of the agreement)",
        sourceMeta: (size: number, name: string) => `Size ${size} bytes${name ? `, file name ${name}` : ""}`,
        sigI: "Issuer signature sigI (DER, hex)",
        response: "Response",
        reason: "Reason",
        sigR: (signer: string) => `Response signature sigR (${signer}, DER, hex)`,
        signerIssuer: "issuer",
        signerCounterparty: "counterparty",
        createdAt: "Created at (issuer-declared)",
        signedAt: "Responded at (signer-declared)",
        none: "None",
        notSubmitted: "Not submitted",
        howToVerify: "How to verify",
        verify: [
            "The agreement is the pages of this PDF (the rendering of the Doc with render profile v1). Content of the original PDF that does not appear in the rendering (images, logos, …) is not included. The PDF bytes are not used for verification.",
            'D = SHA-256(Doc). sigI is a secp256k1 ECDSA signature over the preimage "besign/v1/issuer-sign" || D (z = SHA-256(preimage)), verified with the issuer public key. A signature is valid only if it is minimal DER without trailing bytes, 1 ≤ r ≤ n−1 and 1 ≤ s ≤ n/2 (high-S is rejected) (spec §2 VERIFY).',
            'sigR is a signature under the same rules over "besign/v1/response-sign" || txid1 (internal byte order) || D || SHA-256(sigI) || R, verified with the responder public key.',
            "Look up the contract address txid1 on BSV testnet and check the Tx2 spending output 1 of Tx1 and the block that records it.",
        ],
    },
} as const

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Render mode for a §6 status (SPEC §9.2 / §8.3). `EXECUTED` requires Tx2 with
 * ≥ 1 confirmation and an inclusion check that did not fail; otherwise an
 * executed contract renders as `EXECUTED_UNCONFIRMED` only when the inclusion
 * check FAILED; block confirmation is not awaited. NOT_A_CONTRACT / INVALID /
 * INVALID_RESPONSE render as `INVALID` (only when the Doc could be decrypted).
 * Returns null for states without a decrypted contract.
 */
export function renderModeForStatus(
    status: ContractStatus,
    tx2Confirmations: number,
    inclusion2: Inclusion | null,
): RenderMode | null {
    switch (status) {
        case "PENDING":
        case "EXPIRED":
        case "SUBMITTED":
        case "LATE_ACCEPT":
        case "DECLINED":
        case "CANCELLED":
            return status
        case "EXECUTED":
            void tx2Confirmations // block confirmation is not awaited (SPEC §9.2)
            return inclusion2 === "FAILED" ? "EXECUTED_UNCONFIRMED" : "EXECUTED"
        case "NOT_A_CONTRACT":
        case "INVALID":
        case "INVALID_RESPONSE":
            return "INVALID"
        case "BAD_ID":
        case "NOT_FOUND":
        case "UNAVAILABLE":
        case "NOT_A_PARTY":
            return null
    }
}

/** Rounds half away from zero to `digits` decimals (Tz: 2, Tc: 3). */
function roundTo(v: number, digits: number): number {
    const f = 10 ** digits
    return (Math.sign(v) * Math.round(Math.abs(v) * f)) / f
}

/** Horizontal-run width fitting (SPEC §9.2): returns [Tz, Tc]. */
export function fitRunSpacing(W: number, N: number, n: number, s: number): readonly [number, number] {
    if (W === 0 || N === 0) return [100, 0]
    if (W < N) return [roundTo(Math.max(50, (100 * W) / N), 2), 0]
    if (W > N && n >= 2) return [100, roundTo(Math.min((W - N) / (n - 1), 0.5 * s), 3)]
    return [100, 0]
}

/** Layout of a text/date fill (SPEC §9.2). `fits` tells the UI whether to accept the value. */
export interface TextFillLayout {
    readonly size: number
    readonly x: number
    readonly baseline: number
    readonly fits: boolean
}

/**
 * size = fontSize_qq/4 when set, otherwise shrink from min(12, 0.7·h) in 0.25pt
 * steps (down to 6pt) until the width fits in w − 4pt. `widthOf` must be the
 * bundled-font width function (PDFFont.widthOfTextAtSize or FontMetrics).
 */
export function layoutTextFill(
    widthOf: (text: string, size: number) => number,
    field: Pick<Field, "x_q" | "y_q" | "w_q" | "h_q" | "fontSize_qq">,
    value: string,
): TextFillLayout {
    const w = field.w_q / 10
    const h = field.h_q / 10
    const avail = w - 4
    let size: number
    if (field.fontSize_qq > 0) {
        size = field.fontSize_qq / 4
    } else {
        const start = Math.min(12, 0.7 * h)
        size = start
        if (start > 6 && widthOf(value, start) > avail) {
            let k = 1
            size = 6
            while (start - 0.25 * k > 6) {
                const cand = start - 0.25 * k
                if (widthOf(value, cand) <= avail) {
                    size = cand
                    break
                }
                k += 1
            }
        }
    }
    return {
        size,
        x: field.x_q / 10 + 2,
        baseline: field.y_q / 10 + (h - size) / 2 + 0.2 * size,
        fits: widthOf(value, size) <= avail,
    }
}

function displayHexFromInternal(txidInternal: Uint8Array): string {
    return toHex(Uint8Array.from(txidInternal).reverse())
}

async function fpLong(pub33: Uint8Array): Promise<string> {
    const h = toHex(await sha256(pub33)).slice(0, 20)
    return (h.match(/.{4}/g) as string[]).join(" ")
}

function formatUnix(sec: number): string {
    const ms = sec * 1000
    if (!Number.isSafeInteger(sec) || Math.abs(ms) > 8.64e15) return `${sec} (UNIX)`
    const iso = new Date(ms).toISOString() // YYYY-MM-DDTHH:MM:SS.sssZ
    return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC (${sec})`
}

function dateOrNull(sec: number): Date | null {
    const ms = sec * 1000
    if (!Number.isSafeInteger(sec) || sec < 0 || ms > 8.64e15) return null
    return new Date(ms)
}

function chunk(s: string, size: number): string[] {
    const out: string[] = []
    for (let i = 0; i < s.length; i += size) out.push(s.slice(i, i + size))
    return out.length > 0 ? out : [""]
}

/** Characters that must not start a line (simple kinsoku: they hang on the previous line). */
const NO_LINE_START = new Set([..."、。，．・：；？！ー）」』】〉》〕］｝)]}.,:;!?…"])

/**
 * Breaks text into lines (code-point granularity): the first line is at most
 * `firstWidth` wide, the following ones at most `restWidth`.
 */
function wrapText(font: PDFFont, text: string, size: number, firstWidth: number, restWidth: number): string[] {
    const out: string[] = []
    let line = ""
    let limit = firstWidth
    for (const ch of text) {
        const next = line + ch
        if (line !== "" && !NO_LINE_START.has(ch) && font.widthOfTextAtSize(next, size) > limit) {
            out.push(line)
            line = ch
            limit = restWidth
        } else {
            line = next
        }
    }
    out.push(line)
    return out
}

// ---------------------------------------------------------------------------
// Byte-identical speed-ups for @cantoo/pdf-lib 2.11.1 (on-chain data is
// untrusted, SPEC §10: a spec-valid Doc may carry 200 000 runs on one page)
// ---------------------------------------------------------------------------

/**
 * Every `drawText({font})` adds a new /Font resource key through
 * `PDFPageLeaf.newFontDictionaryKey` → `PDFDict.uniqueKey`, which copies all
 * existing keys into an array and scans it with `includes` — O(n) per run and
 * O(n²) per page. This per-page replacement draws the same suffixes from the
 * same document RNG and rejects exactly the same collisions (`get(key, true)`
 * sees every stored key), so the keys — and therefore the output bytes — are
 * unchanged; only the membership test becomes a Map lookup. Installed as an
 * own property of this render's page objects only (no global prototype patch).
 */
function installFastFontKeys(page: PDFPage): void {
    const leaf = page.node
    const context = page.doc.context
    leaf.newFontDictionaryKey = (tag: string): PDFName => {
        const { Font } = leaf.normalizedEntries()
        let key = PDFName.of(context.addRandomSuffix(tag, 10))
        while (Font.get(key, true) !== undefined) key = PDFName.of(context.addRandomSuffix(tag, 10))
        return key
    }
}

type FontkitModule = typeof fontkit
type LayoutFn = (text: string, features?: unknown, ...rest: unknown[]) => unknown

/**
 * fontkit wrapper whose fonts remember their most recent `layout(text,
 * features)` result. drawRun measures a run (`widthOfTextAtSize`) and then
 * draws it (`encodeText`), and pdf-lib lays the same string out for both;
 * the one-entry memo turns the second layout into a lookup. fontkit layout is
 * a pure function of (font, text, features) and pdf-lib only reads the glyph
 * run, so the bytes are unchanged. Memory stays O(1).
 */
function memoLayoutFontkit(base: FontkitModule): FontkitModule {
    const create = ((...args: Parameters<FontkitModule["create"]>) => {
        const font = base.create(...args) as unknown as { layout?: LayoutFn } | null
        if (font && typeof font.layout === "function") {
            const layout = font.layout.bind(font) as LayoutFn
            let lastText: string | null = null
            let lastFeatures: unknown
            let lastRun: unknown = null
            font.layout = (text: string, features?: unknown, ...rest: unknown[]) => {
                if (rest.length > 0) return layout(text, features, ...rest)
                if (text === lastText && features === lastFeatures) return lastRun
                const run = layout(text, features)
                lastText = text
                lastFeatures = features
                lastRun = run
                return run
            }
        }
        return font
    }) as FontkitModule["create"]
    return { ...base, create }
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------

function drawGraphic(page: PDFPage, g: Graphic): void {
    const x1 = g.x1_q / 10
    const y1 = g.y1_q / 10
    if (g.kind === GraphicKind.FilledRect) {
        page.drawRectangle({
            x: x1,
            y: y1,
            width: (g.x2_q - g.x1_q) / 10,
            height: (g.y2_q - g.y1_q) / 10,
            color: grayscale(g.gray / 255),
            borderWidth: 0,
        })
    } else if (g.kind === GraphicKind.Line) {
        page.drawLine({
            start: { x: x1, y: y1 },
            end: { x: g.x2_q / 10, y: g.y2_q / 10 },
            thickness: g.strokeW_q / 10,
            color: BLACK,
        })
    } else {
        page.drawRectangle({
            x: x1,
            y: y1,
            width: (g.x2_q - g.x1_q) / 10,
            height: (g.y2_q - g.y1_q) / 10,
            borderColor: BLACK,
            borderWidth: g.strokeW_q / 10,
        })
    }
}

function drawRun(page: PDFPage, run: TextRun, font: PDFFont, fontV: PDFFont | null): void {
    const s = run.size_qq / 4
    const W = run.width_q / 10
    if (run.orientation.kind === "vertical") {
        if (!fontV) throw new Error("vertical font not embedded")
        const cps = [...run.text]
        const adv = W / cps.length
        cps.forEach((cp, i) => {
            const wi = fontV.widthOfTextAtSize(cp, s)
            page.drawText(cp, {
                font: fontV,
                size: s,
                x: run.x_q / 10 - wi / 2,
                y: run.y_q / 10 - VERTICAL_ASCENT * s - i * adv,
                color: BLACK,
            })
        })
        return
    }
    const N = font.widthOfTextAtSize(run.text, s)
    const n = scalarLength(run.text)
    const [tz, tc] = fitRunSpacing(W, N, n, s)
    const angle = run.orientation.kind === "angle" ? run.orientation.angle_dd / 10 : 90 * run.orientation.k
    page.pushOperators(pushGraphicsState(), setCharacterSqueeze(tz), setCharacterSpacing(tc))
    page.drawText(run.text, { x: run.x_q / 10, y: run.y_q / 10, size: s, font, rotate: degrees(angle), color: BLACK })
    page.pushOperators(popGraphicsState())
}

function drawFill(page: PDFPage, field: Field, fill: Fill, font: PDFFont): void {
    const x = field.x_q / 10
    const y = field.y_q / 10
    page.pushOperators(pushGraphicsState(), rectangle(x, y, field.w_q / 10, field.h_q / 10), clip(), endPath())
    if (fill.kind === "text") {
        const l = layoutTextFill((t, sz) => font.widthOfTextAtSize(t, sz), field, fill.value)
        page.drawText(fill.value, { x: l.x, y: l.baseline, size: l.size, font, color: FILL_TEXT_COLOR })
    } else {
        const [r, g, b] = field.type === FieldType.Stamp ? STAMP_RGB : SIGNATURE_RGB
        page.pushOperators(
            setLineWidth(INK_WIDTH),
            setLineCap(LineCapStyle.Round),
            setLineJoin(LineJoinStyle.Round),
            setStrokingRgbColor(r, g, b),
        )
        for (const strokePts of fill.strokes) {
            if (strokePts.length === 0) continue
            const ops: PDFOperator[] = []
            strokePts.forEach(([X, Y], i) => {
                const px = (field.x_q + X) / 10
                const py = (field.y_q + Y) / 10
                ops.push(i === 0 ? moveTo(px, py) : lineTo(px, py))
            })
            if (strokePts.length === 1) {
                const [X, Y] = strokePts[0] as readonly [number, number]
                ops.push(lineTo((field.x_q + X) / 10, (field.y_q + Y) / 10))
            }
            ops.push(stroke())
            page.pushOperators(...ops)
        }
    }
    page.pushOperators(popGraphicsState())
}

function drawWatermark(page: PDFPage, text: string, font: PDFFont, width: number, height: number): void {
    const rad = (WATERMARK_ANGLE * Math.PI) / 180
    const cos = Math.cos(rad)
    const sin = Math.sin(rad)
    // 48pt unless the rotated text box would not fit in 90% of the page (small
    // pages, longer strings): then shrink so that no glyph is cut off.
    const perPt = font.widthOfTextAtSize(text, 1)
    const fit = Math.min((0.9 * width) / (perPt * cos + sin), (0.9 * height) / (perPt * sin + cos))
    const size = Math.min(WATERMARK_SIZE, Math.floor(fit * 100) / 100)
    const N = font.widthOfTextAtSize(text, size)
    // Text-space centre (N/2, EM_CENTER·size) rotated by 45° must land on the page centre.
    const ox = N / 2
    const oy = EM_CENTER * size
    const x = width / 2 - (ox * cos - oy * sin)
    const y = height / 2 - (ox * sin + oy * cos)
    page.drawText(text, {
        x,
        y,
        size,
        font,
        rotate: degrees(WATERMARK_ANGLE),
        color: WATERMARK_COLOR,
        opacity: WATERMARK_OPACITY,
    })
}

class CertificateWriter {
    private page: PDFPage
    private y: number
    readonly pages: PDFPage[] = []
    private readonly maxWidth = A4_WIDTH - 2 * CERT_MARGIN

    constructor(
        private readonly pdf: PDFDocument,
        private readonly font: PDFFont,
    ) {
        this.page = this.addPage()
        this.y = A4_HEIGHT - CERT_MARGIN
    }

    private addPage(): PDFPage {
        const p = this.pdf.addPage([A4_WIDTH, A4_HEIGHT])
        installFastFontKeys(p)
        this.pages.push(p)
        return p
    }

    /** Moves to the next baseline (new page when it would cross the bottom margin). */
    private advance(size: number): void {
        const leading = size * CERT_LEADING
        if (this.y - leading < CERT_MARGIN) {
            this.page = this.addPage()
            this.y = A4_HEIGHT - CERT_MARGIN
        }
        this.y -= leading
    }

    private draw(text: string, size: number, x: number, color = BLACK): void {
        if (text !== "") this.page.drawText(text, { x: CERT_MARGIN + x, y: this.y, size, font: this.font, color })
    }

    heading(text: string): void {
        for (const l of wrapText(this.font, text, CERT_HEADING, this.maxWidth, this.maxWidth)) {
            this.advance(CERT_HEADING)
            this.draw(l, CERT_HEADING, 0)
        }
    }

    /** Wrapped paragraph. */
    para(text: string, indent = 0, color = BLACK): void {
        const w = this.maxWidth - indent
        for (const l of wrapText(this.font, text, CERT_BODY, w, w)) {
            this.advance(CERT_BODY)
            this.draw(l, CERT_BODY, indent, color)
        }
    }

    /** Section caption. */
    section(text: string): void {
        this.gap(CERT_SECTION_GAP)
        this.para(text, 0, CERT_LABEL_COLOR)
    }

    /** "label  value" on one row; the value wraps under itself. */
    row(label: string, value: string, indent = 0): void {
        const labelText = `${label}: `
        const labelW = this.font.widthOfTextAtSize(labelText, CERT_BODY)
        const first = this.maxWidth - indent - labelW
        const rest = this.maxWidth - indent - CERT_INDENT
        const lines =
            first > CERT_BODY * 6
                ? wrapText(this.font, value, CERT_BODY, first, rest)
                : ["", ...wrapText(this.font, value, CERT_BODY, rest, rest)]
        lines.forEach((l, i) => {
            this.advance(CERT_BODY)
            if (i === 0) {
                this.draw(labelText, CERT_BODY, indent, CERT_LABEL_COLOR)
                this.draw(l, CERT_BODY, indent + labelW)
            } else {
                this.draw(l, CERT_BODY, indent + CERT_INDENT)
            }
        })
    }

    /** Label row followed by the hex value broken every 64 characters (8pt). */
    hexRow(label: string, hexString: string, suffix = "", indent = 0): void {
        this.advance(CERT_BODY)
        this.draw(label, CERT_BODY, indent, CERT_LABEL_COLOR)
        const parts = chunk(hexString, CERT_HEX_CHUNK)
        parts.forEach((part, i) => {
            this.advance(CERT_HEX)
            this.draw(i === parts.length - 1 ? `${part}${suffix}` : part, CERT_HEX, indent + CERT_INDENT)
        })
    }

    gap(pt: number): void {
        this.y -= pt
    }
}

async function drawCertificate(pdf: PDFDocument, font: PDFFont, input: RenderInput, d: Uint8Array): Promise<PDFPage[]> {
    const { doc, sigI } = input.contract
    const meta = doc.meta
    const lang: Lang = meta.locale === Locale.Ja ? "ja" : "en"
    const t = CERT_TEXT[lang]
    const response: Response | null = input.response
    const w = new CertificateWriter(pdf, font)

    w.heading(t.heading)
    w.para(t.testnet)
    w.gap(CERT_SECTION_GAP)
    w.row(t.title, meta.title)
    w.row(t.status, `${MODE_LABEL[input.mode][lang]} [${input.mode}]`)

    const party = async (title: string, name: string, pub: Uint8Array) => {
        w.section(`${title}${t.selfDeclared}`)
        w.row(t.name, name === "" ? "—" : name, CERT_INDENT)
        w.hexRow(`${t.pubkey}:`, toHex(pub), "", CERT_INDENT)
        w.row(t.fpLong, await fpLong(pub), CERT_INDENT)
    }
    await party(t.issuer, meta.issuerName, meta.issuerPub)
    await party(t.counterparty, meta.counterpartyName, meta.counterpartyPub)

    w.section(t.chain)
    if (input.txid1) w.hexRow(`${t.txid1}:`, input.txid1)
    else w.row(t.txid1, t.notSubmitted)
    w.hexRow(`${t.anchor}:`, displayHexFromInternal(meta.anchor.txid), `:${meta.anchor.vout}`)
    if (input.txid2) w.hexRow(`${t.txid2}:`, input.txid2)
    else w.row(t.txid2, t.none)
    let block: string
    if (input.h2 === null || input.inclusion2 === null) block = t.unconfirmed
    else if (input.inclusion2 === "CONFIRMED_2SRC") block = t.blockConfirmed(input.h2)
    else if (input.inclusion2 === "RELAY_ONLY") block = t.blockRelayOnly(input.h2)
    else if (input.inclusion2 === "MOCK") block = t.blockMock(input.h2)
    else block = t.blockFailed
    w.row(t.block, block)
    if (meta.expiresAt > 0) w.row(t.expires, formatUnix(meta.expiresAt))
    w.row(t.createdAt, formatUnix(meta.createdAt))

    w.section(t.integrity)
    w.hexRow(`${t.digest}:`, toHex(d))
    w.hexRow(`${t.source}:`, toHex(doc.source.pdfSha256))
    w.para(t.sourceMeta(doc.source.pdfSize, doc.source.fileName), CERT_INDENT)
    w.hexRow(`${t.sigI}:`, toHex(sigI))
    if (response) {
        w.row(t.response, RESPONSE_LABEL[response.type]?.[lang] ?? String(response.type))
        if (response.reason !== "") w.row(t.reason, response.reason)
        w.row(t.signedAt, formatUnix(response.signedAt))
        const signer = response.type === ResponseType.Cancel ? t.signerIssuer : t.signerCounterparty
        w.hexRow(`${t.sigR(signer)}:`, toHex(response.sigR))
    }

    w.section(t.howToVerify)
    for (const [i, p] of t.verify.entries()) w.para(`${i + 1}. ${p}`, CERT_INDENT)
    return w.pages
}

function validate(input: RenderInput): void {
    const { doc } = input.contract
    if (doc.meta.renderProfile !== RENDER_PROFILE_V1) {
        throw new RenderInputError(
            "UNSUPPORTED_PROFILE",
            `renderProfile ${String(doc.meta.renderProfile)} is not supported`,
        )
    }
    const count = doc.pages.length
    if (count < 1) throw new RenderInputError("NO_PAGES", "The Doc has no pages")
    const okPage = (p: number) => Number.isInteger(p) && p >= 1 && p <= count
    for (const r of doc.text) if (!okPage(r.page)) throw new RenderInputError("BAD_PAGE_REF", `TEXT page ${r.page}`)
    for (const g of doc.graphics)
        if (!okPage(g.page)) throw new RenderInputError("BAD_PAGE_REF", `GRAPHICS page ${g.page}`)
    for (const f of doc.fields) if (!okPage(f.page)) throw new RenderInputError("BAD_PAGE_REF", `FIELDS page ${f.page}`)
    const checkFills = (fills: ReadonlyArray<Fill>, filler: Party) => {
        for (const fill of fills) {
            const field = doc.fields[fill.fieldIndex]
            if (!field || field.assignee !== filler) {
                throw new RenderInputError("BAD_FIELD_REF", `fill references field ${fill.fieldIndex}`)
            }
            const textField = field.type === FieldType.Text || field.type === FieldType.Date
            if ((fill.kind === "text") !== textField) {
                throw new RenderInputError("FILL_KIND_MISMATCH", `fill kind ${fill.kind} on field ${fill.fieldIndex}`)
            }
        }
    }
    checkFills(doc.fills, Party.Issuer)
    if (input.response) checkFills(input.response.fills, Party.Counterparty)
}

/**
 * Renders a contract to PDF bytes (SPEC §9.2 profile v1). Deterministic: the
 * same input and font always yield the same bytes.
 */
export async function renderContractPdf(input: RenderInput, options: RenderOptions): Promise<Uint8Array> {
    const font = await verifyFontBytes(options.font)
    validate(input)
    const { doc, docBytes } = input.contract
    const d = await sha256(docBytes)

    const pdf = await PDFDocument.create({ updateMetadata: false })
    pdf.registerFontkit(memoLayoutFontkit(fontkit))
    const jp = await pdf.embedFont(font.bytes, { subset: true, customName: FONT_NAME })
    const needsVertical = doc.text.some((r) => r.orientation.kind === "vertical")
    const jpV = needsVertical
        ? await pdf.embedFont(font.bytes, { subset: true, features: { vert: true }, customName: FONT_NAME_VERTICAL })
        : null

    const lang: Lang = doc.meta.locale === Locale.Ja ? "ja" : "en"
    const omitWatermark =
        input.mode === "EXECUTED" ||
        (input.mode === "EXECUTED_UNCONFIRMED" && options.omitAwaitingBlockWatermark === true)
    const watermark = omitWatermark ? null : WATERMARK_TEXT[input.mode][lang]

    // Bucket content by page, preserving the stored order inside each bucket.
    const byPage = <T extends { page: number }>(items: ReadonlyArray<T>): T[][] => {
        const buckets: T[][] = doc.pages.map(() => [])
        for (const it of items) (buckets[it.page - 1] as T[]).push(it)
        return buckets
    }
    const graphics = byPage(doc.graphics)
    const runs = byPage(doc.text)
    const fillBuckets = (fills: ReadonlyArray<Fill>): Array<Array<{ field: Field; fill: Fill }>> => {
        const buckets: Array<Array<{ field: Field; fill: Fill }>> = doc.pages.map(() => [])
        for (const fill of fills) {
            const field = doc.fields[fill.fieldIndex] as Field
            ;(buckets[field.page - 1] as Array<{ field: Field; fill: Fill }>).push({ field, fill })
        }
        return buckets
    }
    const issuerFills = fillBuckets(doc.fills)
    const counterpartyFills = fillBuckets(input.response ? input.response.fills : [])

    doc.pages.forEach((dims, i) => {
        const w = dims.w_q / 10
        const h = dims.h_q / 10
        const page = pdf.addPage([w, h])
        installFastFontKeys(page)
        for (const g of graphics[i] as Graphic[]) drawGraphic(page, g)
        for (const r of runs[i] as TextRun[]) drawRun(page, r, jp, jpV)
        for (const { field, fill } of issuerFills[i] ?? []) drawFill(page, field, fill, jp)
        for (const { field, fill } of counterpartyFills[i] ?? []) drawFill(page, field, fill, jp)
        if (watermark) drawWatermark(page, watermark, jp, w, h)
    })

    const certPages = await drawCertificate(pdf, jp, input, d)
    if (watermark) for (const p of certPages) drawWatermark(p, watermark, jp, A4_WIDTH, A4_HEIGHT)

    pdf.setTitle(doc.meta.title)
    const keywords = [input.txid1, input.txid2, toHex(d)].filter((k): k is string => typeof k === "string" && k !== "")
    pdf.setKeywords(keywords)
    pdf.setProducer(RENDER_PRODUCER)
    pdf.setCreator(RENDER_PRODUCER)
    const created = dateOrNull(doc.meta.createdAt)
    if (created) pdf.setCreationDate(created)
    if (input.response) {
        const mod = dateOrNull(input.response.signedAt)
        if (mod) pdf.setModificationDate(mod)
    }

    return pdf.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false })
}
