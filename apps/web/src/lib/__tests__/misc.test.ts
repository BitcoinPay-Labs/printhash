import { parsePrivateKeyInput } from "@printhash/bsc"
import { describe, expect, it } from "vitest"

import { mapLimit } from "../concurrency.js"
import { inviteLink, inviteTarget } from "../invite.js"
import { PasskeyError, privateKeyHexFromPrf, toPasskeyError } from "../passkey.js"

const PUB = `02${"ab".repeat(32)}`

describe("inviteLink (SPEC §8.1)", () => {
    it("builds /new?to=<pub66>", () => {
        expect(inviteLink("https://printhash.example", PUB)).toBe(`https://printhash.example/new?to=${PUB}`)
        expect(inviteLink("http://localhost:3000/", PUB)).toBe(`http://localhost:3000/new?to=${PUB}`)
    })

    it("only accepts compressed keys", () => {
        expect(() => inviteLink("https://x", `04${"ab".repeat(32)}`)).toThrow()
        expect(() => inviteLink("https://x", PUB.toUpperCase())).toThrow()
    })

    it("reads the to parameter for prefilling", () => {
        expect(inviteTarget(`?to=${PUB}`)).toBe(PUB)
        expect(inviteTarget(`?to=%20${PUB}%20`)).toBe(PUB)
        expect(inviteTarget("?step=party")).toBeNull()
        expect(inviteTarget("?to=")).toBeNull()
        expect(inviteTarget(`?to=${"a".repeat(201)}`)).toBeNull()
    })
})

describe("mapLimit", () => {
    it("never exceeds the limit and preserves order", async () => {
        let inFlight = 0
        let peak = 0
        const out = await mapLimit([5, 1, 4, 2, 3, 0], 2, async (ms, i) => {
            inFlight++
            peak = Math.max(peak, inFlight)
            await new Promise((r) => setTimeout(r, ms))
            inFlight--
            return i * 10
        })
        expect(peak).toBe(2)
        expect(out).toEqual([0, 10, 20, 30, 40, 50].map((value) => ({ status: "fulfilled", value })))
    })

    it("captures rejections per item", async () => {
        const out = await mapLimit([1, 2, 3], 2, async (n) => {
            if (n === 2) throw new Error("boom")
            return n
        })
        expect(out[0]).toEqual({ status: "fulfilled", value: 1 })
        expect(out[1]?.status).toBe("rejected")
        expect(out[2]).toEqual({ status: "fulfilled", value: 3 })
    })

    it("stops starting new items when asked", async () => {
        let stop = false
        const out = await mapLimit(
            [1, 2, 3, 4, 5],
            1,
            async (n) => {
                if (n === 2) stop = true
                return n
            },
            { shouldStop: () => stop },
        )
        expect(out.map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "skipped", "skipped", "skipped"])
    })

    it("rejects a bad limit", async () => {
        await expect(mapLimit([1], 0, async () => 1)).rejects.toThrow(RangeError)
    })
})

describe("passkey", () => {
    it("PRF の出力から決定的に有効な秘密鍵を作る", async () => {
        const a = await privateKeyHexFromPrf(new Uint8Array(32).fill(1))
        const b = await privateKeyHexFromPrf(new Uint8Array(32).fill(1))
        const c = await privateKeyHexFromPrf(new Uint8Array(32).fill(2))
        expect(a).toMatch(/^[0-9a-f]{64}$/)
        expect(a).toBe(b)
        expect(c).not.toBe(a)
        expect(parsePrivateKeyInput(a).ok).toBe(true)
    })

    it("WebAuthn の例外を分類する", () => {
        expect(toPasskeyError(new DOMException("x", "NotAllowedError")).code).toBe("cancelled")
        expect(toPasskeyError(new DOMException("x", "AbortError")).code).toBe("cancelled")
        expect(toPasskeyError(new Error("x")).code).toBe("failed")
        const e = new PasskeyError("prf-unsupported")
        expect(toPasskeyError(e)).toBe(e)
    })
})
