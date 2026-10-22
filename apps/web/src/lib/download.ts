/*
 * ダウンロードとクリップボード（SPEC §8.3、§1.1）。
 * Blob と <a download> を先に試し、使えなければ navigator.share、それも無ければ新しいタブで開く
 */

export type DownloadMethod = "download" | "share" | "new-tab" | "failed"

export const MIME_PDF = "application/pdf"
export const MIME_BSC = "application/octet-stream"
export const MIME_TEXT = "text/plain;charset=utf-8"

const BLOB_URL_TTL_MS = 60_000

/* ファイル名に使えない文字と、制御文字と双方向の制御文字 */
function isUnsafeFileNameChar(ch: string): boolean {
    const c = ch.codePointAt(0) ?? 0
    return (
        c <= 0x1f ||
        (c >= 0x7f && c <= 0x9f) ||
        c === 0x2028 ||
        c === 0x2029 ||
        (c >= 0x202a && c <= 0x202e) ||
        (c >= 0x2066 && c <= 0x2069) ||
        '<>:"/\\|?*'.includes(ch)
    )
}

/* ファイル名の幹。Unicode の文字は残し、空白をまとめ、80 文字まで */
export function safeFileStem(input: string, fallback = "printhash"): string {
    const cleaned = input
        .split("")
        .map((ch) => (isUnsafeFileNameChar(ch) ? " " : ch))
        .join("")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^\.+/, "")
        .replace(/[. ]+$/, "")
    const scalars = Array.from(cleaned).slice(0, 80).join("").trim()
    return scalars === "" ? fallback : scalars
}

/* printhash-<題名>-<txid の先頭 8 桁>.<拡張子> */
export function contractFileName(title: string, txid: string | null, ext: "pdf" | "bsc"): string {
    const stem = safeFileStem(title, "contract")
    const suffix = txid !== null && /^[0-9a-f]{64}$/.test(txid) ? `-${txid.slice(0, 8)}` : ""
    return `printhash-${stem}${suffix}.${ext}`
}

function toBlobPart(bytes: Uint8Array): ArrayBuffer {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    return copy.buffer
}

function anchorDownloadSupported(): boolean {
    return typeof document !== "undefined" && "download" in HTMLAnchorElement.prototype
}

function isAbort(e: unknown): boolean {
    return typeof e === "object" && e !== null && (e as { name?: unknown }).name === "AbortError"
}

/* 共有のシートを閉じられたときも share と返す。ほかに勧められる方法が無いため */
export async function downloadBytes(bytes: Uint8Array, fileName: string, mime: string): Promise<DownloadMethod> {
    if (typeof window === "undefined") return "failed"
    const blob = new Blob([toBlobPart(bytes)], { type: mime })

    if (anchorDownloadSupported()) {
        const url = URL.createObjectURL(blob)
        try {
            const a = document.createElement("a")
            a.href = url
            a.download = fileName
            a.rel = "noopener"
            a.style.display = "none"
            document.body.appendChild(a)
            a.click()
            a.remove()
            return "download"
        } finally {
            setTimeout(() => URL.revokeObjectURL(url), BLOB_URL_TTL_MS)
        }
    }

    const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean }
    if (typeof File !== "undefined" && typeof nav.share === "function") {
        const file = new File([blob], fileName, { type: mime })
        const data: ShareData = { files: [file], title: fileName }
        if (!nav.canShare || nav.canShare(data)) {
            try {
                await nav.share(data)
                return "share"
            } catch (e) {
                if (isAbort(e)) return "share"
            }
        }
    }

    const url = URL.createObjectURL(blob)
    setTimeout(() => URL.revokeObjectURL(url), BLOB_URL_TTL_MS)
    // noopener を付けると window.open は必ず null を返すので、開いてから切る
    const w = window.open(url, "_blank")
    if (w === null) return "failed"
    try {
        w.opener = null
    } catch {
        // 切れなくても開けている
    }
    return "new-tab"
}

export function downloadText(text: string, fileName: string): Promise<DownloadMethod> {
    return downloadBytes(new TextEncoder().encode(text), fileName, MIME_TEXT)
}

export function canUseClipboard(): boolean {
    return (
        typeof navigator !== "undefined" &&
        typeof navigator.clipboard?.writeText === "function" &&
        (typeof window === "undefined" || window.isSecureContext !== false)
    )
}

/* 写せなければ false。呼び出し側は選べる文字を見せる */
export async function copyText(text: string): Promise<boolean> {
    if (!canUseClipboard()) return false
    try {
        await navigator.clipboard.writeText(text)
        return true
    } catch {
        return false
    }
}

export function canShareText(): boolean {
    return typeof navigator !== "undefined" && typeof navigator.share === "function"
}

export async function shareText(data: {
    readonly title?: string
    readonly text?: string
    readonly url?: string
}): Promise<boolean> {
    if (!canShareText()) return false
    try {
        await navigator.share(data)
        return true
    } catch {
        return false
    }
}
