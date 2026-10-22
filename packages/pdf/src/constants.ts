// Shared constants for PDF conversion (SPEC §9.1 / §9.2).
//
// ブラウザ向けの資産は scripts/copy-assets.mjs（bin: printhash-pdf-copy-assets）で
// 利用側の静的ディレクトリへ写す。<destDir>/pdfjs/ と <destDir>/fonts/ が下の既定 URL に当たる。

/** Public URL base of the pdfjs assets copied at predev/prebuild (trailing slash). */
export const PDFJS_ASSET_BASE = "/pdfjs/"

/** File name of the pdfjs *legacy* worker inside {@link PDFJS_ASSET_BASE}. */
export const PDFJS_WORKER_FILE = "pdf.worker.min.mjs"

/** Public URL of the pdfjs legacy worker. Use this for `GlobalWorkerOptions.workerSrc`. */
export const PDFJS_WORKER_SRC = `${PDFJS_ASSET_BASE}${PDFJS_WORKER_FILE}`

/**
 * Locations pdfjs loads binary data from. In the browser these are URLs, in Node
 * they are absolute directory paths (pdfjs reads them with `fs`). Every value
 * must end with a slash.
 */
export interface PdfjsAssetUrls {
    readonly cMapUrl: string
    readonly standardFontDataUrl: string
    readonly wasmUrl: string
    /**
     * Worker module URL. Optional: in Node pdfjs uses its built-in fake worker; in
     * the browser {@link PDFJS_WORKER_SRC} is used when nothing is configured yet.
     */
    readonly workerSrc?: string
}

function withSlash(base: string): string {
    return base.endsWith("/") ? base : `${base}/`
}

/** Asset locations below a base URL / directory laid out like `<destDir>/pdfjs/` of scripts/copy-assets.mjs. */
export function pdfjsAssetUrls(base: string = PDFJS_ASSET_BASE): PdfjsAssetUrls {
    const b = withSlash(base)
    return {
        cMapUrl: `${b}cmaps/`,
        standardFontDataUrl: `${b}standard_fonts/`,
        wasmUrl: `${b}wasm/`,
        workerSrc: `${b}${PDFJS_WORKER_FILE}`,
    }
}

/** Default browser asset locations. */
export const DEFAULT_PDFJS_ASSETS: PdfjsAssetUrls = pdfjsAssetUrls(PDFJS_ASSET_BASE)

/** Bundled Japanese font (SPEC §0.2). */
export const BUNDLED_FONT_URL = "/fonts/NotoSansJP-Regular.ttf"

/** SHA-256 (lowercase hex) of {@link BUNDLED_FONT_URL}. Rendering refuses any other font. */
export const BUNDLED_FONT_SHA256 = "f037d714109f22d57ce75fd9a6b9d23439c903061fb11106c070b2dcc03f2021"

/** META.renderProfile handled by render.ts. */
export const RENDER_PROFILE_V1 = 1

/** Producer / Creator written into generated PDFs (SPEC §9.2). */
export const RENDER_PRODUCER = "PrintHash render v1"

/** BSC1 limits used by the extractor (SPEC §3.5–§3.7). */
export const LIMITS = {
    maxPages: 500,
    maxSizes: 256,
    maxRuns: 200_000,
    maxGraphics: 20_000,
    minSizeQq: 16,
    maxSizeQq: 1600,
    minStrokeWq: 1,
    maxStrokeWq: 50,
    maxFileNameChars: 200,
} as const
