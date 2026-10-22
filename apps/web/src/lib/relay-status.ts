/*
 * リレーにつながるかと、ネットワークの札（SPEC §7.4、§7.5、§8.1）。
 * /v1/health は表示（MOCK の札）と、ビルドと違うネットワークのときに書き込みを止めるのにだけ使う。検証は緩めない
 */
import {
    type BesignNetwork,
    type ChainError,
    type ChainResult,
    type RelayHealth,
    relayNetworkMatches,
} from "@printhash/bsc"
import { createStore, type Store } from "./store.js"

export type Reachability = "checking" | "ok" | "unreachable"

export interface RelayStatusState {
    readonly reachability: Reachability
    readonly health: RelayHealth | null
    readonly lastError: ChainError | null
    /* 最後に確かめ終えた UNIX ミリ秒 */
    readonly checkedAt: number | null
    /* /c で WhatsOnChain から読んでいるあいだ true（§7.5） */
    readonly wocFallback: boolean
}

export const INITIAL_RELAY_STATUS: RelayStatusState = {
    reachability: "checking",
    health: null,
    lastError: null,
    checkedAt: null,
    wocFallback: false,
}

export const relayStatusStore: Store<RelayStatusState> = createStore<RelayStatusState>(INITIAL_RELAY_STATUS)

/* ビルドかリレーのどちらかがモックなら MOCK、それ以外は TESTNET */
export function networkBadge(build: BesignNetwork, health: RelayHealth | null): "TESTNET" | "MOCK" {
    return build === "mock" || health?.network === "mock" ? "MOCK" : "TESTNET"
}

export function networkMismatch(build: BesignNetwork, health: RelayHealth | null): boolean {
    return health !== null && !relayNetworkMatches(health, build)
}

/* 契約の作成と応答の送信は、リレーにつながり、ビルドと同じネットワークのときだけ */
export function writesAllowed(state: RelayStatusState, build: BesignNetwork): boolean {
    return state.reachability === "ok" && state.health !== null && relayNetworkMatches(state.health, build)
}

/* 断られた（UPSTREAM や NO_FUNDS など、リレーは答えた）のではなく、つながらないことを示すエラー */
export function isUnreachableError(e: ChainError): boolean {
    if (e.source !== "relay") return false
    return e.code === "NETWORK" || e.code === "TIMEOUT" || e.code === "SERVER_ERROR"
}

export function applyHealthResult(
    store: Store<RelayStatusState>,
    result: ChainResult<RelayHealth>,
    nowMs: number,
): void {
    const prev = store.getState()
    if (result.ok) {
        store.setState({ ...prev, reachability: "ok", health: result.value, lastError: null, checkedAt: nowMs })
    } else {
        // 誤ったパスへの 404 のような断りも、使えないものとして扱う
        store.setState({ ...prev, reachability: "unreachable", lastError: result.error, checkedAt: nowMs })
    }
}

/* 実際の要求で見えたリレーの失敗を伝え、早めに帯を出す */
export function reportRelayError(e: ChainError): void {
    if (!isUnreachableError(e)) return
    const prev = relayStatusStore.getState()
    relayStatusStore.setState({ ...prev, reachability: "unreachable", lastError: e })
    scheduleSoon()
}

export function setWocFallback(active: boolean): void {
    const prev = relayStatusStore.getState()
    if (prev.wocFallback !== active) relayStatusStore.setState({ ...prev, wocFallback: active })
}

export const HEALTH_INTERVAL_OK_MS = 60_000
export const HEALTH_INTERVAL_DOWN_MS = 15_000

type HealthFn = () => Promise<ChainResult<RelayHealth>>

let monitorRefs = 0
let timer: ReturnType<typeof setTimeout> | null = null
let inFlight: Promise<void> | null = null
let healthFn: HealthFn | null = null
let detach: (() => void) | null = null

function schedule(ms: number): void {
    if (timer !== null) clearTimeout(timer)
    if (monitorRefs === 0) return
    timer = setTimeout(() => {
        void checkRelayHealth()
    }, ms)
}

function scheduleSoon(): void {
    if (monitorRefs > 0) schedule(HEALTH_INTERVAL_DOWN_MS)
}

/* 今すぐ 1 回確かめる。確かめている途中なら、それを待つ */
export function checkRelayHealth(): Promise<void> {
    if (healthFn === null) return Promise.resolve()
    if (inFlight !== null) return inFlight
    const fn = healthFn
    const p = (async () => {
        try {
            const r = await fn()
            applyHealthResult(relayStatusStore, r, Date.now())
        } finally {
            inFlight = null
            const s = relayStatusStore.getState()
            schedule(s.reachability === "ok" ? HEALTH_INTERVAL_OK_MS : HEALTH_INTERVAL_DOWN_MS)
        }
    })()
    inFlight = p
    return p
}

/* 共有の見張りを始める（参照を数える）。オンラインに戻ったときとタブが見えたときにも確かめる */
export function startRelayMonitor(fn: HealthFn): () => void {
    healthFn = fn
    monitorRefs += 1
    if (monitorRefs === 1) {
        void checkRelayHealth()
        if (typeof window !== "undefined") {
            const onOnline = () => void checkRelayHealth()
            const onVisible = () => {
                if (document.visibilityState === "visible") void checkRelayHealth()
            }
            window.addEventListener("online", onOnline)
            document.addEventListener("visibilitychange", onVisible)
            detach = () => {
                window.removeEventListener("online", onOnline)
                document.removeEventListener("visibilitychange", onVisible)
            }
        }
    }
    let stopped = false
    return () => {
        if (stopped) return
        stopped = true
        monitorRefs -= 1
        if (monitorRefs === 0) {
            if (timer !== null) clearTimeout(timer)
            timer = null
            detach?.()
            detach = null
        }
    }
}
