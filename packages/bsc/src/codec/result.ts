// Result types shared by every decoder/validator in @besign/bsc.
// Decoders never throw on untrusted input; they return a discriminated result.

export type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E }

/**
 * SPEC §3.13 rule classes. Every strict-decode / validation failure is tagged
 * with exactly one of these.
 *
 * - FRAME            1. framing: section lengths, `uv len || X` consumption, trailing bytes,
 *                       truncation, tag order/uniqueness, DER framing of sigI/sigR, magic/version.
 * - RANGE            2. enumerations, numeric ranges, counts, flags, key validity.
 * - PAGE_REF         3. page references and sizeIdx.
 * - TEXT_BOX         4. text run boxes inside the page.
 * - GRAPHICS_BOUNDS  5. graphics end points inside the page.
 * - FIELD_BOUNDS     6. field rectangles inside the page, fontSize rule.
 * - FILL             7. fills (§3.9) incl. required fields.
 * - CHARS            8. UTF-8, forbidden characters, character counts.
 */
export type ValidationRule =
    | "FRAME"
    | "RANGE"
    | "PAGE_REF"
    | "TEXT_BOX"
    | "GRAPHICS_BOUNDS"
    | "FIELD_BOUNDS"
    | "FILL"
    | "CHARS"

export interface CodecError {
    readonly rule: ValidationRule
    /** Dotted location, e.g. `text[12].width_q` or `bytes@1043`. */
    readonly path: string
    /** English diagnostic (never contains key material). */
    readonly message: string
}

export type CodecResult<T> = Result<T, CodecError>

export function ok<T>(value: T): { readonly ok: true; readonly value: T } {
    return { ok: true, value }
}

export function err<E>(error: E): { readonly ok: false; readonly error: E } {
    return { ok: false, error }
}

export function codecError(rule: ValidationRule, path: string, message: string): CodecError {
    return { rule, path, message }
}

/** Internal exception used inside decoders; always converted to a Result at the public boundary. */
export class DecodeFailure extends Error {
    readonly error: CodecError
    constructor(rule: ValidationRule, path: string, message: string) {
        super(`${rule} at ${path}: ${message}`)
        this.name = "DecodeFailure"
        this.error = codecError(rule, path, message)
    }
}

/**
 * Run `fn` and convert any thrown value into a failed result. `DecodeFailure`
 * keeps its rule; anything else (should not happen) becomes a FRAME error so
 * that untrusted input can never escape as an exception.
 */
export function guard<T>(fn: () => CodecResult<T>): CodecResult<T> {
    try {
        return fn()
    } catch (e) {
        if (e instanceof DecodeFailure) return err(e.error)
        const msg = e instanceof Error ? e.message : String(e)
        return err(codecError("FRAME", "", `decoder error: ${msg}`))
    }
}
