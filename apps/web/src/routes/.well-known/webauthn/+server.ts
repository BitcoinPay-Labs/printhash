import { json } from "@sveltejs/kit"

/*
 * WebAuthn Related Origin Requests: bitcessing.com (旧 printhash.vercel.app の besign アプリの移転先) が
 * RP ID printhash.vercel.app のパスキーを使えるようにする。移転前のアカウントの鍵はこれで引き継がれる
 */
// 関数で返す（静的ファイルだと拡張子なしで Content-Type が application/json にならない）
export const prerender = false

export function GET() {
    return json({ origins: ["https://bitcessing.com", "https://printhash.xyz", "https://www.printhash.xyz"] }, { headers: { "cache-control": "public, max-age=3600" } })
}
