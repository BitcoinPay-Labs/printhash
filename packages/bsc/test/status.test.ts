import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Hash, type PrivateKey } from "@bsv/sdk"
import { describe, expect, it } from "vitest"
import {
    ByteWriter,
    buildContractPlain,
    buildUnsignedTx1,
    type ChainError,
    computeTxFinality,
    concatBytes,
    deriveMarkerKeys,
    determineStatus,
    docDigest,
    EXPIRY_GRACE_SECONDS,
    encodeDataOutputScript,
    encodeFillsBytes,
    finalityOf,
    fromHex,
    type InclusionVerifier,
    markerLockingScript,
    markerUnlockingScript,
    type ParsedTx,
    Party,
    parseRawTx,
    publicKeyOf,
    ResponseType,
    renderModeFor,
    responseSigPreimage,
    type StatusInput,
    type StatusReport,
    SUBMITTED_WINDOW_SECONDS,
    serializeTx,
    sha256,
    sign,
    type TxOut,
    toHex,
    tx2SighashPreimage,
    txidHexOfRaw,
    txidInternalToHex,
    writeStr,
    writeUv,
} from "../src/index"
import { counterpartyPub as helperCounterpartyPub, outsiderPriv } from "./helpers"
import { det, FakeChain, fundAndSign, sealPayloadCRaw, sealPayloadRRaw, type Utxo } from "./sim"
import { buildScenario, type Scenario } from "./vectors-gen"

const here = dirname(fileURLToPath(import.meta.url))
const F = JSON.parse(readFileSync(join(here, "fixtures/woc-testnet-1762100.json"), "utf8")) as {
    txs: Array<{ txid: string; hex: string }>
}

const SE = await buildScenario() // expiresAt = 1_790_000_000
const S0 = await buildScenario({ expiresAt: 0 })
const NOW = 1_780_000_000
const EXP = SE.doc.meta.expiresAt

const id1 = (s: Scenario) => txidInternalToHex(s.txid1)
const resp = (s: Scenario, name: "ACCEPT" | "DECLINE" | "CANCEL") => s.responses.find((r) => r.name === name)!

function chainWith(s: Scenario, ...raws: Uint8Array[]): FakeChain {
    const c = new FakeChain()
    c.add(s.tx1Funded.parsed.raw)
    for (const r of raws) c.add(r)
    return c
}

function run(s: Scenario, chain: FakeChain, over: Partial<StatusInput> = {}): Promise<StatusReport> {
    return determineStatus({
        id: id1(s),
        priv: s.counterpartyPriv,
        chain,
        network: "mock",
        now: () => NOW,
        ...over,
    })
}

/** Tx2 with an arbitrary vout0 payload, vin0 signed with the given marker key (0xC3). */
function rawTx2(
    s: Scenario,
    payload: Uint8Array,
    markPriv: PrivateKey,
    extra: { inputsBefore?: number } = {},
): Uint8Array {
    const dataOutput: TxOut = { satoshis: 0, lockingScript: encodeDataOutputScript(payload) }
    const pre = tx2SighashPreimage({ txid1: s.txid1, markerScript: s.markerScript, dataOutput })
    const sig = markPriv.sign(Hash.sha256(Array.from(pre)))
    const unlocking = markerUnlockingScript(concatBytes(Uint8Array.from(sig.toDER() as number[]), Uint8Array.of(0xc3)))
    const marker = { prevTxid: s.txid1, prevVout: 1, unlockingScript: unlocking, sequence: 0xffffffff }
    const before = Array.from({ length: extra.inputsBefore ?? 0 }, (_, i) => ({
        prevTxid: det(`pre-${i}`),
        prevVout: i,
        unlockingScript: new Uint8Array(0),
        sequence: 0xffffffff,
    }))
    const fillerOutputs = before.map(() => ({ satoshis: 500, lockingScript: Uint8Array.of(0x51) }))
    return serializeTx({
        version: 1,
        lockTime: 0,
        inputs: [...before, marker],
        outputs: [...fillerOutputs, dataOutput],
    })
}

function markC(s: Scenario): PrivateKey {
    return markerKeys(s).markCPriv
}
function markI(s: Scenario): PrivateKey {
    return markerKeys(s).markIPriv
}
function markerKeys(s: Scenario) {
    return {
        markIPriv: deriveMarkerKeys(Party.Issuer, s.issuerPriv, publicKeyOf(s.counterpartyPriv), s.n).ownMarkPriv,
        markCPriv: deriveMarkerKeys(Party.Counterparty, s.counterpartyPriv, publicKeyOf(s.issuerPriv), s.n).ownMarkPriv,
    }
}

/** Hand-crafted Response bytes (bypasses buildResponse validation). */
function craftResponse(
    s: Scenario,
    p: {
        type: ResponseType
        fills?: Uint8Array | null
        reason?: string
        signerPriv: PrivateKey
        txid?: Uint8Array
        d?: Uint8Array
        signedAt?: number
    },
): Uint8Array {
    const w = new ByteWriter()
    w.u8(1)
    w.u8(p.type)
    w.bytes(p.txid ?? s.txid1)
    w.bytes(p.d ?? docDigest(s.contract.docBytes))
    writeUv(w, p.signedAt ?? 1_760_000_000)
    const fills = p.fills ?? (p.type === ResponseType.Accept ? encodeFillsBytes([]) : new Uint8Array(0))
    writeUv(w, fills.length)
    w.bytes(fills)
    writeStr(w, p.reason ?? "")
    w.bytes(publicKeyOf(p.signerPriv))
    const unsigned = w.toBytes()
    const sigR = sign(
        p.signerPriv,
        responseSigPreimage(p.txid ?? s.txid1, docDigest(s.contract.docBytes), s.contract.sigI, sha256(unsigned)),
    )
    const out = new ByteWriter()
    out.bytes(unsigned)
    writeUv(out, sigR.length)
    out.bytes(sigR)
    return out.toBytes()
}

