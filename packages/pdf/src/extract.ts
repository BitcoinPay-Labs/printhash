// PDF → BSC1 content extraction (SPEC §9.1). Browser and Node compatible.
//
// Produces PAGES, TEXT, GRAPHICS and SOURCE in the display frame of SPEC §3.0
// plus the quality report. FIELDS/FILLS/META are added by the UI; the UI must
// still validate the final Doc with the @printhash/bsc strict decoder before
// signing (SPEC §9.1 "送信前に同じデコーダで Doc を検証する").

import {
    type CodecError,
    checkGraphic,
    checkTextRun,
    type Graphic,
    type Page,
    type Source,
    type TextRun,
} from "@printhash/bsc"

import { type AnnotationLike, annotationsToRuns, type UnconvertedAnnotation } from "./annotations"
import { sanitizeText, truncateScalars } from "./chars"
import { LIMITS, type PdfjsAssetUrls } from "./constants"
import { type FontInput, type FontMetrics, openFontMetrics, sha256, verifyFontBytes } from "./font"
import { type Matrix, runFitsPage, toMatrix, toQ } from "./geometry"
import { extractPageGraphics, type OpsTable, splitDarkFillsUnderText } from "./graphics"
import { configurePdfjsWorker, defaultAssets, loadPdfjs, type PdfjsLib } from "./pdfjs"
import { computeQuality, type DroppedItem, type QualityReport } from "./quality"
import {
    convertTextItem,
    hiddenTextItems,
    mergeRuns,
    type PdfjsTextItemLike,
    quantizeRun,
    type RawRun,
} from "./text-runs"

export interface ExtractOptions {
    /** Bundled font bytes (verified against the pinned SHA-256 before use). */
    readonly font: FontInput
    /** Original file name for SOURCE.fileName (sanitised, ≤ 200 characters). */
    readonly fileName?: string
    /**
     * pdfjs asset locations. Defaults to `/pdfjs/...` in the browser; in Node pass
     * directory paths (with trailing slash) of `pdfjs-dist/{cmaps,standard_fonts,wasm}/`.
     */
    readonly assets?: PdfjsAssetUrls | null
    /** Called after each page: (pagesDone, pageCount). */
    readonly onProgress?: (done: number, total: number) => void
    /**
     * Aborting stops the extraction: pdfjs is destroyed (its worker terminated)
     * and the call rejects with {@link PdfExtractAbortedError}.
     */
    readonly signal?: AbortSignal
    /** Work limits; missing fields use {@link DEFAULT_EXTRACT_BUDGET}. */
    readonly budget?: Partial<ExtractBudget>
}

/**
 * Work limits of one extraction (UI rule, not SPEC). A few-KB PDF can expand
 * exponentially (nested form XObjects) in pdfjs's operator list; exceeding a
 * limit destroys pdfjs and rejects with {@link PdfTooComplexError}.
 */
export interface ExtractBudget {
    /** Wall-clock limit of the whole call (ms); `0` / `Infinity` = none. */
    readonly timeoutMs: number
    /** Operators in the operator list of one page. */
    readonly maxPageOperators: number
    /** Items in the text content of one page. */
    readonly maxPageTextItems: number
    /**
     * Merged runs (before the range / visibility rules) above which
     * TOO_MANY_RUNS is raised without reading further pages.
     */
    readonly maxRawRuns: number
}

export const DEFAULT_EXTRACT_BUDGET: ExtractBudget = {
    timeoutMs: 120_000,
    maxPageOperators: 2_000_000,
    maxPageTextItems: 1_000_000,
    maxRawRuns: 4 * LIMITS.maxRuns,
}

/** Graphics dropped by the §3.13 rules that are listed individually; further drops are not listed. */
export const MAX_LISTED_GRAPHIC_DROPS = LIMITS.maxGraphics

export interface ExtractResult {
    readonly pages: ReadonlyArray<Page>
    /** Body runs of each page in content order followed by that page's widget runs. */
    readonly text: ReadonlyArray<TextRun>
    /** In drawing order; empty when omitted (none found or > 20 000). */
    readonly graphics: ReadonlyArray<Graphic>
    readonly source: Source
    readonly quality: QualityReport
    /** Everything removed by the visibility / range rules. */
    readonly dropped: ReadonlyArray<DroppedItem>
}

export type PdfExtractErrorCode = "PASSWORD" | "INVALID_PDF" | "TOO_MANY_PAGES" | "TOO_MANY_RUNS"

