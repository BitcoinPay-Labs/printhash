import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
    ABANDONED_MESSAGE,
    type AbortableChainReader,
    type ChainError,
    type ChainReader,
    FallbackChainReader,
    type FetchLike,
    NETWORK_TIMEOUT_MS,
    PreparedSubmission,
    RESERVATION_TTL_SECONDS,
    RelayClient,
    type RequestInitLike,
    relayNetworkMatches,
    type StatusInput,
    sendWithResend,
    serializeTx,
    shouldFallBackToWoc,
    submitErrorAction,
    toHex,
    txidHexOfRaw,
    txidInternalToHex,
    WOC_BACKOFF_MS,
    WocClient,
} from "../src/index"
import { buildScenario } from "./vectors-gen"

const here = dirname(fileURLToPath(import.meta.url))
const F = JSON.parse(readFileSync(join(here, "fixtures/woc-testnet-1762100.json"), "utf8")) as {
    block: { hash: string; height: number; raw: string; nextblockhash: string; wocHeader: Record<string, unknown> }
    nextBlock: {
        hash: string
        height: number
        raw: string
        nextblockhash: string | null
        wocHeader: Record<string, unknown>
    }
    txs: Array<{ txid: string; hex: string; wocProofTsc: unknown[]; wocStatus: Record<string, unknown> }>
}
const TX = F.txs[1]!

const S = await buildScenario()

interface Call {
    url: string
    init: RequestInitLike
}

type Handler = (
    url: string,
    init: RequestInitLike,
) => Promise<{ status: number; body: unknown }> | { status: number; body: unknown }

function fakeFetch(handler: Handler): { fetch: FetchLike; calls: Call[] } {
    const calls: Call[] = []
    const fetch: FetchLike = async (url, init) => {
        calls.push({ url, init })
        const r = await handler(url, init)
        const text = typeof r.body === "string" ? r.body : JSON.stringify(r.body)
        return { status: r.status, text: async () => text }
    }
    return { fetch, calls }
}

function relay(handler: Handler): { client: RelayClient; calls: Call[] } {
    const f = fakeFetch(handler)
    return { client: new RelayClient({ baseUrl: "https://relay.example", fetch: f.fetch }), calls: f.calls }
}

const relayErr = (status: number, code: string, extra: Record<string, unknown> = {}) => ({
    status,
    body: { error: { code, message: `${code} msg`, ...extra } },
})

