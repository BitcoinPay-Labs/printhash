// Deterministic mutation fuzzing: decoders must never throw on untrusted input, and
// any input they accept must be canonical (re-encoding reproduces it byte for byte).

import { describe, expect, it } from "vitest"
import {
    asciiBytes,
    buildContractPlain,
    buildResponse,
    bytesEqual,
    compress,
    decodeBscFile,
    decodeContractPlain,
    decodeDoc,
    decodeResponse,
    encodeBscFile,
    encodeContractPlain,
    encodeDoc,
    encodeResponse,
    inflateBounded,
    ResponseType,
    sha256,
    sha256d,
    unpad,
} from "../src/index"
import { counterpartyPriv, issuerPriv, sampleCounterpartyFills, sampleDoc } from "./helpers"

function prng(seed: number): () => number {
    let x = seed >>> 0 || 1
    return () => {
        x ^= x << 13
        x >>>= 0
        x ^= x >>> 17
        x ^= x << 5
        x >>>= 0
        return x
    }
}

function mutate(src: Uint8Array, rnd: () => number): Uint8Array {
    const kind = rnd() % 6
    const pos = rnd() % Math.max(1, src.length)
    switch (kind) {
        case 0: {
            const b = src.slice()
            b[pos]! ^= 1 << (rnd() % 8)
            return b
        }
        case 1: {
            const b = src.slice()
            b[pos] = rnd() & 255
            return b
        }
        case 2:
            return src.slice(0, pos)
        case 3: {
            const b = new Uint8Array(src.length + 1)
            b.set(src.subarray(0, pos))
            b[pos] = rnd() & 255
            b.set(src.subarray(pos), pos + 1)
            return b
        }
        case 4: {
            const b = new Uint8Array(src.length - 1 < 0 ? 0 : src.length - 1)
            b.set(src.subarray(0, pos))
            b.set(src.subarray(pos + 1), pos)
            return b
        }
        default: {
            const b = src.slice()
            for (let i = 0; i < 4; i++) b[(pos + i) % b.length] = rnd() & 255
            return b
        }
    }
}

const doc = sampleDoc()
const docBytes = (() => {
    const r = encodeDoc(doc)
    if (!r.ok) throw new Error("fixture")
    return r.value
})()
const built = (() => {
    const r = buildContractPlain(doc, issuerPriv)
    if (!r.ok) throw new Error("fixture")
    return r.value
})()
const txid1 = sha256(asciiBytes("fuzz-txid1"))
const resp = (() => {
    const r = buildResponse(
        { type: ResponseType.Accept, signedAt: 1234, fills: sampleCounterpartyFills, reason: "ok" },
        { contract: built.contract, contractTxid: txid1 },
        counterpartyPriv,
    )
    if (!r.ok) throw new Error("fixture")
    return r.value
})()

describe("mutation fuzzing (never throw, accepted ⇒ canonical)", () => {
    it("decodeDoc", () => {
        const rnd = prng(1)
        let accepted = 0
        for (let i = 0; i < 4000; i++) {
            const m = mutate(docBytes, rnd)
            const r = decodeDoc(m)
            if (r.ok) {
                accepted++
                const re = encodeDoc(r.value)
                expect(re.ok && bytesEqual(re.value, m)).toBe(true)
            } else {
                expect(typeof r.error.rule).toBe("string")
            }
        }
        // Some single-byte changes (e.g. inside text or coordinates) stay valid; that is expected.
        expect(accepted).toBeGreaterThan(0)
    })

    it("decodeContractPlain", () => {
        const rnd = prng(2)
        for (let i = 0; i < 1500; i++) {
            const m = mutate(built.bytes, rnd)
            const r = decodeContractPlain(m)
            if (r.ok) {
                const re = encodeContractPlain(r.value)
                expect(re.ok && bytesEqual(re.value, m)).toBe(true)
            }
        }
    })

    it("decodeResponse", () => {
        const rnd = prng(3)
        for (let i = 0; i < 4000; i++) {
            const m = mutate(resp.bytes, rnd)
            const r = decodeResponse(m, doc)
            if (r.ok) {
                const re = encodeResponse(r.value.response, doc)
                expect(re.ok && bytesEqual(re.value.bytes, m)).toBe(true)
            }
        }
    })

    it("decodeBscFile", () => {
        const rawTx1 = asciiBytes("raw1")
        const file = encodeBscFile({
            txid1: sha256d(rawTx1),
            txid2: null,
            k: new Uint8Array(32).fill(1),
            contractPlainBytes: built.bytes,
            responseBytes: null,
            rawTx1,
            rawTx2: null,
        })
        expect(file.ok).toBe(true)
        if (!file.ok) return
        const rnd = prng(4)
        for (let i = 0; i < 1000; i++) {
            const m = mutate(file.value, rnd)
            expect(() => decodeBscFile(m)).not.toThrow()
        }
    })

    it("inflateBounded / unpad never throw", () => {
        const z = compress(built.bytes)
        const rnd = prng(5)
        for (let i = 0; i < 1500; i++) {
            const m = mutate(z, rnd)
            expect(() => inflateBounded(m)).not.toThrow()
            expect(() => unpad(m, i % 2 === 0 ? "contract" : "response")).not.toThrow()
        }
    })

    it("random garbage", () => {
        const rnd = prng(6)
        for (let i = 0; i < 2000; i++) {
            const n = rnd() % 300
            const b = new Uint8Array(n).map(() => rnd() & 255)
            if (n > 0) b[0] = 1 // plausible Doc / Response version
            expect(decodeDoc(b).ok).toBe(false)
            expect(decodeResponse(b, doc).ok).toBe(false)
            expect(decodeContractPlain(b).ok).toBe(false)
            expect(decodeBscFile(b).ok).toBe(false)
        }
    })
})
