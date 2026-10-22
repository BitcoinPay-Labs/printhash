// RenderInput → PDF in a dedicated Web Worker with a wall-clock limit and
// cancellation (SPEC §9.2 renderer, SPEC §10: on-chain data is untrusted).
//
// renderContractPdf is CPU-bound and synchronous between its few awaits; on
// the main thread a heavy but spec-valid Doc freezes the tab and cannot be
// stopped. Here every render gets its own worker, which is terminated when the
// render settles, times out or is aborted — the work really stops.

import type { RenderInput } from "@printhash/bsc"

import type { VerifiedFont } from "./font"
import { isRenderWorkerReply, type RenderWorkerRequest, reviveRenderError } from "./render-worker-protocol"

/** Default wall-clock limit of one worker render. */
export const RENDER_WORKER_TIMEOUT_MS = 60_000

/** The worker render did not finish within the limit (the worker was terminated). */
export class RenderTimeoutError extends Error {
    readonly timeoutMs: number
    constructor(timeoutMs: number) {
        super(`render did not finish within ${timeoutMs} ms`)
        this.name = "RenderTimeoutError"
        this.timeoutMs = timeoutMs
    }
}

/** The caller aborted the render (the worker was terminated). */
export class RenderAbortedError extends Error {
    constructor() {
        super("render aborted")
        this.name = "AbortError"
    }
}

/** The worker could not be started or crashed (script load error, out of memory, …). */
export class RenderWorkerError extends Error {
    constructor(message = "render worker failed", options?: { cause?: unknown }) {
        super(message, options)
        this.name = "RenderWorkerError"
    }
}

/** The subset of `Worker` used here (lets tests inject a fake). */
export interface RenderWorkerLike {
    onmessage: ((ev: { readonly data: unknown }) => void) | null
    onerror: ((ev: unknown) => void) | null
    onmessageerror?: ((ev: unknown) => void) | null
    postMessage(message: RenderWorkerRequest): void
    terminate(): void
}

export interface WorkerRenderOptions {
    /** Wall-clock limit; `0` or `Infinity` = none. Defaults to {@link RENDER_WORKER_TIMEOUT_MS}. */
    readonly timeoutMs?: number
    /** Aborting terminates the worker and rejects with {@link RenderAbortedError}. */
    readonly signal?: AbortSignal
    /** Worker factory (tests). Defaults to {@link createRenderWorker}. */
    readonly createWorker?: () => RenderWorkerLike
    /** On-screen view only (see RenderOptions.omitAwaitingBlockWatermark). */
    readonly omitAwaitingBlockWatermark?: boolean
}

/** Starts the bundled module worker (`worker-src 'self'`, SPEC §8.7). */
export function createRenderWorker(): RenderWorkerLike {
    return new Worker(new URL("./render.worker.ts", import.meta.url), {
        type: "module",
        name: "printhash-render",
    }) as unknown as RenderWorkerLike
}

let nextId = 1

/**
 * Renders `input` in a fresh worker (same renderer and pinned font, so the
 * bytes equal {@link renderContractPdf}'s). Errors from the renderer keep
 * their class (`RenderInputError` with its code, `FontIntegrityError`).
 * Rejects with {@link RenderTimeoutError} after `timeoutMs`, with
 * {@link RenderAbortedError} when `signal` aborts, and with
 * {@link RenderWorkerError} when the worker fails; in every case the worker is
 * terminated.
 */
export function renderContractPdfInWorker(
    input: RenderInput,
    font: VerifiedFont | Uint8Array,
    options: WorkerRenderOptions = {},
): Promise<Uint8Array> {
    const { signal } = options
    const timeoutMs = options.timeoutMs ?? RENDER_WORKER_TIMEOUT_MS
    if (signal?.aborted) return Promise.reject(new RenderAbortedError())
    const fontBytes = font instanceof Uint8Array ? font : font.bytes

    return new Promise<Uint8Array>((resolve, reject) => {
        let worker: RenderWorkerLike
        try {
            worker = (options.createWorker ?? createRenderWorker)()
        } catch (e) {
            reject(new RenderWorkerError("render worker could not be started", { cause: e }))
            return
        }
        const id = nextId++
        let done = false
        let timer: ReturnType<typeof setTimeout> | undefined

        const finish = (settle: () => void) => {
            if (done) return
            done = true
            if (timer !== undefined) clearTimeout(timer)
            signal?.removeEventListener("abort", onAbort)
            worker.onmessage = null
            worker.onerror = null
            worker.onmessageerror = null
            try {
                worker.terminate()
            } catch {
                // already gone
            }
            settle()
        }
        const onAbort = () => finish(() => reject(new RenderAbortedError()))

        worker.onmessage = (ev) => {
            const reply = ev.data
            if (!isRenderWorkerReply(reply) || reply.id !== id) return
            if (reply.ok) finish(() => resolve(reply.pdf))
            else finish(() => reject(reviveRenderError(reply.error)))
        }
        worker.onerror = (ev) => finish(() => reject(new RenderWorkerError("render worker failed", { cause: ev })))
        worker.onmessageerror = (ev) =>
            finish(() => reject(new RenderWorkerError("render worker reply could not be read", { cause: ev })))
        signal?.addEventListener("abort", onAbort, { once: true })
        if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
            timer = setTimeout(() => finish(() => reject(new RenderTimeoutError(timeoutMs))), timeoutMs)
        }

        try {
            worker.postMessage({
                type: "render",
                id,
                input,
                font: fontBytes,
                ...(options.omitAwaitingBlockWatermark ? { omitAwaitingBlockWatermark: true } : {}),
            })
        } catch (e) {
            finish(() => reject(new RenderWorkerError("render input could not be sent to the worker", { cause: e })))
        }
    })
}
