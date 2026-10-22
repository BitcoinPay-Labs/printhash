import { createHash } from "node:crypto"

import { describe, expect, it } from "vitest"

import { FontIntegrityError } from "../src/font"
import { RenderInputError, renderContractPdf } from "../src/render"
import { exceedsRenderBudget, renderComplexity } from "../src/render-budget"
import {
    RenderAbortedError,
    RenderTimeoutError,
    RenderWorkerError,
    type RenderWorkerLike,
    renderContractPdfInWorker,
} from "../src/render-worker-client"
import {
    handleRenderRequest,
    isRenderWorkerRequest,
    type RenderWorkerRequest,
    reviveRenderError,
    serializeRenderError,
} from "../src/render-worker-protocol"
import { bundledFontBytes } from "./helpers"
import { maxRunsText, sampleDoc, sampleInput } from "./sample-input"

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex")

/** Runs the real worker handler in-process, with structured cloning both ways like a Worker. */
class InProcessWorker implements RenderWorkerLike {
    onmessage: RenderWorkerLike["onmessage"] = null
    onerror: RenderWorkerLike["onerror"] = null
    onmessageerror: RenderWorkerLike["onmessageerror"] = null
    terminated = 0
    posted: RenderWorkerRequest[] = []
    postMessage(message: RenderWorkerRequest): void {
        const req = structuredClone(message)
        this.posted.push(req)
        void handleRenderRequest(req).then((reply) => {
            if (this.terminated === 0) this.onmessage?.({ data: structuredClone(reply) })
        })
    }
    terminate(): void {
        this.terminated += 1
    }
}

/** A worker that never answers (stands in for a render that runs for minutes). */
class SilentWorker implements RenderWorkerLike {
    onmessage: RenderWorkerLike["onmessage"] = null
    onerror: RenderWorkerLike["onerror"] = null
    onmessageerror: RenderWorkerLike["onmessageerror"] = null
    terminated = 0
    posted = 0
    postMessage(): void {
        this.posted += 1
    }
    terminate(): void {
        this.terminated += 1
    }
}

describe("render worker protocol", () => {
    it("produces the same bytes as the main-thread renderer", async () => {
        const input = sampleInput("PENDING")
        const req: RenderWorkerRequest = { type: "render", id: 7, input, font: bundledFontBytes() }
        expect(isRenderWorkerRequest(req)).toBe(true)
        const reply = await handleRenderRequest(structuredClone(req))
        expect(reply.ok).toBe(true)
        if (!reply.ok) return
        expect(reply.id).toBe(7)
        expect(sha(reply.pdf)).toBe(sha(await renderContractPdf(input, { font: bundledFontBytes() })))
    })

    it("passes omitAwaitingBlockWatermark through to the renderer", async () => {
        const input = sampleInput("EXECUTED_UNCONFIRMED")
        const req: RenderWorkerRequest = {
            type: "render",
            id: 9,
            input,
            font: bundledFontBytes(),
            omitAwaitingBlockWatermark: true,
        }
        const reply = await handleRenderRequest(structuredClone(req))
        expect(reply.ok).toBe(true)
        if (!reply.ok) return
        expect(sha(reply.pdf)).toBe(
            sha(await renderContractPdf(input, { font: bundledFontBytes(), omitAwaitingBlockWatermark: true })),
        )
        expect(sha(reply.pdf)).not.toBe(sha(await renderContractPdf(input, { font: bundledFontBytes() })))
    })

    it("keeps the error classes and codes across the boundary", async () => {
        const bad = bundledFontBytes().slice()
        bad[10] = (bad[10] as number) ^ 1
        const r1 = await handleRenderRequest({ type: "render", id: 1, input: sampleInput("PENDING"), font: bad })
        expect(r1.ok).toBe(false)
        if (r1.ok) return
        const e1 = reviveRenderError(structuredClone(r1.error))
        expect(e1).toBeInstanceOf(FontIntegrityError)
        expect((e1 as FontIntegrityError).actual).toBe((r1.error.actual ?? "").toLowerCase())

        const base = sampleDoc()
        const r2 = await handleRenderRequest({
            type: "render",
            id: 2,
            input: sampleInput("EXECUTED", { doc: { ...base, fills: [{ fieldIndex: 9, kind: "text", value: "x" }] } }),
            font: bundledFontBytes(),
        })
        expect(r2.ok).toBe(false)
        if (r2.ok) return
        const e2 = reviveRenderError(r2.error)
        expect(e2).toBeInstanceOf(RenderInputError)
        expect((e2 as RenderInputError).code).toBe("BAD_FIELD_REF")

        const plain = reviveRenderError(serializeRenderError(new TypeError("boom")))
        expect(plain.name).toBe("TypeError")
        expect(plain.message).toBe("boom")
        expect(isRenderWorkerRequest({ type: "render", id: 1, input: null, font: new Uint8Array() })).toBe(false)
    })
})