async function sealedResponse(s: Scenario, bytes: Uint8Array, headerTxid?: Uint8Array): Promise<Uint8Array> {
    return sealPayloadRRaw(bytes, { k: s.k, n: s.n, contractTxid: s.txid1 }, det("iv-r", 12), headerTxid)
}

/** Replace the Tx1 of a scenario by a funded variant (other payload / marker / anchor). */
function variantTx1(
    s: Scenario,
    p: { payloadC?: Uint8Array; markerScript?: Uint8Array; anchor?: { txid: Uint8Array; vout: number } },
): ParsedTx {
    const anchor = p.anchor ?? s.doc.meta.anchor
    const t = buildUnsignedTx1({
        anchor,
        payloadC: p.payloadC ?? s.built.payload,
        markerScript: p.markerScript ?? s.markerScript,
    })
    if (!t.ok) throw new Error(t.error.message)
    const src: Utxo = { ...s.anchor, txid: anchor.txid, vout: anchor.vout }
    return fundAndSign(t.value.parsed, {
        relaySignedClientInputs: new Map([[0, src]]),
        presignedClientInputs: new Map(),
        funding: [s.funding1],
        sponsorPriv: s.sponsorPriv,
    }).parsed
}

function runVariant(
    tx1: ParsedTx,
    priv: PrivateKey,
    chain = new FakeChain(),
    over: Partial<StatusInput> = {},
): Promise<StatusReport> {
    chain.add(tx1.raw)
    return determineStatus({ id: tx1.txidHex, priv, chain, network: "mock", now: () => NOW, ...over })
}

const cErr = (code: ChainError["code"]): ChainError => ({ code, message: code, source: "relay" })

describe("§6 step 0–1: BAD_ID, NOT_FOUND, UNAVAILABLE, NOT_A_CONTRACT", () => {
    it("BAD_ID without any network call", async () => {
        const chain = chainWith(SE)
        for (const bad of ["", "xyz", id1(SE).slice(1), id1(SE) + "0", "g".repeat(64)]) {
            const r = await run(SE, chain, { id: bad })
            expect(r.status).toBe("BAD_ID")
            expect(r.id).toBeNull()
        }
        expect(chain.calls).toHaveLength(0)
        const ok = await run(SE, chain, { id: `  ${id1(SE).toUpperCase()}\n` })
        expect(ok.id).toBe(id1(SE))
    })

    it("NOT_FOUND on 404", async () => {
        const r = await run(SE, new FakeChain())
        expect(r.status).toBe("NOT_FOUND")
        expect(r.tx1).toBeNull()
    })

    it("UNAVAILABLE on network errors, timeouts, 5xx, UPSTREAM, RATE_LIMITED and txid mismatch", async () => {
        for (const code of [
            "NETWORK",
            "TIMEOUT",
            "SERVER_ERROR",
            "UPSTREAM",
            "RATE_LIMITED",
            "BAD_RESPONSE",
        ] as const) {
            const chain = chainWith(SE)
            chain.fail.getTx = cErr(code)
            const r = await run(SE, chain)
            expect(r.status, code).toBe("UNAVAILABLE")
            expect(r.reason?.code).toBe("TX1_FETCH")
        }
        const lying = new FakeChain()
        lying.putRaw(id1(SE), S0.tx1Funded.parsed.raw)
        const r = await run(SE, lying)
        expect(r.status).toBe("UNAVAILABLE")
    })

    it("NOT_A_CONTRACT for real non-contract testnet transactions and wrong shapes", async () => {
        for (const t of F.txs) {
            const chain = new FakeChain()
            chain.add(fromHex(t.hex)!)
            const r = await determineStatus({
                id: t.txid,
                priv: SE.counterpartyPriv,
                chain,
                network: "test",
                now: () => NOW,
                checkInclusion: false,
            })
            expect(r.status).toBe("NOT_A_CONTRACT")
            expect(r.reason?.code).toBe("TX1_SHAPE")
        }
        // vout0 carries a Payload_R instead of a Payload_C.
        const respPayload = variantTx1(SE, { payloadC: SE.built.payload })
        const swapped = parseRawTx(
            serializeTx({
                ...respPayload,
                outputs: [
                    { satoshis: 0, lockingScript: encodeDataOutputScript(resp(SE, "ACCEPT").payloadR) },
                    ...respPayload.outputs.slice(1),
                ],
            }),
        )
        if (!swapped.ok) throw new Error("x")
        expect((await runVariant(swapped.value, SE.counterpartyPriv)).status).toBe("NOT_A_CONTRACT")
        // vout1 is not a 1-sat marker.
        const noMarker = parseRawTx(
            serializeTx({
                ...respPayload,
                outputs: [respPayload.outputs[0]!, { satoshis: 2, lockingScript: SE.markerScript }],
            }),
        )
        if (!noMarker.ok) throw new Error("x")
        expect((await runVariant(noMarker.value, SE.counterpartyPriv)).status).toBe("NOT_A_CONTRACT")
        // Raw bytes that hash to the id but do not re-serialise.
        const garbage = concatBytes(SE.tx1Funded.parsed.raw, Uint8Array.of(0))
        const gid = txidHexOfRaw(garbage)
        const chain = new FakeChain()
        chain.putRaw(gid, garbage)
        const r = await determineStatus({ id: gid, priv: SE.counterpartyPriv, chain, network: "mock", now: () => NOW })
        expect(r.status).toBe("NOT_A_CONTRACT")
        expect(r.reason?.code).toBe("TX1_MALFORMED")
    })
})

