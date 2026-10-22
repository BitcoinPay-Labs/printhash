import { describe, expect, it } from "vitest"
import {
    asciiBytes,
    ByteWriter,
    buildContractPlain,
    buildResponse,
    bytesEqual,
    type CodecResult,
    type ContractPlain,
    concatBytes,
    type DecodedResponse,
    decodeBscFile,
    decodeContractPlain,
    decodeResponse,
    docDigest,
    encodeBscFile,
    encodeContractPlain,
    encodeResponse,
    issuerSigPreimage,
    ResponseType,
    responseSigPreimage,
    sha256,
    sha256d,
    sign,
    type ValidationRule,
    verify,
    verifyContractPlain,
    verifyResponse,
    writeUv,
} from "../src/index"
import { bytesOf, counterpartyPriv, issuerPriv, outsiderPriv, sampleCounterpartyFills, sampleDoc, uv } from "./helpers"

function expectRule<T>(r: CodecResult<T>, rule: ValidationRule, pathPart?: string): void {
    expect(r.ok, "expected failure").toBe(false)
    if (!r.ok) {
        expect(r.error.rule, `${r.error.path}: ${r.error.message}`).toBe(rule)
        if (pathPart !== undefined) expect(r.error.path).toContain(pathPart)
    }
}

function must<T>(r: CodecResult<T>): T {
    if (!r.ok) throw new Error(`${r.error.rule} ${r.error.path} ${r.error.message}`)
    return r.value
}

const built = must(buildContractPlain(sampleDoc(), issuerPriv))
const contract: ContractPlain = built.contract
const txid1 = sha256(asciiBytes("txid1"))
const ctx = { contract, contractTxid: txid1 }

function accept(): DecodedResponse {
    return must(
        buildResponse(
            {
                type: ResponseType.Accept,
                signedAt: 1_760_000_100,
                fills: sampleCounterpartyFills,
                reason: "",
            },
            ctx,
            counterpartyPriv,
        ),
    )
}

describe("ContractPlain (SPEC §3.10)", () => {
    it("builds, decodes, verifies and re-encodes canonically", () => {
        const d = must(decodeContractPlain(built.bytes))
        expect(bytesEqual(d.docBytes, contract.docBytes)).toBe(true)
        expect(bytesEqual(d.sigI, contract.sigI)).toBe(true)
        expect(d.doc).toEqual(sampleDoc())
        expect(verifyContractPlain(d)).toBe(true)
        expect(bytesEqual(must(encodeContractPlain(d)), built.bytes)).toBe(true)
        expect(verify(contract.doc.meta.issuerPub, issuerSigPreimage(contract.docBytes), contract.sigI)).toBe(true)
        expect(
            bytesEqual(
                issuerSigPreimage(contract.docBytes),
                concatBytes(asciiBytes("besign/v1/issuer-sign"), sha256(contract.docBytes)),
            ),
        ).toBe(true)
    })

    it("refuses to sign with a key that is not META.issuerPub", () => {
        expectRule(buildContractPlain(sampleDoc(), counterpartyPriv), "RANGE", "issuerPub")
    })

    it("rejects trailing bytes, truncation and non-DER sigI", () => {
        expectRule(decodeContractPlain(bytesOf(built.bytes, 0)), "FRAME")
        expect(decodeContractPlain(built.bytes.slice(0, built.bytes.length - 1)).ok).toBe(false)
        const w = new ByteWriter()
        writeUv(w, contract.docBytes.length)
        w.bytes(contract.docBytes)
        const bad = bytesOf(contract.sigI, 0x00)
        writeUv(w, bad.length)
        w.bytes(bad)
        expectRule(decodeContractPlain(w.toBytes()), "FRAME", "sigI")
        const w2 = new ByteWriter()
        writeUv(w2, contract.docBytes.length)
        w2.bytes(contract.docBytes)
        writeUv(w2, 0)
        expectRule(decodeContractPlain(w2.toBytes()), "FRAME", "sigI")
    })

    it("propagates Doc decoding errors", () => {
        const w = new ByteWriter()
        const doc = contract.docBytes.slice()
        doc[0] = 9
        writeUv(w, doc.length)
        w.bytes(doc)
        writeUv(w, contract.sigI.length)
        w.bytes(contract.sigI)
        expectRule(decodeContractPlain(w.toBytes()), "FRAME", "version")
    })

    it("decodes a structurally valid but wrongly signed contract, which then fails VERIFY", () => {
        const forged = sign(outsiderPriv, issuerSigPreimage(contract.docBytes))
        const w = new ByteWriter()
        writeUv(w, contract.docBytes.length)
        w.bytes(contract.docBytes)
        writeUv(w, forged.length)
        w.bytes(forged)
        const d = must(decodeContractPlain(w.toBytes()))
        expect(verifyContractPlain(d)).toBe(false)
    })

    it("encodeContractPlain rejects inconsistent docBytes", () => {
        expectRule(encodeContractPlain({ ...contract, docBytes: bytesOf(contract.docBytes, 0) }), "FRAME", "docBytes")
    })
})

