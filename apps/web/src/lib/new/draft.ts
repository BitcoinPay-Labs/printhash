/*
 * /new の下書きの形と決まり（SPEC §8.2）。入出力の無い純粋な関数。
 * 下書きはメモリだけに置く。欄は画面の %（左上が原点）で持ち、Doc を作るときに §3.8 で q の矩形にする。
 * 記入値は欄の手元の id で持ち、欄の順が決まったところで fieldIndex にする
 */
import {
    bytesEqual,
    type ContractPlain,
    type CounterpartyPubErrorCode,
    charCount,
    checkStr,
    type Doc,
    type DocDraft,
    type Locale as DocLocale,
    encodeDoc,
    FIELDS_MAX,
    type Field,
    type FieldRectQ,
    FieldType,
    type Fill,
    type Graphic,
    isValidDateValue,
    LABEL_MAX_CHARS,
    NAME_MAX_CHARS,
    type Outpoint,
    type Page,
    Party,
    type PercentRect,
    parseCounterpartyPub,
    RENDER_PROFILE_V1,
    type Result,
    type Source,
    type Stroke,
    sanitizeText,
    type TextRun,
    TITLE_MAX_CHARS,
} from "@printhash/bsc"
import type { QualityReport } from "@printhash/pdf"
import { clampPercentRect, fieldRectIfValid, newFieldRect } from "#lib/contract/field-geometry.js"
import {
    checkStrokesFill,
    checkTextFill,
    exceedsFillsPointBudget,
    isTextField,
    type TextFitFn,
} from "#lib/contract/fill-input.js"

export const STEPS = ["upload", "party", "fields", "sign", "review", "done"] as const
export type Step = (typeof STEPS)[number]
export const EDIT_STEPS: ReadonlyArray<Step> = ["upload", "party", "fields", "sign", "review"]

export function parseStep(v: string | null | undefined): Step {
    return (STEPS as ReadonlyArray<string>).includes(v ?? "") ? (v as Step) : "upload"
}

export function stepIndex(s: Step): number {
    return STEPS.indexOf(s)
}

export interface DraftPdf {
    readonly bytes: Uint8Array
    readonly fileName: string
    readonly pages: ReadonlyArray<Page>
    readonly text: ReadonlyArray<TextRun>
    readonly graphics: ReadonlyArray<Graphic>
    readonly source: Source
    readonly quality: QualityReport
}

export interface DraftField {
    readonly id: string
    readonly type: FieldType
    readonly assignee: Party
    readonly page: number
    readonly rect: PercentRect
    readonly required: boolean
    readonly label: string
    readonly fontSize_qq: number
}

export type DraftFill =
    | { readonly kind: "text"; readonly value: string }
    | { readonly kind: "strokes"; readonly strokes: ReadonlyArray<Stroke> }

export type DraftExpiry = { readonly kind: "none" } | { readonly kind: "date"; readonly date: string }

export interface Draft {
    readonly pdf: DraftPdf | null
    readonly title: string
    readonly qualityAck: boolean
    readonly counterpartyInput: string
    readonly issuerName: string
    readonly counterpartyName: string
    readonly expiry: DraftExpiry
    readonly locale: DocLocale | null
    readonly fields: ReadonlyArray<DraftField>
    readonly fills: Readonly<Record<string, DraftFill>>
}

export const EMPTY_DRAFT: Draft = {
    pdf: null,
    title: "",
    qualityAck: false,
    counterpartyInput: "",
    issuerName: "",
    counterpartyName: "",
    expiry: { kind: "none" },
    locale: null,
    fields: [],
    fills: {},
}

export function hasDraft(d: Draft): boolean {
    return d.pdf !== null
}

export function defaultTitle(fileName: string): string {
    const base = fileName.replace(/\.[^./\\]{1,8}$/, "")
    return truncateChars(sanitizeText(base).trim(), TITLE_MAX_CHARS)
}

export function truncateChars(s: string, max: number): string {
    return Array.from(s).slice(0, max).join("")
}

export type TextProblem = "EMPTY" | "TOO_LONG" | "CHARS"

