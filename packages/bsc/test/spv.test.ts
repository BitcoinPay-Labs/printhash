import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
    BLOCK_HEADER_BYTES,
    blockHashHex,
    type CrossCheckHeader,
    checkHeaderPow,
    foldTscProof,
    fromHex,
    type InclusionDeps,
    isCanonicalBits,
    merkleRootHex,
    POW_LIMIT_BITS,
    parseBlockHeader,
    parseTscProof,
    powLimitTarget,
    reverseBytes,
    type SpvHeader,
    serializeBlockHeader,
    type TscProof,
    targetFromBits,
    toHex,
    verifyInclusion,
    wocHeaderToRaw,
} from "../src/index"
import { merkleRootOf, mineBlock, tscProofFor } from "./sim"

const here = dirname(fileURLToPath(import.meta.url))
interface FixtureBlock {
    hash: string
    height: number
    raw: string
    nextblockhash: string | null
    wocHeader: Record<string, unknown>
}
const F = JSON.parse(readFileSync(join(here, "fixtures/woc-testnet-1762100.json"), "utf8")) as {
    blockTxids: string[]
    block: FixtureBlock
    nextBlock: FixtureBlock
    txs: Array<{ txid: string; index: number; hex: string; wocProofTsc: unknown[] }>
}

const raw0 = fromHex(F.block.raw)!
const raw1 = fromHex(F.nextBlock.raw)!
const proof10 = parseTscProof(F.txs[0]!.wocProofTsc[0])!
const proof3 = parseTscProof(F.txs[1]!.wocProofTsc[0])!

function relayHeader(b: FixtureBlock, raw = fromHex(b.raw)!): SpvHeader {
    return { hash: b.hash, height: b.height, raw, nextBlockHash: b.nextblockhash, source: "relay" }
}

function wocView(b: FixtureBlock): CrossCheckHeader {
    return { hash: b.hash, height: b.height, merkleRoot: String(b.wocHeader["merkleroot"]) }
}

function deps(
    over: Partial<InclusionDeps> = {},
    headers: SpvHeader[] = [relayHeader(F.block), relayHeader(F.nextBlock)],
): InclusionDeps {
    return {
        network: "test",
        getHeader: async (h) => {
            const x = headers.find((y) => y.hash === h)
            return x ? { ok: true, value: x } : { ok: false, error: { code: "NOT_FOUND", message: "unknown" } }
        },
        crossCheck: async (h) => {
            const b = [F.block, F.nextBlock].find((y) => y.hash === h)
            return b ? { ok: true, value: wocView(b) } : { ok: false, error: { code: "NOT_FOUND", message: "unknown" } }
        },
        ...over,
    }
}

