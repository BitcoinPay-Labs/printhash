// Bundled font loading with SHA-256 pinning (SPEC §0.2, §9.2) and the glyph
// metrics shared by the extractor (quality check, annotation widths) and the
// renderer.

import type { Font } from "@cantoo/fontkit"
import fontkit from "@cantoo/fontkit"
import { toHex } from "./chars"
import { BUNDLED_FONT_SHA256, BUNDLED_FONT_URL } from "./constants"

/** Thrown when font bytes do not hash to {@link BUNDLED_FONT_SHA256}. */
export class FontIntegrityError extends Error {
    readonly expected: string
    readonly actual: string
    constructor(expected: string, actual: string) {
        super(`Font SHA-256 mismatch: expected ${expected}, got ${actual}`)
        this.name = "FontIntegrityError"
        this.expected = expected
        this.actual = actual
    }
}

/** Font bytes whose SHA-256 matched the pinned hash at verification time. */
export interface VerifiedFont {
    readonly bytes: Uint8Array
    /** Lower-case hex SHA-256 of `bytes`. */
    readonly sha256: string
}

/** Either raw font bytes or a {@link VerifiedFont}; consumers always re-verify. */
export type FontInput = Uint8Array | VerifiedFont

function subtle(): SubtleCrypto {
    const c = (globalThis as { crypto?: Crypto }).crypto
    if (!c?.subtle) throw new Error("WebCrypto (crypto.subtle) is unavailable — a secure context is required")
    return c.subtle
}

/** SHA-256 via WebCrypto. */
export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
    const digest = await subtle().digest("SHA-256", bytes as Uint8Array<ArrayBuffer>)
    return new Uint8Array(digest)
}

function fontBytesOf(input: FontInput): Uint8Array {
    return input instanceof Uint8Array ? input : input.bytes
}

/**
 * Hashes `input` and returns it as a {@link VerifiedFont}. Throws
 * {@link FontIntegrityError} when the hash differs from `expectedSha256`.
 */
export async function verifyFontBytes(
    input: FontInput,
    expectedSha256: string = BUNDLED_FONT_SHA256,
): Promise<VerifiedFont> {
    const bytes = fontBytesOf(input)
    const actual = toHex(await sha256(bytes))
    if (actual !== expectedSha256.toLowerCase()) throw new FontIntegrityError(expectedSha256, actual)
    return { bytes, sha256: actual }
}

export interface LoadFontOptions {
    /** Defaults to {@link BUNDLED_FONT_URL}. */
    readonly url?: string
    readonly fetchImpl?: typeof fetch
    readonly signal?: AbortSignal
}

let bundledFontPromise: Promise<VerifiedFont> | null = null

/**
 * Fetches the bundled font and verifies its SHA-256. The default-URL result is
 * memoised; a failure clears the memo so a later call retries.
 */
export function loadBundledFont(options: LoadFontOptions = {}): Promise<VerifiedFont> {
    const url = options.url ?? BUNDLED_FONT_URL
    const isDefault = url === BUNDLED_FONT_URL && !options.fetchImpl && !options.signal
    if (isDefault && bundledFontPromise) return bundledFontPromise
    const doFetch = options.fetchImpl ?? fetch
    const p = (async () => {
        const res = await doFetch(url, options.signal ? { signal: options.signal } : undefined)
        if (!res.ok) throw new Error(`Font fetch failed: HTTP ${res.status}`)
        const bytes = new Uint8Array(await res.arrayBuffer())
        return verifyFontBytes(bytes)
    })()
    if (isDefault) {
        bundledFontPromise = p
        p.catch(() => {
            if (bundledFontPromise === p) bundledFontPromise = null
        })
    }
    return p
}

/**
 * Glyph metrics of the bundled font. `widthOfTextAtSize` reproduces
 * `@cantoo/pdf-lib` CustomFontEmbedder.widthOfTextAtSize bit for bit (same
 * layout call, same accumulation order), so extractor widths equal the
 * renderer's `N` for the same string and size.
 */
export interface FontMetrics {
    hasGlyphForCodePoint(cp: number): boolean
    widthOfTextAtSize(text: string, size: number): number
}

class FontkitMetrics implements FontMetrics {
    private readonly font: Font
    private readonly scale: number
    private readonly glyphCache = new Map<number, boolean>()

    constructor(font: Font) {
        this.font = font
        this.scale = 1000 / font.unitsPerEm
    }

    hasGlyphForCodePoint(cp: number): boolean {
        let v = this.glyphCache.get(cp)
        if (v === undefined) {
            v = this.font.hasGlyphForCodePoint(cp)
            this.glyphCache.set(cp, v)
        }
        return v
    }

    widthOfTextAtSize(text: string, size: number): number {
        const { glyphs } = this.font.layout(text, undefined)
        let totalWidth = 0
        for (let idx = 0, len = glyphs.length; idx < len; idx++) {
            totalWidth += (glyphs[idx] as { advanceWidth: number }).advanceWidth * this.scale
        }
        const scale = size / 1000
        return totalWidth * scale
    }
}

/** Opens verified font bytes with fontkit. */
export function openFontMetrics(font: VerifiedFont): FontMetrics {
    const opened = fontkit.create(font.bytes)
    if (!opened || !("unitsPerEm" in opened)) throw new Error("Bundled font is not a single font face")
    return new FontkitMetrics(opened as Font)
}
