import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterAll, describe, expect, it } from "vitest"

import { BUNDLED_FONT_SHA256, BUNDLED_FONT_URL, PDFJS_WORKER_SRC, pdfjsAssetUrls } from "../src/constants"
import { PKG_ROOT } from "./helpers"

const script = join(PKG_ROOT, "scripts", "copy-assets.mjs")
const dest = mkdtempSync(join(tmpdir(), "printhash-pdf-assets-"))

afterAll(() => rmSync(dest, { recursive: true, force: true }))

describe("scripts/copy-assets.mjs", () => {
    it("既定の URL に合う配置で pdfjs の資産とフォントを写す", () => {
        execFileSync(process.execPath, [script, dest], { stdio: "pipe" })
        const at = (url: string) => join(dest, ...url.split("/").filter(Boolean))
        expect(existsSync(at(PDFJS_WORKER_SRC))).toBe(true)
        const assets = pdfjsAssetUrls()
        for (const dir of [assets.cMapUrl, assets.standardFontDataUrl, assets.wasmUrl]) {
            expect(existsSync(at(dir))).toBe(true)
        }
        const font = readFileSync(at(BUNDLED_FONT_URL))
        expect(createHash("sha256").update(font).digest("hex")).toBe(BUNDLED_FONT_SHA256)
        expect(existsSync(join(dest, "fonts", "OFL-NotoSansJP.txt"))).toBe(true)
    })

    it("スクリプトの固定ハッシュが BUNDLED_FONT_SHA256 と同じ", () => {
        expect(readFileSync(script, "utf8")).toContain(`"${BUNDLED_FONT_SHA256}"`)
    })
})
