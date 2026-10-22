// Durable Object「RelayObject」。可変の状態はすべてこの 1 個の SQLite に置き、照合とモックの採掘はアラームで回す。
// Worker の入口で idFromName("relay") から取る

/// <reference path="./cloudflare-workers.d.ts" />

import { DurableObject } from "cloudflare:workers"
import { fromDurableStorage } from "@printhash/db"
import { ConfigError, type RelayEnv } from "@printhash/env"
import { ErrorCode, RelayError } from "@printhash/error"
import { createLogger } from "@printhash/log"
import { errorResponse } from "./http"
import { createRuntime, type RelayRuntime } from "./runtime"

/** Durable Object の名前。1 個に決める */
export const RELAY_OBJECT_NAME = "relay"

export class RelayObject extends DurableObject<RelayEnv> {
    private readonly runtime: RelayRuntime | null
    private readonly initError: string | null

    constructor(ctx: DurableObjectState, env: RelayEnv) {
        super(ctx, env)
        const logger = createLogger()
        let runtime: RelayRuntime | null = null
        let initError: string | null = null
        try {
            runtime = createRuntime({
                sql: fromDurableStorage(ctx.storage),
                env,
                fetch: (req) => fetch(req),
                logger,
            })
        } catch (e) {
            initError = e instanceof ConfigError ? e.errors.join("; ") : e instanceof Error ? e.message : String(e)
            logger.error("relay init failed", { err: initError })
        }
        this.runtime = runtime
        this.initError = initError
    }

    async fetch(request: Request): Promise<Response> {
        const rt = this.runtime
        if (rt === null) {
            return errorResponse(new RelayError(ErrorCode.Upstream, "relay is not configured; see the server log"))
        }
        rt.touch()
        const res = await rt.app.fetch(request)
        await this.ensureAlarm(rt)
        return res
    }

    async alarm(): Promise<void> {
        const rt = this.runtime
        if (rt === null) return
        const next = await rt.tick()
        if (next !== null) await this.ctx.storage.setAlarm(next)
    }

    private async ensureAlarm(rt: RelayRuntime): Promise<void> {
        const cur = await this.ctx.storage.getAlarm()
        if (cur === null) await this.ctx.storage.setAlarm(rt.nextWake())
    }

    /** 設定の誤り（テストとログ用） */
    get configurationError(): string | null {
        return this.initError
    }
}