describe("RelayClient (SPEC §7.1)", () => {
    it("requires an absolute base URL without a trailing slash", () => {
        expect(
            () =>
                new RelayClient({
                    baseUrl: "https://relay.example/",
                    fetch: fakeFetch(() => ({ status: 200, body: {} })).fetch,
                }),
        ).toThrow()
        expect(
            () => new RelayClient({ baseUrl: "/v1", fetch: fakeFetch(() => ({ status: 200, body: {} })).fetch }),
        ).toThrow()
        expect(
            () =>
                new RelayClient({
                    baseUrl: "https://relay.example/base",
                    fetch: fakeFetch(() => ({ status: 200, body: {} })).fetch,
                }),
        ).not.toThrow()
    })

    it("health and network gating", async () => {
        const good = {
            network: "test",
            sponsorAddress: "mxyz",
            balanceSat: 10,
            feeSatPerKb: 10,
            maxPayloadBytes: 1048576,
            maxResponsePayloadBytes: 262144,
        }
        const { client, calls } = relay(() => ({ status: 200, body: good }))
        const h = await client.health()
        expect(h.ok).toBe(true)
        expect(calls[0]!.url).toBe("https://relay.example/v1/health")
        if (h.ok) {
            expect(relayNetworkMatches(h.value, "test")).toBe(true)
            expect(relayNetworkMatches(h.value, "mock")).toBe(false)
        }
        const bad = await relay(() => ({ status: 200, body: { ...good, network: "main" } })).client.health()
        expect(!bad.ok && bad.error.code).toBe("BAD_RESPONSE")
        const bad2 = await relay(() => ({ status: 200, body: { ...good, balanceSat: -1 } })).client.health()
        expect(!bad2.ok && bad2.error.code).toBe("BAD_RESPONSE")
    })

    it("reserve returns the anchor as an internal-order outpoint", async () => {
        const anchorTxid = txidInternalToHex(S.anchor.txid)
        const { client, calls } = relay(() => ({
            status: 200,
            body: {
                reservationId: "r-1",
                anchor: {
                    txid: anchorTxid.toUpperCase(),
                    vout: 1,
                    satoshis: 5000,
                    lockingScriptHex: toHex(S.anchor.lockingScript),
                },
                expiresAt: 1_800_000_000,
            },
        }))
        const r = await client.reserve()
        expect(r.ok).toBe(true)
        expect(calls[0]!.init.method).toBe("POST")
        if (r.ok) {
            expect(r.value.anchor.txid).toBe(anchorTxid)
            expect(toHex(r.value.outpoint.txid)).toBe(toHex(S.anchor.txid))
            expect(r.value.outpoint.vout).toBe(1)
            expect(r.value.expiresAt).toBe(1_800_000_000)
        }
        // localExpiresAt: device clock at the request + TTL, independent of the server's expiresAt.
        for (const deviceSeconds of [1_800_000_000, 1_800_000_000 + 3600, 1_700_000_000]) {
            const f = fakeFetch(() => ({
                status: 200,
                body: {
                    reservationId: "r-2",
                    anchor: { txid: anchorTxid, vout: 1, satoshis: 5000, lockingScriptHex: "" },
                    expiresAt: 1_800_000_000,
                },
            }))
            const c = new RelayClient({
                baseUrl: "https://relay.example",
                fetch: f.fetch,
                now: () => deviceSeconds * 1000 + 999,
            })
            const rr = await c.reserve()
            expect(rr.ok && rr.value.localExpiresAt).toBe(deviceSeconds + RESERVATION_TTL_SECONDS)
        }
        expect(RESERVATION_TTL_SECONDS).toBe(600)
        for (const body of [
            {
                reservationId: "",
                anchor: { txid: anchorTxid, vout: 1, satoshis: 1, lockingScriptHex: "" },
                expiresAt: 1,
            },
            { reservationId: "x", anchor: { txid: "zz", vout: 1, satoshis: 1, lockingScriptHex: "" }, expiresAt: 1 },
            {
                reservationId: "x",
                anchor: { txid: anchorTxid, vout: -1, satoshis: 1, lockingScriptHex: "" },
                expiresAt: 1,
            },
            {
                reservationId: "x",
                anchor: { txid: anchorTxid, vout: 1, satoshis: 0, lockingScriptHex: "" },
                expiresAt: 1,
            },
            {
                reservationId: "x",
                anchor: { txid: anchorTxid, vout: 1, satoshis: 1, lockingScriptHex: "q" },
                expiresAt: 1,
            },
            { reservationId: "x", expiresAt: 1 },
        ]) {
            const b = await relay(() => ({ status: 200, body })).client.reserve()
            expect(!b.ok && b.error.code).toBe("BAD_RESPONSE")
        }
    })

    it("getTx verifies reverse(H2(raw)) == txid and validates the path id locally", async () => {
        const { client, calls } = relay((url) =>
            url.endsWith(`/v1/tx/${TX.txid}/hex`) ? { status: 200, body: { hex: TX.hex } } : relayErr(404, "NOT_FOUND"),
        )
        const r = await client.getTx(TX.txid.toUpperCase())
        expect(r.ok && toHex(r.value)).toBe(TX.hex)
        const nf = await client.getTx("ab".repeat(32))
        expect(!nf.ok && nf.error.code).toBe("NOT_FOUND")
        const bad = await client.getTx("nothex")
        expect(!bad.ok && bad.error.code).toBe("BAD_SHAPE")
        expect(calls).toHaveLength(2)
        const lying = await relay(() => ({ status: 200, body: { hex: F.txs[0]!.hex } })).client.getTx(TX.txid)
        expect(!lying.ok && lying.error.code).toBe("BAD_RESPONSE")
        const notHex = await relay(() => ({ status: 200, body: { hex: "xyz" } })).client.getTx(TX.txid)
        expect(!notHex.ok && notHex.error.code).toBe("BAD_RESPONSE")
    })

    it("getSpent / getTxStatus / getChainTip shapes", async () => {
        const spender = "cd".repeat(32)
        const { client } = relay((url) => {
            if (url.includes("/out/1/spent"))
                return { status: 200, body: { spent: true, txid: spender.toUpperCase(), vin: 0, status: "confirmed" } }
            if (url.includes("/out/0/spent")) return { status: 200, body: { spent: false } }
            if (url.includes("/out/2/spent"))
                return { status: 200, body: { spent: true, txid: spender, vin: 0, status: "mined" } }
            if (url.endsWith("/status"))
                return { status: 200, body: { confirmations: 3, blockHeight: 10, blockHash: F.block.hash } }
            if (url.endsWith("/chain/tip")) return { status: 200, body: { height: 5, hash: F.block.hash } }
            return relayErr(404, "NOT_FOUND")
        })
        const s1 = await client.getSpent(TX.txid, 1)
        expect(s1).toEqual({ ok: true, value: { spent: true, txid: spender, vin: 0, status: "confirmed" } })
        expect(await client.getSpent(TX.txid, 0)).toEqual({ ok: true, value: { spent: false } })
        const s2 = await client.getSpent(TX.txid, 2)
        expect(!s2.ok && s2.error.code).toBe("BAD_RESPONSE")
        const s3 = await client.getSpent(TX.txid, -1)
        expect(!s3.ok && s3.error.code).toBe("BAD_SHAPE")
        expect(await client.getTxStatus(TX.txid)).toEqual({
            ok: true,
            value: { confirmations: 3, blockHeight: 10, blockHash: F.block.hash },
        })
        expect(await client.getChainTip()).toEqual({ ok: true, value: { height: 5, hash: F.block.hash } })
        const st0 = await relay(() => ({ status: 200, body: { confirmations: 0 } })).client.getTxStatus(TX.txid)
        expect(st0).toEqual({ ok: true, value: { confirmations: 0, blockHeight: null, blockHash: null } })
        const stBad = await relay(() => ({ status: 200, body: { confirmations: -1 } })).client.getTxStatus(TX.txid)
        expect(stBad.ok).toBe(false)
    })

    it("getProof and getHeader verify what they return", async () => {
        const proof = F.txs[1]!.wocProofTsc[0]
        const hdr = (b: typeof F.block | typeof F.nextBlock) => ({
            hash: b.hash,
            height: b.height,
            raw: b.raw,
            nextblockhash: b.nextblockhash,
        })
        const { client } = relay((url) => {
            if (url.endsWith("/proof")) return { status: 200, body: proof }
            if (url.endsWith(`/v1/header/${F.block.hash}`)) return { status: 200, body: hdr(F.block) }
            if (url.endsWith(`/v1/header/height/${F.nextBlock.height}`)) return { status: 200, body: hdr(F.nextBlock) }
            if (url.endsWith(`/v1/header/height/1`)) return { status: 200, body: hdr(F.nextBlock) }
            return relayErr(404, "NOT_FOUND")
        })
        const p = await client.getProof(TX.txid)
        expect(p.ok && p.value.index).toBe(3)
        const pWrong = await client.getProof(F.txs[0]!.txid)
        expect(!pWrong.ok && pWrong.error.code).toBe("BAD_RESPONSE")
        const h = await client.getHeader(F.block.hash)
        expect(h.ok).toBe(true)
        if (h.ok) {
            expect(toHex(h.value.raw)).toBe(F.block.raw)
            expect(h.value.nextBlockHash).toBe(F.nextBlock.hash)
            expect(h.value.source).toBe("relay")
        }
        const hh = await client.getHeaderByHeight(F.nextBlock.height)
        expect(hh.ok && hh.value.nextBlockHash).toBe(F.nextBlock.nextblockhash)
        expect(hh.ok && hh.value.height).toBe(F.nextBlock.height)
        const wrongHeight = await client.getHeaderByHeight(1)
        expect(!wrongHeight.ok && wrongHeight.error.code).toBe("BAD_RESPONSE")
        const lying = await relay(() => ({
            status: 200,
            body: { ...hdr(F.block), raw: F.nextBlock.raw },
        })).client.getHeader(F.block.hash)
        expect(!lying.ok && lying.error.code).toBe("BAD_RESPONSE")
        const other = await relay(() => ({ status: 200, body: hdr(F.nextBlock) })).client.getHeader(F.block.hash)
        expect(!other.ok && other.error.code).toBe("BAD_RESPONSE")
    })

    it("maps HTTP errors to typed codes", async () => {
        const cases: Array<[{ status: number; body: unknown }, string, Partial<ChainError>]> = [
            [relayErr(504, "UPSTREAM"), "UPSTREAM", { httpStatus: 504 }],
            [
                relayErr(409, "CONFLICT", { spendingTxid: "AB".repeat(32) }),
                "CONFLICT",
                { spendingTxid: "ab".repeat(32) },
            ],
            [relayErr(409, "RESERVATION_INVALID"), "RESERVATION_INVALID", {}],
            [relayErr(400, "BAD_SHAPE"), "BAD_SHAPE", {}],
            [relayErr(503, "NO_FUNDS"), "NO_FUNDS", {}],
            [relayErr(400, "NOT_A_CODE"), "HTTP_ERROR", {}],
            [{ status: 500, body: "<html>oops</html>" }, "SERVER_ERROR", { httpStatus: 500 }],
            [{ status: 429, body: "" }, "RATE_LIMITED", {}],
            [{ status: 404, body: "" }, "NOT_FOUND", {}],
            [{ status: 418, body: "" }, "HTTP_ERROR", {}],
            [{ status: 200, body: "not json" }, "BAD_RESPONSE", {}],
        ]
        for (const [resp, code, extra] of cases) {
            const r = await relay(() => resp).client.getTx(TX.txid)
            expect(r.ok).toBe(false)
            if (!r.ok) {
                expect(r.error.code, `${resp.status}`).toBe(code)
                expect(r.error).toMatchObject({ source: "relay", ...extra })
            }
        }
    })

    it("network errors and the 20 s timeout", async () => {
        expect(NETWORK_TIMEOUT_MS).toBe(20_000)
        const net = new RelayClient({
            baseUrl: "https://r.example",
            fetch: async () => {
                throw new TypeError("Failed to fetch")
            },
        })
        const r = await net.getTx(TX.txid)
        expect(!r.ok && r.error.code).toBe("NETWORK")
        // A fetch that never settles and ignores the abort signal still times out.
        const hang = new RelayClient({
            baseUrl: "https://r.example",
            timeoutMs: 30,
            fetch: () => new Promise(() => undefined),
        })
        const t = await hang.getTx(TX.txid)
        expect(!t.ok && t.error.code).toBe("TIMEOUT")
        // A body that never arrives is covered too.
        const slowBody = new RelayClient({
            baseUrl: "https://r.example",
            timeoutMs: 30,
            fetch: async () => ({ status: 200, text: () => new Promise<string>(() => undefined) }),
        })
        const t2 = await slowBody.getTx(TX.txid)
        expect(!t2.ok && t2.error.code).toBe("TIMEOUT")
        // The abort signal is passed to fetch.
        let aborted = false
        const abortAware = new RelayClient({
            baseUrl: "https://r.example",
            timeoutMs: 30,
            fetch: (_u, init) =>
                new Promise((_, reject) => {
                    init.signal?.addEventListener("abort", () => {
                        aborted = true
                        reject(new DOMException("aborted", "AbortError"))
                    })
                }),
        })
        const t3 = await abortAware.getTx(TX.txid)
        expect(!t3.ok && t3.error.code).toBe("TIMEOUT")
        expect(aborted).toBe(true)
    })

    it("submitContract posts the hex once-serialised and verifies the answer", async () => {
        const funded = S.tx1Funded.parsed
        const { client, calls } = relay(() => ({
            status: 200,
            body: { txid: funded.txidHex, rawTx: toHex(funded.raw), state: "SEEN" },
        }))
        const r = await client.submitContract("res-1", S.tx1Unsigned.raw)
        expect(r.ok && r.value.txidHex).toBe(funded.txidHex)
        expect(calls[0]!.url).toBe("https://relay.example/v1/contracts")
        expect(JSON.parse(calls[0]!.init.body!)).toEqual({ reservationId: "res-1", rawTx: toHex(S.tx1Unsigned.raw) })
        expect(calls[0]!.init.headers?.["Content-Type"]).toBe("application/json")
        // A relay that changed vout1 is rejected.
        const changed = serializeTx({
            ...funded,
            outputs: [funded.outputs[0]!, { ...funded.outputs[1]!, satoshis: 5 }, funded.outputs[2]!],
        })
        const bad = await relay(() => ({
            status: 200,
            body: { txid: txidHexOfRaw(changed), rawTx: toHex(changed), state: "SEEN" },
        })).client.submitContract("res-1", S.tx1Unsigned.raw)
        expect(!bad.ok && bad.error.code).toBe("BAD_RESPONSE")
        if (!bad.ok) expect(bad.error.detail).toBe("CLIENT_PART_CHANGED")
        const wrongTxid = await relay(() => ({
            status: 200,
            body: { txid: "ab".repeat(32), rawTx: toHex(funded.raw), state: "SEEN" },
        })).client.submitContract("res-1", S.tx1Unsigned.raw)
        expect(!wrongTxid.ok && wrongTxid.error.detail).toBe("TXID_MISMATCH")
    })

    it("submitResponse verifies the answer", async () => {
        const r0 = S.responses[0]!
        const { client, calls } = relay(() => ({
            status: 200,
            body: { txid: r0.funded.parsed.txidHex, rawTx: toHex(r0.funded.parsed.raw), state: "SUBMITTED" },
        }))
        const r = await client.submitResponse(r0.tx2.raw)
        expect(r.ok && r.value.state).toBe("SUBMITTED")
        expect(JSON.parse(calls[0]!.init.body!)).toEqual({ rawTx: toHex(r0.tx2.raw) })
        const other = S.responses[1]!
        const bad = await relay(() => ({
            status: 200,
            body: { txid: other.funded.parsed.txidHex, rawTx: toHex(other.funded.parsed.raw), state: "SEEN" },
        })).client.submitResponse(r0.tx2.raw)
        expect(!bad.ok && bad.error.detail).toBe("CLIENT_PART_CHANGED")
    })
})

