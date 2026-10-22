// CSPRNG via WebCrypto (globalThis.crypto.getRandomValues).

export function randomBytes(n: number): Uint8Array {
    if (!Number.isInteger(n) || n < 0) throw new RangeError("randomBytes: bad length")
    const out = new Uint8Array(n)
    // getRandomValues is limited to 65536 bytes per call.
    for (let off = 0; off < n; off += 65536) {
        globalThis.crypto.getRandomValues(out.subarray(off, Math.min(n, off + 65536)))
    }
    return out
}

/**
 * True when WebCrypto is usable for besign (SPEC §2: secure context and
 * crypto.subtle). In non-browser runtimes `isSecureContext` is absent and
 * only `crypto.subtle` is required.
 */
export function isCryptoAvailable(): boolean {
    const g = globalThis as {
        isSecureContext?: boolean
        crypto?: { subtle?: unknown; getRandomValues?: unknown }
    }
    if (g.isSecureContext === false) return false
    return (
        typeof g.crypto?.subtle === "object" &&
        g.crypto.subtle !== null &&
        typeof g.crypto.getRandomValues === "function"
    )
}
