import { BigNumber, ECDSA, PrivateKey, Signature } from "@bsv/sdk"
import { describe, expect, it } from "vitest"
import {
    aeadDecrypt,
    aeadEncrypt,
    asciiBytes,
    base58CheckDecode,
    base58CheckEncode,
    base58Decode,
    bytesEqual,
    concatBytes,
    deriveLocalIndexKeys,
    deriveMarkerKeys,
    ecdh,
    formatFingerprint,
    fp,
    fpLong,
    generatePrivateKey,
    hkdf,
    hkdfWebCrypto,
    hmacSha256,
    invMarkC,
    invMarkI,
    isCryptoAvailable,
    isStrictDerSignature,
    MARKER_SCRIPT_LENGTH,
    markerLockingScript,
    markerScriptMatches,
    openLocalIndex,
    Party,
    parseCounterpartyPub,
    parseMarkerLockingScript,
    parsePrivateKeyInput,
    privateKeyFromBytes,
    privateKeyToBytes,
    publicKeyFromBytes,
    publicKeyOf,
    SECP256K1_N,
    SECP256K1_P,
    sealLocalIndex,
    sha256,
    sha256d,
    sha256WebCrypto,
    sign,
    T_COUNTER,
    T_ISSUER,
    T_KEK,
    T_LOCAL,
    T_RESP_KEY,
    T_WRAP,
    toHex,
    toTestnetWif,
    verify,
} from "../src/index"
import {
    counterpartyPriv,
    counterpartyPub,
    hexToBytes,
    issuerPriv,
    issuerPub,
    outsiderPub,
    seededPriv,
} from "./helpers"

const N_HEX = SECP256K1_N.toString(16)

function wif(version: number, key32: Uint8Array, compressed: boolean): string {
    return base58CheckEncode(
        concatBytes(Uint8Array.of(version), key32, compressed ? Uint8Array.of(1) : new Uint8Array(0)),
    )
}

describe("hash primitives (SPEC §2)", () => {
    it("H and H2", async () => {
        expect(toHex(sha256(asciiBytes("abc")))).toBe(
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        )
        expect(toHex(sha256(new Uint8Array(0)))).toBe(
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        )
        const once = await sha256WebCrypto(asciiBytes("abc"))
        expect(toHex(sha256d(asciiBytes("abc")))).toBe(toHex(await sha256WebCrypto(once)))
        const big = new Uint8Array(3_000_001).map((_, i) => (i * 31) & 255)
        expect(toHex(sha256(big))).toBe(toHex(await sha256WebCrypto(big)))
    })

    it("HMAC-SHA256 (RFC 4231 test cases 1 and 2)", () => {
        expect(toHex(hmacSha256(new Uint8Array(20).fill(0x0b), asciiBytes("Hi There")))).toBe(
            "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7",
        )
        expect(toHex(hmacSha256(asciiBytes("Jefe"), asciiBytes("what do ya want for nothing?")))).toBe(
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
        )
    })

    it("HKDF passes RFC 5869 Test Case 1 (sync and WebCrypto agree)", async () => {
        const ikm = new Uint8Array(22).fill(0x0b)
        const salt = hexToBytes("000102030405060708090a0b0c")
        const info = hexToBytes("f0f1f2f3f4f5f6f7f8f9")
        const okm = "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865"
        expect(toHex(hkdf(ikm, salt, info, 42))).toBe(okm)
        expect(toHex(await hkdfWebCrypto(ikm, salt, info, 42))).toBe(okm)
        expect(toHex(hkdf(ikm, salt, info))).toBe(okm.slice(0, 64)) // SPEC output length 32
    })

    it("HKDF RFC 5869 Test Case 3 (empty salt and info) and WebCrypto equality for 32-byte outputs", async () => {
        const ikm = new Uint8Array(22).fill(0x0b)
        const empty = new Uint8Array(0)
        expect(toHex(hkdf(ikm, empty, empty, 42))).toBe(
            "8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8",
        )
        for (const [k, s, i] of [
            [sha256(asciiBytes("k")), new Uint8Array(16).fill(9), concatBytes(T_KEK, asciiBytes("x"))],
            [new Uint8Array(32).fill(1), empty, concatBytes(T_LOCAL, asciiBytes("id"))],
        ] as const) {
            expect(toHex(hkdf(k, s, i))).toBe(toHex(await hkdfWebCrypto(k, s, i)))
        }
    })

    it("domain tags are the exact ASCII strings", () => {
        const s = (b: Uint8Array) => new TextDecoder().decode(b)
        expect(s(T_KEK)).toBe("besign/v1/kek")
        expect(s(T_WRAP)).toBe("BSGN-wrap")
        expect(s(T_RESP_KEY)).toBe("besign/v1/resp-key")
        expect(s(T_ISSUER)).toBe("besign/v1/issuer-sign")
        expect(s(T_COUNTER)).toBe("besign/v1/response-sign")
        expect(s(T_LOCAL)).toBe("besign/v1/local-index")
        const n = hexToBytes("000102030405060708090a0b0c0d0e0f")
        expect(invMarkI(n)).toBe("besign-v1-marker-issuer-000102030405060708090a0b0c0d0e0f")
        expect(invMarkC(n)).toBe("besign-v1-marker-counterparty-000102030405060708090a0b0c0d0e0f")
    })
})

