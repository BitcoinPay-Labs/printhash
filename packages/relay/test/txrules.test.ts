// txrules_test.go と vectors_test.go の移植。packages/bsc/test/vectors.json（SPEC §11）の TS で作った Tx1/Tx2 が
// §7.2 の検査に通り、改変したものが拒否されることを確かめる

import { readFileSync } from "node:fs"
import { BigNumber, Hash, PublicKey, Signature } from "@bsv/sdk"
import {
    bytesEqual,
    compareBytes,
    concatBytes,
    privateKeyFromBytes,
    publicKeyOf,
    serializeTx,
    serializeTxOut,
    toHex,
} from "@printhash/bsc"
import { describe, expect, it } from "vitest"
import {
    buildDataOutput,
    buildEF,
    contractIdemKey,
    fee,
    isEF,
    p2pkhScript,
    p2pkhUnlockingScript,
    parseDataOutput,
    parseMarkerUnlock,
    parseStrict,
    parseTestnetWif,
    responseClientPartHash,
    sponsorKey,
    txidHex,
    validateContract,
    validateParent,
    validateResponse,
    validCompressedPubKey,
    verifyAllInputs,
    verifyInput,
} from "../src/index"
import { expectCode } from "./harness"
import { edit, hexToBytes, randPriv } from "./testkit"

const MAX_C = 1_048_576
const MAX_R = 262_144

interface VecUtxo {
    txid: string
    vout: number
    satoshis: number
    lockingScriptHex: string
}

interface VecResponse {
    name: string
    type: number
    signer: string
    payloadRHex: string
    vout0ScriptHex: string
    tx2SighashPreimageHex: string
    tx2SignatureHex: string
    tx2Hex: string
    tx2Txid: string
    tx2FundedHex: string
    tx2FundedTxid: string
    tx2Fee: number
}

interface Vectors {
    network: string
    inputs: {
        issuerPrivHex: string
        counterpartyPrivHex: string
        sponsorPrivHex: string
        sponsorWif: string
        nHex: string
        anchor: VecUtxo
        txid1: string
        feeSatPerKb: number
        tx1Funding: VecUtxo
        tx2Funding: VecUtxo
    }
    expected: {
        sponsorPub: string
        invMarkI: string
        invMarkC: string
        markIPub: string
        markCPub: string
        vout1ScriptHex: string
        payloadCHex: string
        vout0ScriptHex: string
        tx1UnsignedHex: string
        tx1UnsignedTxid: string
        tx1SignedHex: string
        tx1Fee: number
        txid1: string
        responses: VecResponse[]
    }
}

const v = JSON.parse(readFileSync(new URL("../../bsc/test/vectors.json", import.meta.url), "utf8")) as Vectors
const priv = (h: string) => privateKeyFromBytes(hexToBytes(h))!
const out = (u: VecUtxo) => ({ satoshis: u.satoshis, lockingScript: hexToBytes(u.lockingScriptHex) })