export function checkMetaText(raw: string, min: number, max: number): TextProblem | null {
    const v = sanitizeText(raw).trim()
    if (v.length === 0 && min > 0) return "EMPTY"
    if (charCount(v) > max) return "TOO_LONG"
    if (checkStr(v, min, max) !== null) return "CHARS"
    return null
}

export function metaText(raw: string): string {
    return sanitizeText(raw).trim()
}

/* 期限は選んだ日の発行者の端末の時刻で 23:59:59（§8.2） */
export function expiryFromDate(date: string): number | null {
    if (!isValidDateValue(date)) return null
    const [y, m, d] = date.split("-").map((x) => Number(x)) as [number, number, number]
    if (y < 1970) return null
    const local = new Date(y, m - 1, d, 23, 59, 59, 0)
    if (local.getFullYear() !== y || local.getMonth() !== m - 1 || local.getDate() !== d) return null
    return Math.floor(local.getTime() / 1000)
}

export type ExpiryProblem = "MISSING" | "INVALID" | "PAST"

export function checkExpiry(e: DraftExpiry, nowSec: number): ExpiryProblem | null {
    if (e.kind === "none") return null
    if (e.date === "") return "MISSING"
    const t = expiryFromDate(e.date)
    if (t === null) return "INVALID"
    if (!(t > nowSec)) return "PAST"
    return null
}

export function expiresAtOf(e: DraftExpiry): number {
    return e.kind === "none" ? 0 : (expiryFromDate(e.date) ?? 0)
}

export type UploadProblem = "NO_PDF" | "QUALITY_ERROR" | "ACK_REQUIRED" | `TITLE_${TextProblem}`

export function uploadProblems(d: Draft): UploadProblem[] {
    const out: UploadProblem[] = []
    if (d.pdf === null) return ["NO_PDF"]
    if (!d.pdf.quality.ok) out.push("QUALITY_ERROR")
    if (d.pdf.quality.warnings.length > 0 && !d.qualityAck) out.push("ACK_REQUIRED")
    const tp = checkMetaText(d.title, 1, TITLE_MAX_CHARS)
    if (tp !== null) out.push(`TITLE_${tp}`)
    return out
}

export type PartyProblem =
    | { readonly kind: "counterparty"; readonly code: CounterpartyPubErrorCode }
    | { readonly kind: "issuerName"; readonly code: TextProblem }
    | { readonly kind: "counterpartyName"; readonly code: TextProblem }
    | { readonly kind: "expiry"; readonly code: ExpiryProblem }

export function partyProblems(d: Draft, selfPub33: Uint8Array, nowSec: number): PartyProblem[] {
    const out: PartyProblem[] = []
    const pub = parseCounterpartyPub(d.counterpartyInput, selfPub33)
    if (!pub.ok) out.push({ kind: "counterparty", code: pub.error.code })
    const inP = checkMetaText(d.issuerName, 0, NAME_MAX_CHARS)
    if (inP !== null) out.push({ kind: "issuerName", code: inP })
    const cnP = checkMetaText(d.counterpartyName, 0, NAME_MAX_CHARS)
    if (cnP !== null) out.push({ kind: "counterpartyName", code: cnP })
    const ex = checkExpiry(d.expiry, nowSec)
    if (ex !== null) out.push({ kind: "expiry", code: ex })
    return out
}

export type FieldsProblem =
    | "NO_ISSUER_SIGNATURE"
    | "NO_COUNTERPARTY_SIGNATURE"
    | "TOO_MANY_FIELDS"
    | "BAD_RECT"
    | "LABEL"

export function fieldsProblems(d: Draft): FieldsProblem[] {
    const out: FieldsProblem[] = []
    const hasReqSig = (p: Party) =>
        d.fields.some((f) => f.assignee === p && f.type === FieldType.Signature && f.required)
    if (!hasReqSig(Party.Issuer)) out.push("NO_ISSUER_SIGNATURE")
    if (!hasReqSig(Party.Counterparty)) out.push("NO_COUNTERPARTY_SIGNATURE")
    if (d.fields.length > FIELDS_MAX) out.push("TOO_MANY_FIELDS")
    const pages = d.pdf?.pages ?? []
    if (d.fields.some((f) => draftFieldRectQ(pages, f) === null)) out.push("BAD_RECT")
    if (d.fields.some((f) => checkMetaText(f.label, 0, LABEL_MAX_CHARS) !== null)) out.push("LABEL")
    return out
}

