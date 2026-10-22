/*
 * RenderInput を PDF にする（フォント → 描画）。新しい入力が来たら前の描画をワーカーごと止めて捨てる。
 * 自動の上限（AUTO_RENDER_BUDGET と 60 秒）を超える契約は描かず、利用者が「それでも描画」を選んだときだけ上限なしで描く。
 * チェーン上のデータは信用しない（SPEC §10）ため
 */
import type { RenderInput } from "@printhash/bsc"
import { exceedsRenderBudget, renderComplexity } from "@printhash/pdf"
import { type ContractRenderError, classifyRenderError, getBundledFont, renderContract } from "./contract-render.js"
import type { Messages } from "./i18n/types.js"

export type RenderStage = "idle" | "font" | "render" | "done" | "error" | "over-budget"

export class RenderedContract {
    stage = $state<RenderStage>("idle")
    pdf = $state.raw<Uint8Array | null>(null)
    error = $state.raw<ContractRenderError | null>(null)
    /* 上限なしで描いている途中か */
    forcedRunning = $state(false)
    #force = $state.raw<{ input: RenderInput; n: number } | null>(null)
    #ctrl: AbortController | null = null

    /* 部品の初期化の中で作る */
    constructor(input: () => RenderInput | null) {
        $effect(() => {
            const current = input()
            const force = this.#force
            return this.#run(current, force !== null && force.input === current)
        })
    }

    #run(input: RenderInput | null, forced: boolean): () => void {
        this.pdf = null
        this.error = null
        this.forcedRunning = false
        if (input === null) {
            this.stage = "idle"
            return () => {}
        }
        if (!forced && exceedsRenderBudget(renderComplexity(input))) {
            this.stage = "over-budget"
            return () => {}
        }
        const ctrl = new AbortController()
        this.#ctrl = ctrl
        this.forcedRunning = forced
        let disposed = false
        this.stage = "font"
        void (async () => {
            try {
                const font = await getBundledFont()
                if (disposed || ctrl.signal.aborted) return
                this.stage = "render"
                // 段の表示を先に描かせてから重い描画に入る
                await new Promise((r) => setTimeout(r, 0))
                if (disposed || ctrl.signal.aborted) return
                const pdf = await renderContract(input, font, {
                    signal: ctrl.signal,
                    omitAwaitingBlockWatermark: true,
                    ...(forced ? { timeoutMs: 0 } : {}),
                })
                if (disposed || ctrl.signal.aborted) return
                this.pdf = pdf
                this.stage = "done"
                this.forcedRunning = false
            } catch (e) {
                if (disposed || ctrl.signal.aborted) return
                this.error = classifyRenderError(e)
                this.stage = "error"
                this.forcedRunning = false
            }
        })()
        return () => {
            disposed = true
            ctrl.abort()
        }
    }

    /* 上限なしで描く。止めたあとも、時間切れのあとも押せる */
    renderAnyway(input: RenderInput): void {
        const f = this.#force
        this.#force = { input, n: f !== null && f.input === input ? f.n + 1 : 1 }
    }

    cancel(): void {
        if (!this.forcedRunning || this.#ctrl === null) return
        this.#ctrl.abort()
        this.forcedRunning = false
        this.stage = "error"
        this.error = { kind: "cancelled" }
    }
}

export function renderErrorText(t: Messages, e: ContractRenderError): string {
    switch (e.kind) {
        case "timeout":
            return t.pdf.timeout
        case "render-timeout":
            return t.pdf.renderTimeout(Math.round((e.timeoutMs ?? 60_000) / 1000))
        case "cancelled":
            return t.pdf.renderCancelled
        case "font":
            return t.pdf.fontFetch
        case "font-integrity":
            return t.pdf.fontIntegrity
        case "input":
            return e.code !== undefined && e.code in t.pdf.renderErrors
                ? t.pdf.renderErrors[e.code as keyof Messages["pdf"]["renderErrors"]]
                : t.pdf.renderFailed
        case "render":
            return t.pdf.renderFailed
    }
}
