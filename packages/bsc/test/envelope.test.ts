import { describe, expect, it } from "vitest"
import { __TEST_ONLY__, type PayloadCSecrets } from "../src/envelope"
import {
    aeadDecrypt,
    aeadEncrypt,
    asciiBytes,
    type BscTxInspector,
    ByteWriter,
    buildContractPlain,
    buildPayloadC,
    buildPayloadR,
    buildResponse,
    bytesEqual,
    type ContractPlain,
    compareBytes,
    compress,
    concatBytes,
    deriveKek,
    deriveResponseKey,
    ecdh,
    encodeBscFile,
    hkdf,
    INFLATE_CHUNK_BYTES,
    inflateBounded,
    isPayloadCPrefix,
    isPayloadRPrefix,
    LIMIT,
    MAX_PAYLOAD_BYTES,
    MAX_RESPONSE_PAYLOAD_BYTES,
    openBscFile,
    openPayloadC,
    openPayloadCWithKey,
    openPayloadR,
    PAYLOAD_C_HEADER_BYTES,
    PAYLOAD_MAGIC,
    PAYLOAD_R_HEADER_BYTES,
    Party,
    type PubKey33,
    pad,
    paddedLength,
    parsePayloadCHeader,
    parsePayloadRHeader,
    payloadCErrorStatus,
    privateKeyFromBytes,
    publicKeyOf,
    ResponseType,
    sha256,
    sha256d,
    sign,
    T_KEK,
    T_RESP_KEY,
    T_WRAP,
    type TextRun,
    unpad,
    writeUv,
} from "../src/index"
import {
    counterpartyPriv,
    counterpartyPub,
    issuerPriv,
    issuerPub,
    minimalDoc,
    outsiderPriv,
    sampleCounterpartyFills,
    sampleDoc,
} from "./helpers"

/** Incompressible bytes (xorshift32, deterministic). */
function noise(n: number, seed = 0x9e3779b9): Uint8Array {
    const out = new Uint8Array(n)
    let x = seed >>> 0
    for (let i = 0; i < n; i++) {
        x ^= x << 13
        x >>>= 0
        x ^= x >>> 17
        x ^= x << 5
        x >>>= 0
        out[i] = x & 255
    }
    return out
}

function must<T, E>(r: { ok: true; value: T } | { ok: false; error: E }): T {
    if (!r.ok) throw new Error(`unexpected failure: ${JSON.stringify(r.error)}`)
    return r.value
}

const built = must(buildContractPlain(sampleDoc(), issuerPriv))
const contract: ContractPlain = built.contract

const secrets: PayloadCSecrets = {
    n: sha256(asciiBytes("N")).slice(0, 16),
    e: sha256(asciiBytes("e")),
    k: sha256(asciiBytes("K")),
    iv: sha256(asciiBytes("iv")).slice(0, 12),
}

/** Independent re-implementation of SPEC §4.2 sealing with an arbitrary plaintext. */
async function sealRawC(
    pt: Uint8Array,
    s: PayloadCSecrets,
    pubs: readonly [PubKey33, PubKey33] = [issuerPub, counterpartyPub],
): Promise<Uint8Array> {
    const ePriv = privateKeyFromBytes(s.e)!
    const E = publicKeyOf(ePriv)
    const wraps: Uint8Array[] = []
    for (const P of pubs) {
        const kek = hkdf(ecdh(ePriv, P), s.n, concatBytes(T_KEK, E, P))
        wraps.push(await aeadEncrypt(kek, new Uint8Array(12), concatBytes(T_WRAP, s.n), s.k))
    }
    wraps.sort(compareBytes)
    const header = concatBytes(asciiBytes("BSGN"), Uint8Array.of(1, 1), s.n, E, wraps[0]!, wraps[1]!, s.iv)
    return concatBytes(header, await aeadEncrypt(s.k, s.iv, header, pt))
}

