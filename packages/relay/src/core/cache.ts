// 期限付きの小さなキャッシュ。上限を超えたら古く入れたものから捨てる

import type { Clock } from "../util"

interface Item<V> {
    readonly val: V
    /** 0 は期限なし */
    readonly expires: number
    readonly n: number
}

export class TtlCache<V> {
    private readonly m = new Map<string, Item<V>>()
    private bytes = 0

    constructor(
        private readonly maxEntries: number,
        private readonly now: Clock,
        private readonly maxBytes = 0,
        private readonly size?: (v: V) => number,
    ) {}

    get(key: string): V | undefined {
        const it = this.m.get(key)
        if (!it) return undefined
        if (it.expires !== 0 && this.now() >= it.expires) {
            this.delete(key)
            return undefined
        }
        return it.val
    }

    /** ttlMs 0 は無期限、負なら何もしない */
    set(key: string, val: V, ttlMs: number): void {
        if (ttlMs < 0) return
        this.delete(key)
        const n = this.size ? this.size(val) : 0
        this.m.set(key, { val, expires: ttlMs > 0 ? this.now() + ttlMs : 0, n })
        this.bytes += n
        while (
            (this.maxEntries > 0 && this.m.size > this.maxEntries) ||
            (this.maxBytes > 0 && this.bytes > this.maxBytes && this.m.size > 1)
        ) {
            const oldest = this.m.keys().next()
            if (oldest.done) break
            this.delete(oldest.value)
        }
    }

    delete(key: string): void {
        const it = this.m.get(key)
        if (!it) return
        this.bytes -= it.n
        this.m.delete(key)
    }

    get length(): number {
        return this.m.size
    }
}
