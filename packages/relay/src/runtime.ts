// 設定・鍵・ジャーナル・上流（またはモックのチェーン）・中核・HTTP をつなぐ。Durable Object とテストで共有する

import { RelayDb, type SqlHandle } from "@printhash/db"
import { loadRelayConfig, type RelayConfig, type RelayEnv } from "@printhash/env"
import { createLogger, type Logger } from "@printhash/log"
import type { Hono } from "hono"
import { Relay, type StartOptions, type Timing } from "./core/relay"
import { createHttpApp } from "./http"
import { encodeTestnetWif, generateKey, parseTestnetWif, type SponsorKey, sponsorKey } from "./keys"
import { MockChain } from "./mocknet/chain"
import { MOCK_ARC_BASE, MOCK_WOC_BASE, mockFetcher } from "./mocknet/handler"
import { DEFAULT_LIMITS, Identifier, Limiter, type Limits, readPerMinuteFor } from "./ratelimit"
import { ArcClient } from "./upstream/arc"
import { type Fetcher, WocClient } from "./upstream/woc"
import { type Clock, type Random, shortErr, systemClock, systemRandom } from "./util"

/** モックのブロック 1 が払う資金出力の金額 */
export const DEFAULT_MOCK_FUNDING_SATS = 1_000_000
/** 最後の要求からこの時間が過ぎ、照合の仕事もなければアラームを止める（モックの採掘も止まる） */
export const IDLE_AFTER_MS = 10 * 60_000

// モックの使い捨てのスポンサー鍵。疑似の資金しか持たないので、DO の再起動を越えてチェーンと合うように保存する
const META_MOCK_WIF = "mock.sponsorWif"

export interface RuntimeOptions {
    readonly sql: SqlHandle
    /** Worker の env バインディング、または読み終えた設定 */
    readonly env: RelayEnv | RelayConfig
    /** NETWORK=test の上流への fetch */
    readonly fetch?: Fetcher
    readonly now?: Clock
    readonly random?: Random
    readonly logger?: Logger
    readonly timing?: Partial<Timing>
    readonly limits?: Limits
    /** モックの疑似 UTXO の配置（既定: アンカー 2×ANCHOR_POOL_MIN、資金 2×POOL_MIN_UTXOS を 1,000,000 sat） */
    readonly mockAnchors?: number
    readonly mockFunding?: number
    readonly mockFundingSats?: number
    /** テストで鍵を固定する */
    readonly key?: SponsorKey
    readonly startOptions?: StartOptions
}

export interface RelayRuntime {
    readonly config: RelayConfig
    readonly relay: Relay
    readonly chain: MockChain | null
    readonly db: RelayDb
    readonly limiter: Limiter
    readonly identifier: Identifier
    readonly logger: Logger
    readonly app: Hono<{ Variables: { route: string } }>
    /** 起動の手順を 1 回だけ走らせる。失敗したら次の呼び出しでやり直す */
    ensureStarted(): Promise<void>
    /** 要求があったことを記録する（アラームを続ける判断に使う） */
    touch(): void
    /** アラームの仕事（照合とモックの採掘）。次に起きる時刻（UNIX ミリ秒）か、止めるなら null を返す */
    tick(): Promise<number | null>
    /** 今アラームを置くならいつか */
    nextWake(): number
}

function isConfig(v: RelayEnv | RelayConfig): v is RelayConfig {
    return typeof (v as RelayConfig).network === "string" && typeof (v as RelayConfig).feeSatPerKb === "number"
}