describe("Response (SPEC §3.11)", () => {
    it("ACCEPT round-trips, is canonical and verifies", () => {
        const a = accept()
        const d = must(decodeResponse(a.bytes, contract.doc))
        expect(d.response).toEqual(a.response)
        expect(bytesEqual(d.unsignedBytes, a.unsignedBytes)).toBe(true)
        expect(bytesEqual(d.r, sha256(d.unsignedBytes))).toBe(true)
        expect(bytesEqual(must(encodeResponse(d.response, contract.doc)).bytes, a.bytes)).toBe(true)
        expect(verifyResponse(d, ctx)).toEqual({ ok: true, value: undefined })
        // sigR pre-image is exactly T_COUNTER || txid1 || H(Doc) || H(sigI) || R
        const pre = concatBytes(
            asciiBytes("besign/v1/response-sign"),
            txid1,
            sha256(contract.docBytes),
            sha256(contract.sigI),
            d.r,
        )
        expect(bytesEqual(responseSigPreimage(txid1, docDigest(contract.docBytes), contract.sigI, d.r), pre)).toBe(true)
        expect(verify(d.response.signerPub, pre, d.response.sigR)).toBe(true)
    })

    it("lays out the header bytes per §3.11", () => {
        const a = accept()
        expect(a.bytes[0]).toBe(1)
        expect(a.bytes[1]).toBe(ResponseType.Accept)
        expect(bytesEqual(a.bytes.slice(2, 34), txid1)).toBe(true)
        expect(bytesEqual(a.bytes.slice(34, 66), sha256(contract.docBytes))).toBe(true)
    })

    it("DECLINE (counterparty) and CANCEL (issuer) carry len(Fills)=0", () => {
        const dec = must(
            buildResponse(
                { type: ResponseType.Decline, signedAt: 5, fills: [], reason: "条件が合わない" },
                ctx,
                counterpartyPriv,
            ),
        )
        const can = must(
            buildResponse({ type: ResponseType.Cancel, signedAt: 6, fills: [], reason: "" }, ctx, issuerPriv),
        )
        for (const r of [dec, can]) {
            const d = must(decodeResponse(r.bytes, contract.doc))
            expect(d.response.fills).toEqual([])
            expect(verifyResponse(d, ctx).ok).toBe(true)
            // signedAt is a 1-byte uv here, so len(Fills) sits right after it
            expect(r.bytes[67]).toBe(0)
        }
    })

    it("ACCEPT with no counterparty fields still carries a Fills structure (n = 0)", () => {
        const doc = { ...sampleDoc(), fields: sampleDoc().fields.slice(0, 3) }
        const c = must(buildContractPlain(doc, issuerPriv)).contract
        const a = must(
            buildResponse(
                { type: ResponseType.Accept, signedAt: 7, fills: [], reason: "" },
                { contract: c, contractTxid: txid1 },
                counterpartyPriv,
            ),
        )
        expect(Array.from(a.bytes.slice(67, 69))).toEqual([1, 0])
        expect(decodeResponse(a.bytes, doc).ok).toBe(true)
        // len(Fills) = 0 for ACCEPT is rejected (non-canonical)
        const bad = concatBytes(a.bytes.slice(0, 67), uv(0), a.bytes.slice(69))
        expectRule(decodeResponse(bad, doc), "FRAME", "fills")
    })

    it("rejects wrong signer for the type", () => {
        expectRule(
            buildResponse({ type: ResponseType.Decline, signedAt: 1, fills: [], reason: "" }, ctx, issuerPriv),
            "RANGE",
            "signerPub",
        )
        expectRule(
            buildResponse({ type: ResponseType.Cancel, signedAt: 1, fills: [], reason: "" }, ctx, counterpartyPriv),
            "RANGE",
            "signerPub",
        )
        expectRule(
            buildResponse(
                { type: ResponseType.Accept, signedAt: 1, fills: sampleCounterpartyFills, reason: "" },
                ctx,
                outsiderPriv,
            ),
            "RANGE",
            "signerPub",
        )
    })

    it("rejects DECLINE/CANCEL with fills, and missing required counterparty fills", () => {
        expectRule(
            buildResponse(
                { type: ResponseType.Decline, signedAt: 1, fills: sampleCounterpartyFills, reason: "" },
                ctx,
                counterpartyPriv,
            ),
            "FILL",
        )
        expectRule(
            buildResponse(
                {
                    type: ResponseType.Accept,
                    signedAt: 1,
                    fills: [sampleCounterpartyFills[1]!],
                    reason: "",
                },
                ctx,
                counterpartyPriv,
            ),
            "FILL",
        )
        // fills for issuer fields are not allowed in a response
        expectRule(
            buildResponse(
                {
                    type: ResponseType.Accept,
                    signedAt: 1,
                    fills: [{ fieldIndex: 1, kind: "text", value: "x" }, ...sampleCounterpartyFills],
                    reason: "",
                },
                ctx,
                counterpartyPriv,
            ),
            "FILL",
        )
    })

    it("rejects a DECLINE whose encoded len(Fills) ≠ 0", () => {
        const dec = must(
            buildResponse({ type: ResponseType.Decline, signedAt: 5, fills: [], reason: "" }, ctx, counterpartyPriv),
        )
        const bad = concatBytes(dec.bytes.slice(0, 67), uv(1), Uint8Array.of(0), dec.bytes.slice(68))
        expectRule(decodeResponse(bad, contract.doc), "FILL")
    })

    it("rejects reason > 500 characters and forbidden characters", () => {
        expect(
            buildResponse(
                { type: ResponseType.Decline, signedAt: 1, fills: [], reason: "あ".repeat(500) },
                ctx,
                counterpartyPriv,
            ).ok,
        ).toBe(true)
        expectRule(
            buildResponse(
                { type: ResponseType.Decline, signedAt: 1, fills: [], reason: "あ".repeat(501) },
                ctx,
                counterpartyPriv,
            ),
            "CHARS",
        )
        expectRule(
            buildResponse({ type: ResponseType.Decline, signedAt: 1, fills: [], reason: "a‮b" }, ctx, counterpartyPriv),
            "CHARS",
        )
    })

    it("rejects framing errors: version, type, trailing bytes, truncation, non-DER sigR", () => {
        const a = accept()
        const v = a.bytes.slice()
        v[0] = 2
        expectRule(decodeResponse(v, contract.doc), "FRAME", "version")
        const t = a.bytes.slice()
        t[1] = 4
        expectRule(decodeResponse(t, contract.doc), "RANGE", "type")
        expectRule(decodeResponse(bytesOf(a.bytes, 0), contract.doc), "FRAME")
        expect(decodeResponse(a.bytes.slice(0, a.bytes.length - 1), contract.doc).ok).toBe(false)
        const sig = bytesOf(a.response.sigR, 0)
        const w = new ByteWriter()
        w.bytes(a.unsignedBytes)
        writeUv(w, sig.length)
        w.bytes(sig)
        expectRule(decodeResponse(w.toBytes(), contract.doc), "FRAME", "sigR")
    })

    it("verifyResponse reports binding failures", () => {
        const a = accept()
        expect(verifyResponse(a, { contract, contractTxid: sha256(asciiBytes("other")) })).toMatchObject({
            ok: false,
            error: { code: "TXID_MISMATCH" },
        })
        const other = must(
            buildContractPlain(sampleDoc({ meta: { ...sampleDoc().meta, title: "other" } }), issuerPriv),
        ).contract
        expect(verifyResponse(a, { contract: other, contractTxid: txid1 })).toMatchObject({
            ok: false,
            error: { code: "DIGEST_MISMATCH" },
        })
        // a different sigI changes H(sigI) in the pre-image
        const otherSig = { ...contract, sigI: sign(issuerPriv, sha256(asciiBytes("x"))) }
        expect(verifyResponse(a, { contract: otherSig, contractTxid: txid1 })).toMatchObject({
            ok: false,
            error: { code: "BAD_SIGNATURE" },
        })
        // tampered unsigned bytes (signedAt) with the original signature
        const tampered = { ...a, unsignedBytes: a.unsignedBytes.slice() }
        tampered.unsignedBytes[66]! ^= 1
        expect(verifyResponse(tampered, ctx)).toMatchObject({
            ok: false,
            error: { code: "BAD_SIGNATURE" },
        })
    })
})

