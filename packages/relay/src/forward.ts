// Worker の入口から Durable Object へ /v1/* を渡す。クライアントの IP は CF-Connecting-IP で渡す

import { CLIENT_IP_HEADER } from "./http"
import { RELAY_OBJECT_NAME } from "./object"

/** DurableObjectNamespace の必要な部分（@cloudflare/workers-types に依存しないため構造で書く） */
export interface RelayNamespaceLike {
    idFromName(name: string): unknown
    get(id: never): { fetch(request: Request): Promise<Response> }
}

/** /v1/* の要求を RelayObject（idFromName("relay")）へ渡す */
export function forwardToRelay(ns: RelayNamespaceLike, request: Request): Promise<Response> {
    const ip = request.headers.get(CLIENT_IP_HEADER) ?? ""
    const headers = new Headers(request.headers)
    // 入口で付け直す。Cloudflare の上では CF-Connecting-IP はクライアントが偽れない
    headers.set(CLIENT_IP_HEADER, ip)
    const stub = ns.get(ns.idFromName(RELAY_OBJECT_NAME) as never)
    return stub.fetch(new Request(request, { headers }))
}
