// 開発用の入口（wrangler.relay.jsonc）。リレーだけを動かす。vite dev の /v1 がここへ中継される

import { forwardToRelay, type RelayNamespaceLike, RelayObject } from "@printhash/relay"

interface Env {
    readonly RELAY: RelayNamespaceLike
}

export default {
    fetch(request: Request, env: Env): Promise<Response> | Response {
        const path = new URL(request.url).pathname
        if (path.startsWith("/v1/") || path === "/mcp" || path.startsWith("/mcp/")) return forwardToRelay(env.RELAY, request)
        return new Response("Not Found", { status: 404 })
    },
}

export { RelayObject }