describe("§6 steps 2–4: NOT_A_PARTY and INVALID", () => {
    it("NOT_A_PARTY when neither wrap opens", async () => {
        const r = await run(SE, chainWith(SE), { priv: outsiderPriv })
        expect(r.status).toBe("NOT_A_PARTY")
        expect(r.contract).toBeUndefined()
        expect(r.tx1).not.toBeNull()
    })

    it("INVALID when sigI does not verify", async () => {
        const other = await buildScenario({ label: "besign/vectors/other" })
        const cp = buildContractPlain(SE.doc, SE.issuerPriv)
        if (!cp.ok) throw new Error("cp")
        // Same Doc, sigI of another contract (valid DER, wrong signature).
        const w = new ByteWriter()
        writeUv(w, SE.contract.docBytes.length)
        w.bytes(SE.contract.docBytes)
        writeUv(w, other.contract.sigI.length)
        w.bytes(other.contract.sigI)
        const payload = await sealPayloadCRaw(
            w.toBytes(),
            [publicKeyOf(SE.issuerPriv), publicKeyOf(SE.counterpartyPriv)],
            {
                n: SE.n,
                e: SE.e,
                k: SE.k,
                iv: SE.iv,
            },
        )
        const r = await runVariant(variantTx1(SE, { payloadC: payload }), SE.counterpartyPriv)
        expect(r.status).toBe("INVALID")
        expect(r.reason?.message).toMatch(/BAD_SIGNATURE/)
    })

    it("INVALID when the ciphertext is tampered (wrap opens, content does not)", async () => {
        const p = SE.built.payload.slice()
        p[p.length - 20]! ^= 1
        const r = await runVariant(variantTx1(SE, { payloadC: p }), SE.counterpartyPriv)
        expect(r.status).toBe("INVALID")
        expect(r.reason?.message).toMatch(/DECRYPT/)
    })

    it("INVALID when META.anchor differs from Tx1 vin0", async () => {
        const r = await runVariant(
            variantTx1(SE, { anchor: { txid: det("another-anchor"), vout: 0 } }),
            SE.counterpartyPriv,
        )
        expect(r.status).toBe("INVALID")
        expect(r.reason?.code).toBe("ANCHOR_MISMATCH")
        expect(r.contract).toBeDefined()
    })

    it("INVALID when the key opens a wrap but is not in META", async () => {
        const payload = await sealPayloadCRaw(
            SE.contractPlainBytes,
            [publicKeyOf(SE.issuerPriv), publicKeyOf(outsiderPriv)],
            {
                n: SE.n,
                e: SE.e,
                k: SE.k,
                iv: SE.iv,
            },
        )
        const r = await runVariant(variantTx1(SE, { payloadC: payload }), outsiderPriv)
        expect(r.status).toBe("INVALID")
        expect(r.reason?.code).toBe("NOT_IN_META")
    })

    it("INVALID when the marker keys differ", async () => {
        const wrongMarker = markerLockingScript(SE.markIPub, helperCounterpartyPub)
        for (const priv of [SE.counterpartyPriv, SE.issuerPriv]) {
            const r = await runVariant(variantTx1(SE, { markerScript: wrongMarker }), priv)
            expect(r.status).toBe("INVALID")
            expect(r.reason?.code).toBe("MARKER_MISMATCH")
        }
    })
})

