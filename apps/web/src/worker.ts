// デプロイする Worker の入口。/v1/* はリレーの Durable Object へ、それ以外は adapter-cloudflare が書き出した SvelteKit の Worker へ

import { forwardToRelay, type RelayNamespaceLike, RelayObject } from "@printhash/relay"
import { Hono } from "hono"
import sveltekit from "sveltekit-worker"

interface Env {
    readonly RELAY: RelayNamespaceLike
    readonly ASSETS: { fetch(request: Request): Promise<Response> }
}

const app = new Hono<{ Bindings: Env }>()

app.all("/v1/*", (c) => forwardToRelay(c.env.RELAY, c.req.raw))
app.all("/mcp", (c) => forwardToRelay(c.env.RELAY, c.req.raw))
app.all("/mcp/*", (c) => forwardToRelay(c.env.RELAY, c.req.raw))
app.all("*", (c) => sveltekit.fetch(c.req.raw, c.env, c.executionCtx))

export default app
export { RelayObject }
