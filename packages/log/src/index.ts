// 構造化ログ。1 行 1 JSON。IP アドレスと rawTx は書かない（SPEC §7.2）

export type Level = "debug" | "info" | "warn" | "error"

export type Fields = Readonly<Record<string, unknown>>

export interface LogRecord {
    readonly level: Level
    readonly msg: string
    readonly time: string
    readonly [key: string]: unknown
}

export type Sink = (record: LogRecord) => void

export interface Logger {
    debug(msg: string, fields?: Fields): void
    info(msg: string, fields?: Fields): void
    warn(msg: string, fields?: Fields): void
    error(msg: string, fields?: Fields): void
    child(fields: Fields): Logger
}

export interface LoggerOptions {
    readonly level?: Level
    readonly sink?: Sink
    readonly now?: () => number
}

const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 }

// 値ごと捨てるキー。名前で判定するので、呼び出し側が誤って渡しても残らない
const DROPPED_KEYS = new Set([
    "ip",
    "ips",
    "clientip",
    "remoteaddr",
    "remoteaddress",
    "addr",
    "address4",
    "address6",
    "cf-connecting-ip",
    "x-forwarded-for",
    "xff",
    "rawtx",
    "rawhex",
    "raw",
    "txhex",
    "hex",
    "body",
    "ef",
    "wif",
    "sponsorwif",
    "privatekey",
    "secret",
    "apikey",
    "authorization",
])

const IPV4 = /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/g
// コロンを 2 個以上含む 16 進の並び（IPv6）。txid やハッシュはコロンを含まないので巻き込まない
const IPV6 = /\b(?:[0-9a-fA-F]{1,4}:){2,7}(?::|[0-9a-fA-F]{1,4})?(?:[0-9a-fA-F]{0,4})?\b|::(?:[0-9a-fA-F]{1,4}:?){1,7}/g
// 生のトランザクションと見なす長さ。txid（64 桁）とヘッダー（160 桁）は残す
const LONG_HEX = /\b[0-9a-fA-F]{161,}\b/g

export function scrubString(s: string): string {
    return s.replace(LONG_HEX, "[hex]").replace(IPV4, "[ip]").replace(IPV6, "[ip]")
}

function scrubValue(v: unknown, depth: number): unknown {
    if (typeof v === "string") return scrubString(v)
    if (v === null || typeof v !== "object") {
        if (typeof v === "bigint") return v.toString()
        return v
    }
    if (depth > 4) return "[depth]"
    if (v instanceof Error) return scrubString(v.message)
    if (Array.isArray(v)) return v.slice(0, 50).map((x) => scrubValue(x, depth + 1))
    if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer) return "[bytes]"
    return scrubFields(v as Record<string, unknown>, depth + 1)
}

export function scrubFields(fields: Readonly<Record<string, unknown>>, depth = 0): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(fields)) {
        if (DROPPED_KEYS.has(k.toLowerCase())) continue
        if (v === undefined) continue
        out[k] = scrubValue(v, depth)
    }
    return out
}

export const consoleSink: Sink = (record) => {
    const line = JSON.stringify(record)
    if (record.level === "error") console.error(line)
    else if (record.level === "warn") console.warn(line)
    else console.log(line)
}

export function createLogger(opts: LoggerOptions = {}, base: Fields = {}): Logger {
    const min = ORDER[opts.level ?? "info"]
    const sink = opts.sink ?? consoleSink
    const now = opts.now ?? Date.now
    const emit = (level: Level, msg: string, fields?: Fields): void => {
        if (ORDER[level] < min) return
        const record = {
            ...scrubFields(base),
            ...(fields ? scrubFields(fields) : {}),
            level,
            msg: scrubString(msg),
            time: new Date(now()).toISOString(),
        }
        try {
            sink(record)
        } catch {
            // ログの失敗で処理を止めない
        }
    }
    return {
        debug: (m, f) => emit("debug", m, f),
        info: (m, f) => emit("info", m, f),
        warn: (m, f) => emit("warn", m, f),
        error: (m, f) => emit("error", m, f),
        child: (fields) => createLogger(opts, { ...base, ...fields }),
    }
}

/** ログを捨てるロガー（テスト用） */
export const nullLogger: Logger = {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
    child: () => nullLogger,
}

/** 記録をメモリに溜めるロガー（テスト用） */
export function memoryLogger(level: Level = "debug"): { logger: Logger; records: LogRecord[] } {
    const records: LogRecord[] = []
    return { logger: createLogger({ level, sink: (r) => records.push(r) }), records }
}

export interface AccessEntry {
    /** ルートのパターン（例: "GET /v1/tx/:txid/hex"）。実際のパスやクエリは渡さない */
    readonly route: string
    readonly status: number
    readonly ms: number
}

/** アクセスログ。ルートのパターン、ステータス、所要時間だけを書く */
export function logAccess(logger: Logger, entry: AccessEntry): void {
    logger.info("http", { route: entry.route, status: entry.status, ms: Math.round(entry.ms) })
}
