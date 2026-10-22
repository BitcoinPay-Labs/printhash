/* 画面から読むリレーの状態。見張りは relay-status.ts、ここでは反応とビルドのネットワークとの突き合わせだけ */
import { fromStore } from "svelte/store"
import { relayClient } from "./chain-clients.js"
import { NETWORK } from "./config.js"
import { networkBadge, networkMismatch, relayStatusStore, startRelayMonitor, writesAllowed } from "./relay-status.js"

const state = fromStore(relayStatusStore)

class Relay {
    get state() {
        return state.current
    }

    get badge(): "TESTNET" | "MOCK" {
        return networkBadge(NETWORK, state.current.health)
    }

    get mismatch(): boolean {
        return networkMismatch(NETWORK, state.current.health)
    }

    /* 契約の作成と応答の送信を許すか */
    get writesEnabled(): boolean {
        return writesAllowed(state.current, NETWORK)
    }

    start(): () => void {
        return startRelayMonitor(() => relayClient().health())
    }
}

export const relay = new Relay()