describe("resend rules (SPEC §7.1)", () => {
    it("classifies errors", () => {
        const e = (code: ChainError["code"]): ChainError => ({ code, message: "", source: "relay" })
        for (const c of ["NETWORK", "TIMEOUT", "SERVER_ERROR", "UPSTREAM", "BROADCAST_FAILED"] as const)
            expect(submitErrorAction(e(c))).toBe("RESEND_SAME_BYTES")
        for (const c of ["BAD_SHAPE", "TOO_LARGE", "SCRIPT_FAILED", "RESERVATION_INVALID"] as const)
            expect(submitErrorAction(e(c))).toBe("REBUILD")
        expect(submitErrorAction(e("CONFLICT"))).toBe("CONFLICT")
        expect(submitErrorAction(e("RATE_LIMITED"))).toBe("RETRY_LATER")
        expect(submitErrorAction(e("NO_FUNDS"))).toBe("RETRY_LATER")
        expect(submitErrorAction(e("BAD_RESPONSE"))).toBe("STOP")
        expect(submitErrorAction(e("NOT_FOUND"))).toBe("STOP")
    })

    it("resends exactly the same bytes on transient failures only", async () => {
        const funded = S.tx1Funded.parsed
        const answers = [
            relayErr(502, "UPSTREAM"),
            { status: 500, body: "x" },
            { status: 200, body: { txid: funded.txidHex, rawTx: toHex(funded.raw), state: "SEEN" } },
        ]
        let i = 0
        const { client, calls } = relay(() => answers[i++]!)
        const raw = S.tx1Unsigned.raw.slice()
        const sub = new PreparedSubmission("contract", raw, "res-9")
        raw.fill(0) // later mutation by the caller does not affect the submission
        const sleeps: number[] = []
        const out = await sendWithResend(sub, client, {
            maxAttempts: 5,
            delaysMs: [10, 20],
            sleep: async (ms) => void sleeps.push(ms),
        })
        expect(out.result.ok).toBe(true)
        expect(out.attempts).toBe(3)
        expect(sleeps).toEqual([10, 20])
        const bodies = calls.map((c) => c.init.body)
        expect(new Set(bodies).size).toBe(1)
        expect(JSON.parse(bodies[0]!).rawTx).toBe(toHex(S.tx1Unsigned.raw))
        expect(sub.rawHex).toBe(toHex(S.tx1Unsigned.raw))

        const { client: c2, calls: calls2 } = relay(() => relayErr(409, "RESERVATION_INVALID"))
        const out2 = await sendWithResend(new PreparedSubmission("contract", S.tx1Unsigned.raw, "r"), c2, {
            sleep: async () => undefined,
        })
        expect(out2.attempts).toBe(1)
        expect(calls2).toHaveLength(1)
        expect(!out2.result.ok && submitErrorAction(out2.result.error)).toBe("REBUILD")

        const { client: c3 } = relay(() => relayErr(409, "CONFLICT", { spendingTxid: "ef".repeat(32) }))
        const out3 = await sendWithResend(new PreparedSubmission("response", S.responses[0]!.tx2.raw), c3, {
            sleep: async () => undefined,
        })
        expect(out3.attempts).toBe(1)
        expect(!out3.result.ok && out3.result.error.spendingTxid).toBe("ef".repeat(32))

        const { client: c4, calls: calls4 } = relay(() => ({ status: 503, body: "" }))
        const out4 = await sendWithResend(new PreparedSubmission("response", S.responses[0]!.tx2.raw), c4, {
            maxAttempts: 3,
            sleep: async () => undefined,
        })
        expect(out4.attempts).toBe(3)
        expect(calls4).toHaveLength(3)
        expect(() => new PreparedSubmission("contract", S.tx1Unsigned.raw)).toThrow()
    })
})