describe("normative vectors (SPEC §11)", () => {
    it("keys, marker and data output encodings agree", () => {
        expect(v.network).toBe("test")
        const sp = priv(v.inputs.sponsorPrivHex)
        expect(toHex(publicKeyOf(sp))).toBe(v.expected.sponsorPub)
        expect(toHex(publicKeyOf(parseTestnetWif(v.inputs.sponsorWif)))).toBe(v.expected.sponsorPub)
        expect(v.expected.invMarkI).toBe(`besign-v1-marker-issuer-${v.inputs.nHex}`)
        expect(v.expected.invMarkC).toBe(`besign-v1-marker-counterparty-${v.inputs.nHex}`)
        expect(toHex(p2pkhScript(publicKeyOf(sp)))).toBe(v.inputs.anchor.lockingScriptHex)
        expect(toHex(buildDataOutput(hexToBytes(v.expected.payloadCHex)))).toBe(v.expected.vout0ScriptHex)
        for (const r of v.expected.responses)
            expect(toHex(buildDataOutput(hexToBytes(r.payloadRHex)))).toBe(r.vout0ScriptHex)
    })

    it("TS-built Tx1 is accepted by /v1/contracts rules", async () => {
        const raw = hexToBytes(v.expected.tx1UnsignedHex)
        const ct = validateContract(raw, MAX_C)
        expect(ct.txid).toBe(v.expected.tx1UnsignedTxid)
        expect(ct.anchor).toEqual({ txid: v.inputs.anchor.txid, vout: v.inputs.anchor.vout })
        expect(toHex(ct.payload)).toBe(v.expected.payloadCHex)
        expect(ct.idemKey).toBe(contractIdemKey(hexToBytes(v.expected.vout0ScriptHex)))
        expect(toHex(ct.tx.outputs[1]!.lockingScript)).toBe(v.expected.vout1ScriptHex)
        validateContract(raw, ct.payload.length)
        await expectCode(() => validateContract(raw, ct.payload.length - 1), "TOO_LARGE")
    })

    it("signed Tx1: valid parent, inputs verify, TS-identical signature", async () => {
        const signedRaw = hexToBytes(v.expected.tx1SignedHex)
        const signed = parseStrict(signedRaw)
        const unsigned = parseStrict(hexToBytes(v.expected.tx1UnsignedHex))
        expect(txidHex(signedRaw)).toBe(v.expected.txid1)
        expect(bytesEqual(signed.inputs[0]!.prevTxid, unsigned.inputs[0]!.prevTxid)).toBe(true)
        expect(bytesEqual(serializeTxOut(signed.outputs[0]!), serializeTxOut(unsigned.outputs[0]!))).toBe(true)
        expect(bytesEqual(serializeTxOut(signed.outputs[1]!), serializeTxOut(unsigned.outputs[1]!))).toBe(true)
        const sp = priv(v.inputs.sponsorPrivHex)
        validateParent(signedRaw, v.expected.txid1, publicKeyOf(sp))
        await expectCode(() => validateParent(signedRaw, v.expected.txid1, publicKeyOf(randPriv())), "BAD_SHAPE")
        await expectCode(() => validateParent(unsigned.raw, v.expected.txid1, publicKeyOf(sp)), "UPSTREAM")
        await expectCode(() => validateParent(unsigned.raw, v.expected.tx1UnsignedTxid, publicKeyOf(sp)), "BAD_SHAPE")
        expect(signed.inputs.length).toBe(2)
        verifyAllInputs(signed, [out(v.inputs.anchor), out(v.inputs.tx1Funding)])
        const f =
            v.inputs.anchor.satoshis + v.inputs.tx1Funding.satoshis - signed.outputs.reduce((s, o) => s + o.satoshis, 0)
        expect(f).toBe(v.expected.tx1Fee)
        expect(fee(signedRaw.length, v.inputs.feeSatPerKb)).toBe(v.expected.tx1Fee)
        // リレーの署名（sign.ts）が TS のリレーの模擬と同じバイト列になる
        const key = sponsorKey(sp)
        const re = {
            version: 1,
            inputs: [
                unsigned.inputs[0]!,
                {
                    prevTxid: signed.inputs[1]!.prevTxid,
                    prevVout: signed.inputs[1]!.prevVout,
                    unlockingScript: new Uint8Array(0),
                    sequence: 0xffffffff,
                },
            ],
            outputs: [...signed.outputs],
            lockTime: 0,
        }
        const prev = [out(v.inputs.anchor), out(v.inputs.tx1Funding)]
        const s0 = p2pkhUnlockingScript(re, 0, prev[0]!, key)
        const s1 = p2pkhUnlockingScript(re, 1, prev[1]!, key)
        re.inputs[0] = { ...re.inputs[0]!, unlockingScript: s0 }
        re.inputs[1] = { ...re.inputs[1]!, unlockingScript: s1 }
        expect(toHex(serializeTx(re))).toBe(v.expected.tx1SignedHex)
    })

    for (const r of v.expected.responses) {
        it(`TS-built Tx2 ${r.name} passes shape and strict script rules`, async () => {
            const parent = parseStrict(hexToBytes(v.expected.tx1SignedHex))
            const markerOut = parent.outputs[1]!
            const raw = hexToBytes(r.tx2Hex)
            const rt = validateResponse(raw, MAX_R)
            expect(rt.txid).toBe(r.tx2Txid)
            expect(rt.marker).toEqual({ txid: v.expected.txid1, vout: 1 })
            expect(toHex(rt.payload)).toBe(r.payloadRHex)
            expect(rt.idemKey).toBe(`R${v.expected.txid1}:1`)
            verifyInput(rt.tx, 0, markerOut)
            const sig = parseMarkerUnlock(rt.tx.inputs[0]!.unlockingScript)
            expect(typeof sig).not.toBe("string")
            expect(toHex(sig as Uint8Array)).toBe(r.tx2SignatureHex)
            // 署名者は種別に応じたマーカー鍵
            // PublicKey.verify は中でもう 1 回 SHA-256 をかける（z = H2(前像)）
            const z = Hash.sha256(Array.from(hexToBytes(r.tx2SighashPreimageHex)))
            const s = Signature.fromDER(Array.from((sig as Uint8Array).slice(0, -1)))
            const byI = PublicKey.fromString(v.expected.markIPub).verify(z, s)
            const byC = PublicKey.fromString(v.expected.markCPub).verify(z, s)
            const want = r.type === 3 ? "issuer" : "counterparty"
            expect(r.signer).toBe(want)
            expect(byI).toBe(want === "issuer")
            expect(byC).toBe(want === "counterparty")
            // リレーの模擬で資金を付けた形
            const fundedRaw = hexToBytes(r.tx2FundedHex)
            const funded = parseStrict(fundedRaw)
            expect(funded.txidHex).toBe(r.tx2FundedTxid)
            expect(responseClientPartHash(funded, 0)).toBe(rt.clientPartHash)
            verifyAllInputs(funded, [markerOut, out(v.inputs.tx2Funding)])
            const f = 1 + v.inputs.tx2Funding.satoshis - funded.outputs.reduce((a, o) => a + o.satoshis, 0)
            expect(f).toBe(r.tx2Fee)
            expect(f).toBe(fee(fundedRaw.length, v.inputs.feeSatPerKb))
            const key = sponsorKey(priv(v.inputs.sponsorPrivHex))
            const re = {
                version: 1,
                inputs: [rt.tx.inputs[0]!, { ...funded.inputs[1]!, unlockingScript: new Uint8Array(0) }],
                outputs: [...funded.outputs],
                lockTime: 0,
            }
            re.inputs[1] = {
                ...re.inputs[1]!,
                unlockingScript: p2pkhUnlockingScript(re, 1, out(v.inputs.tx2Funding), key),
            }
            expect(toHex(serializeTx(re))).toBe(r.tx2FundedHex)
            await expectCode(() => validateResponse(fundedRaw, MAX_R), "BAD_SHAPE")
        })
    }

    it("has ACCEPT, DECLINE and CANCEL", () => {
        expect(v.expected.responses.map((r) => r.name).sort()).toEqual(["ACCEPT", "CANCEL", "DECLINE"])
    })

    describe("Tx1 mutations are rejected", () => {
        const base = hexToBytes(v.expected.tx1UnsignedHex)
        const payload = hexToBytes(v.expected.payloadCHex)
        const [m1, m2] = [hexToBytes(v.expected.markIPub), hexToBytes(v.expected.markCPub)].sort(compareBytes) as [
            Uint8Array,
            Uint8Array,
        ]
        const withPayload = (p: Uint8Array) =>
            edit(base, (tx) => {
                tx.outputs[0]!.lockingScript = buildDataOutput(p)
            })
        const rawMarker = (a: Uint8Array, b: Uint8Array, mOp: number) =>
            concatBytes(Uint8Array.of(0x51, 33), a, Uint8Array.of(33), b, Uint8Array.of(mOp, 0xae))
        const withMarker = (s: Uint8Array) =>
            edit(base, (tx) => {
                tx.outputs[1]!.lockingScript = s
            })
        const badPoint = concatBytes(Uint8Array.of(0x02), new Uint8Array(32).fill(0xff))
        const ef = buildEF(parseStrict(base), [out(v.inputs.anchor)])
        const cases: [string, Uint8Array, string][] = [
            ["empty", new Uint8Array(0), "BAD_SHAPE"],
            ["version 2", edit(base, (tx) => void (tx.version = 2)), "BAD_SHAPE"],
            ["locktime 1", edit(base, (tx) => void (tx.lockTime = 1)), "BAD_SHAPE"],
            ["sequence not final", edit(base, (tx) => void (tx.inputs[0]!.sequence = 0xfffffffe)), "BAD_SHAPE"],
            ["trailing byte", concatBytes(base, Uint8Array.of(0)), "BAD_SHAPE"],
            ["truncated", base.slice(0, -1), "BAD_SHAPE"],
            ["EF form", ef, "BAD_SHAPE"],
            [
                "vin0 unlocking not empty",
                edit(base, (tx) => void (tx.inputs[0]!.unlockingScript = Uint8Array.of(0x51))),
                "BAD_SHAPE",
            ],
            [
                "extra input",
                edit(base, (tx) => {
                    tx.inputs.push({ ...tx.inputs[0]!, prevVout: 9 })
                }),
                "BAD_SHAPE",
            ],
            [
                "extra output",
                edit(base, (tx) => {
                    tx.outputs.push({ satoshis: 1, lockingScript: hexToBytes(v.inputs.anchor.lockingScriptHex) })
                }),
                "BAD_SHAPE",
            ],
            ["one output", edit(base, (tx) => void tx.outputs.pop()), "BAD_SHAPE"],
            ["outputs swapped", edit(base, (tx) => void tx.outputs.reverse()), "BAD_SHAPE"],
            ["vout0 carries 1 sat", edit(base, (tx) => void (tx.outputs[0]!.satoshis = 1)), "BAD_SHAPE"],
            [
                "vout0 non-minimal push",
                edit(base, (tx) => {
                    const l = payload.length
                    tx.outputs[0]!.lockingScript = concatBytes(
                        Uint8Array.of(0x00, 0x6a, 0x4e, l & 0xff, (l >>> 8) & 0xff, (l >>> 16) & 0xff, l >>> 24),
                        payload,
                    )
                }),
                "BAD_SHAPE",
            ],
            [
                "vout0 OP_RETURN without OP_FALSE",
                edit(base, (tx) => void (tx.outputs[0]!.lockingScript = buildDataOutput(payload).slice(1))),
                "BAD_SHAPE",
            ],
            [
                "vout0 trailing opcode",
                edit(
                    base,
                    (tx) =>
                        void (tx.outputs[0]!.lockingScript = concatBytes(
                            buildDataOutput(payload),
                            Uint8Array.of(0x51),
                        )),
                ),
                "BAD_SHAPE",
            ],
            [
                "payload magic",
                withPayload(concatBytes(new TextEncoder().encode("BSGX"), payload.slice(4))),
                "BAD_SHAPE",
            ],
            [
                "payload version 2",
                withPayload(concatBytes(payload.slice(0, 4), Uint8Array.of(2), payload.slice(5))),
                "BAD_SHAPE",
            ],
            [
                "payload kind response",
                withPayload(concatBytes(payload.slice(0, 5), Uint8Array.of(2), payload.slice(6))),
                "BAD_SHAPE",
            ],
            [
                "payload shorter than header+tag",
                withPayload(payload.slice(0, 4 + 1 + 1 + 16 + 33 + 48 + 48 + 12 + 16 - 1)),
                "BAD_SHAPE",
            ],
            ["vout1 carries 2 sat", edit(base, (tx) => void (tx.outputs[1]!.satoshis = 2)), "BAD_SHAPE"],
            ["vout1 keys descending", withMarker(rawMarker(m2, m1, 0x52)), "BAD_SHAPE"],
            ["vout1 duplicate keys", withMarker(rawMarker(m1, m1, 0x52)), "BAD_SHAPE"],
            ["vout1 invalid point", withMarker(rawMarker(m1, badPoint, 0x52)), "BAD_SHAPE"],
            ["vout1 2-of-3 shape", withMarker(rawMarker(m1, m2, 0x53)), "BAD_SHAPE"],
            ["vout1 P2PKH", withMarker(hexToBytes(v.inputs.anchor.lockingScriptHex)), "BAD_SHAPE"],
        ]
        for (const [name, raw, code] of cases) {
            it(name, async () => {
                await expectCode(() => validateContract(raw, MAX_C), code)
            })
        }
    })

    describe("Tx2 mutations are rejected", () => {
        const parent = parseStrict(hexToBytes(v.expected.tx1SignedHex))
        const markerOut = parent.outputs[1]!
        const r = v.expected.responses[0]!
        const base = hexToBytes(r.tx2Hex)
        const payload = hexToBytes(r.payloadRHex)
        const sig = hexToBytes(r.tx2SignatureHex)
        const withUnlock = (u: Uint8Array) => edit(base, (tx) => void (tx.inputs[0]!.unlockingScript = u))
        const withPayload = (p: Uint8Array) =>
            edit(base, (tx) => void (tx.outputs[0]!.lockingScript = buildDataOutput(p)))
        const sig41 = concatBytes(sig.slice(0, -1), Uint8Array.of(0x41))
        const otherTxid = concatBytes(payload.slice(0, 6), new Uint8Array(32).fill(0x11), payload.slice(38))
        const shape: [string, Uint8Array, string][] = [
            ["version 2", edit(base, (tx) => void (tx.version = 2)), "BAD_SHAPE"],
            ["locktime 1", edit(base, (tx) => void (tx.lockTime = 1)), "BAD_SHAPE"],
            ["sequence not final", edit(base, (tx) => void (tx.inputs[0]!.sequence = 0)), "BAD_SHAPE"],
            ["EF form", buildEF(parseStrict(base), [markerOut]), "BAD_SHAPE"],
            ["sighash ALL|FORKID", withUnlock(concatBytes(Uint8Array.of(0, sig41.length), sig41)), "BAD_SHAPE"],
            ["missing OP_0", withUnlock(concatBytes(Uint8Array.of(sig.length), sig)), "BAD_SHAPE"],
            [
                "extra push",
                withUnlock(concatBytes(Uint8Array.of(0, sig.length), sig, Uint8Array.of(0x51))),
                "BAD_SHAPE",
            ],
            ["PUSHDATA1 signature", withUnlock(concatBytes(Uint8Array.of(0, 0x4c, sig.length), sig)), "BAD_SHAPE"],
            [
                "extra input",
                edit(
                    base,
                    (tx) => void tx.inputs.push({ ...tx.inputs[0]!, prevVout: 7, unlockingScript: new Uint8Array(0) }),
                ),
                "BAD_SHAPE",
            ],
            [
                "extra output",
                edit(base, (tx) => void tx.outputs.push({ satoshis: 0, lockingScript: buildDataOutput(payload) })),
                "BAD_SHAPE",
            ],
            ["spends txid1:0", edit(base, (tx) => void (tx.inputs[0]!.prevVout = 0)), "BAD_SHAPE"],
            ["payload contractTxid differs", withPayload(otherTxid), "BAD_SHAPE"],
            [
                "payload kind contract",
                withPayload(concatBytes(payload.slice(0, 5), Uint8Array.of(1), payload.slice(6))),
                "BAD_SHAPE",
            ],
            ["vout0 carries 1 sat", edit(base, (tx) => void (tx.outputs[0]!.satoshis = 1)), "BAD_SHAPE"],
            ["trailing byte", concatBytes(base, Uint8Array.of(0)), "BAD_SHAPE"],
        ]
        for (const [name, raw, code] of shape) {
            it(name, async () => {
                await expectCode(() => validateResponse(raw, MAX_R), code)
            })
        }
        it("payload over limit", async () => {
            validateResponse(base, payload.length)
            await expectCode(() => validateResponse(base, payload.length - 1), "TOO_LARGE")
        })

        // 形は正しいが 0xC3 署名が通らない → SCRIPT_FAILED
        const cp = priv(v.inputs.counterpartyPrivHex)
        const iss = priv(v.inputs.issuerPrivHex)
        const markC = cp.deriveChild(iss.toPublicKey(), v.expected.invMarkC)
        const resign = (k: ReturnType<typeof priv>, highS: boolean): Uint8Array => {
            const pre = hexToBytes(r.tx2SighashPreimageHex)
            const s = k.sign(Hash.sha256(Array.from(pre)))
            if (highS) {
                const n = BigInt(`0x${"fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141"}`)
                const hs = n - BigInt(`0x${s.s.toHex()}`)
                const hsHex = hs.toString(16).padStart(64, "0")
                const forced = new Signature(s.r, new BigNumber(hsHex, 16))
                const der = concatBytes(Uint8Array.from(forced.toDER() as number[]), Uint8Array.of(0xc3))
                return withUnlock(concatBytes(Uint8Array.of(0, der.length), der))
            }
            const der = concatBytes(Uint8Array.from(s.toDER() as number[]), Uint8Array.of(0xc3))
            return withUnlock(concatBytes(Uint8Array.of(0, der.length), der))
        }
        const flip = payload.slice()
        flip[flip.length - 1]! ^= 0x01
        const flipped = sig.slice()
        flipped[10]! ^= 0x01
        const scriptFail: [string, Uint8Array][] = [
            ["payload byte flipped", withPayload(flip)],
            ["DECLINE vout0 under the ACCEPT signature", withPayload(hexToBytes(v.expected.responses[1]!.payloadRHex))],
            ["signed by the counterparty base key", resign(cp, false)],
            ["signed by the sponsor key", resign(priv(v.inputs.sponsorPrivHex), false)],
            ["high-S signature", resign(markC, true)],
            ["signature bit flipped", withUnlock(concatBytes(Uint8Array.of(0, flipped.length), flipped))],
        ]
        it("control: re-signing with markC is accepted", () => {
            verifyInput(parseStrict(resign(markC, false)), 0, markerOut)
        })
        for (const [name, raw] of scriptFail) {
            it(name, () => {
                const rt = validateResponse(raw, MAX_R)
                expect(() => verifyInput(rt.tx, 0, markerOut)).toThrow()
            })
        }
    })
})

