import type { Stroke } from "@printhash/bsc"

/* 紙の上の欄の見た目に要るもの。位置は呼び出し側が決める */
export type SheetFieldData = {
    kind: "signature" | "stamp" | "text" | "date"
    assignee: "issuer" | "counterparty"
    label: string
    required: boolean
    filled?: boolean
    value?: string
    /* 記入した署名。欄の q で、左下が原点 */
    strokes?: ReadonlyArray<Stroke>
    w_q?: number
    h_q?: number
}
