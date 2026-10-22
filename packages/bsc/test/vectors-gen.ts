// Deterministic generator for the SPEC §11 normative test vectors
// (packages/bsc/test/vectors.json). All "randomness" (keys, e, K, N, iv, ivR,
// anchor and funding outpoints) is derived from fixed labels; ECDSA is RFC 6979.
// Regenerate with:
//   BESIGN_WRITE_VECTORS=1 pnpm --filter @besign/bsc exec vitest run test/vectors.test.ts
// The relay funding of Tx1/Tx2 is simulated here (test/sim.ts) so that the
// vectors include fully signed transactions whose every input validates.

import type { PrivateKey } from "@bsv/sdk"
import { __TEST_ONLY__ } from "../src/envelope"
import {
    aeadEncrypt,
    type BuiltPayloadC,
    base58CheckEncode,
    buildContractPlain,
    buildResponse,
    buildTx2,
    buildUnsignedTx1,
    type ContractPlain,
    concatBytes,
    type DecodedResponse,
    type Doc,
    deriveKek,
    deriveMarkerKeys,
    deriveResponseKey,
    docDigest,
    ecdh,
    encodeDataOutputScript,
    encodeFillsBytes,
    encodeSv,
    encodeUv,
    hkdf,
    invMarkC,
    invMarkI,
    LIMIT,
    markerLockingScript,
    type ParsedTx,
    Party,
    parsePrivateKeyInput,
    privateKeyFromBytes,
    privateKeyToBytes,
    publicKeyOf,
    ResponseType,
    SECP256K1_N,
    SV_MAX,
    SV_MIN,
    T_WRAP,
    toHex,
    toTestnetWif,
    txidInternalToHex,
    UV_MAX,
} from "../src/index"
import { sampleCounterpartyFills, sampleDoc } from "./helpers"
import { det, type FundedTx, fundAndSign, p2pkhScript, type Utxo } from "./sim"

const L = "besign/vectors/v1"

function detPriv(label: string): { priv: PrivateKey; bytes: Uint8Array } {
    for (let i = 0; ; i++) {
        const b = det(i === 0 ? label : `${label}/${i}`)
        const p = privateKeyFromBytes(b)
        if (p !== null) return { priv: p, bytes: b }
    }
}

export interface ResponseScenario {
    readonly name: "ACCEPT" | "DECLINE" | "CANCEL"
    readonly type: ResponseType
    readonly signer: "counterparty" | "issuer"
    readonly ivR: Uint8Array
    readonly reason: string
    readonly decoded: DecodedResponse
    readonly payloadR: Uint8Array
    readonly preimage: Uint8Array
    readonly signature: Uint8Array
    readonly tx2: ParsedTx
    readonly funded: FundedTx
}

export interface Scenario {
    readonly issuerPriv: PrivateKey
    readonly counterpartyPriv: PrivateKey
    readonly sponsorPriv: PrivateKey
    readonly issuerPriv32: Uint8Array
    readonly counterpartyPriv32: Uint8Array
    readonly sponsorPriv32: Uint8Array
    readonly e: Uint8Array
    readonly eSearchIndex: number
    readonly k: Uint8Array
    readonly n: Uint8Array
    readonly iv: Uint8Array
    readonly anchor: Utxo
    readonly funding1: Utxo
    readonly funding2: Utxo
    readonly doc: Doc
    readonly contract: ContractPlain
    readonly contractPlainBytes: Uint8Array
    readonly built: BuiltPayloadC
    readonly markIPub: Uint8Array
    readonly markCPub: Uint8Array
    readonly markerScript: Uint8Array
    readonly tx1Unsigned: ParsedTx
    readonly tx1Funded: FundedTx
    readonly txid1: Uint8Array
    readonly signedAt: number
    readonly responses: ReadonlyArray<ResponseScenario>
}

export interface ScenarioOptions {
    readonly expiresAt?: number
    readonly label?: string
}