describe("txrules units", () => {
    it("data output boundaries", () => {
        for (const n of [6, 75, 76, 255, 256, 65535, 65536, 70000]) {
            const p = new Uint8Array(n).fill(0xab)
            const s = buildDataOutput(p)
            expect(bytesEqual(parseDataOutput(s)!, p)).toBe(true)
            const prefix = n <= 75 ? 1 : n <= 255 ? 2 : n <= 65535 ? 3 : 5
            expect(s.length).toBe(2 + prefix + n)
        }
        const bad = [
            Uint8Array.of(0, 0x6a, 5, 1, 2, 3, 4, 5),
            concatBytes(Uint8Array.of(0, 0x6a, 0x4c, 6), new Uint8Array(6)),
            concatBytes(Uint8Array.of(0, 0x6a, 0x4d, 0x10, 0), new Uint8Array(16)),
            concatBytes(Uint8Array.of(0, 0x6a, 7), new Uint8Array(6)),
            concatBytes(Uint8Array.of(0x6a, 6), new Uint8Array(6)),
            concatBytes(Uint8Array.of(0, 0x6a, 0x51), new Uint8Array(6)),
            Uint8Array.of(0, 0x6a),
        ]
        for (const b of bad) expect(parseDataOutput(b)).toBeNull()
    })

    it("strict parsing rejects malformed serialisations and EF", () => {
        const raw = hexToBytes(v.expected.tx1UnsignedHex)
        const cases = [
            raw.slice(0, -1),
            concatBytes(raw, Uint8Array.of(0)),
            concatBytes(Uint8Array.of(1, 0, 0, 0, 0), raw.slice(5)),
            concatBytes(Uint8Array.of(1, 0, 0, 0, 0xfd, 1, 0), raw.slice(5)),
            concatBytes(raw.slice(0, 41), Uint8Array.of(0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f)),
            Uint8Array.of(1, 0, 0, 0, 0xfe, 0xff, 0xff, 0xff, 0x7f, 0, 0, 0),
        ]
        for (const c of cases) expect(() => parseStrict(c)).toThrow()
        const ef = buildEF(parseStrict(raw), [out(v.inputs.anchor)])
        expect(isEF(ef)).toBe(true)
        expect(() => parseStrict(ef)).toThrow(/extended format/)
    })

    it("compressed public key validity", () => {
        expect(validCompressedPubKey(publicKeyOf(randPriv()))).toBe(true)
        const unc = Uint8Array.from(randPriv().toPublicKey().encode(false) as number[])
        expect(validCompressedPubKey(unc)).toBe(false)
        const p = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn + 1n
        expect(validCompressedPubKey(concatBytes(Uint8Array.of(2), hexToBytes(p.toString(16).padStart(64, "0"))))).toBe(
            false,
        )
        // 曲線上にない x（x = 5 は 02 で曲線上にない）
        let found = false
        for (let x = 1; x < 100 && !found; x++) {
            const b = concatBytes(Uint8Array.of(2), hexToBytes(x.toString(16).padStart(64, "0")))
            try {
                PublicKey.fromString(toHex(b))
            } catch {
                expect(validCompressedPubKey(b)).toBe(false)
                found = true
            }
        }
    })

    it("marker unlock parsing", () => {
        const sig = concatBytes(new Uint8Array(70).fill(0x30), Uint8Array.of(0xc3))
        expect(parseMarkerUnlock(concatBytes(Uint8Array.of(0, sig.length), sig))).toBeInstanceOf(Uint8Array)
        expect(typeof parseMarkerUnlock(Uint8Array.of(0, 8, 1, 2, 3, 4, 5, 6, 7, 0xc3))).toBe("string")
        expect(typeof parseMarkerUnlock(concatBytes(Uint8Array.of(0, 0x4a), new Uint8Array(0x4a)))).toBe("string")
        expect(
            typeof parseMarkerUnlock(concatBytes(Uint8Array.of(0, sig.length), sig.slice(0, -1), Uint8Array.of(0x41))),
        ).toBe("string")
        expect(typeof parseMarkerUnlock(new Uint8Array(0))).toBe("string")
    })
})
