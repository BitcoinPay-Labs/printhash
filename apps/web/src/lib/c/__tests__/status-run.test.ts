import {
    type ChainReader,
    type ChainResult,
    type CrossCheckHeader,
    encodeDoc,
    type FetchLike,
    Locale,
    RelayClient,
    type SpvFetchResult,
    toHex,
    WocClient,
} from "@printhash/bsc"
import { afterEach, describe, expect, it, vi } from "vitest"

import { COUNTERPARTY, ISSUER } from "#lib/contract/__tests__/fixtures.js"
import { ContractReader, STAGE_GUARD_MARGIN_MS, NETWORK_STAGE_TIMEOUT_MS as STAGE_MS } from "#lib/contract-reader.js"

import { completeDraft } from "../../__tests__/draft-fixtures.js"
import { FakeRelay } from "../../__tests__/fake-relay.js"
import { buildDocDraft, PLACEHOLDER_ANCHOR, withAnchor } from "../../new/draft.js"
import { INITIAL_SEND_STATE, sendContract } from "../../new/submit-contract.js"
import {
    crossCheckWithTimeout,
    type LoadStage,
    runStatus,
    StagedReader,
    unavailableReport,
    withChainTimeout,
} from "../status-run.js"

const ID = "c3".repeat(32)

function never<T>(): Promise<T> {
    return new Promise<T>(() => undefined)
}

const notFound = <T>(): Promise<ChainResult<T>> =>
    Promise.resolve({ ok: false, error: { code: "NOT_FOUND", message: "nf", source: "relay" } })

function reader(over: Partial<ChainReader> = {}): ChainReader {
    return {
        getTx: () => notFound(),
        getSpent: () => notFound(),
        getTxStatus: () => notFound(),
        getProof: () => notFound(),
        getHeader: () => notFound(),
        ...over,
    }
}

describe("withChainTimeout", () => {
    it("turns a hanging call into TIMEOUT and a rejection into NETWORK", async () => {
        const t = await withChainTimeout(never<ChainResult<number>>(), 10)
        expect(t).toMatchObject({ ok: false, error: { code: "TIMEOUT" } })
        const n = await withChainTimeout(Promise.reject(new TypeError("boom")), 1000)
        expect(n).toMatchObject({ ok: false, error: { code: "NETWORK" } })
        const ok = await withChainTimeout(Promise.resolve({ ok: true as const, value: 7 }), 1000)
        expect(ok).toEqual({ ok: true, value: 7 })
    })
})

describe("StagedReader", () => {
    it("reports fetch → decrypt → verify and mirrors fallbackUsed", async () => {
        const stages: LoadStage[] = []
        const inner = Object.assign(
            reader({
                getTx: async () => ({ ok: true, value: new Uint8Array([1]) }),
                getSpent: async () => ({ ok: true, value: { spent: false } }),
            }),
            { fallbackUsed: true },
        )
        const r = new StagedReader(inner, ID, (s) => stages.push(s))
        await r.getTx(ID)
        await r.getSpent(ID, 1)
        await r.getTx("d4".repeat(32))
        expect(stages).toEqual(["fetch", "decrypt", "verify"])
        expect(r.fallbackUsed).toBe(true)
        expect(new StagedReader(reader(), ID).fallbackUsed).toBe(false)
    })

    it("does not report decrypt when the Tx1 fetch fails", async () => {
        const stages: LoadStage[] = []
        await new StagedReader(reader(), ID, (s) => stages.push(s)).getTx(ID)
        expect(stages).toEqual(["fetch"])
    })
})

describe("crossCheckWithTimeout", () => {
    it("maps a hang or a throw to an unreachable result (→ RELAY_ONLY), passes null through", async () => {
        expect(crossCheckWithTimeout(null)).toBeNull()
        const hang = crossCheckWithTimeout(() => never<SpvFetchResult<CrossCheckHeader>>(), 10)
        expect(await hang?.("aa".repeat(32))).toMatchObject({ ok: false, error: { code: "TIMEOUT" } })
        const boom = crossCheckWithTimeout(() => Promise.reject(new Error("x")), 1000)
        expect(await boom?.("aa".repeat(32))).toMatchObject({ ok: false, error: { code: "NETWORK" } })
    })
})

