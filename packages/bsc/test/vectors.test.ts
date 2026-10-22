// SPEC §11 normative vectors: test/vectors.json must be reproduced exactly, both
// by the deterministic generator and by recomputation from the stored inputs.

import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { __TEST_ONLY__ } from "../src/envelope"
import {
    aeadDecrypt,
    aeadEncrypt,
    ByteReader,
    bscTxInspector,
    buildContractPlain,
    buildResponse,
    buildTx2,
    buildUnsignedTx1,
    concatBytes,
    decodeDoc,
    decodeSv,
    decodeUv,
    deriveKek,
    deriveMarkerKeys,
    deriveResponseKey,
    ecdh,
    encodeSv,
    encodeUv,
    extractTx1,
    type Fill,
    fromHex,
    hkdf,
    inflateBounded,
    invMarkC,
    invMarkI,
    LIMIT,
    markerLockingScript,
    openPayloadC,
    openPayloadR,
    Party,
    parsePrivateKeyInput,
    parseRawTx,
    privateKeyFromBytes,
    publicKeyOf,
    type ResponseType,
    readFills,
    T_WRAP,
    toHex,
    txidHexToInternal,
} from "../src/index"
import { zeroBomb } from "./bomb"
import { fundAndSign, type Utxo, validateAllInputs } from "./sim"
import { generateVectors } from "./vectors-gen"

const here = dirname(fileURLToPath(import.meta.url))
const VECTORS_PATH = join(here, "vectors.json")

