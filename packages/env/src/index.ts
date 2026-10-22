// リレーの設定（SPEC §7.6 と拡張）を Worker の env バインディングから読み、検査する。
// RELAY_DATA_DIR・LISTEN_ADDR・ALLOWED_ORIGINS・TRUSTED_PROXY_CIDRS は Durable Object では使わない

export type Network = "test" | "mock"

export interface RelayConfig {
    readonly network: Network
    /** Secret。ログや応答に出さない */
    readonly sponsorWif: string
    readonly feeSatPerKb: number
    readonly maxPayloadBytes: number
    readonly maxResponsePayloadBytes: number
    readonly anchorSats: number
    readonly anchorPoolMin: number
    readonly poolMinUtxos: number
    readonly maxUnconfirmedDepth: number
    readonly dailySpendCapSat: number
    /** Secret */
    readonly wocApiKey: string
    readonly wocRps: number
    // 拡張（SPEC §7.6 にはない）
    readonly arcUrl: string
    readonly wocUrl: string
    readonly fundingUtxoSats: number
    /** ミリ秒。0 で採掘しない */
    readonly mockBlockIntervalMs: number
}

export const DEFAULT_ARC_URL = "https://testnet.arc.gorillapool.io/v1"
export const DEFAULT_WOC_URL = "https://api.whatsonchain.com/v1/bsv/test"
/** モックの上流は同じ Durable Object の中なので WoC のように絞らない */
export const MOCK_WOC_RPS = 1000

export const DEFAULT_CONFIG: RelayConfig = {
    network: "mock",
    sponsorWif: "",
    feeSatPerKb: 10,
    maxPayloadBytes: 1_048_576,
    maxResponsePayloadBytes: 262_144,
    anchorSats: 5000,
    anchorPoolMin: 16,
    poolMinUtxos: 8,
    maxUnconfirmedDepth: 25,
    dailySpendCapSat: 2_000_000,
    wocApiKey: "",
    wocRps: 3,
    arcUrl: DEFAULT_ARC_URL,
    wocUrl: DEFAULT_WOC_URL,
    fundingUtxoSats: 20_000,
    mockBlockIntervalMs: 10_000,
}

/** 読む変数の名前。wrangler の vars と secrets に置く */
export const ENV_KEYS = [
    "NETWORK",
    "SPONSOR_WIF",
    "FEE_SAT_PER_KB",
    "MAX_PAYLOAD_BYTES",
    "MAX_RESPONSE_PAYLOAD_BYTES",
    "ANCHOR_SATS",
    "ANCHOR_POOL_MIN",
    "POOL_MIN_UTXOS",
    "MAX_UNCONFIRMED_DEPTH",
    "DAILY_SPEND_CAP_SAT",
    "WOC_API_KEY",
    "WOC_RPS",
    "ARC_URL",
    "WOC_URL",
    "FUNDING_UTXO_SATS",
    "MOCK_BLOCK_INTERVAL",
] as const

export const SECRET_KEYS = ["SPONSOR_WIF", "WOC_API_KEY"] as const

export type RelayEnv = Partial<Record<(typeof ENV_KEYS)[number], unknown>>

export type ParseResult =
    | { readonly ok: true; readonly value: RelayConfig }
    | { readonly ok: false; readonly errors: string[] }

export class ConfigError extends Error {
    readonly errors: readonly string[]
    constructor(errors: readonly string[]) {
        super(`invalid relay configuration: ${errors.join("; ")}`)
        this.name = "ConfigError"
        this.errors = errors
    }
}

function text(env: RelayEnv, key: keyof RelayEnv): string | undefined {
    const v = env[key]
    if (v === undefined || v === null) return undefined
    if (typeof v === "number" || typeof v === "boolean") return String(v)
    if (typeof v !== "string") return undefined
    const t = v.trim()
    return t === "" ? undefined : t
}

const UINT = /^\d+$/

/**
 * Go の time.ParseDuration の部分集合（"10s"・"1m30s"・"500ms"・"0"）をミリ秒にする。
 * 単位なしの数は 0 だけ受け付ける
 */
export function parseDuration(s: string): number | null {
    const t = s.trim()
    if (t === "0") return 0
    const re = /(\d+(?:\.\d+)?)(ms|s|m|h)/gy
    let total = 0
    let pos = 0
    let m: RegExpExecArray | null
    re.lastIndex = 0
    for (;;) {
        m = re.exec(t)
        if (m === null) break
        const n = Number(m[1])
        const unit = m[2]
        total += n * (unit === "ms" ? 1 : unit === "s" ? 1000 : unit === "m" ? 60_000 : 3_600_000)
        pos = re.lastIndex
    }
    if (pos === 0 || pos !== t.length || !Number.isFinite(total)) return null
    return Math.round(total)
}

