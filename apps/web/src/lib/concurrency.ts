/* 同時に動かす数を絞った map。ダッシュボードの一括更新で、状態の判定を同時に 2 件までにする（§8.1） */

export interface MapLimitOptions {
    /* 各項目を始める前に確かめ、true なら以降を始めない */
    readonly shouldStop?: () => boolean
}

export type MapLimitResult<R> =
    | { status: "fulfilled"; value: R }
    | { status: "rejected"; reason: unknown }
    | { status: "skipped" }

/* 結果は入力の順。失敗は項目ごとに受け止め、例外にしない。止めて始めなかった項目は skipped */
export async function mapLimit<T, R>(
    items: ReadonlyArray<T>,
    limit: number,
    fn: (item: T, index: number) => Promise<R>,
    opts: MapLimitOptions = {},
): Promise<Array<MapLimitResult<R>>> {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError("mapLimit: limit must be a positive integer")
    const results: Array<MapLimitResult<R>> = items.map(() => ({ status: "skipped" as const }))
    let next = 0
    const worker = async (): Promise<void> => {
        for (;;) {
            if (opts.shouldStop?.()) return
            const i = next++
            if (i >= items.length) return
            try {
                results[i] = { status: "fulfilled", value: await fn(items[i] as T, i) }
            } catch (reason) {
                results[i] = { status: "rejected", reason }
            }
        }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()))
    return results
}