describe("80-byte headers (vendored from anchorchain, MIT)", () => {
    it("parses, re-serialises and hashes real testnet headers", () => {
        for (const b of [F.block, F.nextBlock]) {
            const raw = fromHex(b.raw)!
            expect(raw.length).toBe(BLOCK_HEADER_BYTES)
            const h = parseBlockHeader(raw)!
            expect(toHex(serializeBlockHeader(h))).toBe(b.raw)
            expect(blockHashHex(raw)).toBe(b.hash)
            expect(h.time).toBe(b.wocHeader["time"])
            expect(h.nonce).toBe(b.wocHeader["nonce"])
            expect(h.bits).toBe(parseInt(String(b.wocHeader["bits"]), 16))
            expect(toHex(reverseBytes(h.merkleRoot))).toBe(b.wocHeader["merkleroot"])
        }
        expect(toHex(reverseBytes(parseBlockHeader(raw1)!.prevHash))).toBe(F.block.hash)
        expect(parseBlockHeader(raw0.slice(1))).toBeNull()
    })

    it("rebuilds the raw header from WoC JSON (SPEC §7.2.2(5)) and verifies the hash", () => {
        const r = wocHeaderToRaw(F.block.wocHeader)
        expect(r.ok).toBe(true)
        if (r.ok) {
            expect(toHex(r.value.raw)).toBe(F.block.raw)
            expect(r.value.nextBlockHash).toBe(F.nextBlock.hash)
            expect(r.value.height).toBe(1762100)
        }
        const bad = wocHeaderToRaw({ ...F.block.wocHeader, nonce: 1 })
        expect(bad.ok).toBe(false)
        expect(wocHeaderToRaw({ ...F.block.wocHeader, bits: "zz" }).ok).toBe(false)
        expect(wocHeaderToRaw(null).ok).toBe(false)
    })

    it("compact targets, canonical bits and the build-time powLimit", () => {
        expect(POW_LIMIT_BITS.test).toBe(0x1d00ffff)
        expect(POW_LIMIT_BITS.mock).toBe(0x207fffff)
        expect(powLimitTarget("test")).toBe(0xffffn << (8n * 26n))
        expect(powLimitTarget("mock")).toBe(0x7fffffn << (8n * 29n))
        expect(targetFromBits(0x1c0e066b)).toBe(0x0e066bn << (8n * 25n))
        expect(targetFromBits(0x03123456)).toBe(0x123456n)
        expect(targetFromBits(0x02123456)).toBe(0x1234n)
        expect(isCanonicalBits(0x1d00ffff)).toBe(true)
        expect(isCanonicalBits(0x1d000000)).toBe(false) // zero mantissa
        expect(isCanonicalBits(0x1d800001)).toBe(false) // sign bit
        expect(isCanonicalBits(-1)).toBe(false)
    })

    it("PoW checks: real headers pass on test, regtest headers exceed the testnet powLimit", () => {
        expect(checkHeaderPow(raw0, "test")).toBeNull()
        expect(checkHeaderPow(raw1, "test")).toBeNull()
        const h = parseBlockHeader(raw0)!
        // Tampering with the nonce breaks the PoW (hash > target) with overwhelming probability.
        expect(checkHeaderPow(serializeBlockHeader({ ...h, nonce: (h.nonce + 1) >>> 0 }), "test")).toBe(
            "INSUFFICIENT_POW",
        )
        expect(checkHeaderPow(serializeBlockHeader({ ...h, bits: 0x1d800001 }), "test")).toBe("BAD_BITS")
        expect(checkHeaderPow(serializeBlockHeader({ ...h, bits: 0x1d000000 }), "test")).toBe("BAD_BITS")
        expect(checkHeaderPow(serializeBlockHeader({ ...h, bits: 0x1e00ffff }), "test")).toBe("ABOVE_POW_LIMIT")
        const mock = mineBlock({ prevHash: F.block.hash, txids: [F.txs[0]!.txid], height: 1, time: 1_700_000_000 })
        expect(checkHeaderPow(mock.raw, "mock")).toBeNull()
        expect(checkHeaderPow(mock.raw, "test")).toBe("ABOVE_POW_LIMIT")
        expect(checkHeaderPow(raw0.slice(0, 79), "test")).toBe("BAD_LENGTH")
    })
})

describe("TSC Merkle fold (SPEC §7.3 step 1)", () => {
    it('real proofs (with "*" on left positions) fold to the header Merkle root', () => {
        const root = toHex(reverseBytes(parseBlockHeader(raw0)!.merkleRoot))
        expect(proof10.nodes.filter((n) => n === "*")).toHaveLength(2)
        for (const [t, p] of [
            [F.txs[0]!, proof10],
            [F.txs[1]!, proof3],
        ] as const) {
            const r = foldTscProof(t.txid, p)
            expect(r.ok).toBe(true)
            if (r.ok) expect(merkleRootHex(r.value)).toBe(root)
        }
        // Our own tree builder agrees with WoC for the whole block.
        expect(toHex(reverseBytes(merkleRootOf(F.blockTxids)))).toBe(root)
        for (const i of [0, 3, 9, 10]) {
            const p = tscProofFor(F.blockTxids, i, F.block.hash)
            const r = foldTscProof(F.blockTxids[i]!, p)
            expect(r.ok && merkleRootHex(r.value)).toBe(root)
        }
        expect(tscProofFor(F.blockTxids, 10, F.block.hash).nodes).toEqual(proof10.nodes)
    })

    it('enforces the "*" rule, txid equality and index range', () => {
        const t = F.txs[1]!.txid
        const star = { ...proof3, nodes: ["*", ...proof3.nodes.slice(1)] }
        const r1 = foldTscProof(t, star)
        expect(!r1.ok && r1.error.code).toBe("BAD_STAR") // index 3 → bit0 = 1 (right-hand)
        const r2 = foldTscProof(F.txs[0]!.txid, proof3)
        expect(!r2.ok && r2.error.code).toBe("TXID_MISMATCH")
        const r3 = foldTscProof(t, { ...proof3, index: 16 })
        expect(!r3.ok && r3.error.code).toBe("INDEX_OUT_OF_RANGE")
        const r4 = foldTscProof(t, { ...proof3, index: 2 })
        expect(r4.ok).toBe(true) // folds, but to a different root
        if (r4.ok) expect(merkleRootHex(r4.value)).not.toBe(String(F.block.wocHeader["merkleroot"]))
    })

    it("validates the TSC JSON shape", () => {
        expect(parseTscProof({ ...proof3, nodes: ["zz"] })).toBeNull()
        expect(parseTscProof({ ...proof3, index: -1 })).toBeNull()
        expect(parseTscProof({ ...proof3, index: 1.5 })).toBeNull()
        expect(parseTscProof({ ...proof3, target: "x" })).toBeNull()
        expect(parseTscProof({ ...proof3, nodes: new Array(65).fill("*") })).toBeNull()
        expect(parseTscProof([proof3])).toBeNull()
        const upper = parseTscProof({ ...proof3, txOrId: proof3.txOrId.toUpperCase() })
        expect(upper?.txOrId).toBe(proof3.txOrId)
    })
})