describe("WocClient (SPEC §7.3 step 3, §7.5)", () => {
    function clocked(handler: Handler, opts: { minIntervalMs?: number } = {}) {
        let clock = 0
        const starts: number[] = []
        const sleeps: number[] = []
        let inFlight = 0
        let maxInFlight = 0
        const f = fakeFetch(async (url, init) => {
            starts.push(clock)
            inFlight++
            maxInFlight = Math.max(maxInFlight, inFlight)
            await Promise.resolve()
            await Promise.resolve()
            inFlight--
            return handler(url, init)
        })
        const woc = new WocClient({
            fetch: f.fetch,
            now: () => clock,
            sleep: async (ms) => {
                sleeps.push(ms)
                clock += ms
            },
            ...opts,
        })
        return { woc, calls: f.calls, starts, sleeps, maxInFlight: () => maxInFlight }
    }

    it("serialises requests at ≤ 2 req/s", async () => {
        const c = clocked(() => ({ status: 200, body: TX.hex }))
        const rs = await Promise.all([
            c.woc.getTx(TX.txid),
            c.woc.getTx(TX.txid),
            c.woc.getTx(TX.txid),
            c.woc.getTx(TX.txid),
        ])
        expect(rs.every((r) => r.ok)).toBe(true)
        expect(c.starts).toEqual([0, 500, 1000, 1500])
        expect(c.maxInFlight()).toBe(1)
        expect(c.calls[0]!.url).toBe(`https://api.whatsonchain.com/v1/bsv/test/tx/${TX.txid}/hex`)
    })

    it("backs off 1/2/4/8 s on TypeError and on 429", async () => {
        expect(WOC_BACKOFF_MS).toEqual([1000, 2000, 4000, 8000])
        let n = 0
        const c = clocked(() => {
            n++
            if (n <= 2) throw new TypeError("Failed to fetch")
            return { status: 200, body: `"${TX.hex}"` }
        })
        const r = await c.woc.getTx(TX.txid)
        expect(r.ok).toBe(true)
        expect(c.sleeps.slice(0, 2)).toEqual([1000, 2000])
        const c2 = clocked(() => {
            throw new TypeError("down")
        })
        const r2 = await c2.woc.getTx(TX.txid)
        expect(!r2.ok && r2.error.code).toBe("NETWORK")
        expect(c2.calls).toHaveLength(5)
        expect(c2.sleeps.filter((s) => s >= 1000)).toEqual([1000, 2000, 4000, 8000])
        const c3 = clocked(() => ({ status: 429, body: "" }))
        const r3 = await c3.woc.getTx(TX.txid)
        expect(!r3.ok && r3.error.code).toBe("RATE_LIMITED")
        expect(c3.calls).toHaveLength(5)
    })

    it("maps WoC answers (hex, spent, status, proof, header, tip)", async () => {
        const proofs = [{ ...(F.txs[1]!.wocProofTsc[0] as object), target: "ee".repeat(32) }, F.txs[1]!.wocProofTsc[0]]
        const c = clocked((url) => {
            if (url.endsWith(`/tx/${TX.txid}/hex`)) return { status: 200, body: TX.hex + "\n" }
            if (url.endsWith("/1/spent"))
                return { status: 200, body: { txid: "AA".repeat(32), vin: 2, status: "confirmed" } }
            if (url.endsWith("/0/spent")) return { status: 404, body: "Not Found" }
            if (url.endsWith("/2/spent")) return { status: 400, body: "bad" }
            if (url.endsWith("/3/spent")) return { status: 500, body: "err" }
            if (url.endsWith(`/tx/hash/${TX.txid}`)) return { status: 200, body: TX.wocStatus }
            if (url.endsWith(`/tx/${TX.txid}/proof/tsc`)) return { status: 200, body: proofs }
            if (url.endsWith(`/tx/${F.txs[0]!.txid}/proof/tsc`)) return { status: 200, body: "null" }
            if (url.endsWith(`/block/${F.block.hash}/header`)) return { status: 200, body: F.block.wocHeader }
            if (url.endsWith(`/block/${F.nextBlock.hash}/header`))
                return { status: 200, body: { ...F.nextBlock.wocHeader, nonce: 0 } }
            if (url.endsWith("/chain/info")) return { status: 200, body: { blocks: 7, bestblockhash: F.block.hash } }
            return { status: 404, body: "" }
        })
        const w = c.woc
        expect((await w.getTx(TX.txid)).ok).toBe(true)
        expect(await w.getSpent(TX.txid, 1)).toEqual({
            ok: true,
            value: { spent: true, txid: "aa".repeat(32), vin: 2, status: "confirmed" },
        })
        expect(await w.getSpent(TX.txid, 0)).toEqual({ ok: true, value: { spent: false } })
        const s2 = await w.getSpent(TX.txid, 2)
        expect(!s2.ok && s2.error.code).toBe("NOT_FOUND")
        const s3 = await w.getSpent(TX.txid, 3)
        expect(!s3.ok && s3.error.code).toBe("UPSTREAM")
        const st = await w.getTxStatus(TX.txid)
        expect(st.ok && st.value.blockHash).toBe(F.block.hash)
        expect(st.ok && st.value.blockHeight).toBe(1762100)
        const p1 = await w.getProof(TX.txid, F.block.hash)
        expect(p1.ok && p1.value.target).toBe(F.block.hash)
        const p2 = await w.getProof(TX.txid)
        expect(p2.ok && p2.value.target).toBe("ee".repeat(32))
        const p3 = await w.getProof(F.txs[0]!.txid)
        expect(!p3.ok && p3.error.code).toBe("NOT_FOUND")
        const h = await w.getHeader(F.block.hash)
        expect(h.ok && toHex(h.value.raw)).toBe(F.block.raw)
        expect(h.ok && h.value.source).toBe("woc")
        const hBad = await w.getHeader(F.nextBlock.hash)
        expect(!hBad.ok && hBad.error.code).toBe("BAD_RESPONSE")
        const nf = await w.getHeader("12".repeat(32))
        expect(!nf.ok && nf.error.code).toBe("NOT_FOUND")
        expect(await w.getChainTip()).toEqual({ ok: true, value: { height: 7, hash: F.block.hash } })
    })

    it("cross-check is cached per block hash and sends only the hash", async () => {
        const c = clocked(() => ({ status: 200, body: F.block.wocHeader }))
        // Type-level: the WoC cross-check plugs into status determination as documented.
        const cc: StatusInput["crossCheck"] = (h) => c.woc.crossCheckHeader(h)
        expect(typeof cc).toBe("function")
        const a = await c.woc.crossCheckHeader(F.block.hash)
        const b = await c.woc.crossCheckHeader(F.block.hash.toUpperCase())
        expect(a).toEqual(b)
        expect(a.ok && a.value).toEqual({
            hash: F.block.hash,
            height: 1762100,
            merkleRoot: F.block.wocHeader["merkleroot"],
        })
        expect(c.calls).toHaveLength(1)
        expect(c.calls[0]!.url).toBe(`https://api.whatsonchain.com/v1/bsv/test/block/${F.block.hash}/header`)
        expect(c.calls[0]!.init.body).toBeUndefined()
    })
})