export type SignProblem = "MISSING_REQUIRED" | "INVALID_FILL" | "TOO_MANY_POINTS"

const ALWAYS_FITS: TextFitFn = () => true

/* fits が null なら幅を確かめない。記入値は記入の画面で実際の幅を確かめてから下書きに入るため */
export function signProblems(d: Draft, fits: TextFitFn | null): SignProblem[] {
    const out: SignProblem[] = []
    const fitFn = fits ?? ALWAYS_FITS
    const pages = d.pdf?.pages ?? []
    let missing = false
    let invalid = false
    const fills: Fill[] = []
    d.fields.forEach((f, i) => {
        if (f.assignee !== Party.Issuer) return
        const fill = d.fills[f.id]
        if (fill === undefined) {
            if (f.required) missing = true
            return
        }
        const q = draftFieldRectQ(pages, f)
        if (q === null) {
            invalid = true
            return
        }
        const field: Field = {
            ...q,
            type: f.type,
            assignee: f.assignee,
            page: f.page,
            fontSize_qq: f.fontSize_qq,
            required: f.required,
            label: f.label,
        }
        if (isTextField(f.type)) {
            if (fill.kind !== "text" || checkTextFill(field, fill.value, fitFn) !== null) invalid = true
        } else if (fill.kind !== "strokes" || checkStrokesFill(field, fill.strokes) !== null) invalid = true
        fills.push(
            fill.kind === "text"
                ? { fieldIndex: i, kind: "text", value: fill.value }
                : { fieldIndex: i, kind: "strokes", strokes: fill.strokes },
        )
    })
    if (missing) out.push("MISSING_REQUIRED")
    if (invalid) out.push("INVALID_FILL")
    if (exceedsFillsPointBudget(fills)) out.push("TOO_MANY_POINTS")
    return out
}

export interface StepContext {
    readonly selfPub33: Uint8Array
    readonly nowSec: number
    readonly fits: TextFitFn | null
}

export function firstIncompleteStep(d: Draft, ctx: StepContext): Step {
    if (uploadProblems(d).length > 0) return "upload"
    if (partyProblems(d, ctx.selfPub33, ctx.nowSec).length > 0) return "party"
    if (fieldsProblems(d).length > 0) return "fields"
    if (signProblems(d, ctx.fits).length > 0) return "sign"
    return "review"
}

export interface ResolveContext extends StepContext {
    readonly hasDone: boolean
    readonly locked: boolean
    readonly sending?: boolean
}

/* 下書きが空なら upload 以外は戻し、後のステップは前のステップを終えてから（§8.2） */
export function resolveStep(requested: Step, d: Draft, ctx: ResolveContext): Step {
    if (d.pdf === null) return requested !== "upload" && ctx.hasDone ? "done" : "upload"
    if (ctx.locked || ctx.sending === true) return "review"
    const first = firstIncompleteStep(d, ctx)
    if (requested === "done") return ctx.hasDone ? "done" : first
    return stepIndex(requested) > stepIndex(first) ? first : requested
}

export function draftFieldRectQ(pages: ReadonlyArray<Page>, f: DraftField): FieldRectQ | null {
    const page = pages[f.page - 1]
    if (page === undefined) return null
    return fieldRectIfValid(page, f.rect)
}

let fieldCounter = 0

export function newFieldId(): string {
    fieldCounter += 1
    return `f${Date.now().toString(36)}${fieldCounter.toString(36)}`
}

export function createDraftField(
    pages: ReadonlyArray<Page>,
    input: {
        readonly type: FieldType
        readonly assignee: Party
        readonly page: number
        readonly xPct: number
        readonly yPct: number
    },
    id: string = newFieldId(),
): DraftField | null {
    const page = pages[input.page - 1]
    if (page === undefined) return null
    return {
        id,
        type: input.type,
        assignee: input.assignee,
        page: input.page,
        rect: newFieldRect(page, input.type, input.xPct, input.yPct),
        required: true,
        label: "",
        fontSize_qq: 0,
    }
}

