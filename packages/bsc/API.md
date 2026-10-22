# @besign/bsc — public API (codec, crypto, envelope, tx, spv, chain, status, flows)

Normative reference: `docs/onchain/SPEC.md` (v2). Everything below is exported from the package
root (`import { … } from '@besign/bsc'`) unless marked otherwise. Data model types live in
`src/model.ts` (unchanged) and are re-exported.

Conventions

- All byte strings are `Uint8Array`. Hex is lower-case (`toHex`).
- **txids inside the codec are internal byte order** (= `H2(rawTx)` as bytes = display hex reversed).
  Use `txidHexToInternal` / `txidInternalToHex` at the UI/relay boundary.
- Private keys are `@bsv/sdk` `PrivateKey` objects; public keys are 33-byte compressed `PubKey33`.
- **Decoders/openers never throw on untrusted input.** They return
  `Result<T, E> = { ok: true, value } | { ok: false, error }`. Builders also return results for
  validation failures; they throw only on programming errors (wrong buffer sizes etc.).
- Codec errors are `CodecError = { rule, path, message }` where `rule` is one of the SPEC §3.13
  classes: `FRAME | RANGE | PAGE_REF | TEXT_BOX | GRAPHICS_BOUNDS | FIELD_BOUNDS | FILL | CHARS`.
  Any codec error on Doc/ContractPlain ⇒ status `INVALID`; on Response/Fills ⇒ `INVALID_RESPONSE`;
  on `.bsc` ⇒ reject the file.
- Messages are English diagnostics for logs; the UI must map `code`/`rule` to en/ja strings. No
  message ever contains key material.

---

## 1. End-to-end flows (how the pieces fit)

### UI quick start (high-level helpers, `src/flows.ts` — see §10)

```ts
const network: BesignNetwork = process.env.NEXT_PUBLIC_BESIGN_NETWORK as 'test' | 'mock'; // build-time constant
const relay = new RelayClient({ baseUrl: process.env.NEXT_PUBLIC_RELAY_URL! });
const woc = new WocClient();                                   // testnet WoC, ≤ 2 req/s, backoff
const chain = new FallbackChainReader(relay, woc, { network, onFallback: showBanner }); // /c only
const crossCheck = (h: string) => woc.crossCheckHeader(h);    // §7.3 step 3 (ignored in mock builds)

// Issuer (review → 「署名して送信」)
const res = await relay.reserve();                             // ChainResult<Reservation>
const created = await createContract({ issuerPriv, doc: draft, reservation: res.value }); // expiry vs res.value.localExpiresAt (device clock)
const sent = await submitContract(relay, created.value);       // POST + §7.1 checks + same-bytes resend
// sent.value.txid = contract address; store sent.value.local as localTx1 (§8.5)

// Anyone: status (§6)
const st = await determineStatus({ id, priv, chain, network, crossCheck, localTx1, localTx2 });

// Counterparty / issuer: respond
const prep = await respond({ priv, ...respondContextFromStatus(st)!, type: ResponseType.Accept,
                             signedAt, fills, chain });        // re-checks spent(txid1,1) first
const sent2 = await submitResponse(relay, prep.value);         // store sent2.value.local as localTx2

// .bsc
const file = makeBscFromStatus(st);                            // any state with a decrypted contract
const opened = await openBsc({ bytes, priv, chain, network, crossCheck }); // §9.3 checks + chain confirmation
```

The lower-level pieces below remain available.

### Issuer: create a contract (SPEC §8.2 review step)

```ts
const doc: Doc = { version: 1, meta: { …, anchor: outpointFromTxidHex(res.anchor.txid, res.anchor.vout)! }, … };
const v = validateDoc(doc);                       // show violations before signing (optional, buildContractPlain re-checks)
const c = buildContractPlain(doc, issuerPriv);    // encode + sigI; checks priv ↔ META.issuerPub, ≤ LIMIT
if (!c.ok) …
const p = await buildPayloadC(c.value.bytes);     // fresh N/e/K/iv; strict re-decode + VERIFY sigI; ≤ MAX_PAYLOAD_BYTES
if (!p.ok) … // p.error.code: INVALID_CONTENT | BAD_SIGNATURE | TOO_LARGE
const mk = deriveMarkerKeys(Party.Issuer, issuerPriv, doc.meta.counterpartyPub, p.value.n);
const vout1Script = markerLockingScript(mk.markIPub, mk.markCPub);   // 1-of-2, keys sorted
const tx1 = buildUnsignedTx1({ anchor: doc.meta.anchor, payloadC: p.value.payload, markerScript: vout1Script }); // §6
// keep p.value.k (needed for .bsc and K_R); never send K/priv to the relay.
```

### Any party: open a contract (SPEC §6 steps 2–4)

```ts
const o = await openPayloadC(payloadC, myPriv);
if (!o.ok) status = payloadCErrorStatus(o.error.code); // NOT_A_CONTRACT | NOT_A_PARTY | INVALID
const { contract, contractPlainBytes, k, n, role } = o.value;     // sigI already VERIFYed
if (role === null) status = 'INVALID';                                // §6 step 4
// tx/status module: META.anchor == Tx1.vin[0] outpoint (use encodeOutpoint(contract.doc.meta.anchor))
const other = role === Party.Issuer ? contract.doc.meta.counterpartyPub : contract.doc.meta.issuerPub;
const mk = deriveMarkerKeys(role, myPriv, other, n);
if (!markerScriptMatches(tx1Vout1Script, mk.markIPub, mk.markCPub)) status = 'INVALID';
```

### Respond (ACCEPT/DECLINE by counterparty, CANCEL by issuer)

```ts
const r = buildResponse({ type: ResponseType.Accept, signedAt, fills, reason: '' },
                        { contract, contractTxid: txid1Internal }, myPriv);
const pr = await buildPayloadR(r.value.bytes, { k, n, contractTxid: txid1Internal, contract });
const tx2 = buildTx2({ txid1: txid1Internal, markerScript: tx1Vout1Script, payloadR: pr.value.payload, markPriv: mk.ownMarkPriv }); // §6
```

### Status: verify a response found on chain (SPEC §6 step 5)

```ts
const h = parsePayloadRHeader(vout_i_payload);             // null ⇒ INVALID_RESPONSE
const or = await openPayloadR(vout_i_payload, { k, n, contractTxid: txid1Internal, contract });
if (!or.ok) status = 'INVALID_RESPONSE';                   // every PayloadROpenError code maps here
const resp = or.value.response.response;                   // binding + sigR + fills + required-fields already checked
// remaining status logic (type → EXECUTED/DECLINED/CANCELLED, expiry vs block time) is the status module's.
```

### `.bsc` file (SPEC §9.3)

```ts
const bytes = encodeBscFile({ txid1, txid2 /*null*/, k, contractPlainBytes, responseBytes /*null*/, rawTx1, rawTx2 /*null*/ });
const opened = await openBscFile(bytes, bscTxInspector); // inspector from src/tx.ts (or use flows.openBsc)
```

---

## 2. Envelope (`src/envelope.ts`) — SPEC §3.12, §4.2, §4.3, §9.3

Constants: `LIMIT = 8_388_608`, `MAX_PAYLOAD_BYTES = 1_048_576`, `MAX_RESPONSE_PAYLOAD_BYTES = 262_144`,
`PAYLOAD_MAGIC` (`"BSGN"`), `PAYLOAD_VERSION = 1`, `PAYLOAD_TYPE_CONTRACT = 0x01`,
`PAYLOAD_TYPE_RESPONSE = 0x02`, `PAYLOAD_C_HEADER_BYTES = 163`, `PAYLOAD_R_HEADER_BYTES = 50`,
`INFLATE_CHUNK_BYTES = 2048`.