describe("AEAD AES-256-GCM via WebCrypto (SPEC §2)", () => {
    // McGrew & Viega, "The Galois/Counter Mode of Operation (GCM)", Test Case 16 (AES-256, 60-byte P, 20-byte AAD).
    const K = hexToBytes("feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308")
    const IV = hexToBytes("cafebabefacedbaddecaf888")
    const P = hexToBytes(
        "d9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39",
    )
    const A = hexToBytes("feedfacedeadbeeffeedfacedeadbeefabaddad2")
    const C =
        "522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f662"
    const T = "76fc6ece0f4e1768cddf8853bb2d551b"

    it("matches GCM spec Test Case 16 (non-empty AAD)", async () => {
        const ct = await aeadEncrypt(K, IV, A, P)
        expect(toHex(ct)).toBe(C + T)
        const pt = await aeadDecrypt(K, IV, A, ct)
        expect(pt && toHex(pt)).toBe(toHex(P))
    })

    it("returns null on authentication failure", async () => {
        const ct = await aeadEncrypt(K, IV, A, P)
        const t1 = ct.slice()
        t1[0]! ^= 1
        expect(await aeadDecrypt(K, IV, A, t1)).toBeNull()
        const t2 = ct.slice()
        t2[t2.length - 1]! ^= 0x80
        expect(await aeadDecrypt(K, IV, A, t2)).toBeNull()
        expect(await aeadDecrypt(K, IV, A.slice(1), ct)).toBeNull()
        expect(await aeadDecrypt(K, IV, A, ct.slice(0, 15))).toBeNull()
        const k2 = K.slice()
        k2[31]! ^= 1
        expect(await aeadDecrypt(k2, IV, A, ct)).toBeNull()
    })

    it("rejects wrong key / iv sizes as programming errors", async () => {
        await expect(aeadEncrypt(K.slice(0, 16), IV, A, P)).rejects.toThrow(RangeError)
        await expect(aeadEncrypt(K, new Uint8Array(32), A, P)).rejects.toThrow(RangeError)
    })

    it("WebCrypto is available", () => {
        expect(isCryptoAvailable()).toBe(true)
    })
})

describe("ECDH (SPEC §2)", () => {
    it("is symmetric and always 32 bytes", () => {
        const a = ecdh(issuerPriv, counterpartyPub)
        const b = ecdh(counterpartyPriv, issuerPub)
        expect(a.length).toBe(32)
        expect(toHex(a)).toBe(toHex(b))
    })

    it("left-pads an x coordinate with a leading zero byte (deterministic seed)", () => {
        // Found by searching sha256("besign-ecdh-leading-zero-" + i) against counterpartyPub; i = 147 is the first hit.
        const a = seededPriv("besign-ecdh-leading-zero-147")
        const x = ecdh(a, counterpartyPub)
        expect(x.length).toBe(32)
        expect(x[0]).toBe(0)
        expect(toHex(x)).toBe("00971d3240d98a26930831f36e407063e7e1639ae35d8424472a234a1bcf539c")
        expect(toHex(ecdh(counterpartyPriv, publicKeyOf(a)))).toBe(toHex(x))
        // The forbidden argument-less form loses the leading zero.
        expect(a.deriveSharedSecret(publicKeyFromBytes(counterpartyPub)!).getX().toArray().length).toBe(31)
    })

    it("rejects invalid public keys", () => {
        expect(() => ecdh(issuerPriv, new Uint8Array(33))).toThrow()
    })
})

