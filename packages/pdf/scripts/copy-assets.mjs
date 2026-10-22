#!/usr/bin/env node
// pdfjs-dist の legacy ワーカーとバイナリ資産、同梱フォントを <destDir> に写す（SPEC §9.1、§0.2）
//
//   <destDir>/pdfjs/  pdf.worker.min.mjs, cmaps/, standard_fonts/, wasm/
//   <destDir>/fonts/  NotoSansJP-Regular.ttf, OFL-NotoSansJP.txt
//
// 使い方: printhash-pdf-copy-assets <destDir>
//   （または node packages/pdf/scripts/copy-assets.mjs <destDir>）
// 既定の URL（/pdfjs/、/fonts/NotoSansJP-Regular.ttf）は src/constants.ts を参照

import { createHash } from "node:crypto"
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const FONT_FILE = "NotoSansJP-Regular.ttf"
const LICENSE_FILE = "OFL-NotoSansJP.txt"
// src/constants.ts の BUNDLED_FONT_SHA256 と同じ値
const FONT_SHA256 = "f037d714109f22d57ce75fd9a6b9d23439c903061fb11106c070b2dcc03f2021"

const destArg = process.argv[2]
if (!destArg) {
    console.error("usage: printhash-pdf-copy-assets <destDir>")
    process.exit(2)
}
const destDir = resolve(process.cwd(), destArg)

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const pkgRoot = dirname(require.resolve("pdfjs-dist/package.json"))
const { version } = require("pdfjs-dist/package.json")
const worker = require.resolve("pdfjs-dist/legacy/build/pdf.worker.min.mjs")
const dirs = ["cmaps", "standard_fonts", "wasm"]

for (const d of dirs) {
    const src = join(pkgRoot, d)
    if (!existsSync(src) || !statSync(src).isDirectory()) {
        throw new Error(`[printhash] pdfjs-dist ${version}: missing directory ${src}`)
    }
}

const pdfjsDest = join(destDir, "pdfjs")
rmSync(pdfjsDest, { recursive: true, force: true })
mkdirSync(pdfjsDest, { recursive: true })
copyFileSync(worker, join(pdfjsDest, "pdf.worker.min.mjs"))
for (const d of dirs) {
    cpSync(join(pkgRoot, d), join(pdfjsDest, d), { recursive: true, dereference: true })
}
// 生成物なので、利用側の .gitignore が無くても git に入れない
writeFileSync(join(pdfjsDest, ".gitignore"), "*\n")

const fontSrcDir = resolve(here, "..", "assets", "fonts")
const fontBytes = readFileSync(join(fontSrcDir, FONT_FILE))
const actual = createHash("sha256").update(fontBytes).digest("hex")
if (actual !== FONT_SHA256) {
    throw new Error(`[printhash] ${FONT_FILE}: SHA-256 mismatch (expected ${FONT_SHA256}, got ${actual})`)
}
const fontsDest = join(destDir, "fonts")
mkdirSync(fontsDest, { recursive: true })
copyFileSync(join(fontSrcDir, FONT_FILE), join(fontsDest, FONT_FILE))
copyFileSync(join(fontSrcDir, LICENSE_FILE), join(fontsDest, LICENSE_FILE))

console.log(`[printhash] pdfjs-dist ${version} legacy worker + ${dirs.join("/, ")}/ → ${pdfjsDest}`)
console.log(`[printhash] ${FONT_FILE} + ${LICENSE_FILE} → ${fontsDest}`)