/** Build the full deterministic scenario (contract, Tx1, three alternative responses). */
export async function buildScenario(opts: ScenarioOptions = {}): Promise<Scenario> {
    const base = opts.label ?? L
    const issuer = detPriv(`${base}/issuer`)
    const counterparty = detPriv(`${base}/counterparty`)
    const sponsor = detPriv(`${base}/sponsor`)
    const issuerPub = publicKeyOf(issuer.priv)
    const counterpartyPub = publicKeyOf(counterparty.priv)
    const sponsorPub = publicKeyOf(sponsor.priv)

    // e: first label index whose ECDH x with a party has a leading 0x00 byte (SPEC §11).
    let e: Uint8Array = new Uint8Array(0)
    let eSearchIndex = -1
    for (let i = 0; i < 100_000; i++) {
        const cand = det(`${base}/e/${i}`)
        const p = privateKeyFromBytes(cand)
        if (p === null) continue
        if (ecdh(p, issuerPub)[0] === 0 || ecdh(p, counterpartyPub)[0] === 0) {
            e = cand
            eSearchIndex = i
            break
        }
    }
    if (eSearchIndex < 0) throw new Error("no leading-zero ECDH found")
    const k = det(`${base}/k`)
    const n = det(`${base}/n`, 16)
    const iv = det(`${base}/iv`, 12)
    // The anchor alone cannot pay the 1-sat marker plus the fee, so the relay must add a funding input.
    const anchor: Utxo = {
        txid: det(`${base}/anchor-txid`),
        vout: 1,
        satoshis: 20,
        lockingScript: p2pkhScript(sponsorPub),
    }
    const funding1: Utxo = {
        txid: det(`${base}/funding1-txid`),
        vout: 2,
        satoshis: 10_000,
        lockingScript: p2pkhScript(sponsorPub),
    }
    const funding2: Utxo = {
        txid: det(`${base}/funding2-txid`),
        vout: 0,
        satoshis: 100_000,
        lockingScript: p2pkhScript(sponsorPub),
    }

    const template = sampleDoc()
    const doc: Doc = {
        ...template,
        meta: {
            ...template.meta,
            issuerPub,
            counterpartyPub,
            expiresAt: opts.expiresAt ?? template.meta.expiresAt,
            anchor: { txid: anchor.txid, vout: anchor.vout },
        },
    }
    const cp = buildContractPlain(doc, issuer.priv)
    if (!cp.ok) throw new Error(cp.error.message)
    const built = await __TEST_ONLY__.buildPayloadCWithSecrets(cp.value.bytes, { n, e: e.slice(), k, iv })
    if (!built.ok) throw new Error(built.error.message)
    const mk = deriveMarkerKeys(Party.Issuer, issuer.priv, counterpartyPub, n)
    const markerScript = markerLockingScript(mk.markIPub, mk.markCPub)
    const tx1 = buildUnsignedTx1({ anchor: doc.meta.anchor, payloadC: built.value.payload, markerScript })
    if (!tx1.ok) throw new Error(tx1.error.message)
    const tx1Funded = fundAndSign(tx1.value.parsed, {
        relaySignedClientInputs: new Map([[0, anchor]]),
        presignedClientInputs: new Map(),
        funding: [funding1],
        sponsorPriv: sponsor.priv,
    })
    const txid1 = tx1Funded.parsed.txid
    const signedAt = 1_760_000_100
    const markerUtxo: Utxo = { txid: txid1, vout: 1, satoshis: 1, lockingScript: markerScript }

    const specs: Array<{
        name: ResponseScenario["name"]
        type: ResponseType
        signer: "counterparty" | "issuer"
        reason: string
    }> = [
        { name: "ACCEPT", type: ResponseType.Accept, signer: "counterparty", reason: "" },
        {
            name: "DECLINE",
            type: ResponseType.Decline,
            signer: "counterparty",
            reason: "条件が合いません / terms not acceptable",
        },
        { name: "CANCEL", type: ResponseType.Cancel, signer: "issuer", reason: "withdrawn by the issuer" },
    ]
    const responses: ResponseScenario[] = []
    for (const s of specs) {
        const priv = s.signer === "issuer" ? issuer.priv : counterparty.priv
        const role = s.signer === "issuer" ? Party.Issuer : Party.Counterparty
        const other = s.signer === "issuer" ? counterpartyPub : issuerPub
        const r = buildResponse(
            {
                type: s.type,
                signedAt,
                fills: s.type === ResponseType.Accept ? sampleCounterpartyFills : [],
                reason: s.reason,
            },
            { contract: built.value.contract, contractTxid: txid1 },
            priv,
        )
        if (!r.ok) throw new Error(r.error.message)
        const ivR = det(`${base}/ivR/${s.name.toLowerCase()}`, 12)
        const pr = await __TEST_ONLY__.buildPayloadRWithIv(
            r.value.bytes,
            { k, n, contractTxid: txid1, contract: built.value.contract },
            ivR,
        )
        if (!pr.ok) throw new Error(pr.error.message)
        const own = deriveMarkerKeys(role, priv, other, n)
        const t2 = buildTx2({ txid1, markerScript, payloadR: pr.value.payload, markPriv: own.ownMarkPriv })
        if (!t2.ok) throw new Error(t2.error.message)
        const funded = fundAndSign(t2.value.parsed, {
            relaySignedClientInputs: new Map(),
            presignedClientInputs: new Map([[0, markerUtxo]]),
            funding: [funding2],
            sponsorPriv: sponsor.priv,
        })
        responses.push({
            name: s.name,
            type: s.type,
            signer: s.signer,
            ivR,
            reason: s.reason,
            decoded: r.value,
            payloadR: pr.value.payload,
            preimage: t2.value.preimage,
            signature: t2.value.signature,
            tx2: t2.value.parsed,
            funded,
        })
    }

    return {
        issuerPriv: issuer.priv,
        counterpartyPriv: counterparty.priv,
        sponsorPriv: sponsor.priv,
        issuerPriv32: issuer.bytes,
        counterpartyPriv32: counterparty.bytes,
        sponsorPriv32: sponsor.bytes,
        e,
        eSearchIndex,
        k,
        n,
        iv,
        anchor,
        funding1,
        funding2,
        doc,
        contract: built.value.contract,
        contractPlainBytes: cp.value.bytes,
        built: built.value,
        markIPub: mk.markIPub,
        markCPub: mk.markCPub,
        markerScript,
        tx1Unsigned: tx1.value.parsed,
        tx1Funded,
        txid1,
        signedAt,
        responses,
    }
}

