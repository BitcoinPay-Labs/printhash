// upstream_test.go・budget_test.go・ratelimit_test.go・reader_test.go の主な部分の移植

import { describe, expect, it } from "vitest"
import {
    aggregate,
    buildHeader,
    classifyArc,
    classifyWocBroadcast,
    DEFAULT_LIMITS,
    Identifier,
    isTimeout,
    Limiter,
    parseIp,
    systemRandom,
    TokenBucket,
    UpstreamError,
    WocClient,
} from "../src/index"
import { FakeClock } from "./harness"

const txid = "1".repeat(64)
const comp = "2".repeat(64)

describe("ARC classification (SPEC §7.2.1 (2))", () => {
    const cases: [string, number, string, unknown, string][] = [
        ["seen", 200, `{"txStatus":"SEEN_ON_NETWORK","status":200,"txid":"${txid}"}`, null, "SEEN"],
        ["accepted", 200, `{"txStatus":"ACCEPTED_BY_NETWORK","status":200}`, null, "SEEN"],
        ["mined", 200, `{"txStatus":"MINED","status":200,"blockHash":"${comp}","blockHeight":7}`, null, "MINED"],
        ["queued", 200, `{"txStatus":"QUEUED","status":200}`, null, "SUBMITTED"],
        ["received", 200, `{"txStatus":"RECEIVED","status":200}`, null, "SUBMITTED"],
        ["stored", 200, `{"txStatus":"STORED","status":200}`, null, "SUBMITTED"],
        ["announced", 200, `{"txStatus":"ANNOUNCED_TO_NETWORK","status":200}`, null, "SUBMITTED"],
        ["requested", 200, `{"txStatus":"REQUESTED_BY_NETWORK","status":200}`, null, "SUBMITTED"],
        ["sent", 200, `{"txStatus":"SENT_TO_NETWORK","status":200}`, null, "SUBMITTED"],
        ["orphan", 200, `{"txStatus":"SEEN_IN_ORPHAN_MEMPOOL","status":200}`, null, "SUBMITTED"],
        ["stale", 200, `{"txStatus":"MINED_IN_STALE_BLOCK","status":200}`, null, "SUBMITTED"],
        ["UNKNOWN status", 200, `{"txStatus":"UNKNOWN","status":200}`, null, "SUBMITTED"],
        ["novel status", 200, `{"txStatus":"SOMETHING_NEW","status":200}`, null, "SUBMITTED"],
        [
            "double spend",
            200,
            `{"txStatus":"DOUBLE_SPEND_ATTEMPTED","status":200,"competingTxs":["${comp}"]}`,
            null,
            "CONFLICT",
        ],
        ["rejected", 200, `{"txStatus":"REJECTED","status":200}`, null, "FAILED"],
        ["400", 400, `{"status":400,"title":"Bad request"}`, null, "FAILED"],
        ["460", 460, `{"status":460}`, null, "FAILED"],
        ["461", 461, `{"status":461}`, null, "FAILED"],
        ["462", 462, `{"status":462}`, null, "FAILED"],
        ["463", 463, `{"status":463}`, null, "FAILED"],
        ["464", 464, `{"status":464}`, null, "FAILED"],
        ["465", 465, `{"status":465,"title":"Fee too low"}`, null, "FAILED"],
        ["466 unknown", 466, `{"status":466}`, null, "UNKNOWN"],
        ["467", 467, `{"status":467}`, null, "FAILED"],
        ["468", 468, `{"status":468}`, null, "FAILED"],
        ["469", 469, `{"status":469}`, null, "FAILED"],
        ["470 unknown", 470, `{"status":470}`, null, "UNKNOWN"],
        ["473", 473, `{"status":473}`, null, "FAILED"],
        ["body status wins over http 200", 200, `{"status":465}`, null, "FAILED"],
        ["401", 401, `{"status":401,"title":"Unauthorized"}`, null, "UNKNOWN"],
        ["500 json", 500, `{"status":500,"title":"Internal"}`, null, "UNKNOWN"],
        ["503 html", 503, "<html>bad gateway</html>", null, "UNKNOWN"],
        ["non-json 200", 200, "OK", null, "UNKNOWN"],
        ["2xx without txStatus", 200, `{"status":200}`, null, "UNKNOWN"],
        ["timeout", 0, "", new DOMException("t", "TimeoutError"), "UNKNOWN"],
        ["disconnect", 0, "", new TypeError("network"), "UNKNOWN"],
        ["odd timestamp", 200, `{"txStatus":"SEEN_ON_NETWORK","timestamp":"yesterday"}`, null, "SEEN"],
        ["other txid", 200, `{"txStatus":"SEEN_ON_NETWORK","txid":"${comp}"}`, null, "UNKNOWN"],
    ]
    for (const [name, status, body, error, want] of cases) {
        it(name, () => {
            const o = classifyArc(txid, status, body, error)
            expect(o.state).toBe(want)
            if (want === "CONFLICT") expect(o.competingTxid).toBe(comp)
        })
    }
})

