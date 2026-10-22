import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { LockingScript, OP, Transaction } from "@bsv/sdk"
import { describe, expect, it } from "vitest"
import {
    asciiBytes,
    bscTxInspector,
    buildTx2,
    buildUnsignedTx1,
    bytesEqual,
    checkTxRules,
    concatBytes,
    deriveMarkerKeys,
    encodeDataOutputScript,
    encodeOutpoint,
    extractPayloadR,
    extractTx1,
    findInputsSpending,
    findMarkerInput,
    fromHex,
    identifyMarkerSigner,
    isExtendedFormat,
    isStrictDerSignature,
    MAX_PAYLOAD_BYTES,
    MAX_RESPONSE_PAYLOAD_BYTES,
    markerUnlockingScript,
    PAYLOAD_MAGIC,
    type ParsedTx,
    Party,
    parseDataOutput,
    parseDataOutputScript,
    parseMarkerOutput,
    parseMarkerUnlockingScript,
    parseRawTx,
    parseRawTxHex,
    publicKeyOf,
    SIGHASH_SINGLE_ACP_FORKID,
    serializeTx,
    serializeTxOut,
    type TxSkeleton,
    toHex,
    toSdkTransaction,
    tx2SighashPreimage,
    txidHexOfRaw,
    txidInternalToHex,
    verifyContractSubmission,
    verifyResponseSubmission,
} from "../src/index"
import { outsiderPriv } from "./helpers"
import { bip143PreimageC3, det, p2pkhScript, type Utxo, validateAllInputs, validateInput } from "./sim"
import { buildScenario } from "./vectors-gen"

const here = dirname(fileURLToPath(import.meta.url))
const fixture = JSON.parse(readFileSync(join(here, "fixtures/woc-testnet-1762100.json"), "utf8")) as {
    txs: Array<{ txid: string; hex: string }>
}

const S = await buildScenario()
const accept = S.responses[0]!
const decline = S.responses[1]!
const cancel = S.responses[2]!
const markerUtxo: Utxo = { txid: S.txid1, vout: 1, satoshis: 1, lockingScript: S.markerScript }

function hex(s: string): Uint8Array {
    return fromHex(s)!
}

function reserialize(tx: TxSkeleton): ParsedTx {
    const p = parseRawTx(serializeTx(tx))
    if (!p.ok) throw new Error(p.error.message)
    return p.value
}