describe("SIGN / VERIFY (SPEC §2)", () => {
    const pre = concatBytes(T_ISSUER, sha256(asciiBytes("doc")))

    it("is deterministic (RFC 6979), low-S, strict DER, and verifies", () => {
        const s1 = sign(issuerPriv, pre)
        const s2 = sign(issuerPriv, pre)
        expect(toHex(s1)).toBe(toHex(s2))
        expect(isStrictDerSignature(s1)).toBe(true)
        expect(verify(issuerPub, pre, s1)).toBe(true)
        // z = H(pre): the SDK verify over the explicit hash agrees.
        const parsed = Signature.fromDER(Array.from(s1))
        expect(ECDSA.verify(new BigNumber(Array.from(sha256(pre))), parsed, publicKeyFromBytes(issuerPub)!)).toBe(true)
    })

    it('matches the classic RFC 6979 secp256k1/SHA-256 vector (key = 1, "Satoshi Nakamoto")', () => {
        const one = privateKeyFromBytes(hexToBytes("00".repeat(31) + "01"))!
        expect(toHex(sign(one, asciiBytes("Satoshi Nakamoto")))).toBe(
            "3045022100934b1ea10a4b3c1757e2b0c017d0b6143ce3c9a7e6a4a49860d7a6ab210ee3d802202442ce9d2b916064108014783e923ec36b49743e2ffa1c4496f01a512aafd9e5",
        )
    })

    it("rejects wrong message, wrong key and invalid key bytes", () => {
        const s = sign(issuerPriv, pre)
        expect(verify(issuerPub, concatBytes(pre, Uint8Array.of(0)), s)).toBe(false)
        expect(verify(counterpartyPub, pre, s)).toBe(false)
        expect(verify(new Uint8Array(33), pre, s)).toBe(false)
    })

    it("rejects high-S (not normalised) even though plain ECDSA accepts it", () => {
        const s = Signature.fromDER(Array.from(sign(issuerPriv, pre)))
        const highS = new Signature(
            s.r,
            new BigNumber((SECP256K1_N - BigInt("0x" + s.s.toString(16))).toString(16), 16),
        )
        const der = Uint8Array.from(highS.toDER() as number[])
        expect(isStrictDerSignature(der)).toBe(true)
        expect(ECDSA.verify(new BigNumber(Array.from(sha256(pre))), highS, publicKeyFromBytes(issuerPub)!)).toBe(true)
        expect(verify(issuerPub, pre, der)).toBe(false)
    })

    it("rejects non-canonical DER encodings", () => {
        const der = sign(issuerPriv, pre)
        const rlen = der[3]!
        // extra leading zero in r
        const padded = concatBytes(Uint8Array.of(0x30, der[1]! + 1, 0x02, rlen + 1, 0x00), der.slice(4))
        expect(isStrictDerSignature(padded)).toBe(false)
        expect(verify(issuerPub, pre, padded)).toBe(false)
        // trailing byte
        expect(verify(issuerPub, pre, concatBytes(der, Uint8Array.of(0)))).toBe(false)
        // BER long-form length
        const longForm = concatBytes(Uint8Array.of(0x30, 0x81, der[1]!), der.slice(2))
        expect(verify(issuerPub, pre, longForm)).toBe(false)
        // wrong outer tag / wrong integer tag
        const t1 = der.slice()
        t1[0] = 0x31
        expect(verify(issuerPub, pre, t1)).toBe(false)
        const t2 = der.slice()
        t2[2] = 0x03
        expect(verify(issuerPub, pre, t2)).toBe(false)
        // negative r (high bit set without padding)
        expect(isStrictDerSignature(hexToBytes("3006020180020101"))).toBe(false)
        // r = 0 is structurally DER but out of range
        expect(isStrictDerSignature(hexToBytes("3006020100020101"))).toBe(true)
        expect(verify(issuerPub, pre, hexToBytes("3006020100020101"))).toBe(false)
        expect(verify(issuerPub, pre, new Uint8Array(0))).toBe(false)
    })

    it("rejects r ≥ n", () => {
        const s = Signature.fromDER(Array.from(sign(issuerPriv, pre)))
        const bad = new Signature(new BigNumber(N_HEX, 16), s.s)
        expect(verify(issuerPub, pre, Uint8Array.from(bad.toDER() as number[]))).toBe(false)
    })
})