describe("runStatus", () => {
    it("never stays loading: a hanging relay yields UNAVAILABLE within the stage timeout", async () => {
        const r = await runStatus({
            id: ID,
            priv: COUNTERPARTY.priv,
            reader: reader({ getTx: () => never() }),
            network: "mock",
            crossCheck: null,
            timeoutMs: 20,
        })
        expect(r.status).toBe("UNAVAILABLE")
    })

    it("maps 404 to NOT_FOUND and malformed ids to BAD_ID", async () => {
        expect(
            (await runStatus({ id: ID, priv: COUNTERPARTY.priv, reader: reader(), network: "mock", crossCheck: null }))
                .status,
        ).toBe("NOT_FOUND")
        expect(
            (
                await runStatus({
                    id: "zz",
                    priv: COUNTERPARTY.priv,
                    reader: reader(),
                    network: "mock",
                    crossCheck: null,
                })
            ).status,
        ).toBe("BAD_ID")
    })

    it("unavailableReport has the StatusReport shape", () => {
        expect(unavailableReport(ID)).toMatchObject({ status: "UNAVAILABLE", id: ID, role: null, warnings: [] })
    })
})

// WEB-5: リレーが固まっても /c は WoC に切り替える（§7.5）

const NOW = 1_790_000_000
const RELAY_URL = "http://relay.test"
const WOC_URL = "https://api.whatsonchain.com/v1/bsv/test"

async function createdTx1(): Promise<{ txid: string; raw: Uint8Array }> {
    const relay = new FakeRelay({ now: () => NOW })
    const built = buildDocDraft(completeDraft(), {
        issuerPub33: ISSUER.pub33,
        counterpartyPub33: COUNTERPARTY.pub33,
        locale: Locale.Ja,
        createdAt: NOW - 100,
    })
    if (!built.ok) throw new Error("build failed")
    const reviewed = encodeDoc(withAnchor(built.value, PLACEHOLDER_ANCHOR))
    if (!reviewed.ok) throw new Error("encode failed")
    const out = await sendContract({
        relay: relay.client(),
        issuerPriv: ISSUER.priv,
        docDraft: built.value,
        reviewedDocBytes: reviewed.value,
        state: INITIAL_SEND_STATE,
        now: () => NOW,
        resend: { sleep: async () => undefined },
    })
    if (!out.ok) throw new Error("send failed")
    return { txid: out.submitted.txid, raw: relay.txs.get(out.submitted.txid) as Uint8Array }
}

/* リレーはつながるが答えない。WoC は 50 ms 後に答える */
function hungRelayWithWoc(tx: { txid: string; raw: Uint8Array }, woc: { fail?: boolean } = {}): FetchLike {
    return async (url) => {
        if (url.startsWith(RELAY_URL)) return new Promise(() => undefined)
        await new Promise((r) => setTimeout(r, 50))
        const path = url.slice(WOC_URL.length)
        const text = (body: unknown) => (typeof body === "string" ? body : JSON.stringify(body))
        if (woc.fail) return { status: 503, text: async () => "down" }
        if (path === `/tx/${tx.txid}/hex`) return { status: 200, text: async () => text(toHex(tx.raw)) }
        if (path === `/tx/${tx.txid}/1/spent`) return { status: 404, text: async () => "" }
        if (path === `/tx/hash/${tx.txid}`)
            return { status: 200, text: async () => text({ txid: tx.txid, confirmations: 0 }) }
        return { status: 404, text: async () => "" }
    }
}

async function settle<T>(p: Promise<T>, maxMs: number): Promise<T> {
    let done = false
    void p.finally(() => (done = true))
    for (let t = 0; t < maxMs && !done; t += 1000) await vi.advanceTimersByTimeAsync(1000)
    return p
}

afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.resetModules()
})

