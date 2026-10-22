// SPEC §7.3 — client-side inclusion check of a transaction in a block:
//   1. TSC Merkle fold (with the "*" rule) to the block's Merkle root,
//   2. header checks: H0 = header(target) hashes to target, commits the root,
//      canonical bits, target(bits) ≤ powLimit (build-time network), hash ≤
//      target; if the relay names a next block, H1 links to H0 and passes the
//      same proof-of-work checks,
//   3. independent cross-check of hash / merkleroot / height against
//      WhatsOnChain (skipped in mock builds).
// Result: CONFIRMED_2SRC | RELAY_ONLY | FAILED (| MOCK), or null when the
// relay could not supply the data needed for steps 1–2.

import { bytesEqual, reverseBytes, toHex } from "../codec/bytes"
import type { Result } from "../codec/result"
import type { Inclusion } from "../model"
import { type BesignNetwork, blockHashHex, checkHeaderPow, type HeaderPowProblem, parseBlockHeader } from "./header"
import { foldTscProof, type TscFoldProblem, type TscProof } from "./merkle"

/** Where a header came from. A WoC-sourced header cannot be cross-checked against WoC. */
export type HeaderSource = "relay" | "woc"

/** A block header as served by GET /v1/header/{hash} (raw already decoded). */
export interface SpvHeader {
    /** Display-order block hash, lower-case hex. */
    readonly hash: string
    /** Height as reported by the source. */
    readonly height: number
    /** Exactly 80 bytes. */
    readonly raw: Uint8Array
    /** Display-order hash of the next block, or null at the tip. */
    readonly nextBlockHash: string | null
    readonly source: HeaderSource
}

/** Minimal error shape for injected fetchers (chain.ts `ChainError` is compatible). */
export interface SpvFetchError {
    readonly code: string
    readonly message: string
}

export type SpvFetchResult<T> = Result<T, SpvFetchError>

/** WhatsOnChain's view of a block header used for the independent cross-check. */
export interface CrossCheckHeader {
    readonly hash: string
    readonly height: number
    /** Display-order Merkle root hex. */
    readonly merkleRoot: string
}

export interface InclusionDeps {
    /** Build-time network (`NEXT_PUBLIC_BESIGN_NETWORK`); selects powLimit and MOCK behaviour. */
    readonly network: BesignNetwork
    /** Relay (or fallback) header source: GET /v1/header/{hash}. */
    readonly getHeader: (hash: string) => Promise<SpvFetchResult<SpvHeader>>
    /**
     * Independent WoC lookup (GET https://api.whatsonchain.com/v1/bsv/test/block/{hash}/header).
     * Only the block hash is sent. Omit/null ⇒ RELAY_ONLY. Ignored in mock builds.
     */
    readonly crossCheck?: ((hash: string) => Promise<SpvFetchResult<CrossCheckHeader>>) | null
}

export type InclusionProblem =
    | TscFoldProblem
    | HeaderPowProblem
    | "HEADER_UNAVAILABLE"
    | "HEADER_MISMATCH"
    | "MERKLE_ROOT_MISMATCH"
    | "NEXT_HEADER_UNAVAILABLE"
    | "NEXT_HEADER_MISMATCH"
    | "WOC_MISMATCH"
    | "WOC_UNREACHABLE"
    | "WOC_SKIPPED"
    | "SINGLE_SOURCE"

export interface InclusionReport {
    /** null ⇔ steps 1–2 could not be completed because the relay did not supply a header. */
    readonly inclusion: Inclusion | null
    /** Verified block hash / height / header time (set for CONFIRMED_2SRC, RELAY_ONLY, MOCK). */
    readonly blockHash: string | null
    readonly height: number | null
    readonly blockTime: number | null
    /** Why the result is not CONFIRMED_2SRC (null when it is, or for MOCK). */
    readonly problem: InclusionProblem | null
    readonly message: string | null
}

function report(
    inclusion: Inclusion | null,
    problem: InclusionProblem | null,
    message: string | null,
    verified?: { hash: string; height: number; time: number },
): InclusionReport {
    return {
        inclusion,
        blockHash: verified?.hash ?? null,
        height: verified?.height ?? null,
        blockTime: verified?.time ?? null,
        problem,
        message,
    }
}

const HEX64_LOWER = /^[0-9a-f]{64}$/

function headerMatches(h: SpvHeader, expectedHash: string): boolean {
    return (
        HEX64_LOWER.test(h.hash) &&
        h.hash === expectedHash &&
        h.raw.length === 80 &&
        blockHashHex(h.raw) === expectedHash &&
        Number.isSafeInteger(h.height) &&
        h.height >= 0
    )
}

