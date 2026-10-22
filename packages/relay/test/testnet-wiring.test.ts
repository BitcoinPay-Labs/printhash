// testnet_wiring_test.go・reader_test.go に当たる。NETWORK=test の配線（実際の上流 URL と fetch）を、
// モックのチェーンを WoC/ARC の URL で返す偽の fetch に向けて確かめる

import { RelayDb } from "@printhash/db"
import { nullLogger } from "@printhash/log"
import { describe, expect, it } from "vitest"
import {
    createRuntime,
    encodeTestnetWif,
    type Fetcher,
    generateKey,
    MOCK_ARC_BASE,
    MOCK_WOC_BASE,
    MockChain,
    mockFetcher,
    sponsorKey,
    systemRandom,
} from "../src/index"
import { memSql, testConfig } from "./harness"

const WOC = "https://woc.test/v1/bsv/test"
const ARC = "https://arc.test/v1"

function setup(tamper?: (req: Request) => Promise<Response> | null) {
    const priv = generateKey(systemRandom)
    const key = sponsorKey(priv)
    const chain = new MockChain(new RelayDb(memSql()), {
        sponsorScript: key.lockScript,
        anchorSats: 5000,
        anchors: 4,
        fundingSats: 1_000_000,
        funding: 4,
        now: Date.now,
    })
    chain.store.migrate()
    chain.init()
    const inner = mockFetcher(chain, Date.now)
    const seen: string[] = []
    const fetch: Fetcher = async (req) => {
        seen.push(`${req.method} ${req.url}`)
        const t = tamper?.(req)
        if (t) return t
        const url = req.url.replace(WOC, MOCK_WOC_BASE).replace(ARC, MOCK_ARC_BASE)
        return inner(new Request(url, req))
    }
    const rt = createRuntime({
        sql: memSql(),
        env: testConfig({
            network: "test",
            sponsorWif: encodeTestnetWif(priv),
            wocUrl: WOC,
            arcUrl: ARC,
            wocRps: 1000,
        }),
        fetch,
        logger: nullLogger,
        random: systemRandom,
        startOptions: { noLoops: true },
    })
    return { rt, chain, seen, key }
}

describe("NETWORK=test wiring", () => {
    it("starts against ARC /policy and WoC unspent, and serves health as test", async () => {
        const { rt, seen, key } = setup()
        await rt.ensureStarted()
        expect(seen).toContain(`GET ${ARC}/policy`)
        expect(seen).toContain(`GET ${WOC}/address/${key.address}/unspent/all`)
        const h = await rt.app.request("http://relay/v1/health")
        const j = (await h.json()) as { network: string; sponsorAddress: string }
        expect(j.network).toBe("test")
        expect(j.sponsorAddress).toBe(key.address)
        const inject = await rt.app.request("http://relay/v1/mock/inject", { method: "POST", body: "{}" })
        expect(inject.status).toBe(404)
    })

    it("refuses to start when ARC /policy is not 200", async () => {
        const { rt } = setup((req) =>
            req.url.endsWith("/policy") ? Promise.resolve(new Response("no", { status: 503 })) : null,
        )
        await expect(rt.ensureStarted()).rejects.toThrow(/policy/)
        const h = await rt.app.request("http://relay/v1/health")
        expect(h.status).toBe(502)
    })

    it("upstream bytes that do not hash to the txid are UPSTREAM; a hang is UPSTREAM 504", async () => {
        const bad = "ab".repeat(32)
        const slow = "cd".repeat(32)
        const { rt } = setup((req) => {
            if (req.url.endsWith(`/tx/${bad}/hex`)) return Promise.resolve(new Response("0100000000"))
            if (req.url.includes(slow))
                return new Promise((_, rej) => req.signal.addEventListener("abort", () => rej(req.signal.reason)))
            return null
        })
        await rt.ensureStarted()
        const r1 = await rt.app.request(`http://relay/v1/tx/${bad}/hex`)
        expect(r1.status).toBe(502)
        expect(((await r1.json()) as { error: { code: string } }).error.code).toBe("UPSTREAM")
        const ac = new AbortController()
        setTimeout(() => ac.abort(new DOMException("t", "TimeoutError")), 50)
        const r2 = await rt.app.request(new Request(`http://relay/v1/tx/${slow}/status`, { signal: ac.signal }))
        expect(r2.status).toBe(504)
        expect(((await r2.json()) as { error: { code: string } }).error.code).toBe("UPSTREAM")
    })
})
