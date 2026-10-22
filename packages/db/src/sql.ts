// SQL の実行口。Durable Object の ctx.storage.sql と node:sqlite の両方を同じ形で扱う

/** ドライバーへ渡す値。BLOB は ArrayBuffer で渡す（Durable Object の SqlStorage の形） */
export type SqlValue = string | number | null | ArrayBuffer

/** ドライバーから返る値。node:sqlite は BLOB を Uint8Array で返す */
export type SqlRowValue = string | number | null | ArrayBuffer | Uint8Array | bigint

export type SqlRow = Record<string, SqlRowValue>

export interface SqlCursorLike {
    toArray(): SqlRow[]
}

export interface SqlHandle {
    exec(query: string, ...bindings: SqlValue[]): SqlCursorLike
    /** fn の書き込みをまとめて確定する。fn が投げたら何も残さない */
    transaction<T>(fn: () => T): T
}

/** Durable Object の ctx.storage の必要な部分（@cloudflare/workers-types に依存しないため構造で書く） */
export interface DurableStorageLike {
    readonly sql: {
        exec(query: string, ...bindings: unknown[]): { toArray(): unknown[] }
    }
    transactionSync<T>(fn: () => T): T
}

export function fromDurableStorage(storage: DurableStorageLike): SqlHandle {
    return {
        exec: (query, ...bindings) => {
            const cur = storage.sql.exec(query, ...bindings)
            return { toArray: () => cur.toArray() as SqlRow[] }
        },
        transaction: (fn) => storage.transactionSync(fn),
    }
}

/** node:sqlite の DatabaseSync の必要な部分 */
export interface StatementDbLike {
    prepare(sql: string): { all(...params: unknown[]): unknown[] }
    exec(sql: string): void
}

/** node:sqlite（DatabaseSync）を SqlHandle にする。テストで ctx.storage.sql と同じ SQL を動かすため */
export function fromStatementDb(db: StatementDbLike): SqlHandle {
    let depth = 0
    return {
        exec: (query, ...bindings) => {
            const params = bindings.map((b) => (b instanceof ArrayBuffer ? new Uint8Array(b) : b))
            const rows = db.prepare(query).all(...params) as SqlRow[]
            return { toArray: () => rows }
        },
        transaction: <T>(fn: () => T): T => {
            if (depth > 0) return fn()
            db.exec("BEGIN")
            depth++
            try {
                const out = fn()
                depth--
                db.exec("COMMIT")
                return out
            } catch (e) {
                depth--
                db.exec("ROLLBACK")
                throw e
            }
        },
    }
}

export function toBlob(b: Uint8Array): ArrayBuffer {
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
}

export function asBytes(v: SqlRowValue | undefined): Uint8Array {
    if (v instanceof Uint8Array) return new Uint8Array(v)
    if (v instanceof ArrayBuffer) return new Uint8Array(v.slice(0))
    throw new TypeError("expected a BLOB column")
}

export function asText(v: SqlRowValue | undefined): string {
    if (typeof v !== "string") throw new TypeError("expected a TEXT column")
    return v
}

export function asNumber(v: SqlRowValue | undefined): number {
    if (typeof v === "number") return v
    if (typeof v === "bigint") return Number(v)
    throw new TypeError("expected an INTEGER column")
}

export function asOptText(v: SqlRowValue | undefined): string | null {
    return v === null || v === undefined ? null : asText(v)
}