describe("WocClient abort signal (abandoned reads leave the serial queue)", () => {
    /** fetch that hangs until its signal aborts (then rejects like the platform fetch). */
    function hangingFetch(answer: (url: string) => { status: number; body: unknown } | null) {
        const calls: Array<{ url: string; init: RequestInitLike }> = []
        const fetch: FetchLike = (url, init) => {
            calls.push({ url, init })
            const a = answer(url)
            if (a !== null) {
                const text = typeof a.body === "string" ? a.body : JSON.stringify(a.body)
                return Promise.resolve({ status: a.status, text: async () => text })
            }
            return new Promise((_, reject) => {
                init.signal?.addEventListener(
                    "abort",
                    () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
                    { once: true },
                )
            })
        }
        return { fetch, calls }
    }

    it("an aborted read resolves at once, cancels its request, and queued abandoned reads never hit WoC", async () => {
        let hang = true
        const f = hangingFetch(() => (hang ? null : { status: 200, body: TX.hex }))
        let clock = 0
        const woc = new WocClient({
            fetch: f.fetch,
            timeoutMs: 600_000,
            now: () => clock,
            sleep: async (ms) => void (clock += ms),
        })
        const ctrls = [new AbortController(), new AbortController(), new AbortController()]
        const pending = ctrls.map((c) => woc.getTx(TX.txid, { signal: c.signal }))
        await new Promise((r) => setTimeout(r, 0))
        expect(f.calls).toHaveLength(1) // only the head of the queue is in flight
        for (const c of ctrls) c.abort()
        const rs = await Promise.all(pending)
        for (const r of rs) {
            expect(!r.ok && r.error.code).toBe("TIMEOUT")
            expect(!r.ok && r.error.message).toBe(ABANDONED_MESSAGE)
        }
        expect(f.calls[0]!.init.signal?.aborted).toBe(true)
        // A later read is served right away; the abandoned queued reads never reached WoC.
        hang = false
        const next = await woc.getTx(TX.txid)
        expect(next.ok).toBe(true)
        expect(f.calls).toHaveLength(2)
        // The abandoned reads took no rate slots: only one 500 ms gap before the next start.
        expect(clock).toBeLessThanOrEqual(500)
    })

    it("an already-aborted signal sends nothing; abort during the backoff stops the retries", async () => {
        const f = hangingFetch(() => null)
        const woc = new WocClient({ fetch: f.fetch, sleep: async () => undefined })
        const pre = new AbortController()
        pre.abort()
        const r0 = await woc.getSpent(TX.txid, 1, { signal: pre.signal })
        expect(!r0.ok && r0.error.message).toBe(ABANDONED_MESSAGE)
        expect(f.calls).toHaveLength(0)

        // TypeError → backoff sleep (which never ends by itself); aborting stops it.
        const calls: string[] = []
        const sleeps: number[] = []
        const flaky = new WocClient({
            fetch: async (url) => {
                calls.push(url)
                throw new TypeError("Failed to fetch")
            },
            minIntervalMs: 0,
            sleep: (ms) => {
                sleeps.push(ms)
                return new Promise<void>(() => undefined)
            },
        })
        const c = new AbortController()
        const p = flaky.getTxStatus(TX.txid, { signal: c.signal })
        await new Promise((r) => setTimeout(r, 0))
        expect(calls).toHaveLength(1)
        expect(sleeps).toEqual([WOC_BACKOFF_MS[0]])
        c.abort()
        const r = await p
        expect(!r.ok && r.error.message).toBe(ABANDONED_MESSAGE)
        await new Promise((r2) => setTimeout(r2, 0))
        expect(calls).toHaveLength(1)
    })

    it("every ChainReader is assignable to AbortableChainReader; reads without options are unchanged", async () => {
        const plain: ChainReader = new WocClient({
            fetch: hangingFetch(() => ({ status: 200, body: TX.hex })).fetch,
            sleep: async () => undefined,
        })
        const abortable: AbortableChainReader = plain
        expect((await abortable.getTx(TX.txid, {})).ok).toBe(true)
    })
})

