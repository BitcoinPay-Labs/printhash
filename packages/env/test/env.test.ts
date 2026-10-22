import { describe, expect, it } from "vitest"
import { DEFAULT_CONFIG, MOCK_WOC_RPS, parseDuration, parseRelayEnv, redactConfig } from "../src/index"

describe("parseRelayEnv", () => {
    it("defaults to mock with an unthrottled in-process WoC", () => {
        const r = parseRelayEnv({})
        expect(r.ok).toBe(true)
        if (!r.ok) return
        expect(r.value.network).toBe("mock")
        expect(r.value.wocRps).toBe(MOCK_WOC_RPS)
        expect(r.value.mockBlockIntervalMs).toBe(10_000)
        expect({ ...r.value, wocRps: 3 }).toEqual(DEFAULT_CONFIG)
    })

    it("reads every variable", () => {
        const r = parseRelayEnv({
            NETWORK: "TEST",
            SPONSOR_WIF: " cWif ",
            FEE_SAT_PER_KB: "20",
            MAX_PAYLOAD_BYTES: "2000",
            MAX_RESPONSE_PAYLOAD_BYTES: "1000",
            ANCHOR_SATS: "600",
            ANCHOR_POOL_MIN: "4",
            POOL_MIN_UTXOS: "5",
            MAX_UNCONFIRMED_DEPTH: "6",
            DAILY_SPEND_CAP_SAT: "7",
            WOC_API_KEY: "k",
            WOC_RPS: "2.5",
            ARC_URL: "https://arc.example/v1",
            WOC_URL: "https://woc.example",
            FUNDING_UTXO_SATS: "9000",
            MOCK_BLOCK_INTERVAL: "1m30s",
        })
        expect(r.ok).toBe(true)
        if (!r.ok) return
        expect(r.value).toMatchObject({
            network: "test",
            sponsorWif: "cWif",
            feeSatPerKb: 20,
            anchorPoolMin: 4,
            wocRps: 2.5,
            mockBlockIntervalMs: 90_000,
            fundingUtxoSats: 9000,
        })
        expect(JSON.stringify(redactConfig(r.value))).not.toContain("cWif")
    })

    it("validates", () => {
        const bad = (env: Record<string, string>) => {
            const r = parseRelayEnv(env)
            expect(r.ok).toBe(false)
            return r.ok ? [] : r.errors
        }
        expect(bad({ NETWORK: "main" })[0]).toMatch(/NETWORK/)
        expect(bad({ NETWORK: "test" })[0]).toMatch(/SPONSOR_WIF/)
        expect(bad({ FEE_SAT_PER_KB: "0" })[0]).toMatch(/FEE_SAT_PER_KB/)
        expect(bad({ FEE_SAT_PER_KB: "-1" })[0]).toMatch(/FEE_SAT_PER_KB/)
        expect(bad({ FUNDING_UTXO_SATS: "5000" })[0]).toMatch(/FUNDING_UTXO_SATS/)
        expect(bad({ MOCK_BLOCK_INTERVAL: "soon" })[0]).toMatch(/MOCK_BLOCK_INTERVAL/)
        expect(bad({ WOC_RPS: "0" })[0]).toMatch(/WOC_RPS/)
        expect(bad({ ARC_URL: "ftp://x" })[0]).toMatch(/ARC_URL/)
    })

    it("parses durations", () => {
        expect(parseDuration("0")).toBe(0)
        expect(parseDuration("10s")).toBe(10_000)
        expect(parseDuration("500ms")).toBe(500)
        expect(parseDuration("1h")).toBe(3_600_000)
        expect(parseDuration("10")).toBeNull()
        expect(parseDuration("s")).toBeNull()
    })
})
