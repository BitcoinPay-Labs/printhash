/* 欄の配置の幾何（SPEC §3.8 の対応、欄の幅と高さは 40 q 以上） */
import {
    FIELD_MIN_WH_Q,
    type FieldRectQ,
    FieldType,
    fieldRectFromPercent,
    type Page,
    type PercentRect,
} from "@printhash/bsc"

export type { PercentRect }

/* §3.8 の丸めのあとも 40 q 以上になる、% の最小の幅と高さ。x と右端を別々に丸めるので 1 q 足す */
export function minPercentForPage(page: Page): { readonly minWPct: number; readonly minHPct: number } {
    return {
        minWPct: Math.min(100, ((FIELD_MIN_WH_Q + 1) / page.w_q) * 100),
        minHPct: Math.min(100, ((FIELD_MIN_WH_Q + 1) / page.h_q) * 100),
    }
}

function clamp(v: number, lo: number, hi: number): number {
    return Math.max(lo, Math.min(hi, v))
}

export function clampPercentRect(rect: PercentRect, page: Page): PercentRect {
    const { minWPct, minHPct } = minPercentForPage(page)
    const widthPct = clamp(rect.widthPct, minWPct, 100)
    const heightPct = clamp(rect.heightPct, minHPct, 100)
    return {
        xPct: clamp(rect.xPct, 0, 100 - widthPct),
        yPct: clamp(rect.yPct, 0, 100 - heightPct),
        widthPct,
        heightPct,
    }
}

/* §3.8 と §3.13 規則 6 を満たせば q の矩形、満たさなければ null */
export function fieldRectIfValid(page: Page, rect: PercentRect): FieldRectQ | null {
    const q = fieldRectFromPercent(page, rect)
    if (q.w_q < FIELD_MIN_WH_Q || q.h_q < FIELD_MIN_WH_Q) return null
    if (q.x_q < 0 || q.y_q < 0 || q.x_q + q.w_q > page.w_q || q.y_q + q.h_q > page.h_q) return null
    return q
}

/* 新しい欄の大きさ（pt） */
export const DEFAULT_FIELD_SIZE_PT: Readonly<Record<FieldType, { readonly w: number; readonly h: number }>> = {
    [FieldType.Signature]: { w: 180, h: 48 },
    [FieldType.Stamp]: { w: 56, h: 56 },
    [FieldType.Text]: { w: 160, h: 22 },
    [FieldType.Date]: { w: 96, h: 22 },
}

/* 押した位置を中心にした新しい欄（%、左上が原点） */
export function newFieldRect(page: Page, type: FieldType, xPct: number, yPct: number): PercentRect {
    const size = DEFAULT_FIELD_SIZE_PT[type]
    const widthPct = ((size.w * 10) / page.w_q) * 100
    const heightPct = ((size.h * 10) / page.h_q) * 100
    return clampPercentRect({ xPct: xPct - widthPct / 2, yPct: yPct - heightPct / 2, widthPct, heightPct }, page)
}

/* キーボードでの移動と大きさの変更。矢印で 0.5 %（Shift で 5 %）、Alt と矢印で幅と高さ。ほかのキーでは null */
export function keyboardRect(
    rect: PercentRect,
    key: string,
    shift: boolean,
    alt: boolean,
    minWPct: number,
    minHPct: number,
): PercentRect | null {
    const step = shift ? 5 : 0.5
    let dx = 0
    let dy = 0
    switch (key) {
        case "ArrowLeft":
            dx = -step
            break
        case "ArrowRight":
            dx = step
            break
        case "ArrowUp":
            dy = -step
            break
        case "ArrowDown":
            dy = step
            break
        default:
            return null
    }
    if (alt) {
        const widthPct = clamp(rect.widthPct + dx, Math.min(minWPct, 100), 100 - rect.xPct)
        const heightPct = clamp(rect.heightPct + dy, Math.min(minHPct, 100), 100 - rect.yPct)
        return { ...rect, widthPct, heightPct }
    }
    return {
        ...rect,
        xPct: clamp(rect.xPct + dx, 0, Math.max(0, 100 - rect.widthPct)),
        yPct: clamp(rect.yPct + dy, 0, Math.max(0, 100 - rect.heightPct)),
    }
}