describe("§6 step 5: unspent → PENDING / EXPIRED / SUBMITTED", () => {
    it("PENDING for both parties (roles and marker keys reported)", async () => {
        for (const [priv, role] of [
            [SE.counterpartyPriv, Party.Counterparty],
            [SE.issuerPriv, Party.Issuer],
        ] as const) {
            const r = await run(SE, chainWith(SE), { priv })
            expect(r.status).toBe("PENDING")
            expect(r.role).toBe(role)
            expect(r.markerCheck).toBe("MATCH")
            expect(toHex(r.markIPub!)).toBe(toHex(SE.markIPub))
            expect(toHex(r.k!)).toBe(toHex(SE.k))
            expect(r.provisional).toBe(false)
            expect(r.tx1Source).toBe("chain")
        }
        const noExpiry = await run(S0, chainWith(S0), { now: () => 4_000_000_000 })
        expect(noExpiry.status).toBe("PENDING")
    })

    it("EXPIRED strictly after expiresAt", async () => {
        expect((await run(SE, chainWith(SE), { now: () => EXP })).status).toBe("PENDING")
        expect((await run(SE, chainWith(SE), { now: () => EXP + 1 })).status).toBe("EXPIRED")
    })

    it("SUBMITTED for a fresh local Tx2 that passes the response checks", async () => {
        const a = resp(SE, "ACCEPT")
        const local = { rawTx: toHex(a.tx2.raw), submittedAt: NOW - 100 }
        const r = await run(SE, chainWith(SE), { localTx2: local })
        expect(r.status).toBe("SUBMITTED")
        expect(r.provisional).toBe(true)
        expect(r.response?.type).toBe(ResponseType.Accept)
        expect(r.txid2).toBe(a.tx2.txidHex)
        expect(r.tx2Finality).toBe("unconfirmed")
        // Exactly at the window edge, and after it.
        expect(
            (
                await run(SE, chainWith(SE), {
                    localTx2: { rawTx: a.tx2.raw, submittedAt: NOW - SUBMITTED_WINDOW_SECONDS },
                })
            ).status,
        ).toBe("SUBMITTED")
        const late = await run(SE, chainWith(SE), {
            localTx2: { rawTx: a.tx2.raw, submittedAt: NOW - SUBMITTED_WINDOW_SECONDS - 1 },
        })
        expect(late.status).toBe("PENDING")
        // Expired contract with a fresh local response is still SUBMITTED.
        const exp = await run(SE, chainWith(SE), {
            now: () => EXP + 10,
            localTx2: { rawTx: a.tx2.raw, submittedAt: EXP },
        })
        expect(exp.status).toBe("SUBMITTED")
    })

    it("ignores local Tx2s that do not spend txid1:1 or fail the checks", async () => {
        const other = resp(S0, "ACCEPT")
        const r1 = await run(SE, chainWith(SE), { localTx2: { rawTx: other.tx2.raw, submittedAt: NOW } })
        expect(r1.status).toBe("PENDING")
        expect(r1.warnings.map((w) => w.code)).toContain("LOCAL_TX2_IGNORED")
        const bad = rawTx2(SE, SE.built.payload, markC(SE))
        const r2 = await run(SE, chainWith(SE), { localTx2: { rawTx: bad, submittedAt: NOW } })
        expect(r2.status).toBe("PENDING")
        expect(r2.warnings.map((w) => w.code)).toContain("LOCAL_TX2_IGNORED")
        const r3 = await run(SE, chainWith(SE), { localTx2: { rawTx: "zz", submittedAt: NOW } })
        expect(r3.status).toBe("PENDING")
    })

    it("UNAVAILABLE (not PENDING) when the spent query fails", async () => {
        for (const code of ["NOT_FOUND", "UPSTREAM", "NETWORK"] as const) {
            const chain = chainWith(SE)
            chain.fail.getSpent = cErr(code)
            const r = await run(SE, chain)
            expect(r.status, code).toBe("UNAVAILABLE")
            expect(r.reason?.code).toBe("SPENT_QUERY")
            expect(r.contract).toBeDefined()
        }
    })

    it("prefers localTx1 and ignores a mismatching one", async () => {
        const empty = new FakeChain()
        const r = await run(SE, empty, { localTx1: { rawTx: SE.tx1Funded.parsed.raw, submittedAt: NOW } })
        expect(r.status).toBe("PENDING")
        expect(r.tx1Source).toBe("local")
        expect(empty.calls.some((c) => c.startsWith("getTx:"))).toBe(false)
        const r2 = await run(SE, chainWith(SE), { localTx1: { rawTx: S0.tx1Funded.parsed.raw, submittedAt: NOW } })
        expect(r2.status).toBe("PENDING")
        expect(r2.tx1Source).toBe("chain")
        expect(r2.warnings.map((w) => w.code)).toContain("LOCAL_TX1_IGNORED")
    })
})

