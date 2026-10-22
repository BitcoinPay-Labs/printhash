// Work estimate of a render (UI policy, not part of SPEC §9.2).
//
// On-chain data is untrusted (SPEC §10): a Doc that passes every §3 limit
// (200 000 runs, ContractPlain ≤ 8 MiB) still compresses to a tiny payload
// and can take minutes to lay out. The viewer checks the estimate before it
// starts an automatic render and, above the budget, asks first ("render
// anyway") while the 全文 view stays available. The estimate never changes
// what is rendered or the render bytes — every spec-valid contract can still
// be rendered on request.

import type { Fill, RenderInput } from "@printhash/bsc"

import { scalarLength } from "./chars"

export interface RenderComplexity {
    readonly pages: number
    /** TEXT runs. */
    readonly runs: number
    /**
     * `drawText` calls for TEXT: one per horizontal / angled run, one per code
     * point of a vertical run (each vertical glyph is drawn on its own, §9.2).
     */
    readonly textDraws: number
    /** Code points laid out by fontkit (TEXT runs and text/date fills). */
    readonly codePoints: number
    readonly graphics: number
    /** Points of all signature / stamp strokes (issuer and counterparty). */
    readonly strokePoints: number
}

export interface RenderBudget {
    readonly textDraws: number
    readonly codePoints: number
    readonly graphics: number
    readonly strokePoints: number
}

/**
 * Above any of these the viewer does not render automatically. Sized so that
 * real contracts (hundreds of pages of dense text) stay below: a 500-page
 * document with ~100 runs and ~2 000 characters per page is 50 000 draws and
 * 1 000 000 code points. GRAPHICS (≤ 20 000) and strokes (≤ 2 × 131 072
 * points) are cheap; their limits equal the spec maxima and only matter for a
 * caller that passes a stricter budget.
 */
export const AUTO_RENDER_BUDGET: RenderBudget = {
    textDraws: 60_000,
    codePoints: 1_500_000,
    graphics: 20_000,
    strokePoints: 262_144,
}

function fillCost(fills: ReadonlyArray<Fill>): { codePoints: number; strokePoints: number } {
    let codePoints = 0
    let strokePoints = 0
    for (const f of fills) {
        if (f.kind === "text") codePoints += scalarLength(f.value)
        else for (const s of f.strokes) strokePoints += s.length
    }
    return { codePoints, strokePoints }
}

/** Linear-time work estimate of rendering `input` (no font, no layout). */
export function renderComplexity(input: RenderInput): RenderComplexity {
    const { doc } = input.contract
    let textDraws = 0
    let codePoints = 0
    for (const run of doc.text) {
        const n = scalarLength(run.text)
        codePoints += n
        textDraws += run.orientation.kind === "vertical" ? n : 1
    }
    const issuer = fillCost(doc.fills)
    const counterparty = fillCost(input.response ? input.response.fills : [])
    return {
        pages: doc.pages.length,
        runs: doc.text.length,
        textDraws,
        codePoints: codePoints + issuer.codePoints + counterparty.codePoints,
        graphics: doc.graphics.length,
        strokePoints: issuer.strokePoints + counterparty.strokePoints,
    }
}

/** True when any figure of `c` is above `budget` (default {@link AUTO_RENDER_BUDGET}). */
export function exceedsRenderBudget(c: RenderComplexity, budget: RenderBudget = AUTO_RENDER_BUDGET): boolean {
    return (
        c.textDraws > budget.textDraws ||
        c.codePoints > budget.codePoints ||
        c.graphics > budget.graphics ||
        c.strokePoints > budget.strokePoints
    )
}