describe("padding (SPEC §3.12)", () => {
    it("computes contract and response buckets", () => {
        expect(paddedLength("contract", 0)).toBe(2048)
        expect(paddedLength("contract", 2047)).toBe(2048)
        expect(paddedLength("contract", 2048)).toBe(3072)
        expect(paddedLength("contract", 3071)).toBe(3072)
        expect(paddedLength("contract", 3072)).toBe(4096)
        expect(paddedLength("response", 2047)).toBe(2048)
        expect(paddedLength("response", 2048)).toBe(2560)
        expect(paddedLength("response", 2559)).toBe(2560)
        expect(paddedLength("response", 2560)).toBe(3072)
    })

    it("pads with 0x80 then zeros and unpads strictly", () => {
        const z = Uint8Array.of(1, 2, 0, 0) // z may itself end in zeros
        const pt = pad(z, "contract")
        expect(pt.length).toBe(2048)
        expect(pt[4]).toBe(0x80)
        expect(pt.slice(5).every((b) => b === 0)).toBe(true)
        expect(Array.from(unpad(pt, "contract")!)).toEqual([1, 2, 0, 0])
        expect(unpad(pt, "response")).not.toBeNull() // same bucket for n=4
        const big = new Uint8Array(2100).fill(7)
        expect(unpad(pad(big, "response"), "contract")).toBeNull() // 2560 is not a contract bucket
        expect(unpad(pad(big, "response"), "response")!.length).toBe(2100)
    })

    it("rejects malformed padding", () => {
        expect(unpad(new Uint8Array(2048), "contract")).toBeNull() // no 0x80
        const noMarker = new Uint8Array(2048)
        noMarker[10] = 0x81
        expect(unpad(noMarker, "contract")).toBeNull()
        const extra = pad(Uint8Array.of(1), "contract")
        expect(unpad(concatBytes(extra, new Uint8Array(1024)), "contract")).toBeNull() // wrong bucket for n
        expect(unpad(extra.slice(0, 2047), "contract")).toBeNull()
        expect(unpad(new Uint8Array(0), "contract")).toBeNull()
        const short = new Uint8Array(1024)
        short[0] = 0x80
        expect(unpad(short, "contract")).toBeNull() // below the 2048 minimum
    })
})

describe("compression", () => {
    it("round-trips through the bounded inflater in ≤ 4096-byte fragments", () => {
        const data = noise(300_000)
        const z = compress(data)
        expect(z.length).toBeGreaterThan(INFLATE_CHUNK_BYTES)
        const out = inflateBounded(z)
        expect(out.ok && bytesEqual(out.value, data)).toBe(true)
        expect(inflateBounded(compress(new Uint8Array(0)))).toEqual({
            ok: true,
            value: new Uint8Array(0),
        })
    })

    it("rejects empty, truncated and corrupt streams", () => {
        const z = compress(noise(100_000))
        expect(z.length).toBeGreaterThan(2 * INFLATE_CHUNK_BYTES)
        expect(inflateBounded(new Uint8Array(0))).toMatchObject({
            ok: false,
            error: { code: "CORRUPT" },
        })
        for (const cut of [1, 100, INFLATE_CHUNK_BYTES, 2 * INFLATE_CHUNK_BYTES, z.length - 1]) {
            expect(inflateBounded(z.slice(0, cut)), `cut ${cut}`).toMatchObject({
                ok: false,
                error: { code: "CORRUPT" },
            })
        }
        expect(inflateBounded(Uint8Array.of(0xff, 0xff, 0xff))).toMatchObject({ ok: false })
        // a non-final stored block that ends exactly at the end of input is not a terminated stream
        expect(inflateBounded(Uint8Array.of(0x00, 0x01, 0x00, 0xfe, 0xff, 0x41))).toMatchObject({
            ok: false,
            error: { code: "CORRUPT" },
        })
        expect(inflateBounded(Uint8Array.of(0x01, 0x01, 0x00, 0xfe, 0xff, 0x41))).toEqual({
            ok: true,
            value: Uint8Array.of(0x41),
        })
    })

    it("honours a custom limit", () => {
        const z = compress(new Uint8Array(1000))
        expect(inflateBounded(z, { limit: 1000 }).ok).toBe(true)
        expect(inflateBounded(z, { limit: 999 })).toMatchObject({
            ok: false,
            error: { code: "LIMIT_EXCEEDED" },
        })
    })
})

