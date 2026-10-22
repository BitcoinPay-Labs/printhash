// リレーをモックのチェーンと node:sqlite で動かすテストの足場（Go の harness_test.go に当たる）

import { DatabaseSync } from "node:sqlite"
import { fromStatementDb, type SqlHandle } from "@printhash/db"
import { DEFAULT_CONFIG, type RelayConfig } from "@printhash/env"
import { RelayError } from "@printhash/error"
import { type Logger, nullLogger } from "@printhash/log"
import { expect } from "vitest"
import {
    createRuntime,
    generateKey,
    type Limits,
    parseStrict,
    type RelayRuntime,
    type ReserveResult,
    type SponsorKey,
    sponsorKey,
    systemRandom,
    type Timing,
} from "../src/index"
import { buildTx1, buildTx2, contractPayload, markerScript, newParties, type Parties, responsePayload } from "./testkit"

export function memSql(): SqlHandle {
    return fromStatementDb(new DatabaseSync(":memory:"))
}

export class FakeClock {
    t: number
    constructor(t = Date.now()) {
        this.t = t
    }
    now = (): number => this.t
    advance(ms: number): void {
        this.t += ms
    }
}

export function testConfig(mutate: Partial<RelayConfig> = {}): RelayConfig {
    return {
        ...DEFAULT_CONFIG,
        network: "mock",
        anchorPoolMin: 2,
        poolMinUtxos: 2,
        wocRps: 10000,
        mockBlockIntervalMs: 0,
        ...mutate,
    }
}

export interface HarnessOptions {
    readonly config?: Partial<RelayConfig>
    /** 照合と自動のファンアウトを動かす */
    readonly loops?: boolean
    readonly timing?: Partial<Timing>
    readonly limits?: Limits
    readonly logger?: Logger
    readonly sql?: SqlHandle
}

export class Harness {
    readonly clock = new FakeClock()
    readonly sql: SqlHandle
    readonly key: SponsorKey
    readonly cfg: RelayConfig
    rt!: RelayRuntime
    private readonly o: HarnessOptions

    constructor(o: HarnessOptions = {}) {
        this.o = o
        this.sql = o.sql ?? memSql()
        this.key = sponsorKey(generateKey(systemRandom))
        this.cfg = testConfig(o.config)
    }

    static async create(o: HarnessOptions = {}): Promise<Harness> {
        const h = new Harness(o)
        await h.open()
        return h
    }

    /** 同じ SQLite とチェーンの上で開き直す（再起動） */
    async open(): Promise<void> {
        this.rt = createRuntime({
            sql: this.sql,
            env: this.cfg,
            now: this.clock.now,
            random: systemRandom,
            logger: this.o.logger ?? nullLogger,
            timing: { wocResendAfterMs: 1, seenRecheckMs: 0, unspentRefreshMs: 3_600_000, ...this.o.timing },
            ...(this.o.limits ? { limits: this.o.limits } : {}),
            mockAnchors: 4,
            mockFunding: 4,
            mockFundingSats: 1_000_000,
            key: this.key,
            startOptions: { noLoops: !this.o.loops },
        })
        await this.rt.ensureStarted()
    }

    async reopen(): Promise<void> {
        this.rt.relay.close()
        await this.open()
    }

    get r() {
        return this.rt.relay
    }

    get chain() {
        const c = this.rt.chain
        if (c === null) throw new Error("not a mock harness")
        return c
    }

    reserve(client: string): ReserveResult {
        return this.r.reserve(client)
    }

    contract(res: ReserveResult, ctLen: number): { p: Parties; raw: Uint8Array } {
        const p = newParties()
        return { p, raw: buildTx1(res.anchor.txid, res.anchor.vout, contractPayload(p, ctLen), markerScript(p)) }
    }

    submitContract(client: string, res: ReserveResult, raw: Uint8Array) {
        return this.r.submitContract({}, client, res.reservationId, raw)
    }

    /** reserve + submit。署名済みの Tx1 を返す */
    async createContract(client: string): Promise<{ p: Parties; tx1: Uint8Array; txid1: string }> {
        const res = this.reserve(client)
        const { p, raw } = this.contract(res, 2048 + 16)
        const out = await this.submitContract(client, res, raw)
        return { p, tx1: hex(out.rawTx), txid1: out.txid }
    }

    response(tx1: Uint8Array, mark: Parties["markC"]): Uint8Array {
        return buildTx2(tx1, mark, responsePayload(parseStrict(tx1).txid, 2048 + 16))
    }

    state(txid: string) {
        const st = this.r.journalState(txid)
        if (st === null) throw new Error(`txid ${txid} not in journal`)
        return st
    }
}

export function hex(s: string): Uint8Array {
    const out = new Uint8Array(s.length / 2)
    for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(s.slice(i * 2, i * 2 + 2), 16)
    return out
}

/** 期待したコードの RelayError で失敗することを確かめ、そのエラーを返す */
export async function expectCode(p: Promise<unknown> | (() => unknown), code: string): Promise<RelayError> {
    let err: unknown = null
    try {
        if (typeof p === "function") await p()
        else await p
    } catch (e) {
        err = e
    }
    expect(err, `expected ${code}, got success`).not.toBeNull()
    expect(err).toBeInstanceOf(RelayError)
    expect((err as RelayError).code, (err as RelayError).message).toBe(code)
    return err as RelayError
}