export function createRuntime(o: RuntimeOptions): RelayRuntime {
    const now = o.now ?? systemClock
    const random = o.random ?? systemRandom
    const logger = o.logger ?? createLogger()
    const config = isConfig(o.env) ? o.env : loadRelayConfig(o.env)
    const db = new RelayDb(o.sql)
    db.migrate()

    let key = o.key
    if (key === undefined) {
        if (config.sponsorWif !== "") key = sponsorKey(parseTestnetWif(config.sponsorWif))
        else if (config.network === "mock") {
            const saved = db.getMeta(META_MOCK_WIF)
            const priv = saved !== null ? parseTestnetWif(saved) : generateKey(random)
            if (saved === null) db.setMeta(META_MOCK_WIF, encodeTestnetWif(priv))
            key = sponsorKey(priv)
        } else throw new Error("SPONSOR_WIF is required")
    }

    let chain: MockChain | null = null
    let woc: WocClient
    let arc: ArcClient
    if (config.network === "mock") {
        chain = new MockChain(db, {
            sponsorScript: key.lockScript,
            anchorSats: config.anchorSats,
            anchors: o.mockAnchors ?? 2 * config.anchorPoolMin,
            fundingSats: o.mockFundingSats ?? DEFAULT_MOCK_FUNDING_SATS,
            funding: o.mockFunding ?? 2 * config.poolMinUtxos,
            now,
            logger,
        })
        chain.init()
        const f = mockFetcher(chain, now)
        woc = new WocClient({ baseUrl: MOCK_WOC_BASE, rps: config.wocRps, fetch: f, now })
        arc = new ArcClient({ baseUrl: MOCK_ARC_BASE, fetch: f, now })
    } else {
        const f = o.fetch
        if (f === undefined) throw new Error("NETWORK=test needs a fetch implementation")
        woc = new WocClient({ baseUrl: config.wocUrl, apiKey: config.wocApiKey, rps: config.wocRps, fetch: f, now })
        arc = new ArcClient({ baseUrl: config.arcUrl, fetch: f, now })
    }

    const limiter = new Limiter(o.limits ?? { ...DEFAULT_LIMITS, readPerMinute: readPerMinuteFor(config.wocRps) }, now)
    const identifier = new Identifier(random)
    const relay = new Relay({
        config,
        key,
        db,
        woc,
        arc,
        limiter,
        logger,
        now,
        random,
        ...(o.timing ? { timing: o.timing } : {}),
    })

    let starting: Promise<void> | null = null
    const ensureStarted = (): Promise<void> => {
        if (relay.isStarted) return Promise.resolve()
        if (starting === null) {
            starting = relay.start({}, o.startOptions ?? {}).catch((e) => {
                starting = null
                throw e
            })
        }
        return starting
    }

    let lastActivity = now()
    let nextReconcile = now() + relay.timing.reconcileMs
    let nextMine =
        config.network === "mock" && config.mockBlockIntervalMs > 0 ? now() + config.mockBlockIntervalMs : Infinity

    const nextWake = (): number => Math.min(nextReconcile, nextMine)

    const tick = async (): Promise<number | null> => {
        const t = now()
        if (chain !== null && t >= nextMine) {
            try {
                chain.mineBlock()
            } catch (e) {
                logger.warn("mock mining failed", { err: shortErr(e) })
            }
            nextMine = t + config.mockBlockIntervalMs
        }
        if (t >= nextReconcile) {
            nextReconcile = t + relay.timing.reconcileMs
            try {
                await ensureStarted()
                await relay.reconcileOnce({ deadline: t + relay.timing.reconcileMs })
            } catch (e) {
                logger.warn("reconcile failed", { err: shortErr(e) })
            }
        }
        const busy = relay.hasPendingWork() || (chain !== null && chain.mempoolSize() > 0)
        if (!busy && now() - lastActivity > IDLE_AFTER_MS) return null
        return nextWake()
    }

    const app = createHttpApp({
        relay: () => relay,
        ready: ensureStarted,
        db,
        network: config.network,
        identifier,
        limiter,
        mock: chain === null ? null : () => chain as MockChain,
        logger,
        now,
    })

    return {
        config,
        relay,
        chain,
        db,
        limiter,
        identifier,
        logger,
        app,
        ensureStarted,
        touch: () => {
            lastActivity = now()
        },
        tick,
        nextWake,
    }
}