describe("/c reader: each source has its own 20 s (WEB-5, §7.5)", () => {
    it("serves the WoC answer within the stage guard when the relay hangs (production wiring)", async () => {
        const tx = await createdTx1()
        vi.useFakeTimers()
        // リレーはページと同じオリジン。ネットワークはビルド時の PUBLIC_PRINTHASH_NETWORK
        vi.stubGlobal("window", { location: { origin: RELAY_URL } })
        vi.stubEnv("PUBLIC_PRINTHASH_NETWORK", "test")
        vi.stubGlobal("fetch", hungRelayWithWoc(tx))
        vi.resetModules()
        const { contractChainReader } = await import("#lib/chain-clients.js")
        const banner: string[] = []
        const reader = contractChainReader((method) => banner.push(method))
        const staged = new StagedReader(reader, tx.txid)
        const p = staged.getTx(tx.txid)
        const r = await settle(p, 2 * STAGE_MS + 5_000)
        expect(r.ok).toBe(true)
        expect(staged.fallbackUsed).toBe(true)
        expect(banner).toEqual(["getTx"])
    })

    it("runStatus decrypts the contract read from WoC (PENDING + WOC_FALLBACK), not UNAVAILABLE", async () => {
        const tx = await createdTx1()
        vi.useFakeTimers()
        const fetch = hungRelayWithWoc(tx)
        const reader = new ContractReader(new RelayClient({ baseUrl: RELAY_URL, fetch }), new WocClient({ fetch }), {
            network: "test",
        })
        const p = runStatus({
            id: tx.txid,
            priv: COUNTERPARTY.priv,
            reader,
            network: "test",
            crossCheck: null,
            now: () => NOW,
        })
        const r = await settle(p, 10 * STAGE_MS)
        expect(r.status).toBe("PENDING")
        expect(r.warnings.map((w) => w.code)).toContain("WOC_FALLBACK")
    })

    it("does not report a fallback (banner) when WoC failed too, and gives up within relay + WoC budgets", async () => {
        const tx = await createdTx1()
        vi.useFakeTimers()
        const fetch = hungRelayWithWoc(tx, { fail: true })
        const banner: string[] = []
        const reader = new ContractReader(
            new RelayClient({ baseUrl: RELAY_URL, fetch }),
            new WocClient({ fetch, backoffMs: [] }),
            {
                network: "test",
                onFallback: (m) => banner.push(m),
            },
        )
        expect(reader.budgetMs).toBe(2 * STAGE_MS + STAGE_GUARD_MARGIN_MS)
        const staged = new StagedReader(reader, tx.txid)
        const r = await settle(staged.getTx(tx.txid), 2 * STAGE_MS + 5_000)
        expect(r.ok).toBe(false)
        expect(reader.fallbackUsed).toBe(false)
        expect(staged.fallbackUsed).toBe(false)
        expect(banner).toEqual([])
    })

    it("a WoC read abandoned at its 20 s box is cancelled and leaves the WoC queue (the next read is not delayed)", async () => {
        const tx = await createdTx1()
        vi.useFakeTimers()
        const wocCalls: string[] = []
        let aborted = 0
        const fetch: FetchLike = async (url, init) => {
            if (url.startsWith(RELAY_URL)) throw new TypeError("relay down")
            const path = url.slice(WOC_URL.length)
            wocCalls.push(path)
            if (path === `/tx/${tx.txid}/hex`) {
                // 遅い WoC。止めない限り 2 分後にしか答えない
                return new Promise((resolve, reject) => {
                    const timer = setTimeout(() => resolve({ status: 200, text: async () => toHex(tx.raw) }), 120_000)
                    init.signal?.addEventListener("abort", () => {
                        aborted++
                        clearTimeout(timer)
                        reject(Object.assign(new Error("aborted"), { name: "AbortError" }))
                    })
                })
            }
            if (path === `/tx/${tx.txid}/1/spent`) return { status: 404, text: async () => "" }
            return { status: 404, text: async () => "" }
        }
        const reader = new ContractReader(
            new RelayClient({ baseUrl: RELAY_URL, fetch }),
            new WocClient({ fetch, timeoutMs: 180_000 }),
            { network: "test" },
        )
        const first = await settle(reader.getTx(tx.txid), STAGE_MS + 2_000)
        expect(first).toMatchObject({ ok: false, error: { code: "TIMEOUT", source: "woc" } })
        expect(aborted).toBe(1)
        // 次の読み取りは、捨てた読み取りの後ろで待たずにすぐ WoC が答える
        const t0 = Date.now()
        const spent = await settle(reader.getSpent(tx.txid, 1), STAGE_MS + 2_000)
        expect(spent).toEqual({ ok: true, value: { spent: false } })
        expect(Date.now() - t0).toBeLessThan(5_000)
        expect(reader.fallbackUsed).toBe(true)
        expect(wocCalls).toEqual([`/tx/${tx.txid}/hex`, `/tx/${tx.txid}/1/spent`])
    })

    it("never falls back in mock builds (budget = relay only)", async () => {
        const down = <T>(): Promise<ChainResult<T>> =>
            Promise.resolve({ ok: false, error: { code: "NETWORK", message: "down", source: "relay" } })
        const woc = reader({ getTx: async () => ({ ok: true, value: new Uint8Array([1]) }) })
        const reader1 = new ContractReader(reader({ getTx: () => down() }), woc, { network: "mock" })
        expect(reader1.budgetMs).toBe(STAGE_MS + STAGE_GUARD_MARGIN_MS)
        expect((await reader1.getTx(ID)).ok).toBe(false)
        expect(reader1.fallbackUsed).toBe(false)
        // testnet で同じリレーの失敗なら、WoC が答えて帯が出る
        const banner: string[] = []
        const reader2 = new ContractReader(reader({ getTx: () => down() }), woc, {
            network: "test",
            onFallback: (m) => banner.push(m),
        })
        expect((await reader2.getTx(ID)).ok).toBe(true)
        expect(reader2.fallbackUsed).toBe(true)
        expect(banner).toEqual(["getTx"])
    })
})