describe("§6 step 5: spent → EXECUTED / LATE_ACCEPT / DECLINED / CANCELLED", () => {
    it("EXECUTED (no expiry), provisional until Tx2 is final", async () => {
        const a = resp(S0, "ACCEPT")
        const r = await run(S0, chainWith(S0, a.funded.parsed.raw))
        expect(r.status).toBe("EXECUTED")
        expect(r.provisional).toBe(true)
        expect(r.txid2).toBe(a.funded.parsed.txidHex)
        expect(r.markerInputIndex).toBe(0)
        expect(r.response?.type).toBe(ResponseType.Accept)
        expect(toHex(r.responseBytes!)).toBe(toHex(a.decoded.bytes))
        expect(r.tx2Finality).toBe("unconfirmed")
        // Executed without waiting for a block (only FAILED inclusion holds it back).
        expect(renderModeFor(r)).toBe("EXECUTED")
    })

    it("DECLINED and CANCELLED", async () => {
        const d = await run(S0, chainWith(S0, resp(S0, "DECLINE").funded.parsed.raw), { priv: S0.issuerPriv })
        expect(d.status).toBe("DECLINED")
        expect(d.response?.reason).toBe(resp(S0, "DECLINE").reason)
        expect(renderModeFor(d)).toBe("DECLINED")
        const c = await run(S0, chainWith(S0, resp(S0, "CANCEL").funded.parsed.raw))
        expect(c.status).toBe("CANCELLED")
        expect(c.provisional).toBe(true)
    })

    it("ACCEPT with expiry is judged by the verified block time of Tx2 (EXPIRY_GRACE)", async () => {
        const a = resp(SE, "ACCEPT")
        const cases: Array<[number, string]> = [
            [EXP - 1000, "EXECUTED"],
            [EXP + EXPIRY_GRACE_SECONDS, "EXECUTED"],
            [EXP + EXPIRY_GRACE_SECONDS + 1, "LATE_ACCEPT"],
        ]
        for (const [blockTime, expected] of cases) {
            const chain = chainWith(SE, a.funded.parsed.raw)
            chain.mine([id1(SE)], blockTime - 600)
            chain.mine([a.funded.parsed.txidHex], blockTime)
            chain.mine(["ab".repeat(32)], blockTime + 600)
            // The device clock is far in the future; only the block time counts.
            const r = await run(SE, chain, { now: () => EXP + 10 * EXPIRY_GRACE_SECONDS, crossCheck: chain.crossCheck })
            expect(r.status, String(blockTime)).toBe(expected)
            expect(r.expiryBasis).toBe("block")
            expect(r.t2).toBe(blockTime)
            expect(r.inclusion2).toBe("MOCK")
            expect(r.tx2?.confirmations).toBe(2)
            expect(r.tx2Finality).toBe("1conf") // MOCK never counts as CONFIRMED_2SRC
            expect(r.inclusion1).toBe("MOCK")
            expect(r.tx1?.confirmations).toBe(3)
            expect(r.provisional).toBe(true)
        }
        expect(EXPIRY_GRACE_SECONDS).toBe(7200)
    })

    it("unconfirmed ACCEPT with expiry is judged provisionally by the device clock", async () => {
        const a = resp(SE, "ACCEPT")
        const r1 = await run(SE, chainWith(SE, a.funded.parsed.raw), { now: () => EXP + EXPIRY_GRACE_SECONDS })
        expect(r1.status).toBe("EXECUTED")
        expect(r1.expiryBasis).toBe("device")
        expect(r1.provisional).toBe(true)
        expect(r1.warnings.map((w) => w.code)).toContain("EXPIRY_BY_DEVICE_TIME")
        const r2 = await run(SE, chainWith(SE, a.funded.parsed.raw), { now: () => EXP + EXPIRY_GRACE_SECONDS + 1 })
        expect(r2.status).toBe("LATE_ACCEPT")
        expect(r2.provisional).toBe(true)
        expect(renderModeFor(r2)).toBe("LATE_ACCEPT")
    })

    it("final finality requires ≥ 2 confirmations and CONFIRMED_2SRC (then not provisional)", async () => {
        const a = resp(SE, "ACCEPT")
        const chain = chainWith(SE, a.funded.parsed.raw)
        chain.mine([id1(SE), a.funded.parsed.txidHex], EXP - 5000)
        chain.mine(["cd".repeat(32)], EXP - 4000)
        const confirmed: InclusionVerifier = async (_t, proof) => ({
            inclusion: "CONFIRMED_2SRC",
            blockHash: proof.target,
            height: 1000,
            blockTime: EXP - 5000,
            problem: null,
            message: null,
        })
        const r = await run(SE, chain, { network: "test", inclusionVerifier: confirmed })
        expect(r.status).toBe("EXECUTED")
        expect(r.tx1Finality).toBe("final")
        expect(r.tx2Finality).toBe("final")
        expect(r.inclusion2).toBe("CONFIRMED_2SRC")
        expect(r.provisional).toBe(false)
        expect(renderModeFor(r)).toBe("EXECUTED")
        // RELAY_ONLY keeps it at 1conf.
        const relayOnly: InclusionVerifier = async (t, p, d) => ({
            ...(await confirmed(t, p, d)),
            inclusion: "RELAY_ONLY",
            problem: "WOC_UNREACHABLE",
        })
        const r2 = await run(SE, chain, { network: "test", inclusionVerifier: relayOnly })
        expect(r2.tx2Finality).toBe("1conf")
        expect(r2.provisional).toBe(true)
        // FAILED: warning, block time not trusted → device-time judgement.
        const failed: InclusionVerifier = async () => ({
            inclusion: "FAILED",
            blockHash: null,
            height: null,
            blockTime: null,
            problem: "WOC_MISMATCH",
            message: "x",
        })
        const r3 = await run(SE, chain, { network: "test", inclusionVerifier: failed })
        expect(r3.inclusion2).toBe("FAILED")
        expect(r3.expiryBasis).toBe("device")
        expect(r3.warnings.map((w) => w.code)).toContain("INCLUSION_FAILED")
        expect(renderModeFor(r3)).toBe("EXECUTED_UNCONFIRMED")
        // Real verification on the mock chain with network 'test' fails (regtest PoW > testnet powLimit).
        const r4 = await run(SE, chain, { network: "test", crossCheck: chain.crossCheck })
        expect(r4.inclusion2).toBe("FAILED")
        expect(r4.tx2?.inclusionProblem).toBe("ABOVE_POW_LIMIT")
    })

    it("finds the marker input at any index (vout[i] paired with vin[i])", async () => {
        const a = resp(S0, "ACCEPT")
        const raw = rawTx2(S0, a.payloadR, markC(S0), { inputsBefore: 2 })
        const r = await run(S0, chainWith(S0, raw))
        expect(r.status).toBe("EXECUTED")
        expect(r.markerInputIndex).toBe(2)
    })

    it("warns when spent.vin differs from the marker input index", async () => {
        const a = resp(S0, "ACCEPT")
        const chain = chainWith(S0, a.funded.parsed.raw)
        chain.spentOverride = () => ({
            ok: true,
            value: { spent: true, txid: a.funded.parsed.txidHex, vin: 5, status: "unconfirmed" },
        })
        const r = await run(S0, chain)
        expect(r.status).toBe("EXECUTED")
        expect(r.warnings.map((w) => w.code)).toContain("SPENT_VIN_MISMATCH")
    })
})

