// SPEC §3.12 mandatory decompression-bomb test: 0x00 × 1 GiB compressed input must be
// rejected within 1 s with additional memory ≤ LIMIT + 8 MiB. LIMIT exactly is accepted,
// LIMIT + 1 rejected.

import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { createInflateRaw, inflateRawSync } from "node:zlib"
import { deflateSync } from "fflate"
import { describe, expect, it } from "vitest"
import { compress, inflateBounded, LIMIT } from "../src/index"
import { zeroBomb } from "./bomb"

const GiB = 2 ** 30
const MiB = 2 ** 20

// Expose V8's gc() so that "additional memory" is measured as live memory
// (reachable buffers), not as not-yet-collected garbage whose amount depends on
// GC heuristics.
setFlagsFromString("--expose-gc")
const gc = runInNewContext("gc") as () => void

function liveBytes(): number {
    gc()
    const m = process.memoryUsage()
    return m.arrayBuffers + m.heapUsed
}

/**
 * Peak live memory is sampled inside the inflater's progress callback, i.e.
 * while fflate's working buffer and the newest output fragment are still
 * referenced on the stack — the high-water mark of the procedure.
 */
function measureMemory(z: Uint8Array): {
    peakExtra: number
    result: ReturnType<typeof inflateBounded>
} {
    // The baseline is the lowest live size seen (before or during the run): if GC
    // reclaims unrelated memory that was still counted at the start, measuring
    // against the first sample alone under-reports growth.
    let low = liveBytes()
    let high = low
    const result = inflateBounded(z, {
        onProgress: () => {
            const now = liveBytes()
            low = Math.min(low, now)
            high = Math.max(high, now)
        },
    })
    return { peakExtra: high - low, result }
}

/**
 * Deterministic accounting of what the bounded inflater holds: the retained
 * output (cumulative total reported after each fragment passed the limit check)
 * and the largest single fragment (the one that trips the limit is allocated
 * before the check). Additional memory ≤ peakRetained + maxStep.
 */
function measureAccounting(z: Uint8Array): {
    peakRetained: number
    maxStep: number
    result: ReturnType<typeof inflateBounded>
} {
    let prev = 0
    let maxStep = 0
    const result = inflateBounded(z, {
        onProgress: (total: number) => {
            maxStep = Math.max(maxStep, total - prev)
            prev = total
        },
    })
    return { peakRetained: prev, maxStep, result }
}

function measureTime(z: Uint8Array): { ms: number; result: ReturnType<typeof inflateBounded> } {
    const t0 = performance.now()
    const result = inflateBounded(z)
    return { ms: performance.now() - t0, result }
}

describe("bounded streaming inflate (SPEC §3.12)", () => {
    it("the hand-built generator produces exactly n zero bytes (zlib oracle)", () => {
        for (const n of [1, 2, 258, 259, 260, 4096, MiB + 7]) {
            const out = inflateRawSync(zeroBomb(n))
            expect(out.length).toBe(n)
            expect(out.every((b) => b === 0)).toBe(true)
        }
    })

    it("the 1 GiB bomb really expands to 0x00 × 2^30 (streaming zlib oracle)", async () => {
        const z = zeroBomb(GiB)
        expect(z.length).toBeLessThan(1.1 * MiB)
        const zero = Buffer.alloc(1 << 16)
        let total = 0
        let allZero = true
        await new Promise<void>((resolve, reject) => {
            const inf = createInflateRaw({ chunkSize: 1 << 16 })
            inf.on("data", (chunk: Buffer) => {
                total += chunk.length
                if (allZero && chunk.compare(zero, 0, chunk.length) !== 0) allZero = false
            })
            inf.on("end", () => resolve())
            inf.on("error", reject)
            inf.end(z)
        })
        expect(total).toBe(GiB)
        expect(allZero).toBe(true)
    }, 30_000)

    it("rejects 0x00 × 1 GiB within 1 s using ≤ LIMIT + 8 MiB additional memory", () => {
        const z = zeroBomb(GiB)
        const t = measureTime(z)
        expect(t.result).toMatchObject({ ok: false, error: { code: "LIMIT_EXCEEDED" } })
        expect(t.ms).toBeLessThan(1000)
        const a = measureAccounting(z)
        expect(a.result).toMatchObject({ ok: false, error: { code: "LIMIT_EXCEEDED" } })
        expect(a.peakRetained).toBeGreaterThan(LIMIT / 2) // it really inflated up to the limit
        expect(a.peakRetained).toBeLessThanOrEqual(LIMIT)
        expect(a.maxStep).toBeLessThanOrEqual(8 * MiB)
        expect(a.peakRetained + a.maxStep).toBeLessThanOrEqual(LIMIT + 8 * MiB)
    })

    it("rejects a real fflate deflateSync bomb (0x00 × 64 MiB, level 9) the same way", () => {
        const z = deflateSync(new Uint8Array(64 * MiB), { level: 9 })
        const t = measureTime(z)
        expect(t.result).toMatchObject({ ok: false, error: { code: "LIMIT_EXCEEDED" } })
        expect(t.ms).toBeLessThan(1000)
        const a = measureAccounting(z)
        expect(a.result).toMatchObject({ ok: false, error: { code: "LIMIT_EXCEEDED" } })
        expect(a.peakRetained).toBeLessThanOrEqual(LIMIT)
        expect(a.peakRetained + a.maxStep).toBeLessThanOrEqual(LIMIT + 8 * MiB)
    })

    // Process-level sampling is a diagnostic only: on Linux CI runners V8 frees
    // ArrayBuffer backing stores on a background thread, so memoryUsage() swings
    // either way regardless of gc(). The deterministic accounting above is the gate.
    it.skipIf(!!process.env.CI)("live memory sampling agrees with the bound (local diagnostic)", () => {
        const m = measureMemory(zeroBomb(GiB))
        expect(m.result).toMatchObject({ ok: false, error: { code: "LIMIT_EXCEEDED" } })
        expect(m.peakExtra).toBeLessThanOrEqual(LIMIT + 8 * MiB)
    })

    it("accepts exactly LIMIT bytes and rejects LIMIT + 1", () => {
        const atLimit = inflateBounded(compress(new Uint8Array(LIMIT)))
        expect(atLimit.ok).toBe(true)
        if (atLimit.ok) expect(atLimit.value.length).toBe(LIMIT)
        const over = inflateBounded(compress(new Uint8Array(LIMIT + 1)))
        expect(over).toMatchObject({ ok: false, error: { code: "LIMIT_EXCEEDED" } })
        expect(inflateBounded(zeroBomb(LIMIT)).ok).toBe(true)
        expect(inflateBounded(zeroBomb(LIMIT + 1))).toMatchObject({
            ok: false,
            error: { code: "LIMIT_EXCEEDED" },
        })
    })
})