describe("strict raw transaction parsing", () => {
    it("parses real testnet transactions and re-serialises them byte-identically", () => {
        for (const t of fixture.txs) {
            const p = parseRawTxHex(t.hex)
            expect(p.ok).toBe(true)
            if (!p.ok) continue
            expect(p.value.txidHex).toBe(t.txid)
            expect(txidHexOfRaw(p.value.raw)).toBe(t.txid)
            expect(toHex(serializeTx(p.value))).toBe(t.hex)
            expect(toHex(toSdkTransaction(p.value).toUint8Array())).toBe(t.hex)
            expect(toSdkTransaction(p.value).id("hex")).toBe(t.txid)
        }
    })

    it("real non-contract transactions are not contracts (multi-push OP_RETURN, P2PKH only)", () => {
        for (const t of fixture.txs) {
            const p = parseRawTxHex(t.hex)
            if (!p.ok) throw new Error("parse")
            const c = extractTx1(p.value)
            expect(c.ok).toBe(false)
            if (!c.ok) expect(c.error.code).toBe("NO_DATA_OUTPUT")
            expect(bscTxInspector.payloadC(p.value.raw)).toBeNull()
        }
    })

    it("rejects trailing bytes, truncation, EF, empty input and missing inputs/outputs", () => {
        const raw = S.tx1Funded.parsed.raw
        const withTrailing = concatBytes(raw, Uint8Array.of(0))
        const r1 = parseRawTx(withTrailing)
        expect(r1.ok).toBe(false)
        if (!r1.ok) expect(r1.error.code).toBe("TRAILING_BYTES")
        // @bsv/sdk keeps the input bytes verbatim — which is why we never rely on it for this check.
        expect(Transaction.fromBinary(Array.from(withTrailing)).toUint8Array().length).toBe(withTrailing.length)

        const r2 = parseRawTx(raw.slice(0, raw.length - 1))
        expect(r2.ok).toBe(false)
        if (!r2.ok) expect(r2.error.code).toBe("MALFORMED")

        const ef = concatBytes(Uint8Array.of(1, 0, 0, 0, 0, 0, 0, 0, 0, 0xef), raw.slice(4))
        expect(isExtendedFormat(ef)).toBe(true)
        const r3 = parseRawTx(ef)
        expect(r3.ok).toBe(false)
        if (!r3.ok) expect(r3.error.code).toBe("EF_FORMAT")

        const r4 = parseRawTx(new Uint8Array(0))
        expect(!r4.ok && r4.error.code).toBe("EMPTY")

        const noInputs = hex("01000000" + "00" + "01" + "0000000000000000" + "00" + "00000000")
        const r5 = parseRawTx(noInputs)
        expect(!r5.ok && r5.error.code).toBe("NO_INPUTS")

        const oneInput = "01" + "11".repeat(32) + "00000000" + "00" + "ffffffff"
        const noOutputs = hex("01000000" + oneInput + "00" + "00000000")
        const r6 = parseRawTx(noOutputs)
        expect(!r6.ok && r6.error.code).toBe("NO_OUTPUTS")

        const okTx = hex("01000000" + oneInput + "01" + "0100000000000000" + "00" + "00000000")
        expect(parseRawTx(okTx).ok).toBe(true)
    })

    it("rejects non-minimal varints and out-of-range values", () => {
        const oneInput = "11".repeat(32) + "00000000" + "00" + "ffffffff"
        const nonMinimalCount = hex("01000000" + "fd0100" + oneInput + "01" + "0100000000000000" + "00" + "00000000")
        const r1 = parseRawTx(nonMinimalCount)
        expect(!r1.ok && r1.error.code).toBe("NON_CANONICAL")
        const nonMinimalScriptLen = hex(
            "01000000" +
                "01" +
                "11".repeat(32) +
                "00000000" +
                "fd0000" +
                "ffffffff" +
                "01" +
                "0100000000000000" +
                "00" +
                "00000000",
        )
        const r2 = parseRawTx(nonMinimalScriptLen)
        expect(!r2.ok && r2.error.code).toBe("NON_CANONICAL")
        const tooMuch = hex("01000000" + "01" + oneInput + "01" + "ffffffffffffffff" + "00" + "00000000")
        const r3 = parseRawTx(tooMuch)
        expect(!r3.ok && r3.error.code).toBe("MALFORMED")
        const hugeCount = hex("01000000" + "feffffff00" + oneInput)
        expect(parseRawTx(hugeCount).ok).toBe(false)
        expect(parseRawTxHex("zz").ok).toBe(false)
    })

    it("never throws on mutated input", () => {
        const raw = S.responses[0]!.funded.parsed.raw
        let seed = 12345
        for (let i = 0; i < 500; i++) {
            seed = (seed * 1103515245 + 12345) >>> 0
            const m = raw.slice(0, 1 + (seed % raw.length))
            m[seed % m.length]! ^= 1 + (seed % 255)
            expect(() => parseRawTx(m)).not.toThrow()
        }
    })
})