/** env バインディングから設定を作る。失敗しても例外を投げず、理由をすべて返す */
export function parseRelayEnv(env: RelayEnv): ParseResult {
    const errors: string[] = []
    const c: { -readonly [K in keyof RelayConfig]: RelayConfig[K] } = { ...DEFAULT_CONFIG }

    const int = (key: keyof RelayEnv, set: (n: number) => void): void => {
        const v = text(env, key)
        if (v === undefined) return
        if (!UINT.test(v)) {
            errors.push(`${key}: not a non-negative integer`)
            return
        }
        const n = Number(v)
        if (!Number.isSafeInteger(n)) {
            errors.push(`${key}: out of range`)
            return
        }
        set(n)
    }

    const network = (text(env, "NETWORK") ?? DEFAULT_CONFIG.network).toLowerCase()
    if (network !== "test" && network !== "mock") errors.push(`NETWORK must be test or mock (got "${network}")`)
    else c.network = network
    c.sponsorWif = text(env, "SPONSOR_WIF") ?? ""
    int("FEE_SAT_PER_KB", (n) => {
        c.feeSatPerKb = n
    })
    int("MAX_PAYLOAD_BYTES", (n) => {
        c.maxPayloadBytes = n
    })
    int("MAX_RESPONSE_PAYLOAD_BYTES", (n) => {
        c.maxResponsePayloadBytes = n
    })
    int("ANCHOR_SATS", (n) => {
        c.anchorSats = n
    })
    int("ANCHOR_POOL_MIN", (n) => {
        c.anchorPoolMin = n
    })
    int("POOL_MIN_UTXOS", (n) => {
        c.poolMinUtxos = n
    })
    int("MAX_UNCONFIRMED_DEPTH", (n) => {
        c.maxUnconfirmedDepth = n
    })
    int("DAILY_SPEND_CAP_SAT", (n) => {
        c.dailySpendCapSat = n
    })
    c.wocApiKey = text(env, "WOC_API_KEY") ?? ""
    const rps = text(env, "WOC_RPS")
    if (rps !== undefined) {
        const f = Number(rps)
        if (!Number.isFinite(f)) errors.push("WOC_RPS: not a number")
        else c.wocRps = f
    } else if (c.network === "mock") {
        c.wocRps = MOCK_WOC_RPS
    }
    c.arcUrl = text(env, "ARC_URL") ?? DEFAULT_ARC_URL
    c.wocUrl = text(env, "WOC_URL") ?? DEFAULT_WOC_URL
    int("FUNDING_UTXO_SATS", (n) => {
        c.fundingUtxoSats = n
    })
    const interval = text(env, "MOCK_BLOCK_INTERVAL")
    if (interval !== undefined) {
        const ms = parseDuration(interval)
        if (ms === null) errors.push(`MOCK_BLOCK_INTERVAL: invalid duration "${interval}"`)
        else c.mockBlockIntervalMs = ms
    }

    if (errors.length > 0) return { ok: false, errors }
    const v = validateConfig(c)
    if (v.length > 0) return { ok: false, errors: v }
    return { ok: true, value: c }
}

/** parseRelayEnv の例外版 */
export function loadRelayConfig(env: RelayEnv): RelayConfig {
    const r = parseRelayEnv(env)
    if (!r.ok) throw new ConfigError(r.errors)
    return r.value
}

function isHttpUrl(s: string): boolean {
    try {
        const u = new URL(s)
        return u.protocol === "https:" || u.protocol === "http:"
    } catch {
        return false
    }
}

/** 範囲と項目間の規則。Go の Config.Validate と同じ */
export function validateConfig(c: RelayConfig): string[] {
    const errs: string[] = []
    if (c.network === "test" && c.sponsorWif === "") errs.push("SPONSOR_WIF is required for NETWORK=test")
    if (c.feeSatPerKb <= 0) errs.push("FEE_SAT_PER_KB must be > 0")
    if (c.maxPayloadBytes < 179) errs.push("MAX_PAYLOAD_BYTES too small")
    if (c.maxResponsePayloadBytes < 66) errs.push("MAX_RESPONSE_PAYLOAD_BYTES too small")
    if (c.anchorSats < 2) errs.push("ANCHOR_SATS must be >= 2")
    if (c.anchorPoolMin < 1 || c.poolMinUtxos < 1) errs.push("ANCHOR_POOL_MIN and POOL_MIN_UTXOS must be >= 1")
    if (c.maxUnconfirmedDepth < 1) errs.push("MAX_UNCONFIRMED_DEPTH must be >= 1")
    if (!(c.wocRps > 0)) errs.push("WOC_RPS must be > 0")
    if (c.fundingUtxoSats <= c.anchorSats) errs.push("FUNDING_UTXO_SATS must exceed ANCHOR_SATS")
    if (c.mockBlockIntervalMs < 0) errs.push("MOCK_BLOCK_INTERVAL must be >= 0")
    if (!isHttpUrl(c.arcUrl)) errs.push("ARC_URL must be an http(s) URL")
    if (!isHttpUrl(c.wocUrl)) errs.push("WOC_URL must be an http(s) URL")
    return errs
}

/** ログに出してよい形（Secret を伏せる） */
export function redactConfig(c: RelayConfig): Record<string, unknown> {
    return { ...c, sponsorWif: c.sponsorWif ? "[set]" : "", wocApiKey: c.wocApiKey ? "[set]" : "" }
}