describe("Payload_C (SPEC §4.2)", () => {
    it("both parties decrypt the same ContractPlain; an outsider is NOT_A_PARTY", async () => {
        const p = must(await buildPayloadC(built.bytes))
        expect(p.k.length).toBe(32)
        expect(p.n.length).toBe(16)
        const a = must(await openPayloadC(p.payload, issuerPriv))
        const b = must(await openPayloadC(p.payload, counterpartyPriv))
        expect(bytesEqual(a.contractPlainBytes, built.bytes)).toBe(true)
        expect(bytesEqual(b.contractPlainBytes, built.bytes)).toBe(true)
        expect(a.role).toBe(Party.Issuer)
        expect(b.role).toBe(Party.Counterparty)
        expect(bytesEqual(a.k, p.k) && bytesEqual(b.k, p.k)).toBe(true)
        expect(a.contract.doc).toEqual(sampleDoc())
        const o = await openPayloadC(p.payload, outsiderPriv)
        expect(o).toMatchObject({ ok: false, error: { code: "NOT_A_PARTY" } })
        if (!o.ok) expect(payloadCErrorStatus(o.error.code)).toBe("NOT_A_PARTY")
    })

    it("generates fresh N, e, K, iv for every build", async () => {
        const p1 = must(await buildPayloadC(built.bytes))
        const p2 = must(await buildPayloadC(built.bytes))
        const h1 = parsePayloadCHeader(p1.payload)!
        const h2 = parsePayloadCHeader(p2.payload)!
        expect(bytesEqual(h1.n, h2.n)).toBe(false)
        expect(bytesEqual(h1.e, h2.e)).toBe(false)
        expect(bytesEqual(h1.iv, h2.iv)).toBe(false)
        expect(bytesEqual(p1.k, p2.k)).toBe(false)
    })

    it("has the byte-exact header layout and a 1 KiB-bucketed ciphertext", async () => {
        const p = must(await buildPayloadC(built.bytes))
        const b = p.payload
        expect(Array.from(b.slice(0, 6))).toEqual([0x42, 0x53, 0x47, 0x4e, 1, 1])
        expect(isPayloadCPrefix(b)).toBe(true)
        expect(isPayloadRPrefix(b)).toBe(false)
        const h = parsePayloadCHeader(b)!
        expect(bytesEqual(h.n, p.n)).toBe(true)
        expect(h.e[0] === 2 || h.e[0] === 3).toBe(true)
        expect(compareBytes(h.wrapA, h.wrapB)).toBeLessThan(0)
        const ctLen = b.length - PAYLOAD_C_HEADER_BYTES
        expect((ctLen - 16) % 1024).toBe(0)
        expect(ctLen - 16).toBe(paddedLength("contract", compress(built.bytes).length))
        expect(b.length).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES)
    })

    it("test-vector injection reproduces an independent implementation of §4.2 exactly", async () => {
        const p = must(await __TEST_ONLY__.buildPayloadCWithSecrets(built.bytes, secrets))
        const again = must(await __TEST_ONLY__.buildPayloadCWithSecrets(built.bytes, secrets))
        expect(bytesEqual(p.payload, again.payload)).toBe(true)
        const ref = await sealRawC(pad(compress(built.bytes), "contract"), secrets)
        expect(bytesEqual(p.payload, ref)).toBe(true)
        // KEK formula check: issuer recomputes its KEK from ECDH(p, E) and opens one of the wraps.
        const h = parsePayloadCHeader(p.payload)!
        const kek = deriveKek(ecdh(issuerPriv, h.e), h.n, h.e, issuerPub)
        const k1 = await aeadDecrypt(kek, new Uint8Array(12), concatBytes(asciiBytes("BSGN-wrap"), h.n), h.wrapA)
        const k2 = await aeadDecrypt(kek, new Uint8Array(12), concatBytes(asciiBytes("BSGN-wrap"), h.n), h.wrapB)
        expect([k1, k2].filter((x) => x !== null).map((x) => bytesEqual(x!, secrets.k))).toEqual([true])
        // ECDH(e, P) == ECDH(p, E)
        expect(bytesEqual(ecdh(privateKeyFromBytes(secrets.e)!, issuerPub), ecdh(issuerPriv, h.e))).toBe(true)
    })

    it("the test-only hook refuses to run outside a test runtime", async () => {
        const env = process.env
        const saved = { VITEST: env["VITEST"], NODE_ENV: env["NODE_ENV"] }
        try {
            delete env["VITEST"]
            env["NODE_ENV"] = "production"
            await expect(__TEST_ONLY__.buildPayloadCWithSecrets(built.bytes, secrets)).rejects.toThrow(/test runtime/)
        } finally {
            if (saved.VITEST === undefined) delete env["VITEST"]
            else env["VITEST"] = saved.VITEST
            if (saved.NODE_ENV === undefined) delete env["NODE_ENV"]
            else env["NODE_ENV"] = saved.NODE_ENV
        }
    })

    it("distinguishes tampering: ct/iv/aad → INVALID, wraps/N/E → NOT_A_PARTY, prefix → NOT_A_CONTRACT", async () => {
        const p = must(await __TEST_ONLY__.buildPayloadCWithSecrets(built.bytes, secrets)).payload
        const flip = (i: number): Uint8Array => {
            const c = p.slice()
            c[i]! ^= 1
            return c
        }
        const decryptErr = { ok: false, error: { code: "DECRYPT" } }
        expect(await openPayloadC(flip(p.length - 1), counterpartyPriv)).toMatchObject(decryptErr) // tag
        expect(await openPayloadC(flip(PAYLOAD_C_HEADER_BYTES + 5), counterpartyPriv)).toMatchObject(decryptErr) // ct
        expect(await openPayloadC(flip(155), counterpartyPriv)).toMatchObject(decryptErr) // iv
        // N is both wrap AAD/KEK salt → no party can unwrap
        expect(await openPayloadC(flip(10), issuerPriv)).toMatchObject({
            ok: false,
            error: { code: "NOT_A_PARTY" },
        })
        // E → invalid point or different point → NOT_A_PARTY
        expect(await openPayloadC(flip(30), counterpartyPriv)).toMatchObject({
            ok: false,
            error: { code: "NOT_A_PARTY" },
        })
        const badE = p.slice()
        badE[22] = 0x05
        expect(await openPayloadC(badE, counterpartyPriv)).toMatchObject({
            ok: false,
            error: { code: "NOT_A_PARTY" },
        })
        // corrupting one wrap: its owner can no longer unwrap (NOT_A_PARTY); the other party
        // unwraps K but the header is the content AAD, so the content fails (INVALID)
        const wA = flip(60)
        const codes = [await openPayloadC(wA, issuerPriv), await openPayloadC(wA, counterpartyPriv)]
            .map((r) => (r.ok ? "OK" : r.error.code))
            .sort()
        expect(codes).toEqual(["DECRYPT", "NOT_A_PARTY"])
        // prefix / length
        for (const bad of [flip(0), flip(4), flip(5), p.slice(0, PAYLOAD_C_HEADER_BYTES - 1), new Uint8Array(0)]) {
            const r = await openPayloadC(bad, counterpartyPriv)
            expect(r).toMatchObject({ ok: false, error: { code: "NOT_PAYLOAD_C" } })
            if (!r.ok) expect(payloadCErrorStatus(r.error.code)).toBe("NOT_A_CONTRACT")
        }
        // header-only payload (no tag) → INVALID
        expect(await openPayloadC(p.slice(0, PAYLOAD_C_HEADER_BYTES), counterpartyPriv)).toMatchObject(decryptErr)
        const status = payloadCErrorStatus("DECRYPT")
        expect(status).toBe("INVALID")
    })

    it("reports PADDING / INFLATE / DECODE / BAD_SIGNATURE for authenticated but invalid contents", async () => {
        const z = compress(built.bytes)
        const badPad = concatBytes(
            z,
            Uint8Array.of(0x80),
            new Uint8Array(paddedLength("contract", z.length) - z.length - 1 + 1024),
        )
        expect(await openPayloadC(await sealRawC(badPad, secrets), counterpartyPriv)).toMatchObject({
            ok: false,
            error: { code: "PADDING" },
        })
        const noMarker = new Uint8Array(2048)
        noMarker.set(z.slice(0, 100))
        expect(await openPayloadC(await sealRawC(noMarker, secrets), counterpartyPriv)).toMatchObject({
            ok: false,
            error: { code: "PADDING" },
        })
        const bomb = compress(new Uint8Array(LIMIT + 1))
        expect(await openPayloadC(await sealRawC(pad(bomb, "contract"), secrets), counterpartyPriv)).toMatchObject({
            ok: false,
            error: { code: "INFLATE" },
        })
        const junk = compress(concatBytes(built.bytes, Uint8Array.of(0)))
        const dec = await openPayloadC(await sealRawC(pad(junk, "contract"), secrets), counterpartyPriv)
        expect(dec).toMatchObject({ ok: false, error: { code: "DECODE", codec: { rule: "FRAME" } } })
        // valid structure, signature by the wrong key
        const forged = sign(outsiderPriv, concatBytes(asciiBytes("besign/v1/issuer-sign"), sha256(contract.docBytes)))
        const w = new ByteWriter()
        writeUv(w, contract.docBytes.length)
        w.bytes(contract.docBytes)
        writeUv(w, forged.length)
        w.bytes(forged)
        const bad = await openPayloadC(
            await sealRawC(pad(compress(w.toBytes()), "contract"), secrets),
            counterpartyPriv,
        )
        expect(bad).toMatchObject({ ok: false, error: { code: "BAD_SIGNATURE" } })
        if (!bad.ok) expect(payloadCErrorStatus(bad.error.code)).toBe("INVALID")
    })

    it("a party whose key matches neither META key gets role null", async () => {
        const p = await sealRawC(pad(compress(built.bytes), "contract"), secrets, [
            issuerPub,
            publicKeyOf(outsiderPriv),
        ])
        const r = must(await openPayloadC(p, outsiderPriv))
        expect(r.role).toBeNull()
    })

    it("refuses to build from invalid, unsigned or oversized contracts", async () => {
        expect(await buildPayloadC(concatBytes(built.bytes, Uint8Array.of(0)))).toMatchObject({
            ok: false,
            error: { code: "INVALID_CONTENT" },
        })
        const forged = sign(outsiderPriv, sha256(asciiBytes("x")))
        const w = new ByteWriter()
        writeUv(w, contract.docBytes.length)
        w.bytes(contract.docBytes)
        writeUv(w, forged.length)
        w.bytes(forged)
        expect(await buildPayloadC(w.toBytes())).toMatchObject({
            ok: false,
            error: { code: "BAD_SIGNATURE" },
        })
        expect(await buildPayloadC(new Uint8Array(LIMIT + 1))).toMatchObject({
            ok: false,
            error: { code: "TOO_LARGE" },
        })
        // ~2.1 MB of random CJK text (~14 bits/char) → Payload_C > 1 MiB while ContractPlain < LIMIT
        const r16 = noise(1_400_000, 7)
        const chars: string[] = []
        for (let i = 0; i < r16.length; i += 2)
            chars.push(String.fromCharCode(0x4e00 + (((r16[i]! << 8) | r16[i + 1]!) % 20000)))
        const s = chars.join("")
        const run: TextRun = {
            page: 1,
            x_q: 100,
            y_q: 100,
            size_qq: 40,
            width_q: 100,
            orientation: { kind: "quarter", k: 0 },
            boldGuess: false,
            text: s,
        }
        const huge = must(buildContractPlain(minimalDoc({ text: [run] }), issuerPriv))
        expect(huge.bytes.length).toBeLessThan(LIMIT)
        expect(await buildPayloadC(huge.bytes)).toMatchObject({
            ok: false,
            error: { code: "TOO_LARGE" },
        })
    })

    it("openPayloadCWithKey opens with K only", async () => {
        const p = must(await __TEST_ONLY__.buildPayloadCWithSecrets(built.bytes, secrets))
        const r = must(await openPayloadCWithKey(p.payload, secrets.k))
        expect(bytesEqual(r.contractPlainBytes, built.bytes)).toBe(true)
        expect(r.role).toBeNull()
        expect(await openPayloadCWithKey(p.payload, sha256(asciiBytes("wrong")))).toMatchObject({
            ok: false,
            error: { code: "DECRYPT" },
        })
    })
})