describe("§6 step 5: a mined Tx2 is never judged late by the device clock", () => {
    // Tx2 (ACCEPT) was mined 66 minutes BEFORE expiresAt and has 7 confirmations;
    // the status is checked long after expiresAt + EXPIRY_GRACE.
    const LATE_NOW = EXP + 3 * EXPIRY_GRACE_SECONDS
    const a = resp(SE, "ACCEPT")
    const txid2 = a.funded.parsed.txidHex

    function minedOnTime(): { chain: FakeChain; tx2Block: string; nextBlock: string } {
        const chain = chainWith(SE, a.funded.parsed.raw)
        chain.mine([id1(SE)], EXP - 5000)
        const b2 = chain.mine([txid2], EXP - 4000)
        const blocks = []
        for (let i = 0; i < 6; i++) blocks.push(chain.mine([String(i).repeat(64)], EXP - 4000 + 600 * (i + 1)))
        return { chain, tx2Block: b2.hash, nextBlock: blocks[0]!.hash }
    }

    function expectUndetermined(r: StatusReport): void {
        expect(r.status).not.toBe("LATE_ACCEPT")
        expect(r.status).toBe("UNAVAILABLE")
        expect(r.expiryBasis).toBe("unknown")
        expect(r.reason?.code).toBe("TX2_FETCH")
        expect(r.provisional).toBe(false)
        expect(renderModeFor(r)).toBeNull()
        expect(r.warnings.map((w) => w.code)).not.toContain("EXPIRY_BY_DEVICE_TIME")
        // The decrypted contract and the on-chain answer are still attached.
        expect(r.contract).toBeDefined()
        expect(r.txid2).toBe(txid2)
        expect(r.response?.type).toBe(ResponseType.Accept)
        expect(r.t2).toBeUndefined()
    }

    it("sanity: with the verified block time the ACCEPT is EXECUTED", async () => {
        const { chain } = minedOnTime()
        const r = await run(SE, chain, { now: () => LATE_NOW })
        expect(r.status).toBe("EXECUTED")
        expect(r.expiryBasis).toBe("block")
        expect(r.t2).toBe(EXP - 4000)
        expect(r.tx2?.confirmations).toBe(7)
    })

    it("proof lookup failure → UNAVAILABLE (expiry undetermined), not LATE_ACCEPT", async () => {
        const { chain } = minedOnTime()
        chain.fail.getProof = cErr("UPSTREAM")
        const r = await run(SE, chain, { now: () => LATE_NOW })
        expectUndetermined(r)
        expect(r.tx2?.confirmations).toBe(7)
        expect(r.warnings.map((w) => w.code)).toContain("PROOF_UNAVAILABLE")
    })

    it("confirmation lookup failure → UNAVAILABLE, not LATE_ACCEPT", async () => {
        const { chain } = minedOnTime()
        chain.fail.getTxStatus = cErr("TIMEOUT")
        const r = await run(SE, chain, { now: () => LATE_NOW })
        expectUndetermined(r)
        expect(r.tx2?.confirmations).toBeNull()
        expect(r.warnings.map((w) => w.code)).toContain("TX_STATUS_UNAVAILABLE")
    })

    it("header unavailable → UNAVAILABLE with a (previously silent) warning", async () => {
        const { chain } = minedOnTime()
        chain.fail.getHeader = cErr("NETWORK")
        const r = await run(SE, chain, { now: () => LATE_NOW })
        expectUndetermined(r)
        expect(r.inclusion2).toBeNull()
        expect(r.tx2?.inclusionProblem).toBe("HEADER_UNAVAILABLE")
        expect(
            r.warnings.some((w) => w.code === "PROOF_UNAVAILABLE" && w.message.startsWith("Tx2: HEADER_UNAVAILABLE")),
        ).toBe(true)
    })

    it("next header unavailable (H0 verified, H1 not) → UNAVAILABLE, not LATE_ACCEPT", async () => {
        const { chain, nextBlock } = minedOnTime()
        const orig = chain.getHeader.bind(chain)
        chain.getHeader = async (h) => (h === nextBlock ? { ok: false, error: cErr("UPSTREAM") } : orig(h))
        const r = await run(SE, chain, { now: () => LATE_NOW })
        expectUndetermined(r)
        expect(r.tx2?.inclusionProblem).toBe("NEXT_HEADER_UNAVAILABLE")
        expect(
            r.warnings.some(
                (w) => w.code === "PROOF_UNAVAILABLE" && w.message.startsWith("Tx2: NEXT_HEADER_UNAVAILABLE"),
            ),
        ).toBe(true)
    })

    it("inclusion FAILED (e.g. WoC 404 for a fresh block) → UNAVAILABLE, not LATE_ACCEPT", async () => {
        const { chain } = minedOnTime()
        const failed: InclusionVerifier = async () => ({
            inclusion: "FAILED",
            blockHash: null,
            height: null,
            blockTime: null,
            problem: "WOC_MISMATCH",
            message: "x",
        })
        const r = await run(SE, chain, { now: () => LATE_NOW, network: "test", inclusionVerifier: failed })
        expectUndetermined(r)
        expect(r.inclusion2).toBe("FAILED")
        expect(r.warnings.map((w) => w.code)).toContain("INCLUSION_FAILED")
    })

    it("checkInclusion: false (unknown confirmations) after the grace period → UNAVAILABLE", async () => {
        const { chain } = minedOnTime()
        const r = await run(SE, chain, { now: () => LATE_NOW, checkInclusion: false })
        expectUndetermined(r)
    })

    it("within the grace period an unverified mined Tx2 is provisionally EXECUTED (T2 ≤ now)", async () => {
        for (const now of [EXP - 10, EXP + EXPIRY_GRACE_SECONDS]) {
            const { chain } = minedOnTime()
            chain.fail.getProof = cErr("UPSTREAM")
            const r = await run(SE, chain, { now: () => now })
            expect(r.status, String(now)).toBe("EXECUTED")
            expect(r.expiryBasis).toBe("device")
            expect(r.provisional).toBe(true)
            expect(r.warnings.map((w) => w.code)).toContain("EXPIRY_BY_DEVICE_TIME")
        }
        const { chain } = minedOnTime()
        chain.fail.getProof = cErr("UPSTREAM")
        expectUndetermined(await run(SE, chain, { now: () => EXP + EXPIRY_GRACE_SECONDS + 1 }))
    })

    it("a known-unconfirmed Tx2 is still judged by the device clock (SPEC §6 step 5)", async () => {
        const chain = chainWith(SE, a.funded.parsed.raw)
        const r = await run(SE, chain, { now: () => LATE_NOW })
        expect(r.tx2?.confirmations).toBe(0)
        expect(r.status).toBe("LATE_ACCEPT")
        expect(r.expiryBasis).toBe("device")
        expect(r.provisional).toBe(true)
    })
})