/** Fatal extraction failure (the PDF cannot be represented as BSC1 at all). */
export class PdfExtractError extends Error {
    readonly code: PdfExtractErrorCode
    constructor(code: PdfExtractErrorCode, message: string, options?: { cause?: unknown }) {
        super(message, options)
        this.name = "PdfExtractError"
        this.code = code
    }
}

export type PdfTooComplexReason = "TIMEOUT" | "OPERATORS" | "TEXT_ITEMS"

/** The PDF needs more work than {@link ExtractBudget} allows (pdfjs was destroyed). */
export class PdfTooComplexError extends Error {
    readonly reason: PdfTooComplexReason
    constructor(reason: PdfTooComplexReason, message: string) {
        super(message)
        this.name = "PdfTooComplexError"
        this.reason = reason
    }
}

/** The caller aborted the extraction (pdfjs was destroyed). */
export class PdfExtractAbortedError extends Error {
    constructor() {
        super("PDF extraction aborted")
        this.name = "AbortError"
    }
}

/** Abort signal + wall-clock deadline of one extraction. */
class ExtractGuard {
    failure: Error | null = null
    private readonly deadline: number | null
    private readonly tripped: Promise<never>
    private rejectTripped: (e: Error) => void = () => undefined
    private timer: ReturnType<typeof setTimeout> | undefined
    private readonly onAbort = () => this.trip(new PdfExtractAbortedError())

    constructor(
        private readonly signal: AbortSignal | undefined,
        timeoutMs: number,
        private readonly onTrip: () => void,
    ) {
        this.tripped = new Promise<never>((_, reject) => {
            this.rejectTripped = reject
        })
        this.tripped.catch(() => undefined)
        const limited = Number.isFinite(timeoutMs) && timeoutMs > 0
        this.deadline = limited ? Date.now() + timeoutMs : null
        if (limited) {
            this.timer = setTimeout(
                () =>
                    this.trip(
                        new PdfTooComplexError("TIMEOUT", `PDF extraction did not finish within ${timeoutMs} ms`),
                    ),
                timeoutMs,
            )
        }
        if (signal?.aborted) this.trip(new PdfExtractAbortedError())
        else signal?.addEventListener("abort", this.onAbort, { once: true })
    }

    trip(e: Error): void {
        if (this.failure) return
        this.failure = e
        this.rejectTripped(e)
        this.onTrip()
    }

    /** Throws when aborted or past the deadline (also inside synchronous loops). */
    check(): void {
        if (!this.failure && this.deadline !== null && Date.now() > this.deadline) {
            this.trip(new PdfTooComplexError("TIMEOUT", "PDF extraction took too long"))
        }
        if (this.failure) throw this.failure
    }

    /**
     * Starts `step` unless the guard has tripped, and settles like it unless the
     * guard trips first (a step abandoned that way may still reject later: that
     * rejection is swallowed).
     */
    run<T>(step: () => Promise<T>): Promise<T> {
        this.check()
        const p = step()
        p.catch(() => undefined)
        return Promise.race([p, this.tripped])
    }

    dispose(): void {
        if (this.timer !== undefined) clearTimeout(this.timer)
        this.signal?.removeEventListener("abort", this.onAbort)
    }
}

const EXCERPT_CHARS = 40
/** Text items between two deadline / abort checks. */
const CHECK_EVERY_ITEMS = 50_000

function dropReason(e: CodecError): "outOfPage" | "size" | "invalid" {
    if (e.rule === "TEXT_BOX" || e.rule === "GRAPHICS_BOUNDS") return "outOfPage"
    if (e.rule === "RANGE" && e.path.endsWith("size_qq")) return "size"
    return "invalid"
}

/** Bold estimate from a PDF font name (flags bit2; informational only in v1). */
export function isBoldFontName(name: string): boolean {
    return (
        /bold|black|heavy|demi|semibold|extrabold|ultrabold/i.test(name) ||
        /[-_ ,]W(?:[6-9]|1[0-2])(?![0-9])/.test(name)
    )
}

function opsTable(lib: PdfjsLib): OpsTable {
    return lib.OPS as unknown as OpsTable
}

interface PageWork {
    readonly page: Page
    readonly body: RawRun[]
    readonly widgetRuns: TextRun[]
}

