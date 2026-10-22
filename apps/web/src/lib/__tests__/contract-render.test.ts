import { verifyFontBytes } from "@printhash/pdf"
import { afterEach, describe, expect, it } from "vitest"
import { fontBytes, testContract } from "../contract/__tests__/fixtures.js"
import { previewRenderInput } from "../contract/render-input.js"
import {
    classifyRenderError,
    downloadablePdf,
    renderContract,
    resetFontCacheForTests,
    StageTimeoutError,
    withTimeout,
} from "../contract-render.js"

afterEach(() => resetFontCacheForTests())

describe("renderContract（Node にはワーカーが無いので、このスレッドで描く）", () => {
    it("renders a real signed contract deterministically", async () => {
        const font = await verifyFontBytes(fontBytes())
        const input = previewRenderInput(testContract())
        const a = await renderContract(input, font)
        const b = await renderContract(input, font)
        expect(new TextDecoder().decode(a.subarray(0, 5))).toBe("%PDF-")
        expect(a.length).toBeGreaterThan(1000)
        expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true)
    })

    it("refuses a wrong font", async () => {
        const bad = fontBytes().slice()
        bad[100] = (bad[100] as number) ^ 0xff
        await expect(
            renderContract(previewRenderInput(testContract()), { bytes: bad, sha256: "x" }),
        ).rejects.toMatchObject({ name: "FontIntegrityError" })
    })

    it("an already-aborted signal starts nothing", async () => {
        const font = await verifyFontBytes(fontBytes())
        const ctrl = new AbortController()
        ctrl.abort()
        await expect(
            renderContract(previewRenderInput(testContract()), font, { signal: ctrl.signal }),
        ).rejects.toMatchObject({ name: "AbortError" })
    })

    it("downloadablePdf は EXECUTED_UNCONFIRMED 以外では画面の PDF をそのまま返す", async () => {
        const screen = new Uint8Array([1, 2, 3])
        expect(await downloadablePdf(null, screen)).toBe(screen)
        expect(await downloadablePdf(previewRenderInput(testContract()), screen)).toBe(screen)
    })
})

describe("render error handling", () => {
    it("times out a stalled stage", async () => {
        await expect(withTimeout(new Promise(() => undefined), 10)).rejects.toBeInstanceOf(StageTimeoutError)
        await expect(withTimeout(Promise.resolve(5), 1000)).resolves.toBe(5)
    })

    it("classifies failures", () => {
        const named = (name: string, extra: Record<string, unknown> = {}) =>
            Object.assign(new Error(name), { name, ...extra })
        expect(classifyRenderError(new StageTimeoutError())).toEqual({ kind: "timeout" })
        expect(classifyRenderError(named("FontIntegrityError"))).toEqual({ kind: "font-integrity" })
        expect(classifyRenderError(named("FontFetchError"))).toEqual({ kind: "font" })
        expect(classifyRenderError(named("RenderInputError", { code: "BAD_FIELD_REF" }))).toEqual({
            kind: "input",
            code: "BAD_FIELD_REF",
        })
        expect(classifyRenderError(new Error("x"))).toEqual({ kind: "render" })
        expect(classifyRenderError(named("RenderTimeoutError", { timeoutMs: 60_000 }))).toEqual({
            kind: "render-timeout",
            timeoutMs: 60_000,
        })
        expect(classifyRenderError(named("AbortError"))).toEqual({ kind: "cancelled" })
        expect(classifyRenderError(named("RenderWorkerError"))).toEqual({ kind: "render" })
    })
})