describe("WoC broadcast classification (SPEC §7.2.1 (3))", () => {
    const cases: [string, number, string, unknown, string][] = [
        ["txid json", 200, `"${txid}"`, null, "SUBMITTED"],
        ["txid text", 200, `${txid}\n`, null, "SUBMITTED"],
        ["other txid", 200, `"${comp}"`, null, "UNKNOWN"],
        ["already known", 400, "unexpected response code 500: 257: txn-already-known", null, "SUBMITTED"],
        ["mempool conflict", 400, "unexpected response code 500: 258: txn-mempool-conflict", null, "CONFLICT"],
        ["double spend detected", 400, "txn-double-spend-detected", null, "CONFLICT"],
        ["inputs spent", 400, "16: bad-txns-inputs-spent", null, "CONFLICT"],
        ["missing inputs", 400, "Missing inputs", null, "UNKNOWN"],
        ["500", 500, "internal", null, "UNKNOWN"],
        ["error", 0, "", new Error("conn reset"), "UNKNOWN"],
    ]
    for (const [name, status, body, error, want] of cases) {
        it(name, () => expect(classifyWocBroadcast(txid, status, body, error).state).toBe(want))
    }
})

describe("WoC client", () => {
    function woc(handler: (req: Request) => Response | Promise<Response>, sleeps: number[] = []) {
        const clock = new FakeClock()
        return new WocClient({
            baseUrl: "https://woc.test/v1/bsv/test",
            rps: 1000,
            fetch: async (r) => handler(r),
            now: clock.now,
            sleep: async (ms) => {
                sleeps.push(ms)
            },
        })
    }

    it("maps statuses", async () => {
        const w = woc((r) => {
            const u = new URL(r.url).pathname
            if (u.endsWith(`/tx/${txid}/hex`)) return new Response("0100")
            if (u.endsWith(`/tx/${comp}/hex`)) return new Response("nf", { status: 404 })
            if (u.endsWith(`/tx/${txid}/1/spent`))
                return Response.json({ txid: comp.toUpperCase(), vin: 2, status: "confirmed" })
            if (u.endsWith(`/tx/${txid}/2/spent`)) return new Response("", { status: 404 })
            if (u.endsWith(`/tx/${txid}/3/spent`)) return new Response("", { status: 400 })
            if (u.endsWith(`/tx/${txid}/4/spent`)) return new Response("", { status: 500 })
            if (u.endsWith(`/tx/hash/${txid}`)) return Response.json({ txid, blockhash: comp, blockheight: 9 })
            if (u.endsWith(`/tx/${txid}/proof/tsc`)) return new Response("null")
            if (u.endsWith("/chain/info")) return Response.json({ blocks: 5, bestblockhash: comp.toUpperCase() })
            return new Response("?", { status: 418 })
        })
        expect(await w.rawTx({}, "read", txid)).toEqual(Uint8Array.of(1, 0))
        await expect(w.rawTx({}, "read", comp)).rejects.toThrow("not found")
        expect(await w.spent({}, "read", txid, 1)).toEqual({ txid: comp, vin: 2, status: "confirmed" })
        expect(await w.spent({}, "read", txid, 2)).toBeNull()
        await expect(w.spent({}, "read", txid, 3)).rejects.toThrow("not found")
        await expect(w.spent({}, "read", txid, 4)).rejects.toBeInstanceOf(UpstreamError)
        expect((await w.txStatus({}, "read", txid)).confirmations).toBe(0)
        await expect(w.proofTSC({}, "read", txid)).rejects.toThrow("not found")
        expect(await w.chainInfo({}, "read")).toEqual({ blocks: 5, bestBlockHash: comp })
    })

    it("429 back-off schedule then rate limited", async () => {
        let hits = 0
        const sleeps: number[] = []
        const w = woc((r) => {
            hits++
            if (r.url.includes(comp) || hits <= 2) return new Response("", { status: 429 })
            return new Response("0100")
        }, sleeps)
        await w.rawTx({}, "read", txid)
        expect(sleeps).toEqual([500, 1000])
        sleeps.length = 0
        const e = await w.rawTx({}, "read", comp).catch((x) => x)
        expect(e).toBeInstanceOf(UpstreamError)
        expect((e as UpstreamError).kind).toBe("rate_limited")
        expect(sleeps).toEqual([500, 1000, 2000])
    })

    it("coalesces identical concurrent requests", async () => {
        let hits = 0
        let release!: () => void
        const gate = new Promise<void>((r) => {
            release = r
        })
        const w = woc(async () => {
            hits++
            await gate
            return new Response("0100")
        })
        const all = Promise.all(Array.from({ length: 8 }, () => w.rawTx({}, "read", txid)))
        await new Promise((r) => setTimeout(r, 20))
        release()
        await all
        expect(hits).toBe(1)
        expect(w.inflight).toBe(0)
    })

    it("a timeout is classified as timeout; the last waiter cancels the call", async () => {
        let aborted = false
        const w = woc(
            (r) =>
                new Promise<Response>((_, reject) => {
                    r.signal.addEventListener("abort", () => {
                        aborted = true
                        reject(r.signal.reason)
                    })
                }),
        )
        const e = await w.rawTx({ signal: AbortSignal.timeout(30) }, "read", txid).catch((x) => x)
        expect(isTimeout(e)).toBe(true)
        await new Promise((r) => setTimeout(r, 10))
        expect(aborted).toBe(true)
        expect(w.inflight).toBe(0)
    })
})