function mapPdfjsError(err: unknown): never {
    const name = (err as { name?: unknown } | null)?.name
    if (name === "PasswordException")
        throw new PdfExtractError("PASSWORD", "The PDF is password protected", { cause: err })
    if (name === "InvalidPDFException" || name === "MissingPDFException" || name === "UnexpectedResponseException") {
        throw new PdfExtractError("INVALID_PDF", "The file is not a valid PDF", { cause: err })
    }
    throw err
}

/**
 * When more than 256 distinct sizes occur, keeps the 256 most frequent ones
 * (ties: smaller size) and maps every other run to the nearest kept size (ties:
 * smaller). Returns the new runs and how many were changed.
 */
export function limitSizes(
    runs: ReadonlyArray<TextRun>,
    maxSizes: number = LIMITS.maxSizes,
): { runs: TextRun[]; snapped: number } {
    const counts = new Map<number, number>()
    for (const r of runs) counts.set(r.size_qq, (counts.get(r.size_qq) ?? 0) + 1)
    if (counts.size <= maxSizes) return { runs: [...runs], snapped: 0 }
    const kept = [...counts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0] - b[0])
        .slice(0, maxSizes)
        .map(([s]) => s)
        .sort((a, b) => a - b)
    const keptSet = new Set(kept)
    const nearest = (s: number): number => {
        let best = kept[0] as number
        for (const k of kept) if (Math.abs(k - s) < Math.abs(best - s)) best = k
        return best
    }
    let snapped = 0
    const out = runs.map((r) => {
        if (keptSet.has(r.size_qq)) return r
        snapped += 1
        return { ...r, size_qq: nearest(r.size_qq) }
    })
    return { runs: out, snapped }
}

/**
 * Extracts PAGES / TEXT / GRAPHICS / SOURCE and the quality report from PDF
 * bytes. Bounded by `options.budget` and cancellable with `options.signal`
 * (PDF-5); both destroy pdfjs, which terminates its worker in the browser.
 */
export async function extractPdf(bytes: Uint8Array, options: ExtractOptions): Promise<ExtractResult> {
    const budget: ExtractBudget = { ...DEFAULT_EXTRACT_BUDGET, ...options.budget }
    let loadingTask: ReturnType<PdfjsLib["getDocument"]> | null = null
    let destroyed: Promise<void> | null = null
    const destroy = (): Promise<void> => {
        if (!loadingTask) return Promise.resolve()
        destroyed ??= loadingTask.destroy().catch(() => undefined)
        return destroyed
    }
    const guard = new ExtractGuard(options.signal, budget.timeoutMs, () => void destroy())
    try {
        return await extractWithGuard(bytes, options, budget, guard, destroy, (task) => {
            loadingTask = task
        })
    } catch (e) {
        throw guard.failure ?? e
    } finally {
        guard.dispose()
        await destroy()
    }
}