describe("§6 step 5: INVALID_RESPONSE and UNAVAILABLE", () => {
    async function invalid(payload: Uint8Array, markPriv = markC(S0), priv: PrivateKey = S0.counterpartyPriv) {
        const raw = rawTx2(S0, payload, markPriv)
        return run(S0, chainWith(S0, raw), { priv })
    }

    it("vout[i] is not a Payload_R for this contract", async () => {
        const r1 = await invalid(S0.built.payload)
        expect(r1.status).toBe("INVALID_RESPONSE")
        expect(r1.reason?.message).toMatch(/NOT_PAYLOAD_R/)
        const otherTxid = concatBytes(
            resp(S0, "ACCEPT").payloadR.slice(0, 6),
            det("x"),
            resp(S0, "ACCEPT").payloadR.slice(38),
        )
        const r2 = await invalid(otherTxid)
        expect(r2.status).toBe("INVALID_RESPONSE")
        expect(r2.reason?.message).toMatch(/TXID_MISMATCH/)
        const tampered = resp(S0, "ACCEPT").payloadR.slice()
        tampered[tampered.length - 1]! ^= 1
        const r3 = await invalid(tampered)
        expect(r3.reason?.message).toMatch(/DECRYPT/)
    })

    it("vout[i] is not a data output", async () => {
        const a = resp(S0, "ACCEPT").funded.parsed
        const swapped = serializeTx({ ...a, outputs: [a.outputs[1]!, a.outputs[0]!] })
        const r = await run(S0, chainWith(S0, swapped))
        expect(r.status).toBe("INVALID_RESPONSE")
        expect(r.reason?.code).toBe("TX2_NO_DATA_OUTPUT")
    })

    it("wrong signer by type, wrong contractTxid / D inside, missing required fields", async () => {
        const cpPriv = S0.counterpartyPriv
        const cases: Array<[string, Uint8Array]> = [
            [
                "ACCEPT signed by the issuer",
                craftResponse(S0, {
                    type: ResponseType.Accept,
                    signerPriv: S0.issuerPriv,
                    fills: encodeFillsBytes(resp(S0, "ACCEPT").decoded.response.fills),
                }),
            ],
            ["CANCEL signed by the counterparty", craftResponse(S0, { type: ResponseType.Cancel, signerPriv: cpPriv })],
            [
                "ACCEPT without the required counterparty signature",
                craftResponse(S0, { type: ResponseType.Accept, signerPriv: cpPriv }),
            ],
            [
                "Response.contractTxid ≠ txid1",
                craftResponse(S0, { type: ResponseType.Decline, signerPriv: cpPriv, txid: det("wrong-txid") }),
            ],
            [
                "Response.D ≠ H(Doc)",
                craftResponse(S0, { type: ResponseType.Decline, signerPriv: cpPriv, d: det("wrong-d") }),
            ],
            [
                "DECLINE with non-empty Fills",
                craftResponse(S0, { type: ResponseType.Decline, signerPriv: cpPriv, fills: encodeFillsBytes([]) }),
            ],
        ]
        for (const [name, bytes] of cases) {
            const r = await invalid(await sealedResponse(S0, bytes))
            expect(r.status, name).toBe("INVALID_RESPONSE")
            expect(r.reason?.code, name).toBe("PAYLOAD_R")
        }
        // Sanity: the crafter produces valid responses when used correctly.
        const okDecline = craftResponse(S0, { type: ResponseType.Decline, signerPriv: cpPriv, reason: "no" })
        expect((await invalid(await sealedResponse(S0, okDecline))).status).toBe("DECLINED")
    })

    it("a tampered sigR is INVALID_RESPONSE", async () => {
        const a = resp(S0, "ACCEPT").decoded.bytes.slice()
        a[a.length - 5]! ^= 1
        const r = await invalid(await sealedResponse(S0, a))
        expect(r.status).toBe("INVALID_RESPONSE")
    })

    it("annotates which marker key spent the marker (never re-labelled)", async () => {
        const r = await invalid(S0.built.payload, markI(S0), S0.counterpartyPriv)
        expect(r.status).toBe("INVALID_RESPONSE")
        expect(r.invalidResponseSigner).toBe("issuer")
        const r2 = await invalid(S0.built.payload, markC(S0), S0.issuerPriv)
        expect(r2.invalidResponseSigner).toBe("counterparty")
        expect(renderModeFor(r2)).toBe("INVALID")
    })

    it("UNAVAILABLE when Tx2 cannot be fetched or does not spend txid1:1", async () => {
        const chain = chainWith(S0)
        chain.spentOverride = () => ({
            ok: true,
            value: { spent: true, txid: "ee".repeat(32), vin: 0, status: "unconfirmed" },
        })
        const r = await run(S0, chain)
        expect(r.status).toBe("UNAVAILABLE")
        expect(r.reason?.code).toBe("TX2_FETCH")
        const other = resp(SE, "ACCEPT").funded.parsed
        const chain2 = chainWith(S0, other.raw)
        chain2.spentOverride = () => ({
            ok: true,
            value: { spent: true, txid: other.txidHex, vin: 0, status: "unconfirmed" },
        })
        const r2 = await run(S0, chain2)
        expect(r2.status).toBe("UNAVAILABLE")
        expect(r2.reason?.code).toBe("TX2_NOT_SPENDING")
        const chain3 = chainWith(S0)
        chain3.spentOverride = () => ({
            ok: true,
            value: { spent: true, txid: other.txidHex, vin: 0, status: "unconfirmed" },
        })
        chain3.putRaw(other.txidHex, resp(S0, "ACCEPT").funded.parsed.raw)
        const r3 = await run(S0, chain3)
        expect(r3.status).toBe("UNAVAILABLE")
    })

    it("two inputs spending txid1:1 is INVALID_RESPONSE", async () => {
        const a = resp(S0, "ACCEPT").funded.parsed
        const dup = serializeTx({ ...a, inputs: [a.inputs[0]!, a.inputs[0]!] })
        const r = await run(S0, chainWith(S0, dup))
        expect(r.status).toBe("INVALID_RESPONSE")
        expect(r.reason?.code).toBe("TX2_MULTIPLE_MARKER_INPUTS")
    })
})