function utxoJson(u: Utxo): Record<string, unknown> {
    return {
        txid: txidInternalToHex(u.txid),
        vout: u.vout,
        satoshis: u.satoshis,
        lockingScriptHex: toHex(u.lockingScript),
    }
}

function nHex(n: bigint): string {
    return n.toString(16).padStart(64, "0")
}

/** The JSON document written to test/vectors.json. */
export async function generateVectors(): Promise<Record<string, unknown>> {
    const s = await buildScenario()
    const issuerPub = publicKeyOf(s.issuerPriv)
    const counterpartyPub = publicKeyOf(s.counterpartyPriv)
    const ePriv = privateKeyFromBytes(s.e)!
    const E = publicKeyOf(ePriv)
    const ecdhI = ecdh(ePriv, issuerPub)
    const ecdhC = ecdh(ePriv, counterpartyPub)
    const kekI = deriveKek(ecdhI, s.n, E, issuerPub)
    const kekC = deriveKek(ecdhC, s.n, E, counterpartyPub)
    const wrapAad = concatBytes(T_WRAP, s.n)
    const wrapI = await aeadEncrypt(kekI, new Uint8Array(12), wrapAad, s.k)
    const wrapC = await aeadEncrypt(kekC, new Uint8Array(12), wrapAad, s.k)
    const kR = deriveResponseKey(s.k, s.n, s.txid1)

    // §1.2 rejection inputs (deterministic WIFs built from a fixed scalar).
    const sample = s.issuerPriv32
    const wif = (version: number, compressed: boolean): string =>
        base58CheckEncode(
            concatBytes(Uint8Array.of(version), sample, compressed ? Uint8Array.of(1) : new Uint8Array(0)),
        )
    const rejectInputs: Array<[string, string]> = [
        ["empty", ""],
        ["zero", "00".repeat(32)],
        ["n", nHex(SECP256K1_N)],
        ["n+5", nHex(SECP256K1_N + 5n)],
        ["ff32", "ff".repeat(32)],
        ["hex63", "1".repeat(63)],
        ["hex65", "1".repeat(65)],
        ["space01", " 01"],
        ["mainnetWifUncompressed5", wif(0x80, false)],
        ["mainnetWifCompressedKL", wif(0x80, true)],
        ["version00Wif", wif(0x00, true)],
        ["testnetWifUncompressed", wif(0xef, false)],
    ]
    const privateKeyRejects = rejectInputs.map(([name, input]) => {
        const r = parsePrivateKeyInput(input)
        if (r.ok) throw new Error(`${name} unexpectedly accepted`)
        return { name, input, code: r.error.code }
    })

    const uvCases = [0, 1, 127, 128, 16383, 16384, 2 ** 32 - 1, 2 ** 49 - 1, 2 ** 49, UV_MAX].map((v) => ({
        value: v,
        hex: toHex(encodeUv(v)),
    }))
    const svCases = [0, -1, 1, -64, 63, 64, SV_MAX, SV_MIN].map((v) => ({ value: v, hex: toHex(encodeSv(v)) }))

    return {
        spec: "besign on BSV — docs/onchain/SPEC.md v2 §11 normative test vectors",
        generator:
            "packages/bsc/test/vectors-gen.ts — BESIGN_WRITE_VECTORS=1 pnpm --filter @besign/bsc exec vitest run test/vectors.test.ts",
        conventions:
            'hex is lower-case; txids/block hashes are display order unless the key ends in "Internal"; private keys are TEST-ONLY',
        network: "test",
        inputs: {
            issuerPrivHex: toHex(s.issuerPriv32),
            issuerWif: toTestnetWif(s.issuerPriv),
            counterpartyPrivHex: toHex(s.counterpartyPriv32),
            counterpartyWif: toTestnetWif(s.counterpartyPriv),
            sponsorPrivHex: toHex(s.sponsorPriv32),
            sponsorWif: toTestnetWif(s.sponsorPriv),
            eHex: toHex(s.e),
            eSearch: { labelPrefix: `${L}/e/`, index: s.eSearchIndex },
            kHex: toHex(s.k),
            nHex: toHex(s.n),
            ivHex: toHex(s.iv),
            anchor: utxoJson(s.anchor),
            docHex: toHex(s.contract.docBytes),
            signedAt: s.signedAt,
            txid1: txidInternalToHex(s.txid1),
            feeSatPerKb: 10,
            tx1Funding: utxoJson(s.funding1),
            tx2Funding: utxoJson(s.funding2),
        },
        expected: {
            issuerPub: toHex(issuerPub),
            counterpartyPub: toHex(counterpartyPub),
            sponsorPub: toHex(publicKeyOf(s.sponsorPriv)),
            ephemeralPubE: toHex(E),
            ecdh: { issuer: toHex(ecdhI), counterparty: toHex(ecdhC) },
            ecdhLeadingZero: ecdhI[0] === 0 ? "issuer" : "counterparty",
            kek: { issuer: toHex(kekI), counterparty: toHex(kekC) },
            wrap: { issuer: toHex(wrapI), counterparty: toHex(wrapC) },
            wrapA: toHex(s.built.payload.slice(55, 103)),
            wrapB: toHex(s.built.payload.slice(103, 151)),
            invMarkI: invMarkI(s.n),
            invMarkC: invMarkC(s.n),
            markIPub: toHex(s.markIPub),
            markCPub: toHex(s.markCPub),
            vout1ScriptHex: toHex(s.markerScript),
            docDigest: toHex(docDigest(s.contract.docBytes)),
            sigI: toHex(s.contract.sigI),
            contractPlainHex: toHex(s.contractPlainBytes),
            payloadCHex: toHex(s.built.payload),
            vout0ScriptHex: toHex(encodeDataOutputScript(s.built.payload)),
            tx1UnsignedHex: toHex(s.tx1Unsigned.raw),
            tx1UnsignedTxid: s.tx1Unsigned.txidHex,
            tx1SignedHex: toHex(s.tx1Funded.parsed.raw),
            tx1Fee: s.tx1Funded.fee,
            txid1: s.tx1Funded.parsed.txidHex,
            kR: toHex(kR),
            responses: s.responses.map((r) => ({
                name: r.name,
                type: r.type,
                signer: r.signer,
                ivRHex: toHex(r.ivR),
                reason: r.reason,
                fillsHex: r.type === ResponseType.Accept ? toHex(encodeFillsBytes(r.decoded.response.fills)) : "",
                responseHex: toHex(r.decoded.bytes),
                r: toHex(r.decoded.r),
                sigR: toHex(r.decoded.response.sigR),
                payloadRHex: toHex(r.payloadR),
                vout0ScriptHex: toHex(encodeDataOutputScript(r.payloadR)),
                tx2SighashPreimageHex: toHex(r.preimage),
                tx2SignatureHex: toHex(r.signature),
                tx2Hex: toHex(r.tx2.raw),
                tx2Txid: r.tx2.txidHex,
                tx2FundedHex: toHex(r.funded.parsed.raw),
                tx2FundedTxid: r.funded.parsed.txidHex,
                tx2Fee: r.funded.fee,
            })),
        },
        primitives: {
            hkdfRfc5869Tc1: {
                ikmHex: "0b".repeat(22),
                saltHex: "000102030405060708090a0b0c",
                infoHex: "f0f1f2f3f4f5f6f7f8f9",
                length: 42,
                okmHex: toHex(
                    hkdf(
                        new Uint8Array(22).fill(0x0b),
                        Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
                        Uint8Array.from([0xf0, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9]),
                        42,
                    ),
                ),
            },
            aesGcmMcGrewViegaTc16: {
                keyHex: "feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308",
                ivHex: "cafebabefacedbaddecaf888",
                aadHex: "feedfacedeadbeeffeedfacedeadbeefabaddad2",
                ptHex: "d9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39",
                ctTagHex:
                    "522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f66276fc6ece0f4e1768cddf8853bb2d551b",
            },
            uv: uvCases,
            uvReject: [
                { hex: "8000", reason: "non-minimal" },
                { hex: "ff00", reason: "non-minimal" },
                { hex: "808080808080808001", reason: "continuation into a 9th byte" },
                { hex: "8080808080808010", reason: "value 2^53 exceeds 2^53-1" },
                { hex: "80", reason: "truncated" },
            ],
            sv: svCases,
            svReject: [
                { hex: toHex(encodeUv(2 ** 32)), reason: "zigzag value 2^32 decodes to 2^31 (out of range)" },
                { hex: toHex(encodeUv(2 ** 32 + 1)), reason: "zigzag value 2^32+1 decodes to -2^31-1 (out of range)" },
            ],
            privateKeyRejects,
            decompressionBomb: {
                description:
                    "raw DEFLATE of 0x00 × 2^30 (test/bomb.ts zeroBomb); must be rejected (LIMIT_EXCEEDED) within 1 s, extra memory ≤ LIMIT + 8 MiB",
                sizeBytes: 2 ** 30,
                limit: LIMIT,
                expected: "LIMIT_EXCEEDED",
                limitExactlyAccepted: true,
                limitPlusOneRejected: true,
            },
        },
    }
}

/** Private key bytes of the scenario, for tests that need to recompute from vectors.json. */
export function privBytes(p: PrivateKey): Uint8Array {
    return privateKeyToBytes(p)
}
