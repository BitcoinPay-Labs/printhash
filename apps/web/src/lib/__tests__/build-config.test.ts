import { describe, expect, it } from "vitest"

import { parseBuildNetwork } from "../config.js"

describe("parseBuildNetwork (SPEC §7.3/§7.4)", () => {
    it("未設定はモック、test と mock だけを受け付ける", () => {
        expect(parseBuildNetwork(undefined)).toEqual({ ok: true, value: "mock" })
        expect(parseBuildNetwork("")).toEqual({ ok: true, value: "mock" })
        expect(parseBuildNetwork("   ")).toEqual({ ok: true, value: "mock" })
        expect(parseBuildNetwork("test")).toEqual({ ok: true, value: "test" })
        expect(parseBuildNetwork("mock")).toEqual({ ok: true, value: "mock" })
        expect(parseBuildNetwork(" test ")).toEqual({ ok: true, value: "test" })
    })

    it("それ以外はビルドの設定の誤り", () => {
        for (const v of ["main", "TEST", "testnet"]) {
            const r = parseBuildNetwork(v)
            expect(r.ok).toBe(false)
            if (!r.ok) expect(r.error).toContain("PUBLIC_PRINTHASH_NETWORK")
        }
    })
})