| Export | Semantics |
|---|---|
| `paddedLength(kind: 'contract'\|'response', n): number` | `P_C(n)=max(2048, ceil((n+1)/1024)·1024)`, `P_R(n)=max(2048, ceil((n+1)/512)·512)`. |
| `pad(z, kind): Uint8Array` | `z ‖ 0x80 ‖ 0x00…` to `P(len z)`. |
| `unpad(pt, kind): Uint8Array \| null` | Strip trailing zeros, require `0x80`, require `len(pt) == P(len z)`. |
| `compress(x): Uint8Array` | `fflate.deflateSync(x, {level: 9})` (raw DEFLATE). |
| `inflateBounded(z, {limit?, onProgress?}): Result<Uint8Array, InflateError>` | Normative streaming inflate: `new Inflate(ondata)`, fragments of `INFLATE_CHUNK_BYTES` (≤ 4096), abort when output > limit (default `LIMIT`), stream must terminate on the last push. Errors: `LIMIT_EXCEEDED`, `CORRUPT` (incl. empty / truncated). `inflateSync` is never used. Bytes after the final DEFLATE block are ignored (z is AEAD-authenticated). |
| `deriveKek(sharedX, n, E, partyPub)` | `HKDF(sharedX, salt=N, info=T_KEK‖E‖P_pub)`. |
| `deriveResponseKey(k, n, contractTxid)` | `K_R = HKDF(K, salt=N, info=T_RESP_KEY‖contractTxid)`. |
| `isPayloadCPrefix(b)` / `isPayloadRPrefix(b)` | Starts with `BSGN 01 01` / `BSGN 01 02`. |
| `parsePayloadCHeader(b): PayloadCHeader \| null` | `{n, e(E), wrapA, wrapB, iv, header(=AAD, 163 B), ct}`; null if prefix wrong or < 163 B. |
| `parsePayloadRHeader(b): PayloadRHeader \| null` | `{contractTxid, iv, header(=AAD, 50 B), ct}`; null if prefix wrong or < 50 B. |
| `buildPayloadC(contractPlainBytes): Promise<Result<BuiltPayloadC, EnvelopeBuildError>>` | Strictly decodes the ContractPlain and VERIFYs sigI, then generates **fresh N(16), e, K(32), iv(12) from the CSPRNG inside the call** (e's bytes zeroed after the wraps), wraps K for META.issuerPub and META.counterpartyPub (wraps sorted ascending), encrypts `pad(deflate(ContractPlain))`. Returns `{payload, k, n, contract}`. Errors: `INVALID_CONTENT` (with `codec`), `BAD_SIGNATURE`, `TOO_LARGE` (plaintext > LIMIT or payload > 1 MiB). |
| `openPayloadC(payload, priv): Promise<Result<OpenedPayloadC, PayloadCOpenError>>` | §6 steps 2–3: unwrap (wrapA then wrapB), decrypt, padding, bounded inflate, strict decode, VERIFY sigI. Value: `{contract, contractPlainBytes, k, n, e, role: Party \| null}` (`role === null` ⇒ caller key matches neither META key ⇒ status INVALID). |
| `openPayloadCWithKey(payload, k)` | Same with a known K (role is null). Used for `.bsc`. |
| `payloadCErrorStatus(code)` | `NOT_PAYLOAD_C → 'NOT_A_CONTRACT'`, `NOT_A_PARTY → 'NOT_A_PARTY'`, `DECRYPT/PADDING/INFLATE/DECODE/BAD_SIGNATURE → 'INVALID'`. |
| `buildPayloadR(responseBytes, ctx: PayloadRContext)` | `ctx = {k, n, contractTxid, contract}`. Strict decode against the Doc + `verifyResponse` first, fresh iv, ≤ 256 KiB. Returns `{payload, response: DecodedResponse}`. Errors as for Payload_C. |
| `openPayloadR(payload, ctx): Promise<Result<OpenedPayloadR, PayloadROpenError>>` | Header txid == ctx.contractTxid, decrypt with K_R, padding, inflate, strict decode (§3.13 incl. required counterparty fields for ACCEPT, signer by type), binding checks + VERIFY sigR. Codes `NOT_PAYLOAD_R \| TXID_MISMATCH \| DECRYPT \| PADDING \| INFLATE \| DECODE \| BINDING` — **all map to `INVALID_RESPONSE`**. Value `{response: DecodedResponse, responseBytes}`. |
| `openBscFile(bytes, inspector: BscTxInspector)` | `decodeBscFile` + crypto cross-checks: Payload_C of rawTx1 opened with K must equal the stored ContractPlain bytes (sigI verified); if a response exists, Payload_R of rawTx2 (input spending txid1:1) must equal the stored Response bytes and verify. Value `{file, n}`. Codes `DECODE \| TX1_PAYLOAD \| PAYLOAD_C \| CONTRACT_MISMATCH \| TX2_PAYLOAD \| PAYLOAD_R \| RESPONSE_MISMATCH`. Status determination / chain confirmation is the caller's job ("オンチェーン未確認" until confirmed). |
| `interface BscTxInspector` | Supplied by the tx module: `payloadC(rawTx1): Uint8Array \| null` (strict §4.1 parse of vout0), `payloadR(rawTx2, txid1): Uint8Array \| null` (payload of the output paired with the unique input spending txid1:1). Exceptions thrown by the inspector are treated as `null`. |

Types: `PadKind`, `InflateError{code,message}`, `InflateOptions`, `PayloadCHeader`, `PayloadRHeader`,
`EnvelopeBuildError{code,message,codec?}`, `BuiltPayloadC`, `PayloadCSecrets{n,e,k,iv}`, `PayloadCOpenError{code,message,codec?}`,
`OpenedPayloadC`, `PayloadRContext`, `BuiltPayloadR`, `PayloadROpenError{code,message,codec?,binding?}`, `OpenedPayloadR`,
`BscOpenError`, `OpenedBscFile`.

### TEST-ONLY hook (not exported from the index)

```ts
import { __TEST_ONLY__ } from '../src/envelope';
await __TEST_ONLY__.buildPayloadCWithSecrets(contractPlainBytes, { n, e /*32-byte scalar*/, k, iv });
await __TEST_ONLY__.buildPayloadRWithIv(responseBytes, ctx, iv);
```

Deterministic secret injection for the normative vectors (SPEC §4.2, §11). Throws unless
`process.env.VITEST === 'true'` or `process.env.NODE_ENV === 'test'`. Production code must use
`buildPayloadC` / `buildPayloadR`.

---

## 3. Codec (`src/codec/`) — SPEC §3, §9.3

### Doc

| Export | Semantics |
|---|---|
| `encodeDoc(doc): CodecResult<Uint8Array>` | `validateDoc` then canonical encoding. TEXT/GRAPHICS/FILLS are delta-encoded from the absolute model; TEXT size table = sorted distinct sizes used by the runs; GRAPHICS section omitted iff empty. |
| `decodeDoc(bytes): CodecResult<Doc>` | Strict decode (all §3.13 rules) + `validateDoc` + re-encode equality check. Guarantees `encodeDoc(decodeDoc(x)) == x`. |
| `validateDoc(doc): CodecResult<void>` | Full §3.13 model validation, first violation. Used by encoder and decoder. Model requirements: TEXT runs and GRAPHICS in non-decreasing page order; fills sorted by `fieldIndex`; all ints safe; strings well-formed (no unpaired surrogates). |
| `checkTextRun(run, pages, path?)`, `checkGraphic(g, pages, path?)`, `checkField(f, pages, path?)` → `CodecError \| null` | Element-local checks (page ref, ranges, chars, visibility box). For the PDF extractor to drop invalid elements and list warnings (§9.1). Neighbour-dependent rules (page order, delta sv range, 256 distinct sizes, counts) are only in `validateDoc`. |
| `textBoxProblem(run, page): string \| null` | Rule 4 box test (doubled integer comparison; arbitrary angles ±1 q). |
| `textSizeTable(runs): number[]` | Canonical size table. |
| `checkMeta`, `checkSource`, `checkPages` | Section validators. |
| `isValidDateValue(s)` | `^\d{4}-\d{2}-\d{2}$` and an existing Gregorian date, year 0001–9999. |
| `validateFills(fills, fields, filler: Party, requireAll, pathPrefix?)` | §3.9 rules for one Fills; `requireAll` ⇒ every `required` field of `filler` present. |
| `DOC_VERSION`, `TAG_META … TAG_FILLS` | Section tags 0x01…0x07. |

### ContractPlain (§3.10)

| Export | Semantics |
|---|---|
| `buildContractPlain(doc, issuerPriv): CodecResult<{contract, bytes}>` | Issuer: encode Doc, `sigI = SIGN(priv, T_ISSUER‖H(Doc))`, encode; rejects key ≠ META.issuerPub and size > LIMIT. |
| `decodeContractPlain(bytes): CodecResult<ContractPlain>` | Strict (`uv len ‖ Doc ‖ uv len ‖ sigI`, no trailing bytes, sigI single strict DER). Does **not** verify sigI. |
| `verifyContractPlain(cp): boolean` | `VERIFY(META.issuerPub, T_ISSUER‖H(docBytes), sigI)`. |
| `encodeContractPlain(cp): CodecResult<Uint8Array>` | Re-encode (checks `docBytes == encodeDoc(doc)`). |
| `docDigest(docBytes)` = `D = H(Doc)`; `issuerSigPreimage(docBytes)` = `T_ISSUER‖D`. | |

### Response (§3.11)

| Export | Semantics |
|---|---|
| `buildResponse(input: ResponseInput, ctx: ResponseContext, signerPriv): CodecResult<DecodedResponse>` | `input = {type, signedAt, fills, reason}`, `ctx = {contract, contractTxid (internal)}`. Validates (fills vs Doc, required counterparty fields for ACCEPT, signer key by type: ACCEPT/DECLINE = counterpartyPub, CANCEL = issuerPub, reason ≤ 500 chars), signs `sigR = SIGN(priv, T_COUNTER‖txid1‖H(Doc)‖H(sigI)‖R)`. |
| `decodeResponse(bytes, doc): CodecResult<DecodedResponse>` | Strict decode in the context of the Doc + `validateResponse` + canonical re-encode check. **ACCEPT always carries a Fills structure (`len ≥ 1`, n may be 0); DECLINE/CANCEL require `len(Fills) = 0`.** |
| `verifyResponse(decoded, ctx): Result<void, ResponseBindingError>` | §6 step 5 binding: `TXID_MISMATCH`, `DIGEST_MISMATCH`, `SIGNER_MISMATCH`, `BAD_SIGNATURE` (R recomputed from `unsignedBytes`, raw sigI bytes from Tx1). |
| `validateResponse(resp, doc)`, `validateResponseUnsigned(resp, doc)`, `expectedSignerPub(type, doc)` | Shared validators. |
| `encodeResponse(resp, doc)` | Validate + encode an already-signed Response model. |
| `responseDigest(unsigned)` = R; `responseSigPreimage(txid1, D, sigI, R)` | Pre-image helpers. |
| `interface DecodedResponse { response, bytes, unsignedBytes, r }` | `unsignedBytes` = bytes before `uv len(sigR)`; `r = H(unsignedBytes)`. |

### Fills (§3.9)

`writeFills(w, fills)`, `encodeFillsBytes(fills)`, `readFills(reader, fieldCount, path)` (low level;
semantic checks are in `validateFills`).

### `.bsc` container (§9.3, structural part)

| Export | Semantics |
|---|---|
| `encodeBscFile(input: BscFileInput): CodecResult<Uint8Array>` | `input = {txid1, txid2 \| null, k, contractPlainBytes, responseBytes \| null, rawTx1, rawTx2 \| null}`; the output is re-decoded, so inconsistent input is rejected. |
| `decodeBscFile(bytes): CodecResult<BscFile>` | Magic `BSCX`, version 1, exact lengths, no trailing bytes, `txid2=0 ⇔ Response empty ⇔ rawTx2 empty`, `H2(rawTx1) == txid1`, `H2(rawTx2) == txid2`, strict ContractPlain/Response decoding. `BscFile` = input fields + `contract` + `response: DecodedResponse \| null`. |
| `BSC_MAGIC`, `BSC_VERSION` | |

### Primitives

- uv/sv (§3.1): `UV_MAX (2^53−1)`, `UV_MAX_BYTES (8)`, `SV_MIN`, `SV_MAX`, `isUv`, `isSv`, `uvLength`,
  `encodeUv`, `encodeSv`, `writeUv`, `writeSv`, `readUv`, `readSv`, `decodeUv(bytes, off)`, `decodeSv(bytes, off)`
  (→ `{value, length}`), `zigzag`, `unzigzag`. Strict: max 8 bytes, minimal, ≤ 2^53−1, sv in ±2^31.
- str (§3.1): `utf8Encode`, `utf8Decode` (fatal, BOM kept; null on invalid), `charCount` (scalar values),
  `isForbiddenCodePoint`, `findForbiddenChar`, `isWellFormedUnicode`, `checkStr(s, min, max)`,
  **`sanitizeText(s)`** (for extraction/UI input: TAB/U+0085/U+2028/U+2029 → space, other forbidden
  chars removed, unpaired surrogates → U+FFFD; no normalisation), `writeStr`, `readStr`, `decodeStrBytes`.
- bytes: `toHex`, `fromHex` (strict, null on error), `concatBytes`, `bytesEqual`, `constantTimeEqual`,
  `compareBytes`, `isAllZero`, `asciiBytes`, `reverseBytes`, `txidHexToInternal`, `txidInternalToHex`,
  `toBase64`, `fromBase64` (strict), `ByteWriter`, `ByteReader` (throws `DecodeFailure`; wrap with `guard`).
- geometry/ids: `fieldRectFromPercent(page, {xPct,yPct,widthPct,heightPct})` / `fieldRectToPercent` (§3.8
  conversion), `normalizeContractId(input)` (§6 step 0; null ⇒ BAD_ID), `outpointFromTxidHex(hex, vout)`,
  `encodeOutpoint(o)` (36 B: txid internal ‖ u32le), `outpointTxidHex(o)`.
- result helpers: `Result`, `CodecResult`, `CodecError`, `ValidationRule`, `ok`, `err`, `codecError`,
  `DecodeFailure`, `guard`.
- limits: `LIMIT`, `MAX_PAYLOAD_BYTES`, `MAX_RESPONSE_PAYLOAD_BYTES`, `TITLE_MAX_CHARS (200)`,
  `NAME_MAX_CHARS (100)`, `FILE_NAME_MAX_CHARS (200)`, `LABEL_MAX_CHARS (100)`, `FILL_VALUE_MAX_CHARS (200)`,
  `REASON_MAX_CHARS (500)`, `PAGES_MAX (500)`, `TEXT_SIZES_MAX (256)`, `TEXT_RUNS_MAX (200000)`,
  `GRAPHICS_MAX (20000)`, `FIELDS_MAX (500)`, `SIZE_QQ_MIN/MAX (16/1600)`, `ANGLE_DD_MAX (3599)`,
  `STROKE_W_MIN/MAX (1/50)`, `FIELD_MIN_WH_Q (40)`, `STROKES_MAX (255)`, `STROKE_POINTS_MIN/MAX (2/2048)`,
  `FIELD_POINTS_MAX (16384)`, `FILLS_POINTS_MAX (131072)`, `RENDER_PROFILE_V1 (1)`.

---

## 4. Crypto (`src/crypto/`) — SPEC §1, §2, §5.1, §8.5

### Keys and IDs (§1)

| Export | Semantics |
|---|---|
| `parsePrivateKeyInput(input): Result<ParsedPrivateKey, PrivateKeyInputError>` | Trim; 64-hex or Base58Check WIF (version checked first). Codes: `EMPTY`, `BAD_FORMAT` (「形式が不正です」), `MAINNET_KEY` (「メインネットの鍵は使えません」), `UNCOMPRESSED_WIF`, `OUT_OF_RANGE` (d = 0 or ≥ n; never reduced mod n). Value `{priv, priv32, pub33, format: 'hex'\|'wif'}`. |
| `toTestnetWif(priv): string` | `toWif([0xef])` (compressed). |
| `generatePrivateKey(): {priv, priv32, pub33, wif}` | `PrivateKey.fromRandom()` + range assertion + WIF re-parse check (§1.1). |
| `parseCounterpartyPub(input, selfPub?): Result<ParsedPublicKey, CounterpartyPubError>` | Trim, any case; must be a valid compressed point whose `encode(true)` equals the lower-cased input. Codes: `EMPTY`, `ADDRESS` (m/n/1/2/3…), `WIF`, `NOT_COMPRESSED_PUBKEY` (「圧縮公開鍵（02/03 で始まる 66 桁）を入力してください」 — 04/06/07, x ≥ p, off-curve…), `SELF`. Value `{pub, pub33, hex}`. |
| `fp(pub33)` / `fpLong(pub33)` | `hex(H(pub33))[0:8]` / `[0:20]`. `formatFingerprint(f, sep=' ')` groups by 4. |
| `privateKeyFromBytes(b32): PrivateKey \| null`, `privateKeyToBytes(priv)`, `publicKeyOf(priv): PubKey33`, `publicKeyFromBytes(b33): PublicKey \| null` (strict compressed), `publicKeyToBytes(pub)`, `isValidCompressedPubKey(b)`, `isValidPrivateScalar(b32)`, `bytesToBigInt` | Helpers. |
| `SECP256K1_N`, `SECP256K1_P`, `WIF_VERSION_TESTNET (0xef)`, `WIF_VERSION_MAINNET (0x80)` | |
| `base58Decode`, `base58Encode`, `base58CheckDecode` (payload incl. version, null on error), `base58CheckEncode` | Strict local implementation. |

### Primitives (§2)

| Export | Semantics |
|---|---|
| `sha256` (H), `sha256d` (H2), `hmacSha256` | Synchronous (@bsv/sdk Hash), byte-identical to WebCrypto. |
| `hkdf(ikm, salt, info, length = 32)`, `hkdfExtract`, `hkdfExpand` | RFC 5869 (passes TC1/TC3). Empty salt ≡ 32 zero bytes. |
| `hkdfWebCrypto(…)`, `sha256WebCrypto(…)` | Async WebCrypto equivalents (used for cross-checks). |
| `aeadEncrypt(k32, iv12, aad, pt): Promise<ct‖tag>` / `aeadDecrypt(…): Promise<Uint8Array \| null>` | AES-256-GCM via `crypto.subtle` only; `null` = authentication failure. |
| `ecdh(priv, pub): Uint8Array` | x of `a·B`, always 32 bytes (`toArray('be', 32)`). |
| `sign(priv, pre): Uint8Array` | DER, low-S, RFC 6979, `z = H(pre)` (SDK hashes once). |
| `verify(pub, pre, sig): boolean` | SPEC VERIFY: strict DER with SDK `fromDER`/`toDER` byte round trip, `1 ≤ r ≤ n−1`, `1 ≤ s ≤ n/2` (high-S rejected), ECDSA over `H(pre)`. Never throws. |
| `isStrictDerSignature(sig)` | Structural DER check (BIP66 shape, 8–72 bytes) used by decoders. |
| `randomBytes(n)`, `isCryptoAvailable()` | CSPRNG; `false` when `isSecureContext === false` or `crypto.subtle` missing (§2: show the guidance screen). |
| `AEAD_KEY_BYTES`, `AEAD_IV_BYTES`, `AEAD_TAG_BYTES` | |
| `T_KEK`, `T_WRAP`, `T_RESP_KEY`, `T_ISSUER`, `T_COUNTER`, `T_LOCAL`, `invMarkI(N)`, `invMarkC(N)` | Domain tags (ASCII bytes) and INV strings. |

### Marker keys and script (§5.1, §5.2)

| Export | Semantics |
|---|---|
| `deriveMarkerKeys(role, ownPriv, otherPub, n): {markIPub, markCPub, ownMarkPriv}` | BRC-42 via `deriveChild`. `ownMarkPriv` = markI_priv for the issuer (CANCEL), markC_priv for the counterparty (ACCEPT/DECLINE). Both roles get identical pubs. |
| `markerLockingScript(a, b): Uint8Array` | `51 21 <m1> 21 <m2> 52 ae` with m1 < m2 bytewise (71 bytes, `MARKER_SCRIPT_LENGTH`). Throws on invalid/equal keys. |
| `parseMarkerLockingScript(script)` → `{m1, m2} \| null` | Exact layout, ascending, distinct, valid points. |
| `markerScriptMatches(script, markIPub, markCPub): boolean` | |

### Local index (§8.5)

| Export | Semantics |
|---|---|
| `deriveLocalIndexKeys(priv32): {lId, lEnc, storageKey}` | `L_id`/`L_enc` = HKDF(priv32, ∅, T_LOCAL‖"id"/"enc"); `storageKey = "besign:idx:v1:" + hex(HMAC(L_id,"bucket"))[0:16]`. |
| `sealLocalIndex(lEnc, entries): Promise<string>` | `base64(iv12 ‖ AEAD(L_enc, iv, "besign-idx-v1", UTF-8(JSON)))`, fresh iv each write. Throws `RangeError` for an all-zero `lEnc` (a key wiped by logout must never seal the index). |
| `openLocalIndex(lEnc, sealed): Promise<Result<unknown, 'MALFORMED'\|'AUTH_FAILED'\|'BAD_JSON'>>` | Treat failures as an empty index + warning. The entry schema is owned by the UI. |
| `LOCAL_INDEX_KEY_PREFIX`, `LOCAL_INDEX_AAD` | |

---

## 5. Interpretations to be aware of

1. **Canonical TEXT size table**: the decoder rejects size-table entries not referenced by any run
   (the model has no separate size table, so this is the only canonical form). Rule `RANGE`.
2. **ACCEPT Fills presence**: ACCEPT encodes a full Fills structure (`len(Fills) ≥ 1`, `00` when there are
   no fills); ACCEPT with `len(Fills) = 0` is rejected (`FRAME`). DECLINE/CANCEL require `len = 0`.
3. **Model ordering**: encoders do not reorder; TEXT/GRAPHICS must be page-sorted and fills sorted by
   `fieldIndex` (otherwise `RANGE`/`FILL`).
4. **Date fills**: year 0001–9999, proleptic Gregorian.
5. `validateResponse` also enforces the signer key by type (§6) since it only needs the Doc.
6. `INFLATE_CHUNK_BYTES = 2048` (SPEC allows ≤ 4096); measured peak live memory for the 1 GiB bomb
   ≈ 8.6 MiB, rejection in ~30 ms.
7. SHA-256 / HMAC use @bsv/sdk's `Hash` synchronously (SPEC §2 permits `Hash.sha256hmac`); AES-GCM is
   WebCrypto only; Base58 is a strict local implementation.

---

## 6. Transactions (`src/tx.ts`) — SPEC §4.1, §5, §6 step 1, §7.1

Constants: `TX_VERSION = 1`, `TX_LOCKTIME = 0`, `TX_SEQUENCE_FINAL = 0xffffffff`, `MARKER_OUTPUT_SATOSHIS = 1`,
`DATA_OUTPUT_SATOSHIS = 0`, `SIGHASH_ALL_FORKID = 0x41`, `SIGHASH_SINGLE_ACP_FORKID = 0xc3`,
`MIN_DATA_PAYLOAD_BYTES = 6`, `MAX_MONEY_SATOSHIS`.

Types: `TxIn {prevTxid (internal, 32 B), prevVout, unlockingScript, sequence}`, `TxOut {satoshis, lockingScript}`,
`TxSkeleton {version, inputs, outputs, lockTime}`, `ParsedTx extends TxSkeleton {raw, txid (internal), txidHex (display)}`.

| Export | Semantics |
|---|---|
| `parseRawTx(raw): Result<ParsedTx, TxParseError>` | Strict local parser: canonical CompactSize varints, ≥ 1 input, ≥ 1 output, values ≤ MAX_MONEY, no trailing bytes, EF rejected (`bytes[4:10] == 00 00 00 00 00 EF`); then re-serialised **locally and via @bsv/sdk** and required byte-identical. Codes `EMPTY \| EF_FORMAT \| MALFORMED \| NON_CANONICAL \| TRAILING_BYTES \| NO_INPUTS \| NO_OUTPUTS`. Never throws. (`Transaction.fromBinary` keeps the input bytes verbatim, so it is never used for this check.) |
| `parseRawTxHex(hex)` | Same on hex. |
| `serializeTx(tx)`, `serializeTxOut(out)` | Standard serialisation. |
| `toSdkTransaction(tx): Transaction` | Fresh @bsv/sdk object with exactly these scripts (no cached bytes). |
| `txidOfRaw(raw)` (internal) / `txidHexOfRaw(raw)` (display) | `H2(raw)` / `reverse(H2(raw))`. |
| `isExtendedFormat(raw)` | EF marker test. |
| `encodeDataOutputScript(payload)` | `00 6a` + one minimal push (same bytes as SDK `writeBin`); L ≥ 6 else RangeError. |
| `parseDataOutputScript(script): Uint8Array \| null` | §4.1 on raw bytes: `00 6a`, minimal push form, L ≥ 6, `2+prefix+L == len`. |
| `parseDataOutput(out)` | …and `satoshis == 0`. |
| `parseMarkerOutput(out): {m1, m2} \| null` | `satoshis == 1` and `parseMarkerLockingScript` (ascending, distinct, valid points). |
| `inputSpends`, `findInputsSpending(tx, txid, vout): number[]`, `findMarkerInput(tx, txid1): number \| null` | Outpoint search; `findMarkerInput` = the **unique** input spending txid1:1 (§6 step 5 — index not assumed to be 0). |
| `extractTx1(tx): Result<Tx1Contents, {code: 'NO_DATA_OUTPUT'\|'NOT_PAYLOAD_C'\|'NO_MARKER'}>` | §6 step 1 NOT_A_CONTRACT checks. `Tx1Contents = {payloadC, markerScript, m1, m2, anchor (vin0 outpoint)}`. |
| `buildUnsignedTx1({anchor, payloadC, markerScript}): Result<BuiltTx, TxBuildError>` | §5.2 via @bsv/sdk: version 1, locktime 0, vin0 = anchor with `new UnlockingScript()` and sequence 0xFFFFFFFF, vout0 = 0-sat data output, vout1 = 1-sat marker. `BuiltTx = {raw, hex, parsed, tx}` — **serialised once**; send/resend `raw`. |
| `tx2SighashPreimage({txid1, markerScript, dataOutput})` | SDK `TransactionSignature.format` with prevout (txid1,1), scriptCode = whole vout1 script, amount 1, sequence 0xFFFFFFFF, scope 0xC3 (BIP143: hashPrevouts = hashSequence = 0, hashOutputs = H2(vout0)). Tested against an independent BIP143 implementation. |
| `buildTx2({txid1, markerScript, payloadR, markPriv}): Result<BuiltTx2, TxBuildError>` | §5.3: vin0 = txid1:1, unlocking exactly `00 <L> DER‖0xC3`, sequence 0xFFFFFFFF; vout0 = 0-sat Payload_R. Signature = `markPriv.sign(Hash.sha256(pre))` (ECDSA over H2(pre), RFC 6979, low-S), self-verified. `markPriv` = markC_priv (ACCEPT/DECLINE) or markI_priv (CANCEL) and must be one of the marker keys. `BuiltTx2 = BuiltTx & {signature, preimage}`. Codes `BAD_TXID \| BAD_PAYLOAD \| TOO_LARGE \| BAD_MARKER \| KEY_NOT_IN_MARKER \| SIGN_FAILED`. |
| `markerUnlockingScript(sig)`, `parseMarkerUnlockingScript(script, requireC3 = true)` | `00 L sig`, 0x09 ≤ L ≤ 0x49 (§7.2). |
| `identifyMarkerSigner(tx2, i, markerScript, markIPub, markCPub): 'issuer'\|'counterparty'\|null` | Optional INVALID_RESPONSE annotation (§6): whose marker key's signature satisfies vin[i] (any sighash type). |
| `extractPayloadR(tx2, txid1)` | Data payload of vout[i] paired with the unique input spending txid1:1. |
| `checkTxRules(tx): string \| null` | §5: version 1, locktime 0, all sequences 0xFFFFFFFF. |
| `verifyContractSubmission(sentRaw, body)` / `verifyResponseSubmission(sentRaw, body)` → `Result<VerifiedSubmission, SubmitVerifyError>` | Mandatory §7.1 checks of a POST answer `{txid, rawTx, state}`: strict parse + re-serialisation, `txid == reverse(H2(rawTx))` (the **locally computed** txid is returned and must be used), §5 rules, Tx1: vin0 outpoint/sequence, vout0, vout1 byte-identical; Tx2: vin0 outpoint/unlocking/sequence and vout0 byte-identical; at most one appended (change) output; `state ∈ {SEEN, SUBMITTED}`. Codes `BAD_BODY \| BAD_RAW_TX \| TXID_MISMATCH \| BAD_TX_RULES \| CLIENT_PART_CHANGED \| BAD_SENT_TX`. `VerifiedSubmission = {txid, txidHex, raw, rawHex, parsed, state}`. |
| `bscTxInspector: BscTxInspector` | The inspector for `openBscFile`. |

## 7. SPV (`src/spv/`) — SPEC §7.3

`header.ts` and `merkle.ts` contain code vendored from anchorchain (MIT, © 2026 prof-faustus; attribution
headers in the files): header layout/parse/serialise, `targetFromBits`, the Merkle parent hash. Added: canonical
bits, build-time powLimit, the TSC "*" rule and the full §7.3 procedure.

| Export | Semantics |
|---|---|
| `type BesignNetwork = 'test' \| 'mock'`, `isBesignNetwork(v)` | Build-time network (`NEXT_PUBLIC_BESIGN_NETWORK`). **Never taken from the relay** (`/v1/health.network` is display-only). |
| `POW_LIMIT_BITS = {test: 0x1d00ffff, mock: 0x207fffff}`, `powLimitTarget(network)` | |
| `parseBlockHeader(raw80) → BlockHeader \| null`, `serializeBlockHeader(h)`, `blockHashInternal(raw)`, `blockHashHex(raw)`, `blockHashValue(raw)` | `BlockHeader = {version, prevHash, merkleRoot (internal), time, bits, nonce}`. |
| `targetFromBits(bits)`, `isCanonicalBits(bits)` | Canonical ⇔ mantissa ≠ 0 and sign bit clear. |
| `checkHeaderPow(raw, network): 'BAD_LENGTH'\|'BAD_BITS'\|'ABOVE_POW_LIMIT'\|'INSUFFICIENT_POW'\|null` | canonical bits, target ≤ powLimit, hash ≤ target. |
| `parseTscProof(json): TscProof \| null` | `{index, txOrId, target, nodes[]}`; 64-hex (lower-cased) or "*" nodes, depth ≤ 64. |
| `foldTscProof(txidHex, proof): Result<root (internal), {code: 'TXID_MISMATCH'\|'BAD_STAR'\|'INDEX_OUT_OF_RANGE'\|'BAD_PROOF'}>` | §7.3 step 1; "*" only where `((index>>i)&1)==0`; also requires `index < 2^depth`. |
| `merkleParent(l, r)`, `merkleRootHex(rootInternal)` | |
| `verifyInclusion(txidHex, proof, deps): Promise<InclusionReport>` | Full §7.3. `deps = {network, getHeader(hash) → SpvHeader, crossCheck?(hash) → {hash, height, merkleRoot}}`. Steps: fold; H0 hashes to target, commits the root, PoW checks; if `nextBlockHash`: H1 hashes to it, `prev(H1) == hash(H0)`, `height(H1) = height(H0)+1`, PoW checks; then (non-mock) WoC hash/merkleroot/height equality. Result `inclusion`: `CONFIRMED_2SRC` / `RELAY_ONLY` (WoC unreachable/429/timeout, no cross-check configured, or the header itself came from WoC = single source) / `FAILED` (any mismatch, incl. WoC 404) / `MOCK` (mock build, steps 1–2 passed) / **`null`** (relay could not supply a header — not determinable). `InclusionReport = {inclusion, blockHash, height, blockTime, problem, message}`; block fields only for CONFIRMED_2SRC/RELAY_ONLY/MOCK. |
| Types | `SpvHeader {hash, height, raw, nextBlockHash, source: 'relay'\|'woc'}`, `CrossCheckHeader`, `InclusionDeps`, `InclusionProblem`, `SpvFetchResult`. |

UI wording (§7.3): CONFIRMED_2SRC「ブロック {h} に記録（リレー＋WhatsOnChain で確認）」, RELAY_ONLY「ブロック {h}（リレー報告のみ・未確認）」,
FAILED「ブロック記録を検証できません」; never "SPV 検証済み".

## 8. Chain access (`src/chain.ts`) — SPEC §7.1, §7.3 step 3, §7.5

Errors: `ChainError = {code, message, source: 'relay'|'woc', httpStatus?, spendingTxid?, detail?}`;
`ChainErrorCode` = relay codes (`BAD_SHAPE TOO_LARGE SCRIPT_FAILED NOT_FOUND CONFLICT RESERVATION_INVALID RATE_LIMITED NO_FUNDS BROADCAST_FAILED UPSTREAM`)
+ `NETWORK` (fetch TypeError) `TIMEOUT` (20 s, body included, independent of abort support) `SERVER_ERROR` (5xx without a relay error body)
`HTTP_ERROR` `BAD_RESPONSE` (invalid body or failed verification; `detail` carries the §7.1 verify code after a POST).
`readErrorStatus(e)` → `'NOT_FOUND' | 'UNAVAILABLE'` (§6).

| Export | Semantics |
|---|---|
| `new RelayClient({baseUrl, fetch?, timeoutMs? = 20000, now? = Date.now (ms)})` | `baseUrl` = `NEXT_PUBLIC_RELAY_URL` (absolute, no trailing slash; else throws). Path ids are lower-cased and checked locally (`BAD_SHAPE`, no request). Methods (all `Promise<ChainResult<…>>`, never throw): `health()`, `reserve()` → `Reservation {reservationId, anchor{txid,vout,satoshis,lockingScriptHex}, outpoint (internal), expiresAt, localExpiresAt}` — `expiresAt` is the relay's absolute deadline on the **server clock** (data only; never compare it with the device clock), `localExpiresAt` = device clock (`now`) when the request was sent + `RESERVATION_TTL_SECONDS`, i.e. a skew-free lower bound of the real deadline: use it for every local expiry/margin decision, `submitContract(reservationId, rawTx)` / `submitResponse(rawTx)` → `VerifiedSubmission` (§7.1 verification built in), `getTx(txid)` (verified `reverse(H2(raw)) == txid`), `getSpent(txid, vout)` → `SpentInfo`, `getTxStatus(txid)` → `{confirmations, blockHeight, blockHash}`, `getProof(txid)` → `TscProof` (txOrId checked), `getHeader(hash)` / `getHeaderByHeight(h)` → verified `HeaderInfo`, `getChainTip()`. Implements `ChainReader`. |
| `relayNetworkMatches(health, buildNetwork)` | §7.4: disable writes when false. |
| `interface ChainReader` | `getTx`, `getSpent`, `getTxStatus`, `getProof(txid, blockHashHint?)`, `getHeader` — used by status/SPV; implementations must verify what they return. |
| `interface AbortableChainReader`, `ReadOptions {signal?}`, `ABANDONED_MESSAGE` | The same reads with a trailing optional `opts: ReadOptions`. Every `ChainReader` is assignable to it (readers without signal support ignore the extra argument); `WocClient` honours it. An aborted read resolves at once to `TIMEOUT` with message `ABANDONED_MESSAGE` (no new error code, so `Record<ChainErrorCode, …>` maps stay complete). |
| `new WocClient({fetch?, timeoutMs?, minIntervalMs? = 500, backoffMs? = [1000,2000,4000,8000], sleep?, now?})` | Read-only WoC testnet. **Serial queue, ≥ 500 ms between request starts (≤ 2 req/s)**; TypeError and 429 back off 1/2/4/8 s. Only txids / block hashes are sent. `getTx` (verified), `getSpent` (200 ⇒ spent, **404 only** ⇒ unspent, 400 ⇒ NOT_FOUND, other ⇒ UPSTREAM), `getTxStatus` (`/tx/hash`), `getProof(txid, hint)` (`/proof/tsc`, picks `target == hint` else [0], null ⇒ NOT_FOUND), `getHeader` (rebuilds the 80 B header from JSON and verifies the hash; `source: 'woc'`), `crossCheckHeader(hash)` (§7.3 step 3, **cached per block hash**), `getChainTip`. Every read takes an optional `{signal}` (`ReadOptions`): abort it when the caller's own time box expires — an abandoned read leaves the serial queue without taking a rate slot when its turn comes, an in-flight request is cancelled and no further retry/backoff runs, so it never delays later reads. |
| `wocHeaderToRaw(json)` | §7.2.2(5) reconstruction + hash check. |
| `new FallbackChainReader(relay, woc \| null, {network, onFallback?})` | §7.5: relay first; WoC only after NETWORK / TIMEOUT / 5xx / 429 (`shouldFallBackToWoc`) and never in mock builds. `onFallback(method, cause)` fires per fallback **attempt** (before the WoC read, with the relay error); `fallbackUsed` turns true only once WoC **served** a read (banner 「リレー停止中（WhatsOnChain から読み取り）」; status adds a `WOC_FALLBACK` warning) — a WoC read that fails too leaves it false. Use only for the `/c` single-contract view. |
| `submitErrorAction(e)` → `'RESEND_SAME_BYTES' \| 'REBUILD' \| 'CONFLICT' \| 'RETRY_LATER' \| 'STOP'` | §7.1 resend rules: same bytes after NETWORK/TIMEOUT/5xx/UPSTREAM/BROADCAST_FAILED; rebuild (new N/e/K, new reservation) only after BAD_SHAPE/TOO_LARGE/SCRIPT_FAILED/RESERVATION_INVALID; CONFLICT ⇒ re-run §6; RATE_LIMITED/NO_FUNDS ⇒ same bytes later; BAD_RESPONSE ⇒ do not show/register. |
| `new PreparedSubmission(kind, rawTx, reservationId?)` | Bytes copied once; `send(client)` always posts the same hex. |
| `sendWithResend(sub, client, {maxAttempts = 3, delaysMs = [2000, 5000], sleep?})` | Auto-resends identical bytes on RESEND_SAME_BYTES only → `{result, attempts}`. |
| Constants | `NETWORK_TIMEOUT_MS = 20000`, `WOC_TESTNET_BASE_URL`, `WOC_MIN_INTERVAL_MS = 500`, `WOC_BACKOFF_MS`, `RELAY_ERROR_CODES`, `RESERVATION_TTL_SECONDS = 600` (§7.2). |

## 9. Status (`src/status.ts`) — SPEC §6

`determineStatus(input: StatusInput): Promise<StatusReport>` — pure apart from the injected reader and clock; never throws on untrusted data.

`StatusInput = {id, priv, chain: ChainReader, network: BesignNetwork, crossCheck?, localTx1?, localTx2?, now?: () => UNIX seconds, checkInclusion? = true, inclusionVerifier?}`
(`LocalTx = {rawTx: Uint8Array | hex, submittedAt: UNIX seconds}`; `inclusionVerifier` is a test seam — do not set in production).

Procedure (exactly §6): 0 BAD_ID (no request) → 1 Tx1 (localTx1 preferred if it hashes to id, else fetched; 404 ⇒ NOT_FOUND, other failures or txid mismatch ⇒ UNAVAILABLE; strict parse; `extractTx1` ⇒ NOT_A_CONTRACT) → 2 unwrap (⇒ NOT_A_PARTY) → 3 decrypt/padding/inflate/strict decode/VERIFY sigI (⇒ INVALID) → 4 META.anchor == vin0, role (neither ⇒ INVALID), marker keys recomputed == vout1 (⇒ INVALID) → 5 `spent(id,1)` (failure ⇒ UNAVAILABLE; unspent: fresh localTx2 (≤ 600 s) passing all Tx2 checks ⇒ SUBMITTED, else EXPIRED (`now > expiresAt > 0`) / PENDING; spent: Tx2 fetched and txid-checked (else UNAVAILABLE), unique input spending txid1:1 at **any index i** (none ⇒ UNAVAILABLE, several ⇒ INVALID_RESPONSE), vout[i] data output + `openPayloadR` (every failure ⇒ INVALID_RESPONSE), ACCEPT ⇒ EXECUTED or (expiresAt > 0) T2 ≤ expiresAt + `EXPIRY_GRACE_SECONDS` (7200) with T2 = §7.3-verified block time (`expiryBasis 'block'`); Tx2 **known unconfirmed** (0 confirmations) ⇒ device clock, provisional (`'device'`, `EXPIRY_BY_DEVICE_TIME`); Tx2 mined or confirmations unknown but block time **not verified** (status/proof/header lookup failed, inclusion FAILED, `checkInclusion: false`) ⇒ the device clock is never used as T2: `now ≤ expiresAt + grace` ⇒ provisional EXECUTED (`'device'`; a mined T2 cannot exceed now), otherwise **UNAVAILABLE** (`expiryBasis 'unknown'`, reason `TX2_FETCH`, contract/response/txid2/tx2 still attached; transient — retry) instead of a possibly wrong LATE_ACCEPT; DECLINE ⇒ DECLINED; CANCEL ⇒ CANCELLED) → 6 finality/inclusion for Tx1 and Tx2.

`StatusReport` fields: `status`, `id`, `role: Party | null`, `markerCheck: 'MATCH'|'SKIPPED'|null`, `contract?`, `contractPlainBytes?`,
`k?`/`n?` (**memory only**), `markIPub?`/`markCPub?`, `rawTx1?`, `tx1Source?: 'local'|'chain'`, `txid2?`, `rawTx2?`, `markerInputIndex?`,
`response?` (model), `decodedResponse?`, `responseBytes?`, `invalidResponseSigner?: 'issuer'|'counterparty'|null` (INVALID_RESPONSE annotation only),
`tx1`/`tx2: TxFinalityInfo | null` (`{txid, confirmations | null, finality, inclusion | null, inclusionProblem, blockHash, height, blockTime}`),
`tx1Finality`, `tx2Finality`, `inclusion1`, `inclusion2`, `t2?`, `expiryBasis?: 'block'|'device'|'unknown'` (`'unknown'` only with status UNAVAILABLE, see step 5),
`provisional` (SUBMITTED; EXECUTED/DECLINED/CANCELLED/LATE_ACCEPT until Tx2 is `final` or when judged by device time),
`reason? {code, message}`, `warnings: {code, message}[]` (`LOCAL_TX1_IGNORED LOCAL_TX2_IGNORED TX_STATUS_UNAVAILABLE PROOF_UNAVAILABLE INCLUSION_FAILED EXPIRY_BY_DEVICE_TIME SPENT_VIN_MISMATCH WOC_FALLBACK`; `PROOF_UNAVAILABLE` also covers a block / next header the relay could not supply — inclusion `null`, message `Tx…: HEADER_UNAVAILABLE|NEXT_HEADER_UNAVAILABLE …`).

Helpers: `finalityOf(confirmations, inclusion)` (`final` ⇔ ≥ 2 confirmations and CONFIRMED_2SRC; `1conf` ⇔ ≥ 1 otherwise),
`computeTxFinality(txid, deps, warnings?, label?)`, `renderModeFor(report): RenderMode | null` (§9.2: EXECUTED needs ≥ 1 confirmation and
inclusion ≠ FAILED, else EXECUTED_UNCONFIRMED; INVALID/INVALID_RESPONSE ⇒ INVALID when the Doc was decrypted),
`determineStatusCore({…, key: {kind:'priv', priv} | {kind:'contentKey', k, priv | null}})` (used by .bsc), constants
`EXPIRY_GRACE_SECONDS = 7200`, `SUBMITTED_WINDOW_SECONDS = 600`.

## 10. Flows (`src/flows.ts`)

| Export | Semantics |
|---|---|
| `createContract({issuerPriv, doc: DocDraft, reservation, now?}): Promise<Result<CreatedContract, CreateContractError>>` | `DocDraft` = Doc without `meta.anchor`. Rejects a reservation whose **device-clock** deadline has passed (`now() ≥ reservation.localExpiresAt` ⇒ `RESERVATION_EXPIRED`; `now` must be the same device clock, default `Date.now`). The relay's server-clock `expiresAt` is never compared with `now` (a fast device would otherwise reject every fresh reservation); without `localExpiresAt` there is no pre-check and the relay decides (`RESERVATION_INVALID` ⇒ REBUILD). Then Doc (anchor = reservation outpoint) → `buildContractPlain` (sigI) → `buildPayloadC` (fresh N/e/K/iv) → marker keys → `buildUnsignedTx1`. `CreatedContract = {reservationId, doc, contract, contractPlainBytes, payloadC, k, n, markIPub, markCPub, markerScript, tx1: BuiltTx, submission: PreparedSubmission, payloadBytes, maxPayloadBytes}`. Codes `RESERVATION_EXPIRED \| INVALID_DOC (codec) \| BAD_SIGNATURE \| TOO_LARGE \| TX_BUILD`. |
| `estimatePayloadC(draft, issuerPriv, anchor?)` | Review-step size display `{contractPlainBytes, compressedBytes, payloadBytes, maxPayloadBytes, fits}`. |
| `submitContract(client, created, opts?)` / `submitResponse(client, prepared, opts?)` → `ChainResult<SubmittedTx>` | POST + §7.1 verification + identical-bytes resend. `SubmittedTx = {txid (local), verified, local: {rawTx (hex), submittedAt}}` → store as localTx1/localTx2. |
| `respond({priv, txid1, rawTx1, contract, k, n, type, signedAt, fills?, reason?, chain?}): Promise<Result<PreparedResponse, RespondError>>` | Checks rawTx1 ↔ txid1, role (ACCEPT/DECLINE counterparty, CANCEL issuer), marker script; with `chain`, re-queries spent(txid1,1) first (`ALREADY_SPENT` + spendingTxid). Then Response → sigR → Payload_R (fresh iv) → Tx2 (0xC3). `PreparedResponse = {role, response, responseBytes, payloadR, tx2: BuiltTx2, submission}`. Codes `BAD_TXID TX1_MISMATCH NOT_A_PARTY WRONG_ROLE MARKER_MISMATCH ALREADY_SPENT UNAVAILABLE INVALID_RESPONSE TOO_LARGE TX_BUILD`. |
| `respondContextFromStatus(report)` | `{txid1, rawTx1, contract, k, n}` or null. |
| `makeBsc({txid1, k, contractPlainBytes, rawTx1, response?: {responseBytes, rawTx2}})`, `makeBscFromStatus(report)` | `.bsc` encoding (txid2 = H2(rawTx2)); from a report the response is included unless the state is SUBMITTED. |
| `openBsc({bytes, priv?, chain?, network, crossCheck?, now?, checkInclusion?}): Promise<Result<OpenedBsc, OpenBscError>>` | §9.3: `openBscFile` (strict decode, txids, Payload_C under K == ContractPlain, Payload_R under K_R == Response, Tx2 spends txid1:1) then §6 steps 3–5 on the file alone (role/markers only with a party key; INVALID ⇒ reject). With `chain`: Tx1 fetched and identical, `spent(txid1,1).txid == txid2` (or unspent without a response) ⇒ status re-determined from the chain. `OpenedBsc = {file, n, txid1, txid2, status, fileStatus, chainCheck: 'NOT_CHECKED'\|'CONFIRMED'\|'TX1_NOT_FOUND'\|'TX1_MISMATCH'\|'SPENT_MISMATCH'\|'UNAVAILABLE', onChainConfirmed}` — show 「オンチェーン未確認」 unless `onChainConfirmed`. |

## 11. Normative vectors (`test/vectors.json`, SPEC §11)

Generated deterministically by `test/vectors-gen.ts` (labels → keys/e/K/N/iv/ivR/outpoints; RFC 6979):
`BESIGN_WRITE_VECTORS=1 pnpm --filter @besign/bsc exec vitest run test/vectors.test.ts`. `test/vectors.test.ts`
checks that the generator reproduces the file exactly **and** recomputes every output from the stored inputs.
Keys (all hex lower-case; txids display order; private keys are test-only):

- `inputs`: `issuerPrivHex/issuerWif`, `counterpartyPrivHex/counterpartyWif`, `sponsorPrivHex/sponsorWif` (relay key),
  `eHex` (+ `eSearch`), `kHex`, `nHex`, `ivHex`, `anchor {txid, vout, satoshis, lockingScriptHex}` (sponsor P2PKH),
  `docHex` (canonical Doc incl. META.anchor), `signedAt`, `txid1`, `feeSatPerKb`, `tx1Funding`, `tx2Funding`.
- `expected`: `issuerPub`, `counterpartyPub`, `sponsorPub`, `ephemeralPubE`, `ecdh.{issuer,counterparty}` (one has a
  leading 0x00 byte: `ecdhLeadingZero`), `kek.*`, `wrap.*`, `wrapA`, `wrapB`, `invMarkI`, `invMarkC`, `markIPub`, `markCPub`,
  `vout1ScriptHex`, `docDigest`, `sigI`, `contractPlainHex`, `payloadCHex`, `vout0ScriptHex`, `tx1UnsignedHex` (what the
  client POSTs: 1 input, 2 outputs), `tx1UnsignedTxid`, `tx1SignedHex` (relay-simulated: vin0 + one funding input signed
  ALL|FORKID, change appended), `tx1Fee`, `txid1`, `kR`, and `responses[]` (ACCEPT/DECLINE by the counterparty, CANCEL by
  the issuer — alternative spends of txid1:1): `ivRHex`, `reason`, `fillsHex`, `responseHex`, `r`, `sigR`, `payloadRHex`,
  `vout0ScriptHex`, `tx2SighashPreimageHex`, `tx2SignatureHex` (DER‖C3), `tx2Hex` (what the client POSTs), `tx2Txid`,
  `tx2FundedHex` (relay-simulated: funding input + change), `tx2FundedTxid`, `tx2Fee`.
- `primitives`: RFC 5869 TC1, AES-256-GCM McGrew–Viega TC16 (non-empty AAD), uv/sv boundaries and rejects, §1.2
  rejection inputs with expected codes, decompression-bomb parameters.

Every input of `tx1SignedHex` and of each `tx2Hex` / `tx2FundedHex` validates with @bsv/sdk `Spend` (default and strict
flags: FORKID, MINIMALDATA, LOW_S, DERSIG, STRICTENC, NULLFAIL, NULLDUMMY, SIGPUSHONLY, CLEANSTACK).

## 12. Interpretations (second half)

1. **Re-serialisation check** uses a local strict parser plus the SDK writer on a freshly built `Transaction`;
   `Transaction.fromBinary(...).toBinary()` echoes its input and cannot detect trailing bytes.
2. **Inclusion `null`**: when the relay cannot supply the block / next header (or the proof), the result is `null`
   ("not determinable"), not FAILED, with no block time (H0 alone is not "verified per §7.3" while the named next
   header is unchecked). FAILED is reserved for mismatches. A WoC 404 for the block is a mismatch (FAILED). Neither
   yields a T2, so neither can turn a mined ACCEPT into LATE_ACCEPT (see §9 step 5).
3. **Single source**: if the header was served by the WoC fallback, the cross-check would hit the same source, so the
   result is RELAY_ONLY (`problem: 'SINGLE_SOURCE'`). Mock builds return MOCK and never `final` (final requires CONFIRMED_2SRC).
4. **Timeouts** count as relay failure for the §7.5 fallback (in addition to TypeError / 5xx / 429).
5. **Spent oracle inconsistencies** (the reported spending tx does not spend txid1:1) ⇒ UNAVAILABLE; two inputs spending
   txid1:1 ⇒ INVALID_RESPONSE. A malformed raw Tx1 whose hash equals the id ⇒ NOT_A_CONTRACT.
6. **Local data**: a localTx1 that does not hash to the id is ignored (warning) and Tx1 is fetched; a localTx2 that fails
   the Tx2 checks is ignored (warning) and the unspent state is PENDING/EXPIRED.
7. **Relay answer checks** additionally require the §5 rules (version 1, locktime 0, sequences) and at most one appended
   output (the change) — both normative relay behaviour.
8. **.bsc offline status** uses the file contents as the chain view; it is always reported as not confirmed until
   `openBsc` confirms it against the chain. The file carries no verified block time, so an ACCEPT with expiresAt > 0
   follows the step 5 "block time not verified" rule: provisional EXECUTED while `now ≤ expiresAt + grace`, otherwise
   UNAVAILABLE (`expiryBasis 'unknown'`) — never a device-clock LATE_ACCEPT.
9. `finality = '1conf'` ⇔ ≥ 1 confirmation but not `final` (the SPEC only defines `final`).
