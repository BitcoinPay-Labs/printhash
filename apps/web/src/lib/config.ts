/*
 * ビルド時に決まるネットワーク（SPEC §7.3、§7.4）。powLimit とモックの扱いを選ぶ。
 * リレーの /v1/health の申告では切り替えない。検証をリレーの言い分で緩めないため
 */
import type { BesignNetwork } from "@printhash/bsc"

export type ConfigResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string }

/* 未設定はモック。test 以外の値はビルドの設定の誤りとして扱う */
export function parseBuildNetwork(value: string | undefined): ConfigResult<BesignNetwork> {
    if (value === undefined || value.trim() === "") return { ok: true, value: "mock" }
    const v = value.trim()
    if (v === "test" || v === "mock") return { ok: true, value: v }
    return { ok: false, error: `PUBLIC_PRINTHASH_NETWORK must be "test" or "mock" (got "${v}")` }
}

const parsed = parseBuildNetwork(import.meta.env.PUBLIC_PRINTHASH_NETWORK)
if (!parsed.ok) throw new Error(parsed.error)

export const NETWORK: BesignNetwork = parsed.value
export const IS_MOCK_BUILD = NETWORK === "mock"

/* WhatsOnChain の API。§7.3 の照合と §7.5 の読み取りの代替に使う */
export const WOC_ORIGIN = "https://api.whatsonchain.com"