describe("token bucket", () => {
    it("bounds the read queue and refunds cancelled waiters", async () => {
        const clock = new FakeClock(1_000_000)
        const b = new TokenBucket(1, clock.now, async () => {})
        b.reserve("read")
        // 1 rps: 2 回目以降は待ち。read は 5 秒先まで
        for (let i = 0; i < 5; i++) b.reserve("read")
        expect(() => b.reserve("read")).toThrow(/budget exhausted/)
        // internal はさらに先まで予約できる
        b.reserve("internal")
        // 期限より長く待つ予約は即座に断り、トークンを取らない
        const before = b.level
        expect(() => b.reserve("internal", clock.now() + 100)).toThrow(/deadline/)
        expect(b.level).toBe(before)
        const c = new TokenBucket(
            1,
            clock.now,
            (_ms, signal) => new Promise((_, rej) => signal?.addEventListener("abort", () => rej(new Error("x")))),
        )
        c.reserve("read")
        const ac = new AbortController()
        const p = c.wait({ signal: ac.signal }, "read").catch(() => "cancelled")
        const lvl = c.level
        ac.abort()
        expect(await p).toBe("cancelled")
        expect(c.level).toBe(lvl + 1)
    })
})

describe("rate limiting", () => {
    it("parses and aggregates client addresses", () => {
        const s = (ip: string) => {
            const a = parseIp(ip)
            return a === null ? null : Buffer.from(aggregate(a)).toString("hex")
        }
        expect(s("203.0.113.7")).toBe("00000000000000000000ffffcb007107")
        expect(s("::ffff:192.0.2.1")).toBe("00000000000000000000ffffc0000201")
        expect(s("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("20010db8000100020000000000000000")
        expect(s("[2001:db8:1:2::1]")).toBe("20010db8000100020000000000000000")
        expect(s("nonsense")).toBeNull()
        expect(s("1.2.3")).toBeNull()
        expect(s("1:2:3:4:5:6:7:8:9")).toBeNull()
    })

    it("keys are an HMAC, not the IP, and differ per instance", () => {
        const a = new Identifier(systemRandom)
        const b = new Identifier(systemRandom)
        const k = a.keyForIp("198.51.100.4")
        expect(k).toMatch(/^[0-9a-f]{64}$/)
        expect(k).not.toContain("198")
        expect(a.keyForIp("198.51.100.4")).toBe(k)
        expect(b.keyForIp("198.51.100.4")).not.toBe(k)
        expect(a.keyForIp("2001:db8::1")).toBe(a.keyForIp("2001:db8::2"))
        expect(a.keyForIp(null)).toBe(a.keyForIp("0.0.0.0"))
    })

    it("hourly windows and funded bytes", () => {
        const clock = new FakeClock()
        const l = new Limiter(DEFAULT_LIMITS, clock.now)
        for (let i = 0; i < 20; i++) expect(l.allow("a", "write")).toBe(true)
        expect(l.allow("a", "write")).toBe(false)
        expect(l.allow("b", "write")).toBe(true)
        for (let i = 0; i < 40; i++) expect(l.allow("a", "response")).toBe(true)
        expect(l.allow("a", "response")).toBe(false)
        expect(l.takeBytes("a", 2 * 1024 * 1024 - 10)).toBe(true)
        expect(l.takeBytes("a", 11)).toBe(false)
        l.returnBytes("a", 2 * 1024 * 1024 - 10)
        expect(l.takeBytes("a", 11)).toBe(true)
        clock.advance(3_600_001)
        expect(l.allow("a", "write")).toBe(true)
        l.sweep()
        clock.advance(3_600_001)
        l.sweep()
        expect(l.size).toBe(0)
    })

    it("read class refills continuously", () => {
        const clock = new FakeClock()
        const l = new Limiter({ ...DEFAULT_LIMITS, readPerMinute: 60 }, clock.now)
        for (let i = 0; i < 60; i++) expect(l.allow("a", "read")).toBe(true)
        expect(l.allow("a", "read")).toBe(false)
        clock.advance(1000)
        expect(l.allow("a", "read")).toBe(true)
        expect(l.allow("a", "read")).toBe(false)
    })
})

describe("header reconstruction", () => {
    it("rebuilds the 80-byte header from WoC JSON", () => {
        const raw = buildHeader({
            hash: "",
            confirmations: 1,
            height: 1,
            version: 0x20000000,
            merkleroot: `${"11".repeat(31)}22`,
            time: 1_700_000_000,
            nonce: 7,
            bits: "207fffff",
            previousblockhash: `${"aa".repeat(31)}bb`,
            nextblockhash: "",
        })
        expect(raw.length).toBe(80)
        expect(Buffer.from(raw.subarray(0, 4)).toString("hex")).toBe("00000020")
        expect(raw[4]).toBe(0xbb)
        expect(raw[36]).toBe(0x22)
        expect(Buffer.from(raw.subarray(72, 76)).toString("hex")).toBe("ffff7f20")
        expect(() =>
            buildHeader({
                hash: "",
                confirmations: 0,
                height: 0,
                version: 1,
                merkleroot: "zz",
                time: 0,
                nonce: 0,
                bits: "1d00ffff",
                previousblockhash: "",
                nextblockhash: "",
            }),
        ).toThrow()
    })
})