describe("§4.1 data outputs", () => {
    it("encodes the minimal push exactly like @bsv/sdk writeBin and parses it back", () => {
        for (const L of [6, 7, 75, 76, 255, 256, 65535, 65536, 70000]) {
            const payload = det(`payload-${L}`, L)
            const ours = encodeDataOutputScript(payload)
            const sdk = new LockingScript()
                .writeOpCode(OP.OP_FALSE)
                .writeOpCode(OP.OP_RETURN)
                .writeBin(Array.from(payload))
            expect(toHex(ours), `L=${L}`).toBe(toHex(sdk.toUint8Array()))
            const back = parseDataOutputScript(ours)
            expect(back && bytesEqual(back, payload), `L=${L}`).toBe(true)
        }
    })

    it("uses the expected prefixes at the boundaries", () => {
        expect(toHex(encodeDataOutputScript(new Uint8Array(75)).slice(0, 3))).toBe("006a4b")
        expect(toHex(encodeDataOutputScript(new Uint8Array(76)).slice(0, 4))).toBe("006a4c4c")
        expect(toHex(encodeDataOutputScript(new Uint8Array(256)).slice(0, 5))).toBe("006a4d0001")
        expect(toHex(encodeDataOutputScript(new Uint8Array(65536)).slice(0, 7))).toBe("006a4e00000100")
        expect(() => encodeDataOutputScript(new Uint8Array(5))).toThrow(RangeError)
    })

    it("rejects non-canonical or malformed data scripts", () => {
        const p = det("x", 80)
        const cases: Array<[string, Uint8Array]> = [
            ["L < 6", hex("006a05" + "11".repeat(5))],
            ["missing OP_0", concatBytes(Uint8Array.of(0x6a), encodeDataOutputScript(p).slice(1))],
            ["OP_RETURN only", hex("6a")],
            ["non-minimal PUSHDATA1", hex("006a4c4b" + "11".repeat(75))],
            ["non-minimal PUSHDATA2", hex("006a4dff00" + "11".repeat(255))],
            ["non-minimal PUSHDATA4", hex("006a4effff0000" + "11".repeat(65535))],
            ["trailing byte", concatBytes(encodeDataOutputScript(p), Uint8Array.of(0))],
            ["short push", encodeDataOutputScript(p).slice(0, -1)],
            ["two pushes", concatBytes(encodeDataOutputScript(det("a", 10)), hex("0611".padEnd(14, "1")))],
            ["opcode instead of push", hex("006a51")],
            ["truncated PUSHDATA2 prefix", hex("006a4d01")],
        ]
        for (const [name, s] of cases) expect(parseDataOutputScript(s), name).toBeNull()
        expect(parseDataOutput({ satoshis: 1, lockingScript: encodeDataOutputScript(p) })).toBeNull()
        expect(parseDataOutput({ satoshis: 0, lockingScript: encodeDataOutputScript(p) })).not.toBeNull()
    })

    it("marker output must carry exactly 1 satoshi", () => {
        expect(parseMarkerOutput({ satoshis: 1, lockingScript: S.markerScript })).not.toBeNull()
        expect(parseMarkerOutput({ satoshis: 2, lockingScript: S.markerScript })).toBeNull()
        expect(parseMarkerOutput({ satoshis: 0, lockingScript: S.markerScript })).toBeNull()
    })
})