describe("private key input (SPEC §1.2)", () => {
    const nMinus1 = (SECP256K1_N - 1n).toString(16)
    const nPlus5 = (SECP256K1_N + 5n).toString(16)
    const key = sha256(asciiBytes("wif-key"))

    it.each([
        ["", "EMPTY"],
        ["   \n\t ", "EMPTY"],
        ["00".repeat(32), "OUT_OF_RANGE"],
        [N_HEX, "OUT_OF_RANGE"],
        [nPlus5, "OUT_OF_RANGE"],
        ["ff".repeat(32), "OUT_OF_RANGE"],
        ["1".repeat(63), "BAD_FORMAT"],
        ["1".repeat(65), "BAD_FORMAT"],
        [" 01", "BAD_FORMAT"],
        ["0x" + "11".repeat(31), "BAD_FORMAT"],
        ["5HueCGU8rMjxEXxiPuD5BDku4MkFqeZyd4dZ1jvhTVqvbTLvyTJ", "MAINNET_KEY"],
        ["KwDiBf89QgGbjEhKnhXJuH7LrciVrZi3qYjgd9M7rFU73sVHnoWn", "MAINNET_KEY"],
    ])("rejects %j as %s", (input, code) => {
        const r = parsePrivateKeyInput(input)
        expect(r.ok).toBe(false)
        if (!r.ok) expect(r.error.code).toBe(code)
    })

    it("rejects a mainnet L… WIF, a version-0x00 WIF, an uncompressed testnet WIF and bad checksums", () => {
        const high = new Uint8Array(32).fill(0xaa)
        const L = wif(0x80, high, true)
        expect(L[0]).toBe("L")
        expect(parsePrivateKeyInput(L)).toMatchObject({ ok: false, error: { code: "MAINNET_KEY" } })
        expect(parsePrivateKeyInput(wif(0x00, key, true))).toMatchObject({
            ok: false,
            error: { code: "BAD_FORMAT" },
        })
        const unc = wif(0xef, key, false)
        expect(unc[0]).toBe("9")
        expect(parsePrivateKeyInput(unc)).toMatchObject({
            ok: false,
            error: { code: "UNCOMPRESSED_WIF" },
        })
        const good = wif(0xef, key, true)
        const corrupted = good.slice(0, -1) + (good.endsWith("1") ? "2" : "1")
        expect(parsePrivateKeyInput(corrupted)).toMatchObject({
            ok: false,
            error: { code: "BAD_FORMAT" },
        })
        // 0xef with a 33rd byte other than 0x01
        const badFlag = base58CheckEncode(concatBytes(Uint8Array.of(0xef), key, Uint8Array.of(2)))
        expect(parsePrivateKeyInput(badFlag)).toMatchObject({
            ok: false,
            error: { code: "BAD_FORMAT" },
        })
        // testnet WIF of an out-of-range scalar
        expect(parsePrivateKeyInput(wif(0xef, new Uint8Array(32), true))).toMatchObject({
            ok: false,
            error: { code: "OUT_OF_RANGE" },
        })
        expect(parsePrivateKeyInput(wif(0xef, hexToBytes(N_HEX), true))).toMatchObject({
            ok: false,
            error: { code: "OUT_OF_RANGE" },
        })
        // characters outside the Base58 alphabet
        expect(parsePrivateKeyInput("c" + "O".repeat(51))).toMatchObject({
            ok: false,
            error: { code: "BAD_FORMAT" },
        })
    })

    it("accepts 64-hex (any case, surrounding whitespace) and testnet compressed WIF", () => {
        const hex = toHex(key)
        for (const input of [hex, hex.toUpperCase(), `  ${hex}\n`, `\r\n${hex}\t`]) {
            const r = parsePrivateKeyInput(input)
            expect(r.ok).toBe(true)
            if (r.ok) {
                expect(toHex(r.value.priv32)).toBe(hex)
                expect(r.value.format).toBe("hex")
            }
        }
        const w = wif(0xef, key, true)
        expect(w[0]).toBe("c")
        const r = parsePrivateKeyInput(` ${w} `)
        expect(r.ok && toHex(r.value.priv32)).toBe(hex)
        expect(r.ok && r.value.format).toBe("wif")
        expect(parsePrivateKeyInput("00".repeat(31) + "01").ok).toBe(true)
        expect(parsePrivateKeyInput(nMinus1).ok).toBe(true)
    })

    it("toTestnetWif round-trips and matches the known key-1 testnet WIF", () => {
        const one = privateKeyFromBytes(hexToBytes("00".repeat(31) + "01"))!
        expect(toTestnetWif(one)).toBe("cMahea7zqjxrtgAbB7LSGbcQUr1uX1ojuat9jZodMN87JcbXMTcA")
        const w = toTestnetWif(issuerPriv)
        const back = parsePrivateKeyInput(w)
        expect(back.ok && bytesEqual(back.value.priv32, privateKeyToBytes(issuerPriv))).toBe(true)
        expect(back.ok && bytesEqual(back.value.pub33, issuerPub)).toBe(true)
    })

    it("generatePrivateKey yields a valid, re-parsable testnet key", () => {
        const g = generatePrivateKey()
        expect(g.wif[0]).toBe("c")
        const back = parsePrivateKeyInput(g.wif)
        expect(back.ok && bytesEqual(back.value.priv32, g.priv32)).toBe(true)
        expect(bytesEqual(publicKeyOf(g.priv), g.pub33)).toBe(true)
    })

    it("privateKeyFromBytes refuses to reduce mod n", () => {
        expect(privateKeyFromBytes(hexToBytes(N_HEX))).toBeNull()
        expect(privateKeyFromBytes(new Uint8Array(32))).toBeNull()
        expect(privateKeyFromBytes(new Uint8Array(31).fill(1))).toBeNull()
        expect(privateKeyFromBytes(hexToBytes(nMinus1))).toBeInstanceOf(PrivateKey)
    })

    it("strict Base58 decoding", () => {
        expect(base58Decode("0OIl")).toBeNull()
        expect(base58Decode("abc+")).toBeNull()
        expect(base58Decode("")).toBeNull()
        expect(Array.from(base58Decode("1112")!)).toEqual([0, 0, 0, 1])
        expect(base58CheckDecode("1111")).toBeNull()
    })
})