describe("FallbackChainReader (SPEC §7.5)", () => {
    const err = (code: ChainError["code"], httpStatus?: number): ChainError => ({
        code,
        message: code,
        source: "relay",
        ...(httpStatus ? { httpStatus } : {}),
    })

    function reader(result: { ok: false; error: ChainError } | { ok: true; value: Uint8Array }): ChainReader {
        const fail = async () => result as never
        return { getTx: fail, getSpent: fail, getTxStatus: fail, getProof: fail, getHeader: fail }
    }
    const wocOk = reader({ ok: true, value: Uint8Array.of(7) })

    it("falls back only on TypeError / 5xx / 429 (and timeouts), never in mock builds", async () => {
        expect(shouldFallBackToWoc(err("NETWORK"))).toBe(true)
        expect(shouldFallBackToWoc(err("TIMEOUT"))).toBe(true)
        expect(shouldFallBackToWoc(err("SERVER_ERROR", 500))).toBe(true)
        expect(shouldFallBackToWoc(err("UPSTREAM", 502))).toBe(true)
        expect(shouldFallBackToWoc(err("RATE_LIMITED", 429))).toBe(true)
        expect(shouldFallBackToWoc(err("NOT_FOUND", 404))).toBe(false)
        expect(shouldFallBackToWoc(err("BAD_RESPONSE"))).toBe(false)

        const events: string[] = []
        const fb = new FallbackChainReader(reader({ ok: false, error: err("NETWORK") }), wocOk, {
            network: "test",
            onFallback: (m) => events.push(m),
        })
        expect(fb.fallbackUsed).toBe(false)
        const r = await fb.getTx(TX.txid)
        expect(r.ok).toBe(true)
        expect(fb.fallbackUsed).toBe(true)
        expect(events).toEqual(["getTx"])

        const nf = new FallbackChainReader(reader({ ok: false, error: err("NOT_FOUND", 404) }), wocOk, {
            network: "test",
        })
        const r2 = await nf.getTx(TX.txid)
        expect(!r2.ok && r2.error.code).toBe("NOT_FOUND")
        expect(nf.fallbackUsed).toBe(false)

        const mock = new FallbackChainReader(reader({ ok: false, error: err("NETWORK") }), wocOk, { network: "mock" })
        const r3 = await mock.getTx(TX.txid)
        expect(!r3.ok && r3.error.code).toBe("NETWORK")

        const none = new FallbackChainReader(reader({ ok: false, error: err("NETWORK") }), null, { network: "test" })
        expect((await none.getSpent(TX.txid, 1)).ok).toBe(false)

        // The fallback was attempted (onFallback) but WoC failed too: not "served by WoC".
        const tried: string[] = []
        const bothDown = new FallbackChainReader(
            reader({ ok: false, error: err("NETWORK") }),
            reader({ ok: false, error: { ...err("NETWORK"), source: "woc" } }),
            {
                network: "test",
                onFallback: (m) => tried.push(m),
            },
        )
        expect((await bothDown.getTx(TX.txid)).ok).toBe(false)
        expect(tried).toEqual(["getTx"])
        expect(bothDown.fallbackUsed).toBe(false)

        const all = new FallbackChainReader(reader({ ok: false, error: err("SERVER_ERROR", 503) }), wocOk, {
            network: "test",
        })
        expect((await all.getSpent(TX.txid, 1)).ok).toBe(true)
        expect((await all.getTxStatus(TX.txid)).ok).toBe(true)
        expect((await all.getProof(TX.txid, null)).ok).toBe(true)
        expect((await all.getHeader(F.block.hash)).ok).toBe(true)
    })
})