describe("Tx1 (SPEC §5.2)", () => {
    it("has exactly the specified layout", () => {
        const t = S.tx1Unsigned
        expect(t.version).toBe(1)
        expect(t.lockTime).toBe(0)
        expect(t.inputs).toHaveLength(1)
        expect(t.inputs[0]!.unlockingScript).toHaveLength(0)
        expect(t.inputs[0]!.sequence).toBe(0xffffffff)
        expect(toHex(encodeOutpoint({ txid: t.inputs[0]!.prevTxid, vout: t.inputs[0]!.prevVout }))).toBe(
            toHex(encodeOutpoint(S.doc.meta.anchor)),
        )
        expect(t.outputs).toHaveLength(2)
        expect(t.outputs[0]!.satoshis).toBe(0)
        expect(toHex(t.outputs[0]!.lockingScript)).toBe(toHex(encodeDataOutputScript(S.built.payload)))
        expect(t.outputs[1]!.satoshis).toBe(1)
        expect(toHex(t.outputs[1]!.lockingScript)).toBe(toHex(S.markerScript))
        const c = extractTx1(t)
        expect(c.ok).toBe(true)
        if (c.ok) {
            expect(bytesEqual(c.value.payloadC, S.built.payload)).toBe(true)
            expect(bytesEqual(encodeOutpoint(c.value.anchor), encodeOutpoint(S.doc.meta.anchor))).toBe(true)
        }
    })

    it("relay funding keeps the client part and every input validates", () => {
        const f = S.tx1Funded.parsed
        expect(f.outputs.length).toBe(3)
        expect(toHex(serializeTxOut(f.outputs[0]!))).toBe(toHex(serializeTxOut(S.tx1Unsigned.outputs[0]!)))
        expect(toHex(serializeTxOut(f.outputs[1]!))).toBe(toHex(serializeTxOut(S.tx1Unsigned.outputs[1]!)))
        validateAllInputs(f, S.tx1Funded.sources)
        // A relay signature over a modified tx fails.
        const tampered = reserialize({
            ...f,
            outputs: [f.outputs[0]!, f.outputs[1]!, { ...f.outputs[2]!, satoshis: f.outputs[2]!.satoshis - 1 }],
        })
        expect(() => validateInput(tampered, 0, S.anchor)).toThrow()
    })

    it("rejects bad inputs", () => {
        const ok = { anchor: S.doc.meta.anchor, payloadC: S.built.payload, markerScript: S.markerScript }
        const r1 = buildUnsignedTx1({ ...ok, payloadC: S.responses[0]!.payloadR })
        expect(!r1.ok && r1.error.code).toBe("BAD_PAYLOAD")
        const r2 = buildUnsignedTx1({ ...ok, payloadC: S.built.payload.slice(0, 170) })
        expect(!r2.ok && r2.error.code).toBe("BAD_PAYLOAD")
        const big = concatBytes(S.built.payload, new Uint8Array(MAX_PAYLOAD_BYTES))
        const r3 = buildUnsignedTx1({ ...ok, payloadC: big })
        expect(!r3.ok && r3.error.code).toBe("TOO_LARGE")
        const r4 = buildUnsignedTx1({ ...ok, markerScript: S.markerScript.slice(1) })
        expect(!r4.ok && r4.error.code).toBe("BAD_MARKER")
        const r5 = buildUnsignedTx1({ ...ok, anchor: { txid: new Uint8Array(31), vout: 0 } })
        expect(!r5.ok && r5.error.code).toBe("BAD_ANCHOR")
    })

    it("extractTx1 shape errors", () => {
        const t = S.tx1Unsigned
        const noMarker = reserialize({ ...t, outputs: [t.outputs[0]!, { satoshis: 2, lockingScript: S.markerScript }] })
        expect(
            extractTx1(noMarker).ok === false && (extractTx1(noMarker) as { error: { code: string } }).error.code,
        ).toBe("NO_MARKER")
        const respPayload = reserialize({
            ...t,
            outputs: [{ satoshis: 0, lockingScript: encodeDataOutputScript(accept.payloadR) }, t.outputs[1]!],
        })
        const e2 = extractTx1(respPayload)
        expect(!e2.ok && e2.error.code).toBe("NOT_PAYLOAD_C")
        const shortC = reserialize({
            ...t,
            outputs: [
                { satoshis: 0, lockingScript: encodeDataOutputScript(S.built.payload.slice(0, 100)) },
                t.outputs[1]!,
            ],
        })
        const e3 = extractTx1(shortC)
        expect(!e3.ok && e3.error.code).toBe("NOT_PAYLOAD_C")
        const oneOut = reserialize({ ...t, outputs: [t.outputs[0]!] })
        const e4 = extractTx1(oneOut)
        expect(!e4.ok && e4.error.code).toBe("NO_MARKER")
        const e5 = extractTx1({ ...t, inputs: [] })
        expect(!e5.ok && e5.error.code).toBe("NO_INPUT")
    })
})