async function extractWithGuard(
    bytes: Uint8Array,
    options: ExtractOptions,
    budget: ExtractBudget,
    guard: ExtractGuard,
    destroy: () => Promise<void>,
    setTask: (task: ReturnType<PdfjsLib["getDocument"]>) => void,
): Promise<ExtractResult> {
    const font = await guard.run(() => verifyFontBytes(options.font))
    const metrics: FontMetrics = openFontMetrics(font)
    const source: Source = {
        pdfSha256: await guard.run(() => sha256(bytes)),
        pdfSize: bytes.length,
        fileName: truncateScalars(sanitizeText(options.fileName ?? ""), LIMITS.maxFileNameChars),
    }

    const lib = await guard.run(() => loadPdfjs())
    const assets = options.assets === undefined ? defaultAssets() : options.assets
    configurePdfjsWorker(lib, assets?.workerSrc)
    const OPS = opsTable(lib)
    guard.check()

    const loadingTask = lib.getDocument({
        data: bytes.slice(),
        ...(assets
            ? {
                  cMapUrl: assets.cMapUrl,
                  cMapPacked: true,
                  standardFontDataUrl: assets.standardFontDataUrl,
                  wasmUrl: assets.wasmUrl,
              }
            : {}),
        enableXfa: true,
        disableFontFace: true,
        fontExtraProperties: true,
        useSystemFonts: false,
        stopAtErrors: false,
        verbosity: 0,
    })
    setTask(loadingTask)

    const work: PageWork[] = []
    const pageList: Page[] = []
    const imagePages: number[] = []
    const unconverted: UnconvertedAnnotation[] = []
    const dropped: DroppedItem[] = []
    let isPureXfa = false
    // GRAPHICS are validated (§3.13-5) and counted while walking; at most
    // LIMITS.maxGraphics are stored, the rest only counted (GRAPHICS_LIMIT).
    let graphics: Graphic[] = []
    let graphicsAccepted = 0
    let graphicDrops = 0
    let rawRuns = 0

    const doc = await guard.run(() => loadingTask.promise.catch(mapPdfjsError))
    const numPages = doc.numPages
    if (numPages > LIMITS.maxPages) {
        throw new PdfExtractError("TOO_MANY_PAGES", `The PDF has ${numPages} pages (maximum ${LIMITS.maxPages})`)
    }
    if (numPages < 1) throw new PdfExtractError("INVALID_PDF", "The PDF has no pages")
    isPureXfa = doc.isPureXfa
    let isOcVisible: ((data: unknown) => boolean) | undefined
    if (!isPureXfa) {
        try {
            const occ = await guard.run(() => doc.getOptionalContentConfig())
            isOcVisible = (data: unknown) => occ.isVisible(data as Parameters<typeof occ.isVisible>[0])
        } catch (e) {
            if (guard.failure) throw guard.failure
            void e // no usable /OCProperties: everything is visible
        }
    }

    const checkpoint = () => guard.check()
    for (let p = 1; p <= numPages; p += 1) {
        const page = await guard.run(() => doc.getPage(p))
        try {
            const vp = page.getViewport({ scale: 1 })
            const vpTransform = toMatrix(vp.transform) as Matrix
            const H = vp.height
            const pageDims: Page = { w_q: toQ(vp.width), h_q: toQ(H) }
            if (pageDims.w_q < 1 || pageDims.h_q < 1)
                throw new PdfExtractError("INVALID_PDF", `Page ${p} has an empty size`)
            pageList.push(pageDims)
            if (isPureXfa) {
                work.push({ page: pageDims, body: [], widgetRuns: [] })
                continue
            }

            // Operator list first: it also resolves the page fonts into commonObjs
            // (used for the bold estimate of the text items).
            const opList = await guard.run(() => page.getOperatorList({ annotationMode: lib.AnnotationMode.DISABLE }))
            if (opList.fnArray.length > budget.maxPageOperators) {
                throw new PdfTooComplexError(
                    "OPERATORS",
                    `Page ${p} has ${opList.fnArray.length} drawing operators (maximum ${budget.maxPageOperators})`,
                )
            }
            const g = extractPageGraphics(opList.fnArray, opList.argsArray, OPS, {
                page: p,
                vpTransform,
                pageHeight: H,
                ...(isOcVisible ? { isOcVisible } : {}),
                checkpoint,
                emit: (gr) => {
                    const e = checkGraphic(gr, pageList)
                    if (e !== null) {
                        graphicDrops += 1
                        if (graphicDrops <= MAX_LISTED_GRAPHIC_DROPS) {
                            dropped.push({
                                kind: "graphic",
                                page: gr.page,
                                reason: e.rule === "GRAPHICS_BOUNDS" ? "outOfPage" : "invalid",
                                graphicKind: gr.kind,
                            })
                        }
                        return
                    }
                    graphicsAccepted += 1
                    if (graphicsAccepted <= LIMITS.maxGraphics) graphics.push(gr)
                },
            })
            if (g.hasImages) imagePages.push(p)
            guard.check()

            const tc = await guard.run(() => page.getTextContent({ includeMarkedContent: true }))
            if (tc.items.length > budget.maxPageTextItems) {
                throw new PdfTooComplexError(
                    "TEXT_ITEMS",
                    `Page ${p} has ${tc.items.length} text items (maximum ${budget.maxPageTextItems})`,
                )
            }
            const hidden = hiddenTextItems(tc.items, g.ocMarkerHidden)
            const boldCache = new Map<string, boolean>()
            const isBoldFont = (fontName: string): boolean => {
                let v = boldCache.get(fontName)
                if (v === undefined) {
                    v = false
                    try {
                        if (page.commonObjs.has(fontName)) {
                            const f = page.commonObjs.get(fontName) as {
                                bold?: unknown
                                black?: unknown
                                name?: unknown
                            } | null
                            v =
                                f?.bold === true ||
                                f?.black === true ||
                                (typeof f?.name === "string" && isBoldFontName(f.name))
                        }
                    } catch {
                        v = false
                    }
                    boldCache.set(fontName, v)
                }
                return v
            }
            const ictx = {
                page: p,
                vpTransform,
                pageHeight: H,
                isVerticalFont: (fontName: string) => tc.styles[fontName]?.vertical === true,
                isBoldFont,
            }
            const raw: RawRun[] = []
            for (let i = 0; i < tc.items.length; i += 1) {
                if (i % CHECK_EVERY_ITEMS === 0 && i > 0) guard.check()
                const item = tc.items[i]
                if (!item || !("str" in item) || hidden?.[i] === true) continue // markers; text inside hidden optional content
                const conv = convertTextItem(item as PdfjsTextItemLike, ictx)
                if (conv.ok) raw.push(conv.run)
                else if (conv.reason !== "empty") {
                    dropped.push({
                        kind: "text",
                        page: p,
                        reason: conv.reason,
                        text: truncateScalars(conv.text, EXCERPT_CHARS),
                    })
                }
            }

            const annots = (await guard.run(() => page.getAnnotations({ intent: "display" }))) as AnnotationLike[]
            const ar = annotationsToRuns(annots, { page: p, vpTransform, pageHeight: H, metrics })
            unconverted.push(...ar.unconverted)

            const body = mergeRuns(raw)
            rawRuns += body.length + ar.runs.length
            if (rawRuns > budget.maxRawRuns) {
                throw new PdfExtractError(
                    "TOO_MANY_RUNS",
                    `The PDF has more than ${budget.maxRawRuns} text runs (maximum ${LIMITS.maxRuns})`,
                )
            }
            work.push({ page: pageDims, body, widgetRuns: ar.runs })
        } finally {
            page.cleanup()
            if (!guard.failure) options.onProgress?.(p, numPages)
        }
    }
    guard.check()
    await destroy() // pdfjs is no longer needed: free its memory before post-processing
    guard.check()

    const pages = work.map((w) => w.page)

    // TEXT: quantise, then apply the range (size) and visibility (§3.13-4) rules.
    let text: TextRun[] = []
    const keepRun = (run: TextRun) => {
        const page = pages[run.page - 1] as Page
        const excerpt = truncateScalars(run.text, EXCERPT_CHARS)
        if (run.size_qq < LIMITS.minSizeQq || run.size_qq > LIMITS.maxSizeQq) {
            dropped.push({ kind: "text", page: run.page, reason: "size", text: excerpt })
            return
        }
        // Strict (0q tolerance) box check, then the shared @printhash/bsc element check
        // so that everything emitted passes the same decoder rules (§3.13).
        if (!runFitsPage(run, page, 0)) {
            dropped.push({ kind: "text", page: run.page, reason: "outOfPage", text: excerpt })
            return
        }
        const e = checkTextRun(run, pages)
        if (e) {
            dropped.push({ kind: "text", page: run.page, reason: dropReason(e), text: excerpt })
            return
        }
        text.push(run)
    }
    for (const w of work) {
        for (const r of w.body) keepRun(quantizeRun(r))
        for (const r of w.widgetRuns) keepRun(r)
    }
    const limited = limitSizes(text)
    let snappedRuns = 0
    if (limited.snapped > 0) {
        snappedRuns = limited.snapped
        text = []
        for (const r of limited.runs) keepRun(r)
    }
    if (text.length > LIMITS.maxRuns) {
        throw new PdfExtractError("TOO_MANY_RUNS", `The PDF has ${text.length} text runs (maximum ${LIMITS.maxRuns})`)
    }

    // GRAPHICS: visibility (§3.13-5) was applied while walking; the 20 000
    // element limit omits the whole section.
    let graphicsOmitted: number | null = null
    if (graphicsAccepted > LIMITS.maxGraphics) {
        graphicsOmitted = graphicsAccepted
        graphics = []
    } else {
        // §9.2 draws TEXT in black: a dark fill under a run would make it unreadable.
        const dark = splitDarkFillsUnderText(graphics, text)
        graphics = dark.kept
        for (const gr of dark.dropped)
            dropped.push({ kind: "graphic", page: gr.page, reason: "darkUnderText", graphicKind: gr.kind })
    }
    guard.check()

    const quality = computeQuality({
        pageCount: pages.length,
        runs: text,
        imagePages,
        unconverted,
        dropped,
        isPureXfa,
        graphicsOmitted,
        snappedRuns,
        metrics,
    })

    return { pages, text, graphics, source, quality, dropped }
}