/** Errors from the cross-check that mean "WoC disagrees" rather than "WoC is unreachable". */
function isWocDisagreement(code: string): boolean {
    return code === "NOT_FOUND"
}

/**
 * SPEC §7.3 inclusion check for `txidHex` (display order) given one TSC proof.
 * Never throws (fetcher exceptions are treated as unavailability).
 */
export async function verifyInclusion(txidHex: string, proof: TscProof, deps: InclusionDeps): Promise<InclusionReport> {
    const txid = txidHex.toLowerCase()
    // 1. Merkle fold.
    const folded = foldTscProof(txid, proof)
    if (!folded.ok) return report("FAILED", folded.error.code, folded.error.message)
    const root = folded.value
    const target = proof.target.toLowerCase()

    // 2. H0.
    let h0r: SpvFetchResult<SpvHeader>
    try {
        h0r = await deps.getHeader(target)
    } catch (e) {
        h0r = { ok: false, error: { code: "NETWORK", message: e instanceof Error ? e.message : "fetch failed" } }
    }
    if (!h0r.ok) return report(null, "HEADER_UNAVAILABLE", h0r.error.message)
    const h0 = h0r.value
    if (!headerMatches(h0, target))
        return report("FAILED", "HEADER_MISMATCH", "header does not hash to the proof target")
    const p0 = parseBlockHeader(h0.raw)!
    if (!bytesEqual(p0.merkleRoot, root))
        return report("FAILED", "MERKLE_ROOT_MISMATCH", "Merkle root of the header differs from the proof")
    const pow0 = checkHeaderPow(h0.raw, deps.network)
    if (pow0 !== null) return report("FAILED", pow0, `block ${target}: ${pow0}`)

    if (h0.nextBlockHash !== null) {
        const next = h0.nextBlockHash.toLowerCase()
        if (!HEX64_LOWER.test(next))
            return report("FAILED", "NEXT_HEADER_MISMATCH", "nextblockhash is not a block hash")
        let h1r: SpvFetchResult<SpvHeader>
        try {
            h1r = await deps.getHeader(next)
        } catch (e) {
            h1r = { ok: false, error: { code: "NETWORK", message: e instanceof Error ? e.message : "fetch failed" } }
        }
        if (!h1r.ok) return report(null, "NEXT_HEADER_UNAVAILABLE", h1r.error.message)
        const h1 = h1r.value
        if (!headerMatches(h1, next))
            return report("FAILED", "NEXT_HEADER_MISMATCH", "next header does not hash to nextblockhash")
        const p1 = parseBlockHeader(h1.raw)!
        if (toHex(reverseBytes(p1.prevHash)) !== target)
            return report("FAILED", "NEXT_HEADER_MISMATCH", "next header does not link to the block")
        if (h1.height !== h0.height + 1)
            return report("FAILED", "NEXT_HEADER_MISMATCH", "next header height is not height + 1")
        const pow1 = checkHeaderPow(h1.raw, deps.network)
        if (pow1 !== null) return report("FAILED", pow1, `next block ${next}: ${pow1}`)
    }
    const verified = { hash: target, height: h0.height, time: p0.time }

    if (deps.network === "mock") return report("MOCK", null, null, verified)
    if (h0.source === "woc") {
        return report(
            "RELAY_ONLY",
            "SINGLE_SOURCE",
            "header was read from WhatsOnChain (relay fallback); no independent second source",
            verified,
        )
    }
    if (deps.crossCheck === undefined || deps.crossCheck === null)
        return report("RELAY_ONLY", "WOC_SKIPPED", "no WhatsOnChain cross-check configured", verified)

    // 3. Independent WoC cross-check.
    let w: SpvFetchResult<CrossCheckHeader>
    try {
        w = await deps.crossCheck(target)
    } catch (e) {
        w = { ok: false, error: { code: "NETWORK", message: e instanceof Error ? e.message : "fetch failed" } }
    }
    if (!w.ok) {
        if (isWocDisagreement(w.error.code))
            return report("FAILED", "WOC_MISMATCH", "WhatsOnChain does not know this block")
        return report("RELAY_ONLY", "WOC_UNREACHABLE", w.error.message, verified)
    }
    const rootHex = toHex(reverseBytes(p0.merkleRoot))
    if (
        w.value.hash.toLowerCase() !== target ||
        w.value.merkleRoot.toLowerCase() !== rootHex ||
        w.value.height !== h0.height
    ) {
        return report("FAILED", "WOC_MISMATCH", "WhatsOnChain header differs (hash / merkleroot / height)")
    }
    return report("CONFIRMED_2SRC", null, null, verified)
}