describe("Tx2 (SPEC §5.3)", () => {
    it("signs the BIP143 0xC3 pre-image (independent implementation agrees with the SDK)", () => {
        for (const r of S.responses) {
            const pre = bip143PreimageC3({
                txid: S.txid1,
                vout: 1,
                scriptCode: S.markerScript,
                amount: 1,
                sequence: 0xffffffff,
                output: r.tx2.outputs[0]!,
            })
            expect(toHex(r.preimage)).toBe(toHex(pre))
            expect(
                toHex(
                    tx2SighashPreimage({ txid1: S.txid1, markerScript: S.markerScript, dataOutput: r.tx2.outputs[0]! }),
                ),
            ).toBe(toHex(pre))
        }
    })

    it("has exactly the specified layout and a strict low-S DER || 0xC3 signature", () => {
        for (const r of S.responses) {
            const t = r.tx2
            expect(t.version).toBe(1)
            expect(t.lockTime).toBe(0)
            expect(t.inputs).toHaveLength(1)
            expect(t.outputs).toHaveLength(1)
            expect(findMarkerInput(t, S.txid1)).toBe(0)
            expect(t.inputs[0]!.sequence).toBe(0xffffffff)
            expect(t.outputs[0]!.satoshis).toBe(0)
            const sig = parseMarkerUnlockingScript(t.inputs[0]!.unlockingScript)
            expect(sig).not.toBeNull()
            expect(toHex(t.inputs[0]!.unlockingScript)).toBe(toHex(markerUnlockingScript(r.signature)))
            expect(sig![sig!.length - 1]).toBe(SIGHASH_SINGLE_ACP_FORKID)
            expect(isStrictDerSignature(sig!.slice(0, -1))).toBe(true)
            expect(checkTxRules(t)).toBeNull()
        }
    })

    it("vin0 validates before and after relay funding (Spend, default and strict flags)", () => {
        for (const r of S.responses) {
            validateAllInputs(r.tx2, [markerUtxo])
            validateAllInputs(r.funded.parsed, r.funded.sources)
            expect(r.funded.parsed.inputs.length).toBe(2)
            expect(r.funded.parsed.outputs.length).toBe(2)
        }
    })

    it("the 0xC3 signature commits to the output at the same index, not to the index itself", () => {
        const r = accept
        const funding = { txid: det("fund-swap"), vout: 3 }
        // Marker input moved to index 1 together with its data output: still valid.
        const moved: TxSkeleton = {
            version: 1,
            lockTime: 0,
            inputs: [
                {
                    prevTxid: funding.txid,
                    prevVout: funding.vout,
                    unlockingScript: new Uint8Array(0),
                    sequence: 0xffffffff,
                },
                r.tx2.inputs[0]!,
            ],
            outputs: [{ satoshis: 1000, lockingScript: p2pkhScript(new Uint8Array(33).fill(2)) }, r.tx2.outputs[0]!],
        }
        const p = reserialize(moved)
        expect(validateInput(p, 1, markerUtxo)).toBe(true)
        expect(findMarkerInput(p, S.txid1)).toBe(1)
        expect(bytesEqual(extractPayloadR(p, S.txid1)!, r.payloadR)).toBe(true)
        // Input moved without its output: invalid.
        const broken = reserialize({ ...moved, outputs: [r.tx2.outputs[0]!, moved.outputs[0]!] })
        expect(() => validateInput(broken, 1, markerUtxo)).toThrow()
        // Changing the data output invalidates the signature.
        const changed = reserialize({
            ...r.tx2,
            outputs: [{ satoshis: 0, lockingScript: encodeDataOutputScript(decline.payloadR) }],
        })
        expect(() => validateInput(changed, 0, markerUtxo)).toThrow()
    })

    it("rejects bad inputs", () => {
        const okp = { txid1: S.txid1, markerScript: S.markerScript, payloadR: accept.payloadR, markPriv: outsiderPriv }
        const r1 = buildTx2(okp)
        expect(!r1.ok && r1.error.code).toBe("KEY_NOT_IN_MARKER")
        const issuerMarkPriv = deriveMarkerKeys(
            Party.Issuer,
            S.issuerPriv,
            publicKeyOf(S.counterpartyPriv),
            S.n,
        ).ownMarkPriv
        const good = { ...okp, markPriv: issuerMarkPriv }
        expect(buildTx2(good).ok).toBe(true)
        const r2 = buildTx2({ ...good, payloadR: S.built.payload })
        expect(!r2.ok && r2.error.code).toBe("BAD_PAYLOAD")
        const otherTxid = concatBytes(PAYLOAD_MAGIC, Uint8Array.of(1, 2), det("other"), accept.payloadR.slice(38))
        const r3 = buildTx2({ ...good, payloadR: otherTxid })
        expect(!r3.ok && r3.error.code).toBe("BAD_PAYLOAD")
        const r4 = buildTx2({
            ...good,
            payloadR: concatBytes(accept.payloadR, new Uint8Array(MAX_RESPONSE_PAYLOAD_BYTES)),
        })
        expect(!r4.ok && r4.error.code).toBe("TOO_LARGE")
        const r5 = buildTx2({ ...good, markerScript: new Uint8Array(71) })
        expect(!r5.ok && r5.error.code).toBe("BAD_MARKER")
        const r6 = buildTx2({ ...good, txid1: new Uint8Array(31) })
        expect(!r6.ok && r6.error.code).toBe("BAD_TXID")
        expect(parseMarkerUnlockingScript(Uint8Array.of(0, 9, ...new Uint8Array(9)))).toBeNull() // last byte not C3
        expect(parseMarkerUnlockingScript(Uint8Array.of(0, 9, ...new Uint8Array(9)), false)).not.toBeNull()
        expect(parseMarkerUnlockingScript(Uint8Array.of(0, 8, ...new Uint8Array(7), 0xc3))).toBeNull()
        expect(() => markerUnlockingScript(new Uint8Array(8))).toThrow(RangeError)
    })

    it("identifies which marker key signed (INVALID_RESPONSE annotation)", () => {
        expect(identifyMarkerSigner(accept.tx2, 0, S.markerScript, S.markIPub, S.markCPub)).toBe("counterparty")
        expect(identifyMarkerSigner(decline.funded.parsed, 0, S.markerScript, S.markIPub, S.markCPub)).toBe(
            "counterparty",
        )
        expect(identifyMarkerSigner(cancel.funded.parsed, 0, S.markerScript, S.markIPub, S.markCPub)).toBe("issuer")
        expect(identifyMarkerSigner(cancel.funded.parsed, 1, S.markerScript, S.markIPub, S.markCPub)).toBeNull()
        expect(identifyMarkerSigner(cancel.funded.parsed, 9, S.markerScript, S.markIPub, S.markCPub)).toBeNull()
    })

    it("finds inputs spending an outpoint", () => {
        const f = accept.funded.parsed
        expect(findInputsSpending(f, S.txid1, 1)).toEqual([0])
        expect(findInputsSpending(f, S.txid1, 0)).toEqual([])
        const dup = { ...f, inputs: [f.inputs[0]!, f.inputs[0]!] }
        expect(findMarkerInput(dup, S.txid1)).toBeNull()
    })
})

