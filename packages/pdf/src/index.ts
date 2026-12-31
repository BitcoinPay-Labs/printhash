// PDF conversion for PrintHash on BSV (SPEC §9.1 extract, §9.2 render).
//
// Both entry points are heavy (pdfjs / pdf-lib / fontkit); import them lazily
// from client components, e.g. `const { extractPdf } = await import('@printhash/pdf')`.
//
// 資産: `printhash-pdf-copy-assets <静的ディレクトリ>` で /pdfjs/ と /fonts/ を配る。
// 別の場所に置くときは extractPdf の `assets`（pdfjsAssetUrls(base)）と loadBundledFont の `url` で上書きする。
// 描画ワーカー: renderContractPdfInWorker は既定で createRenderWorker（new URL('./render.worker.ts', import.meta.url)）を使う。
// バンドラーがこの形を扱えないときは `@printhash/pdf/render.worker` を自前で Worker にして `createWorker` に渡す。

export type { UnconvertedAnnotation } from "./annotations"
export {
    codePointLabel,
    isCleanText,
    isForbiddenCodePoint,
    isQualityWhitespace,
    sanitizeText,
    scalarLength,
    truncateScalars,
} from "./chars"
export {
    type InvoicePdfInput,
    type ReceiptPdfInput,
    renderInvoicePdf,
    renderPromptContractPdf,
    renderReceiptPdf,
} from "./commercial-docs"
export {
    BUNDLED_FONT_SHA256,
    BUNDLED_FONT_URL,
    DEFAULT_PDFJS_ASSETS,
    LIMITS,
    PDFJS_ASSET_BASE,
    PDFJS_WORKER_FILE,
    PDFJS_WORKER_SRC,
    type PdfjsAssetUrls,
    pdfjsAssetUrls,
    RENDER_PRODUCER,
    RENDER_PROFILE_V1,
} from "./constants"
export {
    DEFAULT_EXTRACT_BUDGET,
    type ExtractBudget,
    type ExtractOptions,
    type ExtractResult,
    extractPdf,
    PdfExtractAbortedError,
    PdfExtractError,
    type PdfExtractErrorCode,
    PdfTooComplexError,
    type PdfTooComplexReason,
} from "./extract"
export {
    type FontInput,
    FontIntegrityError,
    type FontMetrics,
    type LoadFontOptions,
    loadBundledFont,
    openFontMetrics,
    type VerifiedFont,
    verifyFontBytes,
} from "./font"
export { graphicIsValid, runFitsPage } from "./geometry"
export { configurePdfjsWorker, loadPdfjs, type PdfjsLib } from "./pdfjs"
export {
    type DroppedItem,
    QUALITY_MESSAGES,
    type QualityCode,
    type QualityError,
    type QualityReport,
    type QualityWarning,
} from "./quality"
export {
    fitRunSpacing,
    layoutTextFill,
    RenderInputError,
    type RenderInputErrorCode,
    type RenderOptions,
    renderContractPdf,
    renderModeForStatus,
    type TextFillLayout,
} from "./render"
export {
    AUTO_RENDER_BUDGET,
    exceedsRenderBudget,
    type RenderBudget,
    type RenderComplexity,
    renderComplexity,
} from "./render-budget"
export {
    createRenderWorker,
    RENDER_WORKER_TIMEOUT_MS,
    RenderAbortedError,
    RenderTimeoutError,
    RenderWorkerError,
    type RenderWorkerLike,
    renderContractPdfInWorker,
    type WorkerRenderOptions,
} from "./render-worker-client"