describe("counterparty public key (SPEC §1.3)", () => {
    const hex = toHex(counterpartyPub)

    it("accepts compressed keys in any case with whitespace", () => {
        for (const input of [hex, hex.toUpperCase(), `  ${hex} \n`]) {
            const r = parseCounterpartyPub(input, issuerPub)
            expect(r.ok).toBe(true)
            if (r.ok) {
                expect(r.value.hex).toBe(hex)
                expect(bytesEqual(r.value.pub33, counterpartyPub)).toBe(true)
            }
        }
    })

    it("rejects uncompressed / hybrid / x ≥ p / off-curve / bad prefix forms", () => {
        const pub = publicKeyFromBytes(counterpartyPub)!
        const unc = pub.encode(false, "hex") as string
        const yOdd = pub.getY().isOdd()
        const hybrid = (yOdd ? "07" : "06") + unc.slice(2)
        const xGeP = "02" + SECP256K1_P.toString(16)
        let offCurve = ""
        for (let x = 1; x < 100; x++) {
            const cand = "02" + x.toString(16).padStart(64, "0")
            if (publicKeyFromBytes(hexToBytes(cand)) === null) {
                offCurve = cand
                break
            }
        }
        expect(offCurve).not.toBe("")
        for (const input of [
            unc,
            hybrid,
            xGeP,
            offCurve,
            "05" + hex.slice(2),
            hex.slice(0, 64),
            hex + "00",
            "zz" + hex.slice(2),
        ]) {
            const r = parseCounterpartyPub(input)
            expect(r.ok, input).toBe(false)
            if (!r.ok) expect(r.error.code, input).toBe("NOT_COMPRESSED_PUBKEY")
        }
    })

    it("gives dedicated errors for addresses, WIFs, self and empty input", () => {
        const h160 = new Uint8Array(20).fill(0x42)
        const testnetAddr = base58CheckEncode(concatBytes(Uint8Array.of(0x6f), h160))
        const mainnetAddr = base58CheckEncode(concatBytes(Uint8Array.of(0x00), h160))
        expect(/^[mn]/.test(testnetAddr)).toBe(true)
        expect(mainnetAddr[0]).toBe("1")
        expect(parseCounterpartyPub(testnetAddr)).toMatchObject({
            ok: false,
            error: { code: "ADDRESS" },
        })
        expect(parseCounterpartyPub(mainnetAddr)).toMatchObject({
            ok: false,
            error: { code: "ADDRESS" },
        })
        expect(parseCounterpartyPub(toTestnetWif(issuerPriv))).toMatchObject({
            ok: false,
            error: { code: "WIF" },
        })
        expect(parseCounterpartyPub("KwDiBf89QgGbjEhKnhXJuH7LrciVrZi3qYjgd9M7rFU73sVHnoWn")).toMatchObject({
            ok: false,
            error: { code: "WIF" },
        })
        expect(parseCounterpartyPub(toHex(issuerPub), issuerPub)).toMatchObject({
            ok: false,
            error: { code: "SELF" },
        })
        expect(parseCounterpartyPub(" ")).toMatchObject({ ok: false, error: { code: "EMPTY" } })
        expect(parseCounterpartyPub("hello")).toMatchObject({
            ok: false,
            error: { code: "NOT_COMPRESSED_PUBKEY" },
        })
    })
})

