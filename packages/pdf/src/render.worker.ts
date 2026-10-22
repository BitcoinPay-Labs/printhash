// Dedicated module worker for RenderInput → PDF (SPEC §9.2). Spawned by
// render-worker-client.ts so that a heavy (possibly hostile, SPEC §10)
// contract never blocks the page and can be stopped with `terminate()`.
// Same code and same pinned font as the main-thread renderer, so the bytes
// are identical.

import { handleRenderRequest, isRenderWorkerRequest, type RenderWorkerReply } from "./render-worker-protocol"

interface WorkerScope {
    onmessage: ((ev: MessageEvent<unknown>) => void) | null
    postMessage(message: RenderWorkerReply, transfer: Transferable[]): void
}

const scope = globalThis as unknown as WorkerScope

scope.onmessage = (ev) => {
    const req = ev.data
    if (!isRenderWorkerRequest(req)) return
    void handleRenderRequest(req).then((reply) => {
        scope.postMessage(reply, reply.ok ? [reply.pdf.buffer as ArrayBuffer] : [])
    })
}
