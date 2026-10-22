// Lazy loader for the pdfjs-dist *legacy* build (SPEC §9.1). Browser and Node.

import { DEFAULT_PDFJS_ASSETS, PDFJS_WORKER_SRC, type PdfjsAssetUrls } from "./constants"

export type PdfjsLib = typeof import("pdfjs-dist/legacy/build/pdf.mjs")

let libPromise: Promise<PdfjsLib> | null = null

/** Dynamically imports `pdfjs-dist/legacy/build/pdf.mjs` once. */
export function loadPdfjs(): Promise<PdfjsLib> {
    if (!libPromise) {
        const p = import("pdfjs-dist/legacy/build/pdf.mjs") as Promise<PdfjsLib>
        libPromise = p
        p.catch(() => {
            if (libPromise === p) libPromise = null
        })
    }
    return libPromise
}

const isBrowser = typeof window !== "undefined" && typeof document !== "undefined"

/**
 * Points pdfjs at a worker. An explicit `workerSrc` always wins; otherwise the
 * browser default {@link PDFJS_WORKER_SRC} is installed only when nothing is
 * configured yet (another module may already have set an equivalent worker).
 * In Node pdfjs runs its fake worker from the package itself.
 */
export function configurePdfjsWorker(lib: PdfjsLib, workerSrc?: string): void {
    if (workerSrc) {
        lib.GlobalWorkerOptions.workerSrc = workerSrc
        return
    }
    if (isBrowser && !lib.GlobalWorkerOptions.workerSrc) {
        lib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_SRC
    }
}

/** Asset locations to use when the caller does not inject any. */
export function defaultAssets(): PdfjsAssetUrls | null {
    return isBrowser ? DEFAULT_PDFJS_ASSETS : null
}