describe("§7.1 verification of relay POST answers", () => {
    const sent1 = S.tx1Unsigned.raw
    const got1 = S.tx1Funded.parsed
    const body = (p: ParsedTx, extra: Record<string, unknown> = {}) => ({
        txid: p.txidHex,
        rawTx: toHex(p.raw),
        state: "SEEN",
        ...extra,
    })

    it("accepts the funded Tx1 and returns the locally computed txid", () => {
        const v = verifyContractSubmission(sent1, body(got1, { txid: got1.txidHex.toUpperCase(), state: "SUBMITTED" }))
        expect(v.ok).toBe(true)
        if (v.ok) {
            expect(v.value.txidHex).toBe(got1.txidHex)
            expect(txidInternalToHex(v.value.txid)).toBe(got1.txidHex)
            expect(v.value.state).toBe("SUBMITTED")
            expect(v.value.rawHex).toBe(toHex(got1.raw))
        }
    })

    it("rejects malformed bodies and mismatching transactions", () => {
        const expectCode = (r: ReturnType<typeof verifyContractSubmission>, code: string) => {
            expect(r.ok).toBe(false)
            if (!r.ok) expect(r.error.code).toBe(code)
        }
        expectCode(verifyContractSubmission(sent1, null), "BAD_BODY")
        expectCode(verifyContractSubmission(sent1, [1]), "BAD_BODY")
        expectCode(verifyContractSubmission(sent1, body(got1, { txid: "xyz" })), "BAD_BODY")
        expectCode(verifyContractSubmission(sent1, body(got1, { state: "MINED" })), "BAD_BODY")
        expectCode(verifyContractSubmission(sent1, body(got1, { rawTx: "" })), "BAD_BODY")
        expectCode(verifyContractSubmission(sent1, body(got1, { rawTx: toHex(got1.raw) + "00" })), "BAD_RAW_TX")
        expectCode(verifyContractSubmission(sent1, body(got1, { txid: S.tx1Unsigned.txidHex })), "TXID_MISMATCH")
        expectCode(verifyContractSubmission(new Uint8Array(3), body(got1)), "BAD_SENT_TX")

        const v2 = reserialize({ ...got1, version: 2 })
        expectCode(verifyContractSubmission(sent1, body(v2)), "BAD_TX_RULES")
        const lt = reserialize({ ...got1, lockTime: 5 })
        expectCode(verifyContractSubmission(sent1, body(lt)), "BAD_TX_RULES")
        const seq = reserialize({ ...got1, inputs: [{ ...got1.inputs[0]!, sequence: 0xfffffffe }] })
        expectCode(verifyContractSubmission(sent1, body(seq)), "BAD_TX_RULES")

        const otherAnchor = reserialize({ ...got1, inputs: [{ ...got1.inputs[0]!, prevVout: 7 }] })
        expectCode(verifyContractSubmission(sent1, body(otherAnchor)), "CLIENT_PART_CHANGED")
        const v0 = reserialize({
            ...got1,
            outputs: [
                { satoshis: 0, lockingScript: encodeDataOutputScript(asciiBytes("BSGN\x01\x01 changed")) },
                ...got1.outputs.slice(1),
            ],
        })
        expectCode(verifyContractSubmission(sent1, body(v0)), "CLIENT_PART_CHANGED")
        const v1 = reserialize({
            ...got1,
            outputs: [got1.outputs[0]!, { ...got1.outputs[1]!, satoshis: 2 }, got1.outputs[2]!],
        })
        expectCode(verifyContractSubmission(sent1, body(v1)), "CLIENT_PART_CHANGED")
        const twoChange = reserialize({ ...got1, outputs: [...got1.outputs, got1.outputs[2]!] })
        expectCode(verifyContractSubmission(sent1, body(twoChange)), "CLIENT_PART_CHANGED")
        const swapped = reserialize({ ...got1, outputs: [got1.outputs[1]!, got1.outputs[0]!, got1.outputs[2]!] })
        expectCode(verifyContractSubmission(sent1, body(swapped)), "CLIENT_PART_CHANGED")
    })

    it("verifies Tx2 answers (vin0 incl. unlocking and sequence, vout0)", () => {
        const sent2 = accept.tx2.raw
        const got2 = accept.funded.parsed
        expect(verifyResponseSubmission(sent2, body(got2)).ok).toBe(true)
        const otherSig = reserialize({
            ...got2,
            inputs: [{ ...got2.inputs[0]!, unlockingScript: decline.tx2.inputs[0]!.unlockingScript }, got2.inputs[1]!],
        })
        const r1 = verifyResponseSubmission(sent2, body(otherSig))
        expect(!r1.ok && r1.error.code).toBe("CLIENT_PART_CHANGED")
        const otherOut = reserialize({ ...got2, outputs: [decline.tx2.outputs[0]!, got2.outputs[1]!] })
        const r2 = verifyResponseSubmission(sent2, body(otherOut))
        expect(!r2.ok && r2.error.code).toBe("CLIENT_PART_CHANGED")
        const extra = reserialize({ ...got2, outputs: [...got2.outputs, got2.outputs[1]!] })
        const r3 = verifyResponseSubmission(sent2, body(extra))
        expect(!r3.ok && r3.error.code).toBe("CLIENT_PART_CHANGED")
        // A different response's Tx2 is rejected even though it is valid on its own.
        const r4 = verifyResponseSubmission(sent2, body(decline.funded.parsed))
        expect(!r4.ok && r4.error.code).toBe("CLIENT_PART_CHANGED")
    })
})