if (process.env["BESIGN_WRITE_VECTORS"] === "1") {
    const v = await generateVectors()
    writeFileSync(VECTORS_PATH, JSON.stringify(v, null, 2) + "\n")
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const V: Json = existsSync(VECTORS_PATH) ? JSON.parse(readFileSync(VECTORS_PATH, "utf8")) : null

function hex(s: string): Uint8Array {
    const b = fromHex(s)
    if (b === null) throw new Error(`bad hex ${s.slice(0, 16)}`)
    return b
}

function utxo(j: Json): Utxo {
    return {
        txid: txidHexToInternal(j.txid)!,
        vout: j.vout,
        satoshis: j.satoshis,
        lockingScript: hex(j.lockingScriptHex),
    }
}

describe("SPEC §11 vectors.json", () => {
    it("exists", () => {
        expect(V).not.toBeNull()
    })

    it("the deterministic generator reproduces vectors.json exactly", async () => {
        const regenerated = await generateVectors()
        expect(JSON.parse(JSON.stringify(regenerated))).toEqual(V)
    })

    it("includes an ECDH x with a leading 0x00 byte", () => {
        const x = V.expected.ecdh[V.expected.ecdhLeadingZero]
        expect(x.startsWith("00")).toBe(true)
        expect(x.length).toBe(64)
    })

    it("recomputes keys, ECDH, KEKs, wraps and marker keys from the stored inputs", async () => {
        const issuer = privateKeyFromBytes(hex(V.inputs.issuerPrivHex))!
        const counterparty = privateKeyFromBytes(hex(V.inputs.counterpartyPrivHex))!
        expect(parsePrivateKeyInput(V.inputs.issuerWif).ok).toBe(true)
        const issuerPub = publicKeyOf(issuer)
        const counterpartyPub = publicKeyOf(counterparty)
        expect(toHex(issuerPub)).toBe(V.expected.issuerPub)
        expect(toHex(counterpartyPub)).toBe(V.expected.counterpartyPub)
        const e = privateKeyFromBytes(hex(V.inputs.eHex))!
        const E = publicKeyOf(e)
        expect(toHex(E)).toBe(V.expected.ephemeralPubE)
        const n = hex(V.inputs.nHex)
        const k = hex(V.inputs.kHex)
        const xI = ecdh(e, issuerPub)
        const xC = ecdh(e, counterpartyPub)
        expect(toHex(xI)).toBe(V.expected.ecdh.issuer)
        expect(toHex(xC)).toBe(V.expected.ecdh.counterparty)
        // Both sides of the ECDH agree.
        expect(toHex(ecdh(issuer, E))).toBe(V.expected.ecdh.issuer)
        expect(toHex(ecdh(counterparty, E))).toBe(V.expected.ecdh.counterparty)
        const kekI = deriveKek(xI, n, E, issuerPub)
        const kekC = deriveKek(xC, n, E, counterpartyPub)
        expect(toHex(kekI)).toBe(V.expected.kek.issuer)
        expect(toHex(kekC)).toBe(V.expected.kek.counterparty)
        const aad = concatBytes(T_WRAP, n)
        expect(toHex(await aeadEncrypt(kekI, new Uint8Array(12), aad, k))).toBe(V.expected.wrap.issuer)
        expect(toHex(await aeadEncrypt(kekC, new Uint8Array(12), aad, k))).toBe(V.expected.wrap.counterparty)
        const sorted = [V.expected.wrap.issuer, V.expected.wrap.counterparty].sort()
        expect([V.expected.wrapA, V.expected.wrapB]).toEqual(sorted)
        expect(toHex((await aeadDecrypt(kekC, new Uint8Array(12), aad, hex(V.expected.wrap.counterparty)))!)).toBe(
            V.inputs.kHex,
        )

        expect(invMarkI(n)).toBe(V.expected.invMarkI)
        expect(invMarkC(n)).toBe(V.expected.invMarkC)
        const mi = deriveMarkerKeys(Party.Issuer, issuer, counterpartyPub, n)
        const mc = deriveMarkerKeys(Party.Counterparty, counterparty, issuerPub, n)
        expect(toHex(mi.markIPub)).toBe(V.expected.markIPub)
        expect(toHex(mi.markCPub)).toBe(V.expected.markCPub)
        expect(toHex(mc.markIPub)).toBe(V.expected.markIPub)
        expect(toHex(mc.markCPub)).toBe(V.expected.markCPub)
        expect(toHex(publicKeyOf(mi.ownMarkPriv))).toBe(V.expected.markIPub)
        expect(toHex(publicKeyOf(mc.ownMarkPriv))).toBe(V.expected.markCPub)
        expect(toHex(markerLockingScript(mi.markIPub, mi.markCPub))).toBe(V.expected.vout1ScriptHex)
    })

    it("recomputes sigI, ContractPlain, Payload_C and Tx1 (unsigned and relay-signed) from the inputs", async () => {
        const issuer = privateKeyFromBytes(hex(V.inputs.issuerPrivHex))!
        const sponsor = privateKeyFromBytes(hex(V.inputs.sponsorPrivHex))!
        const doc = decodeDoc(hex(V.inputs.docHex))
        expect(doc.ok).toBe(true)
        if (!doc.ok) return
        const anchor = utxo(V.inputs.anchor)
        expect(toHex(doc.value.meta.anchor.txid)).toBe(toHex(anchor.txid))
        expect(doc.value.meta.anchor.vout).toBe(anchor.vout)
        const cp = buildContractPlain(doc.value, issuer)
        expect(cp.ok).toBe(true)
        if (!cp.ok) return
        expect(toHex(cp.value.contract.sigI)).toBe(V.expected.sigI)
        expect(toHex(cp.value.bytes)).toBe(V.expected.contractPlainHex)
        const pc = await __TEST_ONLY__.buildPayloadCWithSecrets(cp.value.bytes, {
            n: hex(V.inputs.nHex),
            e: hex(V.inputs.eHex),
            k: hex(V.inputs.kHex),
            iv: hex(V.inputs.ivHex),
        })
        expect(pc.ok).toBe(true)
        if (!pc.ok) return
        expect(toHex(pc.value.payload)).toBe(V.expected.payloadCHex)
        const tx1 = buildUnsignedTx1({
            anchor: doc.value.meta.anchor,
            payloadC: pc.value.payload,
            markerScript: hex(V.expected.vout1ScriptHex),
        })
        expect(tx1.ok).toBe(true)
        if (!tx1.ok) return
        expect(tx1.value.hex).toBe(V.expected.tx1UnsignedHex)
        expect(tx1.value.parsed.txidHex).toBe(V.expected.tx1UnsignedTxid)
        const funded = fundAndSign(tx1.value.parsed, {
            relaySignedClientInputs: new Map([[0, anchor]]),
            presignedClientInputs: new Map(),
            funding: [utxo(V.inputs.tx1Funding)],
            sponsorPriv: sponsor,
            feeSatPerKb: V.inputs.feeSatPerKb,
        })
        expect(funded.parsed.inputs).toHaveLength(2)
        expect(funded.parsed.outputs).toHaveLength(3)
        expect(toHex(funded.parsed.raw)).toBe(V.expected.tx1SignedHex)
        expect(funded.parsed.txidHex).toBe(V.expected.txid1)
        expect(V.inputs.txid1).toBe(V.expected.txid1)
        validateAllInputs(funded.parsed, funded.sources)
    })

    it("both parties open Payload_C from the vector Tx1", async () => {
        const tx1 = parseRawTx(hex(V.expected.tx1SignedHex))
        expect(tx1.ok).toBe(true)
        if (!tx1.ok) return
        const c = extractTx1(tx1.value)
        expect(c.ok).toBe(true)
        if (!c.ok) return
        expect(toHex(c.value.payloadC)).toBe(V.expected.payloadCHex)
        expect(toHex(bscTxInspector.payloadC(tx1.value.raw)!)).toBe(V.expected.payloadCHex)
        for (const [privHex, role] of [
            [V.inputs.issuerPrivHex, Party.Issuer],
            [V.inputs.counterpartyPrivHex, Party.Counterparty],
        ] as const) {
            const o = await openPayloadC(c.value.payloadC, privateKeyFromBytes(hex(privHex))!)
            expect(o.ok).toBe(true)
            if (!o.ok) return
            expect(o.value.role).toBe(role)
            expect(toHex(o.value.contractPlainBytes)).toBe(V.expected.contractPlainHex)
            expect(toHex(o.value.k)).toBe(V.inputs.kHex)
        }
    })

    it("recomputes every Response, sigR, K_R, Payload_R, 0xC3 signature and Tx2 (funded and validated)", async () => {
        const issuer = privateKeyFromBytes(hex(V.inputs.issuerPrivHex))!
        const counterparty = privateKeyFromBytes(hex(V.inputs.counterpartyPrivHex))!
        const sponsor = privateKeyFromBytes(hex(V.inputs.sponsorPrivHex))!
        const txid1 = txidHexToInternal(V.inputs.txid1)!
        const n = hex(V.inputs.nHex)
        const k = hex(V.inputs.kHex)
        expect(toHex(deriveResponseKey(k, n, txid1))).toBe(V.expected.kR)
        const opened = await openPayloadC(hex(V.expected.payloadCHex), counterparty)
        if (!opened.ok) throw new Error("open failed")
        const contract = opened.value.contract
        const markerScript = hex(V.expected.vout1ScriptHex)
        expect(V.expected.responses.map((r: Json) => r.name)).toEqual(["ACCEPT", "DECLINE", "CANCEL"])
        for (const rv of V.expected.responses) {
            const isIssuer = rv.signer === "issuer"
            const priv = isIssuer ? issuer : counterparty
            let fills: Fill[] = []
            if (rv.fillsHex !== "")
                fills = readFills(new ByteReader(hex(rv.fillsHex)), contract.doc.fields.length, "fills")
            const r = buildResponse(
                { type: rv.type as ResponseType, signedAt: V.inputs.signedAt, fills, reason: rv.reason },
                { contract, contractTxid: txid1 },
                priv,
            )
            expect(r.ok, rv.name).toBe(true)
            if (!r.ok) return
            expect(toHex(r.value.bytes)).toBe(rv.responseHex)
            expect(toHex(r.value.r)).toBe(rv.r)
            expect(toHex(r.value.response.sigR)).toBe(rv.sigR)
            const pr = await __TEST_ONLY__.buildPayloadRWithIv(
                r.value.bytes,
                { k, n, contractTxid: txid1, contract },
                hex(rv.ivRHex),
            )
            expect(pr.ok).toBe(true)
            if (!pr.ok) return
            expect(toHex(pr.value.payload)).toBe(rv.payloadRHex)
            const role = isIssuer ? Party.Issuer : Party.Counterparty
            const other = isIssuer ? contract.doc.meta.counterpartyPub : contract.doc.meta.issuerPub
            const mk = deriveMarkerKeys(role, priv, other, n)
            const t2 = buildTx2({ txid1, markerScript, payloadR: pr.value.payload, markPriv: mk.ownMarkPriv })
            expect(t2.ok).toBe(true)
            if (!t2.ok) return
            expect(toHex(t2.value.preimage)).toBe(rv.tx2SighashPreimageHex)
            expect(toHex(t2.value.signature)).toBe(rv.tx2SignatureHex)
            expect(t2.value.hex).toBe(rv.tx2Hex)
            expect(t2.value.parsed.txidHex).toBe(rv.tx2Txid)
            const markerUtxo: Utxo = { txid: txid1, vout: 1, satoshis: 1, lockingScript: markerScript }
            validateAllInputs(t2.value.parsed, [markerUtxo])
            const funded = fundAndSign(t2.value.parsed, {
                relaySignedClientInputs: new Map(),
                presignedClientInputs: new Map([[0, markerUtxo]]),
                funding: [utxo(V.inputs.tx2Funding)],
                sponsorPriv: sponsor,
                feeSatPerKb: V.inputs.feeSatPerKb,
            })
            expect(toHex(funded.parsed.raw)).toBe(rv.tx2FundedHex)
            expect(funded.parsed.txidHex).toBe(rv.tx2FundedTxid)
            validateAllInputs(funded.parsed, funded.sources)
            // The receiving side finds and opens the response in the funded Tx2.
            const payload = bscTxInspector.payloadR(funded.parsed.raw, txid1)
            expect(toHex(payload!)).toBe(rv.payloadRHex)
            const or = await openPayloadR(payload!, { k, n, contractTxid: txid1, contract })
            expect(or.ok).toBe(true)
        }
    })

    it("primitive vectors: RFC 5869 TC1, AES-256-GCM TC16 (non-empty AAD), uv/sv boundaries", async () => {
        const p = V.primitives
        expect(
            toHex(
                hkdf(
                    hex(p.hkdfRfc5869Tc1.ikmHex),
                    hex(p.hkdfRfc5869Tc1.saltHex),
                    hex(p.hkdfRfc5869Tc1.infoHex),
                    p.hkdfRfc5869Tc1.length,
                ),
            ),
        ).toBe("3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865")
        expect(p.hkdfRfc5869Tc1.okmHex).toBe(
            "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865",
        )
        const g = p.aesGcmMcGrewViegaTc16
        expect(toHex(await aeadEncrypt(hex(g.keyHex), hex(g.ivHex), hex(g.aadHex), hex(g.ptHex)))).toBe(g.ctTagHex)
        for (const c of p.uv) {
            expect(toHex(encodeUv(c.value))).toBe(c.hex)
            const d = decodeUv(hex(c.hex))
            expect(d.ok && d.value.value).toBe(c.value)
        }
        for (const c of p.uvReject) expect(decodeUv(hex(c.hex)).ok, c.hex).toBe(false)
        for (const c of p.sv) {
            expect(toHex(encodeSv(c.value))).toBe(c.hex)
            const d = decodeSv(hex(c.hex))
            expect(d.ok && d.value.value).toBe(c.value)
        }
        for (const c of p.svReject) expect(decodeSv(hex(c.hex)).ok, c.hex).toBe(false)
    })

    it("§1.2 rejection cases", () => {
        const names = V.primitives.privateKeyRejects.map((r: Json) => r.name)
        expect(names).toEqual([
            "empty",
            "zero",
            "n",
            "n+5",
            "ff32",
            "hex63",
            "hex65",
            "space01",
            "mainnetWifUncompressed5",
            "mainnetWifCompressedKL",
            "version00Wif",
            "testnetWifUncompressed",
        ])
        for (const r of V.primitives.privateKeyRejects) {
            const parsed = parsePrivateKeyInput(r.input)
            expect(parsed.ok, r.name).toBe(false)
            if (!parsed.ok) expect(parsed.error.code, r.name).toBe(r.code)
        }
        const codes = Object.fromEntries(V.primitives.privateKeyRejects.map((r: Json) => [r.name, r.code]))
        expect(codes).toMatchObject({
            empty: "EMPTY",
            zero: "OUT_OF_RANGE",
            n: "OUT_OF_RANGE",
            "n+5": "OUT_OF_RANGE",
            ff32: "OUT_OF_RANGE",
            mainnetWifUncompressed5: "MAINNET_KEY",
            mainnetWifCompressedKL: "MAINNET_KEY",
            version00Wif: "BAD_FORMAT",
            testnetWifUncompressed: "UNCOMPRESSED_WIF",
        })
        expect(V.primitives.privateKeyRejects.find((r: Json) => r.name === "mainnetWifUncompressed5").input[0]).toBe(
            "5",
        )
        expect(["K", "L"]).toContain(
            V.primitives.privateKeyRejects.find((r: Json) => r.name === "mainnetWifCompressedKL").input[0],
        )
    })

    it("decompression bomb vector is rejected", () => {
        const b = V.primitives.decompressionBomb
        expect(b.limit).toBe(LIMIT)
        const t0 = performance.now()
        const r = inflateBounded(zeroBomb(b.sizeBytes))
        expect(performance.now() - t0).toBeLessThan(1000)
        expect(r.ok).toBe(false)
        if (!r.ok) expect(r.error.code).toBe(b.expected)
    })
})
