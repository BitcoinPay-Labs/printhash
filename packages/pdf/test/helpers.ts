// Test helpers (Node only).

import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { deflateSync } from "node:zlib"

import type { PdfjsAssetUrls } from "../src/constants"

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

/** packages/pdf root. */
export const PKG_ROOT = resolve(here, "..")

let fontCache: Uint8Array | null = null

/** Bytes of packages/pdf/assets/fonts/NotoSansJP-Regular.ttf. */
export function bundledFontBytes(): Uint8Array {
    if (!fontCache)
        fontCache = new Uint8Array(readFileSync(join(PKG_ROOT, "assets", "fonts", "NotoSansJP-Regular.ttf")))
    return fontCache
}

/** pdfjs asset directories inside node_modules (Node reads them with fs). */
export function nodePdfjsAssets(): PdfjsAssetUrls {
    const root = dirname(require.resolve("pdfjs-dist/package.json"))
    return {
        cMapUrl: `${join(root, "cmaps")}/`,
        standardFontDataUrl: `${join(root, "standard_fonts")}/`,
        wasmUrl: `${join(root, "wasm")}/`,
    }
}

function crc32(bytes: Uint8Array): number {
    let c = ~0
    for (let i = 0; i < bytes.length; i += 1) {
        c ^= bytes[i] as number
        for (let k = 0; k < 8; k += 1) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1
    }
    return ~c >>> 0
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
    const out = new Uint8Array(12 + data.length)
    const dv = new DataView(out.buffer)
    dv.setUint32(0, data.length)
    for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i)
    out.set(data, 8)
    dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
    return out
}

/** A valid w×h opaque RGB PNG filled with mid gray. */
export function makePng(w: number, h: number): Uint8Array {
    const ihdr = new Uint8Array(13)
    const dv = new DataView(ihdr.buffer)
    dv.setUint32(0, w)
    dv.setUint32(4, h)
    ihdr[8] = 8 // bit depth
    ihdr[9] = 2 // RGB
    const raw = new Uint8Array(h * (1 + 3 * w))
    for (let y = 0; y < h; y += 1) {
        raw[y * (1 + 3 * w)] = 0
        for (let x = 0; x < 3 * w; x += 1) raw[y * (1 + 3 * w) + 1 + x] = 0x80
    }
    const idat = new Uint8Array(deflateSync(raw))
    const sig = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const parts = [sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", new Uint8Array(0))]
    const total = parts.reduce((n, p) => n + p.length, 0)
    const png = new Uint8Array(total)
    let off = 0
    for (const p of parts) {
        png.set(p, off)
        off += p.length
    }
    return png
}