describe("finality helpers and options", () => {
    it("finalityOf", () => {
        expect(finalityOf(null, "CONFIRMED_2SRC")).toBe("unconfirmed")
        expect(finalityOf(0, "CONFIRMED_2SRC")).toBe("unconfirmed")
        expect(finalityOf(1, "CONFIRMED_2SRC")).toBe("1conf")
        expect(finalityOf(2, "CONFIRMED_2SRC")).toBe("final")
        expect(finalityOf(6, "RELAY_ONLY")).toBe("1conf")
        expect(finalityOf(6, "MOCK")).toBe("1conf")
        expect(finalityOf(6, null)).toBe("1conf")
    })

    it("computeTxFinality reports lookup failures as warnings", async () => {
        const chain = chainWith(S0)
        chain.fail.getTxStatus = cErr("NETWORK")
        const w: Array<{ code: string }> = []
        const f = await computeTxFinality(id1(S0), { chain, network: "mock" }, w as never)
        expect(f.confirmations).toBeNull()
        expect(w.map((x) => x.code)).toEqual(["TX_STATUS_UNAVAILABLE"])
        const chain2 = chainWith(S0)
        chain2.mine([id1(S0)], 1)
        chain2.fail.getProof = cErr("NOT_FOUND")
        const w2: Array<{ code: string }> = []
        const f2 = await computeTxFinality(id1(S0), { chain: chain2, network: "mock" }, w2 as never)
        expect(f2.finality).toBe("1conf")
        expect(f2.inclusion).toBeNull()
        expect(w2.map((x) => x.code)).toEqual(["PROOF_UNAVAILABLE"])
        // A header the relay cannot supply (inclusion null) is no longer silent.
        const chain3 = chainWith(S0)
        chain3.mine([id1(S0)], 1)
        chain3.fail.getHeader = cErr("UPSTREAM")
        const w3: Array<{ code: string; message: string }> = []
        const f3 = await computeTxFinality(id1(S0), { chain: chain3, network: "mock" }, w3 as never, "Tx1")
        expect(f3.inclusion).toBeNull()
        expect(f3.blockTime).toBeNull()
        expect(w3.map((x) => x.code)).toEqual(["PROOF_UNAVAILABLE"])
        expect(w3[0]!.message).toMatch(/^Tx1: HEADER_UNAVAILABLE/)
    })

    it("checkInclusion: false makes no status/proof/header requests", async () => {
        const a = resp(S0, "ACCEPT")
        const chain = chainWith(S0, a.funded.parsed.raw)
        chain.mine([id1(S0)], 1)
        const r = await run(S0, chain, { checkInclusion: false })
        expect(r.status).toBe("EXECUTED")
        expect(chain.calls.filter((c) => /getTxStatus|getProof|getHeader/.test(c))).toEqual([])
        expect(r.tx1?.confirmations).toBeNull()
    })

    it("reports the WoC fallback banner when the reader used it", async () => {
        const chain = chainWith(S0) as FakeChain & { fallbackUsed?: boolean }
        chain.fallbackUsed = true
        const r = await run(S0, chain)
        expect(r.warnings.map((w) => w.code)).toContain("WOC_FALLBACK")
    })

    it("renderModeFor covers the non-rendering states", async () => {
        expect(renderModeFor((await run(SE, new FakeChain())) as StatusReport)).toBeNull()
        expect(renderModeFor(await run(SE, chainWith(SE)))).toBe("PENDING")
        expect(renderModeFor(await run(SE, chainWith(SE), { now: () => EXP + 1 }))).toBe("EXPIRED")
    })
})