describe("Payload_R (SPEC §4.3)", () => {
    const txid1 = sha256(asciiBytes("txid1-for-R"))
    const ctx = { k: secrets.k, n: secrets.n, contractTxid: txid1, contract }
    const respCtx = { contract, contractTxid: txid1 }
    const accept = must(
        buildResponse(
            {
                type: ResponseType.Accept,
                signedAt: 1_760_000_200,
                fills: sampleCounterpartyFills,
                reason: "",
            },
            respCtx,
            counterpartyPriv,
        ),
    )
    const cancel = must(
        buildResponse({ type: ResponseType.Cancel, signedAt: 1, fills: [], reason: "withdrawn" }, respCtx, issuerPriv),
    )

    it("K_R = HKDF(K, salt=N, info=T_RESP_KEY || contractTxid)", () => {
        expect(
            bytesEqual(
                deriveResponseKey(secrets.k, secrets.n, txid1),
                hkdf(secrets.k, secrets.n, concatBytes(T_RESP_KEY, txid1)),
            ),
        ).toBe(true)
    })

    it("builds and opens ACCEPT / CANCEL with byte-exact headers", async () => {
        for (const r of [accept, cancel]) {
            const p = must(await buildPayloadR(r.bytes, ctx))
            const b = p.payload
            expect(Array.from(b.slice(0, 6))).toEqual([0x42, 0x53, 0x47, 0x4e, 1, 2])
            expect(bytesEqual(b.slice(6, 38), txid1)).toBe(true)
            const h = parsePayloadRHeader(b)!
            expect(bytesEqual(h.header, b.slice(0, PAYLOAD_R_HEADER_BYTES))).toBe(true)
            expect((b.length - PAYLOAD_R_HEADER_BYTES - 16) % 512).toBe(0)
            expect(b.length - PAYLOAD_R_HEADER_BYTES - 16).toBeGreaterThanOrEqual(2048)
            expect(b.length).toBeLessThanOrEqual(MAX_RESPONSE_PAYLOAD_BYTES)
            const o = must(await openPayloadR(b, ctx))
            expect(bytesEqual(o.responseBytes, r.bytes)).toBe(true)
            expect(o.response.response).toEqual(r.response)
        }
    })

    it("matches an independent implementation with an injected iv", async () => {
        const iv = new Uint8Array(12).fill(0x11)
        const p = must(await __TEST_ONLY__.buildPayloadRWithIv(accept.bytes, ctx, iv)).payload
        const header = concatBytes(PAYLOAD_MAGIC, Uint8Array.of(1, 2), txid1, iv)
        const kR = hkdf(secrets.k, secrets.n, concatBytes(asciiBytes("besign/v1/resp-key"), txid1))
        const ref = concatBytes(header, await aeadEncrypt(kR, iv, header, pad(compress(accept.bytes), "response")))
        expect(bytesEqual(p, ref)).toBe(true)
    })

    it("rejects wrong txid, wrong key, tampering, padding and decode errors (all → INVALID_RESPONSE)", async () => {
        const p = must(await buildPayloadR(accept.bytes, ctx)).payload
        expect(await openPayloadR(p, { ...ctx, contractTxid: sha256(asciiBytes("other")) })).toMatchObject({
            ok: false,
            error: { code: "TXID_MISMATCH" },
        })
        expect(await openPayloadR(p, { ...ctx, k: sha256(asciiBytes("wrongK")) })).toMatchObject({
            ok: false,
            error: { code: "DECRYPT" },
        })
        expect(await openPayloadR(p, { ...ctx, n: new Uint8Array(16) })).toMatchObject({
            ok: false,
            error: { code: "DECRYPT" },
        })
        const t = p.slice()
        t[t.length - 3]! ^= 4
        expect(await openPayloadR(t, ctx)).toMatchObject({ ok: false, error: { code: "DECRYPT" } })
        const iv = p.slice()
        iv[40]! ^= 1
        expect(await openPayloadR(iv, ctx)).toMatchObject({ ok: false, error: { code: "DECRYPT" } })
        expect(await openPayloadR(p.slice(0, 49), ctx)).toMatchObject({
            ok: false,
            error: { code: "NOT_PAYLOAD_R" },
        })
        const c = p.slice()
        c[5] = 1
        expect(await openPayloadR(c, ctx)).toMatchObject({
            ok: false,
            error: { code: "NOT_PAYLOAD_R" },
        })

        const kR = deriveResponseKey(ctx.k, ctx.n, txid1)
        const seal = async (pt: Uint8Array): Promise<Uint8Array> => {
            const ivb = new Uint8Array(12).fill(3)
            const header = concatBytes(PAYLOAD_MAGIC, Uint8Array.of(1, 2), txid1, ivb)
            return concatBytes(header, await aeadEncrypt(kR, ivb, header, pt))
        }
        const z = compress(accept.bytes)
        // contract bucket (1024) is not a response bucket when it differs
        const wrongBucket = concatBytes(
            z,
            Uint8Array.of(0x80),
            new Uint8Array(paddedLength("response", z.length) - z.length - 1 + 512),
        )
        expect(await openPayloadR(await seal(wrongBucket), ctx)).toMatchObject({
            ok: false,
            error: { code: "PADDING" },
        })
        expect(await openPayloadR(await seal(pad(compress(new Uint8Array(LIMIT + 1)), "response")), ctx)).toMatchObject(
            { ok: false, error: { code: "INFLATE" } },
        )
        expect(
            await openPayloadR(await seal(pad(compress(concatBytes(accept.bytes, Uint8Array.of(1))), "response")), ctx),
        ).toMatchObject({
            ok: false,
            error: { code: "DECODE" },
        })
    })

    it("reports binding failures (response made for another contract / forged signature)", async () => {
        const otherBuilt = must(
            buildContractPlain(sampleDoc({ meta: { ...sampleDoc().meta, title: "Another" } }), issuerPriv),
        )
        const foreign = must(
            buildResponse(
                { type: ResponseType.Decline, signedAt: 1, fills: [], reason: "" },
                { contract: otherBuilt.contract, contractTxid: txid1 },
                counterpartyPriv,
            ),
        )
        expect(await buildPayloadR(foreign.bytes, ctx)).toMatchObject({
            ok: false,
            error: { code: "INVALID_CONTENT" },
        })
        const kR = deriveResponseKey(ctx.k, ctx.n, txid1)
        const ivb = new Uint8Array(12).fill(5)
        const header = concatBytes(PAYLOAD_MAGIC, Uint8Array.of(1, 2), txid1, ivb)
        const payload = concatBytes(
            header,
            await aeadEncrypt(kR, ivb, header, pad(compress(foreign.bytes), "response")),
        )
        expect(await openPayloadR(payload, ctx)).toMatchObject({
            ok: false,
            error: { code: "BINDING", binding: "DIGEST_MISMATCH" },
        })
        // response bound to a different txid1 inside the plaintext
        const otherTxid = must(
            buildResponse(
                { type: ResponseType.Decline, signedAt: 1, fills: [], reason: "" },
                { contract, contractTxid: sha256(asciiBytes("z")) },
                counterpartyPriv,
            ),
        )
        const p2 = concatBytes(header, await aeadEncrypt(kR, ivb, header, pad(compress(otherTxid.bytes), "response")))
        expect(await openPayloadR(p2, ctx)).toMatchObject({
            ok: false,
            error: { code: "BINDING", binding: "TXID_MISMATCH" },
        })
        expect(await buildPayloadR(new Uint8Array(LIMIT + 1), ctx)).toMatchObject({
            ok: false,
            error: { code: "TOO_LARGE" },
        })
    })
})

