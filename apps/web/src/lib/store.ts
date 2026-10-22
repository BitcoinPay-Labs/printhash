/*
 * 画面の枠組みに依存しない小さな状態の入れ物。Svelte のストアの約束（subscribe がすぐ現在値を渡す）に合わせ、
 * 部品からは $store や fromStore でそのまま読める。テストは Node で getState と setState だけを使う
 */

export interface Store<T> {
    getState(): T
    setState(next: T): void
    subscribe(run: (value: T) => void): () => void
}

export function createStore<T>(initial: T): Store<T> {
    let state = initial
    const listeners = new Set<(value: T) => void>()
    return {
        getState: () => state,
        setState(next) {
            if (Object.is(next, state)) return
            state = next
            for (const listener of Array.from(listeners)) listener(state)
        },
        subscribe(run) {
            listeners.add(run)
            run(state)
            return () => {
                listeners.delete(run)
            }
        },
    }
}