describe("verifyInclusion (SPEC §7.3)", () => {
    it("CONFIRMED_2SRC on real testnet data with the WoC cross-check", async () => {
        for (const [t, p] of [
            [F.txs[0]!, proof10],
            [F.txs[1]!, proof3],
        ] as const) {
            const r = await verifyInclusion(t.txid, p, deps())
            expect(r.inclusion).toBe("CONFIRMED_2SRC")
            expect(r.height).toBe(1762100)
            expect(r.blockHash).toBe(F.block.hash)
            expect(r.blockTime).toBe(F.block.wocHeader["time"])
            expect(r.problem).toBeNull()
        }
    })

    it("RELAY_ONLY when WoC is unreachable, rate-limited or not configured", async () => {
        for (const code of ["NETWORK", "TIMEOUT", "RATE_LIMITED", "SERVER_ERROR"]) {
            const r = await verifyInclusion(
                F.txs[0]!.txid,
                proof10,
                deps({ crossCheck: async () => ({ ok: false, error: { code, message: code } }) }),
            )
            expect(r.inclusion, code).toBe("RELAY_ONLY")
            expect(r.problem).toBe("WOC_UNREACHABLE")
            expect(r.height).toBe(1762100)
        }
        const thrown = await verifyInclusion(
            F.txs[0]!.txid,
            proof10,
            deps({
                crossCheck: async () => {
                    throw new TypeError("x")
                },
            }),
        )
        expect(thrown.inclusion).toBe("RELAY_ONLY")
        const none = await verifyInclusion(F.txs[0]!.txid, proof10, deps({ crossCheck: null }))
        expect(none.inclusion).toBe("RELAY_ONLY")
        expect(none.problem).toBe("WOC_SKIPPED")
    })

    it("RELAY_ONLY (single source) when the header itself came from WoC", async () => {
        const r = await verifyInclusion(
            F.txs[0]!.txid,
            proof10,
            deps({}, [
                { ...relayHeader(F.block), source: "woc" },
                { ...relayHeader(F.nextBlock), source: "woc" },
            ]),
        )
        expect(r.inclusion).toBe("RELAY_ONLY")
        expect(r.problem).toBe("SINGLE_SOURCE")
    })

    it("FAILED on any mismatch", async () => {
        const t = F.txs[0]!.txid
        const wocMismatch = async (over: Partial<CrossCheckHeader>) =>
            verifyInclusion(
                t,
                proof10,
                deps({ crossCheck: async () => ({ ok: true, value: { ...wocView(F.block), ...over } }) }),
            )
        expect((await wocMismatch({ height: 1762101 })).problem).toBe("WOC_MISMATCH")
        expect((await wocMismatch({ merkleRoot: "00".repeat(32) })).inclusion).toBe("FAILED")
        expect((await wocMismatch({ hash: F.nextBlock.hash })).inclusion).toBe("FAILED")
        const notFound = await verifyInclusion(
            t,
            proof10,
            deps({ crossCheck: async () => ({ ok: false, error: { code: "NOT_FOUND", message: "" } }) }),
        )
        expect(notFound.inclusion).toBe("FAILED")

        // Merkle root mismatch: proof for another block's tx.
        const wrongNode = { ...proof10, nodes: [...proof10.nodes.slice(0, 3), "00".repeat(32)] }
        const r1 = await verifyInclusion(t, wrongNode, deps())
        expect(r1.inclusion).toBe("FAILED")
        expect(r1.problem).toBe("MERKLE_ROOT_MISMATCH")
        expect(r1.blockTime).toBeNull()

        // Header raw that does not hash to the target.
        const h0 = parseBlockHeader(raw0)!
        const lying = { ...relayHeader(F.block), raw: serializeBlockHeader({ ...h0, time: h0.time + 1 }) }
        const r2 = await verifyInclusion(t, proof10, deps({}, [lying, relayHeader(F.nextBlock)]))
        expect(r2.problem).toBe("HEADER_MISMATCH")

        // Next header that does not link / wrong height / bad PoW.
        const h1 = parseBlockHeader(raw1)!
        const unlinkedRaw = serializeBlockHeader({ ...h1, prevHash: new Uint8Array(32) })
        const unlinked = {
            hash: blockHashHex(unlinkedRaw),
            height: F.nextBlock.height,
            raw: unlinkedRaw,
            nextBlockHash: null,
            source: "relay" as const,
        }
        const r3 = await verifyInclusion(
            t,
            proof10,
            deps({}, [{ ...relayHeader(F.block), nextBlockHash: unlinked.hash }, unlinked]),
        )
        expect(r3.inclusion).toBe("FAILED")
        expect(["NEXT_HEADER_MISMATCH", "INSUFFICIENT_POW"]).toContain(r3.problem)
        const wrongHeight = await verifyInclusion(
            t,
            proof10,
            deps({}, [relayHeader(F.block), { ...relayHeader(F.nextBlock), height: 5 }]),
        )
        expect(wrongHeight.problem).toBe("NEXT_HEADER_MISMATCH")

        // TSC problems.
        const r4 = await verifyInclusion(F.txs[1]!.txid, proof10, deps())
        expect(r4.problem).toBe("TXID_MISMATCH")
    })

    it("null when the relay cannot supply the headers", async () => {
        const t = F.txs[0]!.txid
        const r = await verifyInclusion(
            t,
            proof10,
            deps({ getHeader: async () => ({ ok: false, error: { code: "NETWORK", message: "down" } }) }),
        )
        expect(r.inclusion).toBeNull()
        expect(r.problem).toBe("HEADER_UNAVAILABLE")
        const r2 = await verifyInclusion(t, proof10, deps({}, [relayHeader(F.block)]))
        expect(r2.inclusion).toBeNull()
        expect(r2.problem).toBe("NEXT_HEADER_UNAVAILABLE")
        // At the tip (no next block) the check completes with H0 only.
        const r3 = await verifyInclusion(t, proof10, deps({}, [{ ...relayHeader(F.block), nextBlockHash: null }]))
        expect(r3.inclusion).toBe("CONFIRMED_2SRC")
    })

    it("powLimit comes from the build-time network, never from the data", async () => {
        const txids = ["aa".repeat(32), "bb".repeat(32), "cc".repeat(32)]
        const b0 = mineBlock({ prevHash: "00".repeat(32), txids, height: 10, time: 1_700_000_000 })
        const b1 = mineBlock({ prevHash: b0.hash, txids: ["dd".repeat(32)], height: 11, time: 1_700_000_600 })
        const headers: SpvHeader[] = [
            { hash: b0.hash, height: 10, raw: b0.raw, nextBlockHash: b1.hash, source: "relay" },
            { hash: b1.hash, height: 11, raw: b1.raw, nextBlockHash: null, source: "relay" },
        ]
        const p: TscProof = tscProofFor(txids, 2, b0.hash)
        expect(p.nodes[0]).toBe("*")
        const mock = await verifyInclusion(txids[2]!, p, deps({ network: "mock", crossCheck: null }, headers))
        expect(mock.inclusion).toBe("MOCK")
        expect(mock.blockTime).toBe(1_700_000_000)
        const test = await verifyInclusion(txids[2]!, p, deps({ network: "test" }, headers))
        expect(test.inclusion).toBe("FAILED")
        expect(test.problem).toBe("ABOVE_POW_LIMIT")
    })
})