describe("fingerprints (SPEC §1.3)", () => {
    it("fp = hex(H(pub33))[0:8], fpLong = [0:20]", async () => {
        const h = toHex(await sha256WebCrypto(issuerPub))
        expect(fp(issuerPub)).toBe(h.slice(0, 8))
        expect(fpLong(issuerPub)).toBe(h.slice(0, 20))
        expect(formatFingerprint("abcdef01")).toBe("abcd ef01")
        expect(formatFingerprint("0123456789abcdef0123")).toBe("0123 4567 89ab cdef 0123")
        expect(formatFingerprint("abcdef01", "-")).toBe("abcd-ef01")
    })
})

describe("marker keys (SPEC §5.1)", () => {
    const n = hexToBytes("00112233445566778899aabbccddeeff")

    it("both parties derive the same marker public keys", () => {
        const asIssuer = deriveMarkerKeys(Party.Issuer, issuerPriv, counterpartyPub, n)
        const asCounterparty = deriveMarkerKeys(Party.Counterparty, counterpartyPriv, issuerPub, n)
        expect(toHex(asIssuer.markIPub)).toBe(toHex(asCounterparty.markIPub))
        expect(toHex(asIssuer.markCPub)).toBe(toHex(asCounterparty.markCPub))
        expect(toHex(publicKeyOf(asIssuer.ownMarkPriv))).toBe(toHex(asIssuer.markIPub))
        expect(toHex(publicKeyOf(asCounterparty.ownMarkPriv))).toBe(toHex(asCounterparty.markCPub))
        // matches the literal SPEC formulas
        const markIPriv = issuerPriv.deriveChild(publicKeyFromBytes(counterpartyPub)!, invMarkI(n))
        const markCPriv = counterpartyPriv.deriveChild(publicKeyFromBytes(issuerPub)!, invMarkC(n))
        expect(toHex(publicKeyOf(markIPriv))).toBe(toHex(asIssuer.markIPub))
        expect(toHex(publicKeyOf(markCPriv))).toBe(toHex(asIssuer.markCPub))
        // differ from the identity keys and per N
        expect(bytesEqual(asIssuer.markIPub, issuerPub)).toBe(false)
        const other = deriveMarkerKeys(Party.Issuer, issuerPriv, counterpartyPub, new Uint8Array(16))
        expect(bytesEqual(other.markIPub, asIssuer.markIPub)).toBe(false)
    })

    it("a third party derives different keys", () => {
        const asIssuer = deriveMarkerKeys(Party.Issuer, issuerPriv, counterpartyPub, n)
        const wrong = deriveMarkerKeys(Party.Issuer, issuerPriv, outsiderPub, n)
        expect(bytesEqual(wrong.markCPub, asIssuer.markCPub)).toBe(false)
    })

    it("builds OP_1 <m1> <m2> OP_2 OP_CHECKMULTISIG with ascending keys", () => {
        const { markIPub, markCPub } = deriveMarkerKeys(Party.Issuer, issuerPriv, counterpartyPub, n)
        const s1 = markerLockingScript(markIPub, markCPub)
        const s2 = markerLockingScript(markCPub, markIPub)
        expect(toHex(s1)).toBe(toHex(s2))
        expect(s1.length).toBe(MARKER_SCRIPT_LENGTH)
        const [lo, hi] = toHex(markIPub) < toHex(markCPub) ? [markIPub, markCPub] : [markCPub, markIPub]
        expect(toHex(s1)).toBe("5121" + toHex(lo) + "21" + toHex(hi) + "52ae")
        expect(markerScriptMatches(s1, markIPub, markCPub)).toBe(true)
        expect(markerScriptMatches(s1, markIPub, issuerPub)).toBe(false)
        const parsed = parseMarkerLockingScript(s1)
        expect(parsed && toHex(parsed.m1)).toBe(toHex(lo))
        // unsorted, equal, invalid point, wrong opcodes / length
        const unsorted = hexToBytes("5121" + toHex(hi) + "21" + toHex(lo) + "52ae")
        expect(parseMarkerLockingScript(unsorted)).toBeNull()
        expect(parseMarkerLockingScript(hexToBytes("5121" + toHex(lo) + "21" + toHex(lo) + "52ae"))).toBeNull()
        expect(
            parseMarkerLockingScript(hexToBytes("5121" + "02" + "00".repeat(32) + "21" + toHex(hi) + "52ae")),
        ).toBeNull()
        expect(parseMarkerLockingScript(hexToBytes("5221" + toHex(lo) + "21" + toHex(hi) + "52ae"))).toBeNull()
        expect(parseMarkerLockingScript(concatBytes(s1, Uint8Array.of(0)))).toBeNull()
        expect(() => markerLockingScript(lo, lo)).toThrow()
    })
})

