// このパッケージの型検査だけで使う、Durable Object の最小の型。Worker（apps/web）では wrangler types の型が使われる

declare module "cloudflare:workers" {
    export abstract class DurableObject<Env = unknown> {
        protected ctx: DurableObjectState
        protected env: Env
        constructor(ctx: DurableObjectState, env: Env)
    }
}

interface DurableObjectState {
    readonly storage: DurableObjectStorage
    blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T>
}

interface DurableObjectStorage {
    readonly sql: {
        exec(query: string, ...bindings: unknown[]): { toArray(): unknown[] }
    }
    transactionSync<T>(fn: () => T): T
    getAlarm(): Promise<number | null>
    setAlarm(scheduledTime: number | Date): Promise<void>
}
