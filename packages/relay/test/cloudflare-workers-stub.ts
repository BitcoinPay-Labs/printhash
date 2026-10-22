// Node で src/index.ts を読み込むための、cloudflare:workers の代わり（RelayObject はテストで使わない）

export abstract class DurableObject<Env = unknown> {
    protected ctx: unknown
    protected env: Env
    constructor(ctx: unknown, env: Env) {
        this.ctx = ctx
        this.env = env
    }
}