describe(".bsc cryptographic cross-checks (SPEC §9.3)", () => {
    // Fake raw transactions: tests only need txid = H2(raw) and an inspector that extracts the payload.
    const TX1_PREFIX = asciiBytes("TX1:")
    const TX2_PREFIX = asciiBytes("TX2:")
    const inspector: BscTxInspector = {
        payloadC: (raw) => (bytesEqual(raw.slice(0, 4), TX1_PREFIX) ? raw.slice(4) : null),
        payloadR: (raw, txid1) =>
            bytesEqual(raw.slice(0, 4), TX2_PREFIX) && bytesEqual(raw.slice(4, 36), txid1) ? raw.slice(36) : null,
    }

    async function fixture() {
        const pc = must(await __TEST_ONLY__.buildPayloadCWithSecrets(built.bytes, secrets))
        const rawTx1 = concatBytes(TX1_PREFIX, pc.payload)
        const txid1 = sha256d(rawTx1)
        const resp = must(
            buildResponse(
                { type: ResponseType.Accept, signedAt: 3, fills: sampleCounterpartyFills, reason: "" },
                { contract, contractTxid: txid1 },
                counterpartyPriv,
            ),
        )
        const pr = must(
            await buildPayloadR(resp.bytes, {
                k: secrets.k,
                n: secrets.n,
                contractTxid: txid1,
                contract,
            }),
        )
        const rawTx2 = concatBytes(TX2_PREFIX, txid1, pr.payload)
        return { rawTx1, txid1, resp, rawTx2, txid2: sha256d(rawTx2) }
    }

    it("opens a complete file and a file without response", async () => {
        const f = await fixture()
        const full = must(
            encodeBscFile({
                txid1: f.txid1,
                txid2: f.txid2,
                k: secrets.k,
                contractPlainBytes: built.bytes,
                responseBytes: f.resp.bytes,
                rawTx1: f.rawTx1,
                rawTx2: f.rawTx2,
            }),
        )
        const o = must(await openBscFile(full, inspector))
        expect(bytesEqual(o.n, secrets.n)).toBe(true)
        expect(o.file.response?.response.type).toBe(ResponseType.Accept)
        const none = must(
            encodeBscFile({
                txid1: f.txid1,
                txid2: null,
                k: secrets.k,
                contractPlainBytes: built.bytes,
                responseBytes: null,
                rawTx1: f.rawTx1,
                rawTx2: null,
            }),
        )
        expect((await openBscFile(none, inspector)).ok).toBe(true)
    })

    it("rejects wrong K, contract/response mismatches and missing payloads", async () => {
        const f = await fixture()
        const wrongK = must(
            encodeBscFile({
                txid1: f.txid1,
                txid2: null,
                k: sha256(asciiBytes("bad")),
                contractPlainBytes: built.bytes,
                responseBytes: null,
                rawTx1: f.rawTx1,
                rawTx2: null,
            }),
        )
        expect(await openBscFile(wrongK, inspector)).toMatchObject({
            ok: false,
            error: { code: "PAYLOAD_C" },
        })
        const other = must(buildContractPlain(sampleDoc({ meta: { ...sampleDoc().meta, title: "X" } }), issuerPriv))
        const mism = must(
            encodeBscFile({
                txid1: f.txid1,
                txid2: null,
                k: secrets.k,
                contractPlainBytes: other.bytes,
                responseBytes: null,
                rawTx1: f.rawTx1,
                rawTx2: null,
            }),
        )
        expect(await openBscFile(mism, inspector)).toMatchObject({
            ok: false,
            error: { code: "CONTRACT_MISMATCH" },
        })
        const decline = must(
            buildResponse(
                { type: ResponseType.Decline, signedAt: 3, fills: [], reason: "" },
                { contract, contractTxid: f.txid1 },
                counterpartyPriv,
            ),
        )
        const rmism = must(
            encodeBscFile({
                txid1: f.txid1,
                txid2: f.txid2,
                k: secrets.k,
                contractPlainBytes: built.bytes,
                responseBytes: decline.bytes,
                rawTx1: f.rawTx1,
                rawTx2: f.rawTx2,
            }),
        )
        expect(await openBscFile(rmism, inspector)).toMatchObject({
            ok: false,
            error: { code: "RESPONSE_MISMATCH" },
        })
        const noTx = { payloadC: () => null, payloadR: () => null }
        const full = must(
            encodeBscFile({
                txid1: f.txid1,
                txid2: f.txid2,
                k: secrets.k,
                contractPlainBytes: built.bytes,
                responseBytes: f.resp.bytes,
                rawTx1: f.rawTx1,
                rawTx2: f.rawTx2,
            }),
        )
        expect(await openBscFile(full, noTx)).toMatchObject({
            ok: false,
            error: { code: "TX1_PAYLOAD" },
        })
        expect(await openBscFile(full, { ...inspector, payloadR: () => null })).toMatchObject({
            ok: false,
            error: { code: "TX2_PAYLOAD" },
        })
        expect(await openBscFile(Uint8Array.of(1, 2, 3), inspector)).toMatchObject({
            ok: false,
            error: { code: "DECODE" },
        })
    })
})