describe("renderContractPdfInWorker (PDF-1)", () => {
    it("renders through the worker and terminates it afterwards", async () => {
        const w = new InProcessWorker()
        const input = sampleInput("EXECUTED")
        const pdf = await renderContractPdfInWorker(
            input,
            { bytes: bundledFontBytes(), sha256: "" },
            { createWorker: () => w },
        )
        expect(sha(pdf)).toBe(sha(await renderContractPdf(input, { font: bundledFontBytes() })))
        expect(w.terminated).toBe(1)
        expect(w.posted).toHaveLength(1)
    })

    it("rejects with the revived renderer error", async () => {
        const w = new InProcessWorker()
        const base = sampleDoc()
        const input = sampleInput("EXECUTED", {
            doc: { ...base, meta: { ...base.meta, renderProfile: 2 as unknown as 1 } },
        })
        await expect(
            renderContractPdfInWorker(input, bundledFontBytes(), { createWorker: () => w }),
        ).rejects.toMatchObject({
            name: "RenderInputError",
            code: "UNSUPPORTED_PROFILE",
        })
        expect(w.terminated).toBe(1)
    })

    it("times out a TEXT_RUNS_MAX contract without blocking the caller and terminates the worker", async () => {
        const input = sampleInput("PENDING", { doc: sampleDoc({ text: maxRunsText() }) })
        expect(exceedsRenderBudget(renderComplexity(input))).toBe(true)
        const w = new SilentWorker()
        let ticks = 0
        const tick = setInterval(() => {
            ticks += 1
        }, 5)
        try {
            const t0 = performance.now()
            const p = renderContractPdfInWorker(input, bundledFontBytes(), { timeoutMs: 60, createWorker: () => w })
            expect(performance.now() - t0).toBeLessThan(250) // no rendering on the calling thread
            const err = await p.catch((e: unknown) => e)
            expect(err).toBeInstanceOf(RenderTimeoutError)
            expect((err as RenderTimeoutError).timeoutMs).toBe(60)
            expect(ticks).toBeGreaterThan(0) // the event loop kept running while waiting
        } finally {
            clearInterval(tick)
        }
        expect(w.posted).toBe(1)
        expect(w.terminated).toBe(1)
    })

    it("terminates the worker when the caller aborts (unmount / input change)", async () => {
        const w = new SilentWorker()
        const ctrl = new AbortController()
        const p = renderContractPdfInWorker(sampleInput("PENDING"), bundledFontBytes(), {
            signal: ctrl.signal,
            timeoutMs: 0,
            createWorker: () => w,
        })
        ctrl.abort()
        await expect(p).rejects.toBeInstanceOf(RenderAbortedError)
        expect(w.terminated).toBe(1)

        let created = 0
        await expect(
            renderContractPdfInWorker(sampleInput("PENDING"), bundledFontBytes(), {
                signal: ctrl.signal,
                createWorker: () => {
                    created += 1
                    return new SilentWorker()
                },
            }),
        ).rejects.toMatchObject({ name: "AbortError" })
        expect(created).toBe(0)
    })

    it("turns worker failures into RenderWorkerError and ignores foreign replies", async () => {
        const w = new SilentWorker()
        const p = renderContractPdfInWorker(sampleInput("PENDING"), bundledFontBytes(), { createWorker: () => w })
        w.onmessage?.({ data: { type: "rendered", id: -1, ok: true, pdf: new Uint8Array([1]) } }) // another render's reply
        w.onmessage?.({ data: "garbage" })
        w.onerror?.(new Error("script failed to load"))
        await expect(p).rejects.toBeInstanceOf(RenderWorkerError)
        expect(w.terminated).toBe(1)

        await expect(
            renderContractPdfInWorker(sampleInput("PENDING"), bundledFontBytes(), {
                createWorker: () => {
                    throw new Error("Worker is not defined")
                },
            }),
        ).rejects.toBeInstanceOf(RenderWorkerError)
    })
})
