/*
 * 文字の記入値が最終の大きさで欄に収まるかを測る（SPEC §9.2「収まらない値を受け付けない」）。
 * 同梱のフォントの幅で測るので、読み終えるまで fits は null
 */

import type { TextFitFn } from "./contract/fill-input.js"
import { getBundledFont } from "./contract-render.js"

export class TextFit {
    fits = $state.raw<TextFitFn | null>(null)
    error = $state(false)

    /* 部品の初期化の中で作る */
    constructor() {
        $effect(() => {
            let cancelled = false
            void this.#load(() => cancelled)
            return () => {
                cancelled = true
            }
        })
    }

    async #load(cancelled: () => boolean): Promise<void> {
        try {
            const font = await getBundledFont()
            const { openFontMetrics, layoutTextFill } = await import("@printhash/pdf")
            const metrics = openFontMetrics(font)
            if (cancelled()) return
            const widthOf = (text: string, size: number) => metrics.widthOfTextAtSize(text, size)
            this.fits = (field, value) => layoutTextFill(widthOf, field, value).fits
        } catch {
            if (!cancelled()) this.error = true
        }
    }
}
