/*
 * タブで共有するチェーンの読み書き（SPEC §7.1、§7.3、§7.5）。
 * リレーは同じオリジンの /v1。WoC はインスタンスごとに要求を並べて毎秒 2 回までに抑えるので、1 つだけ作る
 */
import {
    type ChainError,
    type ChainReader,
    type CrossCheckHeader,
    RelayClient,
    type SpvFetchResult,
    WocClient,
} from "@printhash/bsc"
import { IS_MOCK_BUILD, NETWORK } from "./config.js"
import { ContractReader, NETWORK_STAGE_TIMEOUT_MS } from "./contract-reader.js"

let relay: RelayClient | null = null
let woc: WocClient | null = null

/* ページのオリジンを基点にする。RelayClient が /v1/... を足す */
export function relayClient(): RelayClient {
    if (relay === null) relay = new RelayClient({ baseUrl: window.location.origin })
    return relay
}

/* WhatsOnChain の testnet を読むだけ。送るのは txid とブロックのハッシュだけ */
export function wocClient(): WocClient {
    if (woc === null) woc = new WocClient()
    return woc
}

export type CrossCheckFn = (hash: string) => Promise<SpvFetchResult<CrossCheckHeader>>

/*
 * §7.3 の手順 3 の、ブロックヘッダーの別の出どころでの照合。モックでは null（WoC に問い合わせない）。
 * 20 秒で打ち切り、届かなかったものとして RELAY_ONLY にする
 */
export function crossCheckFn(): CrossCheckFn | null {
    if (IS_MOCK_BUILD) return null
    return (hash: string) => {
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), NETWORK_STAGE_TIMEOUT_MS)
        return wocClient()
            .crossCheckHeader(hash, { signal: ctrl.signal })
            .finally(() => clearTimeout(timer))
    }
}

/* /c の 1 回の判定ごとに作る。fallbackUsed がその判定に閉じるように */
export function contractChainReader(
    onFallback?: (method: keyof ChainReader, cause: ChainError) => void,
): ContractReader {
    return new ContractReader(relayClient(), IS_MOCK_BUILD ? null : wocClient(), {
        network: NETWORK,
        ...(onFallback ? { onFallback } : {}),
    })
}

export function resetChainClientsForTests(): void {
    relay = null
    woc = null
}