describe(".bsc container (SPEC §9.3)", () => {
    const rawTx1 = bytesOf(asciiBytes("raw-tx-1"), contract.sigI)
    const t1 = sha256d(rawTx1)
    const ctx1 = { contract, contractTxid: t1 }
    const resp = must(
        buildResponse(
            { type: ResponseType.Accept, signedAt: 9, fills: sampleCounterpartyFills, reason: "" },
            ctx1,
            counterpartyPriv,
        ),
    )
    const rawTx2 = bytesOf(asciiBytes("raw-tx-2"))
    const t2 = sha256d(rawTx2)
    const k = sha256(asciiBytes("K"))

    it("round-trips without and with a response", () => {
        const none = must(
            encodeBscFile({
                txid1: t1,
                txid2: null,
                k,
                contractPlainBytes: built.bytes,
                responseBytes: null,
                rawTx1,
                rawTx2: null,
            }),
        )
        expect(new TextDecoder().decode(none.slice(0, 4))).toBe("BSCX")
        expect(none[4]).toBe(1)
        expect(none.slice(37, 69).every((b) => b === 0)).toBe(true)
        const d0 = must(decodeBscFile(none))
        expect(d0.txid2).toBeNull()
        expect(d0.response).toBeNull()
        expect(bytesEqual(d0.contractPlainBytes, built.bytes)).toBe(true)

        const full = must(
            encodeBscFile({
                txid1: t1,
                txid2: t2,
                k,
                contractPlainBytes: built.bytes,
                responseBytes: resp.bytes,
                rawTx1,
                rawTx2,
            }),
        )
        const d1 = must(decodeBscFile(full))
        expect(d1.txid2 && bytesEqual(d1.txid2, t2)).toBe(true)
        expect(d1.response?.response).toEqual(resp.response)
        expect(bytesEqual(d1.k, k)).toBe(true)
    })

    it("rejects inconsistent presence of txid2 / Response / rawTx2", () => {
        expect(
            encodeBscFile({
                txid1: t1,
                txid2: t2,
                k,
                contractPlainBytes: built.bytes,
                responseBytes: null,
                rawTx1,
                rawTx2,
            }).ok,
        ).toBe(false)
        expect(
            encodeBscFile({
                txid1: t1,
                txid2: null,
                k,
                contractPlainBytes: built.bytes,
                responseBytes: resp.bytes,
                rawTx1,
                rawTx2: null,
            }).ok,
        ).toBe(false)
        expect(
            encodeBscFile({
                txid1: t1,
                txid2: t2,
                k,
                contractPlainBytes: built.bytes,
                responseBytes: resp.bytes,
                rawTx1,
                rawTx2: null,
            }).ok,
        ).toBe(false)
    })

    it("rejects txid mismatches, bad magic/version, trailing bytes and invalid contents", () => {
        expect(
            encodeBscFile({
                txid1: t2,
                txid2: null,
                k,
                contractPlainBytes: built.bytes,
                responseBytes: null,
                rawTx1,
                rawTx2: null,
            }).ok,
        ).toBe(false)
        expect(
            encodeBscFile({
                txid1: t1,
                txid2: t1,
                k,
                contractPlainBytes: built.bytes,
                responseBytes: resp.bytes,
                rawTx1,
                rawTx2,
            }).ok,
        ).toBe(false)
        const good = must(
            encodeBscFile({
                txid1: t1,
                txid2: null,
                k,
                contractPlainBytes: built.bytes,
                responseBytes: null,
                rawTx1,
                rawTx2: null,
            }),
        )
        const m = good.slice()
        m[0] = 0x41
        expectRule(decodeBscFile(m), "FRAME", "magic")
        const v = good.slice()
        v[4] = 2
        expectRule(decodeBscFile(v), "FRAME", "version")
        expectRule(decodeBscFile(bytesOf(good, 0)), "FRAME")
        expect(decodeBscFile(good.slice(0, good.length - 1)).ok).toBe(false)
        // invalid ContractPlain inside
        expect(
            encodeBscFile({
                txid1: t1,
                txid2: null,
                k,
                contractPlainBytes: bytesOf(built.bytes, 0),
                responseBytes: null,
                rawTx1,
                rawTx2: null,
            }).ok,
        ).toBe(false)
        // response not matching the doc's rules (DECLINE signed by issuer)
        const badResp = concatBytes(resp.bytes.slice(0, 1), Uint8Array.of(9), resp.bytes.slice(2))
        expect(
            encodeBscFile({
                txid1: t1,
                txid2: t2,
                k,
                contractPlainBytes: built.bytes,
                responseBytes: badResp,
                rawTx1,
                rawTx2,
            }).ok,
        ).toBe(false)
        expect(
            encodeBscFile({
                txid1: t1,
                txid2: null,
                k: k.slice(1),
                contractPlainBytes: built.bytes,
                responseBytes: null,
                rawTx1,
                rawTx2: null,
            }).ok,
        ).toBe(false)
    })
})