describe("bscTxInspector", () => {
    it("extracts Payload_C / Payload_R strictly", () => {
        expect(bytesEqual(bscTxInspector.payloadC(S.tx1Funded.parsed.raw)!, S.built.payload)).toBe(true)
        expect(bscTxInspector.payloadC(accept.funded.parsed.raw)).toBeNull()
        expect(bscTxInspector.payloadC(new Uint8Array([1, 2, 3]))).toBeNull()
        expect(bytesEqual(bscTxInspector.payloadR(accept.funded.parsed.raw, S.txid1)!, accept.payloadR)).toBe(true)
        expect(bscTxInspector.payloadR(accept.funded.parsed.raw, det("other"))).toBeNull()
        expect(bscTxInspector.payloadR(S.tx1Funded.parsed.raw, S.txid1)).toBeNull()
        expect(bscTxInspector.payloadR(new Uint8Array(0), S.txid1)).toBeNull()
        // Output at the marker index is not a data output.
        const p = accept.funded.parsed
        const swapped = reserialize({ ...p, outputs: [p.outputs[1]!, p.outputs[0]!] })
        expect(bscTxInspector.payloadR(swapped.raw, S.txid1)).toBeNull()
        // Output at the marker index carries a Payload_C.
        const wrong = reserialize({
            ...p,
            outputs: [{ satoshis: 0, lockingScript: encodeDataOutputScript(S.built.payload) }, p.outputs[1]!],
        })
        expect(bscTxInspector.payloadR(wrong.raw, S.txid1)).toBeNull()
    })
})