describe("local index (SPEC §8.5)", () => {
    const priv32 = privateKeyToBytes(issuerPriv)

    it("derives L_id / L_enc / storage key per spec", () => {
        const k = deriveLocalIndexKeys(priv32)
        const empty = new Uint8Array(0)
        expect(toHex(k.lId)).toBe(toHex(hkdf(priv32, empty, asciiBytes("besign/v1/local-indexid"))))
        expect(toHex(k.lEnc)).toBe(toHex(hkdf(priv32, empty, asciiBytes("besign/v1/local-indexenc"))))
        expect(k.storageKey).toBe("besign:idx:v1:" + toHex(hmacSha256(k.lId, asciiBytes("bucket"))).slice(0, 16))
        expect(k.storageKey).toMatch(/^besign:idx:v1:[0-9a-f]{16}$/)
        expect(deriveLocalIndexKeys(privateKeyToBytes(counterpartyPriv)).storageKey).not.toBe(k.storageKey)
    })

    it("seals and opens entries; fresh iv per write; tamper and wrong key detected", async () => {
        const k = deriveLocalIndexKeys(priv32)
        const entries = [
            {
                txid1: "ab".repeat(32),
                role: "issuer",
                title: "契約",
                lastStatus: "PENDING",
                updatedAt: 1,
            },
        ]
        const a = await sealLocalIndex(k.lEnc, entries)
        const b = await sealLocalIndex(k.lEnc, entries)
        expect(a).not.toBe(b)
        expect(await openLocalIndex(k.lEnc, a)).toEqual({ ok: true, value: entries })
        const other = deriveLocalIndexKeys(privateKeyToBytes(counterpartyPriv))
        expect(await openLocalIndex(other.lEnc, a)).toEqual({ ok: false, error: "AUTH_FAILED" })
        const raw = a.slice(0, 20) + (a[20] === "A" ? "B" : "A") + a.slice(21)
        expect((await openLocalIndex(k.lEnc, raw)).ok).toBe(false)
        expect(await openLocalIndex(k.lEnc, "not base64!")).toEqual({ ok: false, error: "MALFORMED" })
        expect(await openLocalIndex(k.lEnc, "")).toEqual({ ok: false, error: "MALFORMED" })
        // A wiped (zeroed) key is never used to seal (everyone could open the result).
        await expect(sealLocalIndex(new Uint8Array(32), entries)).rejects.toThrow(RangeError)
    })
})