/* 形、担当、大きさが変わって合わなくなった記入値は捨てる */
export function updateDraftField(d: Draft, id: string, patch: Partial<Omit<DraftField, "id" | "type">>): Draft {
    const prev = d.fields.find((f) => f.id === id)
    if (prev === undefined) return d
    const pages = d.pdf?.pages ?? []
    const page = pages[(patch.page ?? prev.page) - 1]
    const rect =
        patch.rect !== undefined && page !== undefined ? clampPercentRect(patch.rect, page) : (patch.rect ?? prev.rect)
    const next: DraftField = { ...prev, ...patch, rect }
    const prevQ = draftFieldRectQ(pages, prev)
    const nextQ = draftFieldRectQ(pages, next)
    const sameGeometry =
        prevQ !== null &&
        nextQ !== null &&
        prevQ.w_q === nextQ.w_q &&
        prevQ.h_q === nextQ.h_q &&
        next.page === prev.page
    const keepFill =
        next.assignee === prev.assignee && next.fontSize_qq === prev.fontSize_qq && (sameGeometry || !(id in d.fills))
    const fills = keepFill || !(id in d.fills) ? d.fills : withoutKey(d.fills, id)
    return { ...d, fields: d.fields.map((f) => (f.id === id ? next : f)), fills }
}

export function removeDraftField(d: Draft, id: string): Draft {
    return { ...d, fields: d.fields.filter((f) => f.id !== id), fills: withoutKey(d.fills, id) }
}

export function setDraftFill(d: Draft, id: string, fill: DraftFill | null): Draft {
    if (fill === null) return id in d.fills ? { ...d, fills: withoutKey(d.fills, id) } : d
    return { ...d, fills: { ...d.fills, [id]: fill } }
}

function withoutKey<T>(rec: Readonly<Record<string, T>>, key: string): Record<string, T> {
    const out: Record<string, T> = { ...rec }
    delete out[key]
    return out
}

/* Doc の欄の順。ページ、上端（上から）、左端、作った順。全文の読む順になる */
export function orderedFields(
    pages: ReadonlyArray<Page>,
    fields: ReadonlyArray<DraftField>,
): Array<{ readonly draft: DraftField; readonly q: FieldRectQ }> {
    const withQ: Array<{ draft: DraftField; q: FieldRectQ; i: number }> = []
    fields.forEach((draft, i) => {
        const q = draftFieldRectQ(pages, draft)
        if (q !== null) withQ.push({ draft, q, i })
    })
    withQ.sort(
        (a, b) =>
            a.draft.page - b.draft.page || b.q.y_q + b.q.h_q - (a.q.y_q + a.q.h_q) || a.q.x_q - b.q.x_q || a.i - b.i,
    )
    return withQ.map(({ draft, q }) => ({ draft, q }))
}

export function draftFieldsToDoc(
    pages: ReadonlyArray<Page>,
    fields: ReadonlyArray<DraftField>,
): { fields: Field[]; ids: string[] } {
    const ordered = orderedFields(pages, fields)
    return {
        fields: ordered.map(({ draft, q }) => ({
            type: draft.type,
            assignee: draft.assignee,
            page: draft.page,
            x_q: q.x_q,
            y_q: q.y_q,
            w_q: q.w_q,
            h_q: q.h_q,
            fontSize_qq: isTextField(draft.type) ? draft.fontSize_qq : 0,
            required: draft.required,
            label: metaText(draft.label),
        })),
        ids: ordered.map(({ draft }) => draft.id),
    }
}

/* 予約の前に使う 0 のアンカー。確認の表示と大きさの見積もり用 */
export const PLACEHOLDER_ANCHOR: Outpoint = Object.freeze({ txid: new Uint8Array(32), vout: 0 })

export interface BuildContext {
    readonly issuerPub33: Uint8Array
    readonly counterpartyPub33: Uint8Array
    readonly locale: DocLocale
    readonly createdAt: number
}

export type BuildProblem = "NO_PDF" | "BAD_RECT"

