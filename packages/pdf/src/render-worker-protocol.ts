// Message protocol between the main thread and render.worker.ts. Pure module
// (no Worker API) so that the request handler runs unchanged in Node tests.

import type { RenderInput } from "@printhash/bsc"

import { FontIntegrityError } from "./font"
import { RenderInputError, type RenderInputErrorCode, renderContractPdf } from "./render"

export interface RenderWorkerRequest {
    readonly type: "render"
    /** Echoed in the reply; replies with another id are ignored. */
    readonly id: number
    /** Structured-cloneable (plain objects, strings, numbers, Uint8Array). */
    readonly input: RenderInput
    /** Bundled font bytes; the worker re-verifies the pinned SHA-256 (§9.2). */
    readonly font: Uint8Array
    /** See RenderOptions.omitAwaitingBlockWatermark (on-screen view only). */
    readonly omitAwaitingBlockWatermark?: boolean
}

/** An error thrown inside the worker, reduced to cloneable fields. */
export interface SerializedRenderError {
    readonly name: string
    readonly message: string
    /** RenderInputError code. */
    readonly code?: string
    /** FontIntegrityError hashes. */
    readonly expected?: string
    readonly actual?: string
}

export type RenderWorkerReply =
    | { readonly type: "rendered"; readonly id: number; readonly ok: true; readonly pdf: Uint8Array }
    | { readonly type: "rendered"; readonly id: number; readonly ok: false; readonly error: SerializedRenderError }

export function isRenderWorkerRequest(v: unknown): v is RenderWorkerRequest {
    const r = v as Partial<RenderWorkerRequest> | null
    return (
        !!r &&
        r.type === "render" &&
        typeof r.id === "number" &&
        r.font instanceof Uint8Array &&
        typeof r.input === "object" &&
        r.input !== null
    )
}

export function isRenderWorkerReply(v: unknown): v is RenderWorkerReply {
    const r = v as { type?: unknown; id?: unknown; ok?: unknown; pdf?: unknown; error?: unknown } | null
    if (r?.type !== "rendered" || typeof r.id !== "number") return false
    if (r.ok === true) return r.pdf instanceof Uint8Array
    return r.ok === false && typeof r.error === "object" && r.error !== null
}

export function serializeRenderError(e: unknown): SerializedRenderError {
    if (e instanceof RenderInputError) return { name: e.name, message: e.message, code: e.code }
    if (e instanceof FontIntegrityError)
        return { name: e.name, message: e.message, expected: e.expected, actual: e.actual }
    if (e instanceof Error) return { name: e.name, message: e.message }
    return { name: "Error", message: String(e) }
}

/** Rebuilds the error classes callers classify (`classifyRenderError` matches on `name`). */
export function reviveRenderError(s: SerializedRenderError): Error {
    if (s.name === "RenderInputError" && typeof s.code === "string") {
        return new RenderInputError(s.code as RenderInputErrorCode, s.message)
    }
    if (s.name === "FontIntegrityError") return new FontIntegrityError(s.expected ?? "", s.actual ?? "")
    const e = new Error(s.message)
    e.name = typeof s.name === "string" && s.name !== "" ? s.name : "Error"
    return e
}

/** Runs one render request (inside the worker). Never throws. */
export async function handleRenderRequest(req: RenderWorkerRequest): Promise<RenderWorkerReply> {
    try {
        const pdf = await renderContractPdf(req.input, {
            font: req.font,
            omitAwaitingBlockWatermark: req.omitAwaitingBlockWatermark === true,
        })
        return { type: "rendered", id: req.id, ok: true, pdf }
    } catch (e) {
        return { type: "rendered", id: req.id, ok: false, error: serializeRenderError(e) }
    }
}