export function buildDocDraft(d: Draft, ctx: BuildContext): Result<DocDraft, BuildProblem> {
    if (d.pdf === null) return { ok: false, error: "NO_PDF" }
    const pdf = d.pdf
    if (d.fields.some((f) => draftFieldRectQ(pdf.pages, f) === null)) return { ok: false, error: "BAD_RECT" }
    const { fields, ids } = draftFieldsToDoc(pdf.pages, d.fields)
    const fills: Fill[] = []
    ids.forEach((id, fieldIndex) => {
        const field = fields[fieldIndex] as Field
        const fill = d.fills[id]
        if (fill === undefined || field.assignee !== Party.Issuer) return
        if (fill.kind === "text") {
            if (isTextField(field.type)) fills.push({ fieldIndex, kind: "text", value: fill.value })
        } else if (!isTextField(field.type)) {
            fills.push({
                fieldIndex,
                kind: "strokes",
                strokes: fill.strokes.map((s) => s.map(([x, y]) => [x, y] as const)),
            })
        }
    })
    return {
        ok: true,
        value: {
            version: 1,
            meta: {
                title: metaText(d.title),
                createdAt: ctx.createdAt,
                issuerPub: ctx.issuerPub33,
                counterpartyPub: ctx.counterpartyPub33,
                issuerName: metaText(d.issuerName),
                counterpartyName: metaText(d.counterpartyName),
                expiresAt: expiresAtOf(d.expiry),
                locale: ctx.locale,
                renderProfile: RENDER_PROFILE_V1 as 1,
            },
            source: pdf.source,
            pages: pdf.pages,
            text: pdf.text,
            graphics: pdf.graphics,
            fields,
            fills,
        },
    }
}

export function withAnchor(doc: DocDraft, anchor: Outpoint): Doc {
    return { ...doc, meta: { ...doc.meta, anchor } }
}

export function docDraftOf(doc: Doc): DocDraft {
    const meta: { -readonly [K in keyof Doc["meta"]]?: Doc["meta"][K] } = { ...doc.meta }
    delete meta.anchor
    return { ...doc, meta: meta as DocDraft["meta"] }
}

/* 確認したものが署名するもの。アンカーを 0 に戻せば、確認した Doc とバイトまで同じであること */
export function sameDocExceptAnchor(signed: Doc, reviewedDocBytes: Uint8Array): boolean {
    const e = encodeDoc(withAnchor(signed, PLACEHOLDER_ANCHOR))
    return e.ok && bytesEqual(e.value, reviewedDocBytes)
}

/* アップロードと欄の画面で見せるだけの契約。署名も送信もしないので docBytes と sigI は空 */
export function draftPreviewContract(
    pdf: Pick<DraftPdf, "pages" | "text" | "graphics" | "source">,
    input: { readonly title: string; readonly issuerPub33: Uint8Array; readonly locale: DocLocale },
): ContractPlain {
    const doc: Doc = {
        version: 1,
        meta: {
            title: input.title,
            createdAt: 0,
            issuerPub: input.issuerPub33,
            counterpartyPub: input.issuerPub33,
            issuerName: "",
            counterpartyName: "",
            expiresAt: 0,
            locale: input.locale,
            renderProfile: RENDER_PROFILE_V1 as 1,
            anchor: PLACEHOLDER_ANCHOR,
        },
        source: pdf.source,
        pages: pdf.pages,
        text: pdf.text,
        graphics: pdf.graphics,
        fields: [],
        fills: [],
    }
    return { doc, docBytes: new Uint8Array(0), sigI: new Uint8Array(0) }
}

export function fieldCounts(fields: ReadonlyArray<{ readonly assignee: Party }>): {
    readonly issuer: number
    readonly counterparty: number
} {
    let issuer = 0
    let counterparty = 0
    for (const f of fields) {
        if (f.assignee === Party.Issuer) issuer += 1
        else counterparty += 1
    }
    return { issuer, counterparty }
}

export const FONT_SIZE_CHOICES_QQ: ReadonlyArray<number> = [0, 32, 36, 40, 44, 48, 56, 64, 72, 80, 96]
