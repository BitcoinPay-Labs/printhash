/* 部品で共有するクラス。色と形はトークンから取り、ここでは組み合わせだけを決める */

export type ButtonVariant = "primary" | "commit" | "secondary" | "ghost" | "danger"
export type ButtonSize = "sm" | "md" | "lg"

/* BI に従い、ボタンはピル型にする。正方形のボタンは円になる */
const buttonBase =
    "inline-flex select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-full font-medium tracking-[-0.01em] transition-[background-color,border-color,color,transform,box-shadow] duration-150 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40 aria-disabled:pointer-events-none aria-disabled:opacity-40"

const buttonVariants: Record<ButtonVariant, string> = {
    /* 通常の主操作。K100 の塗りに K2 の文字 */
    primary: "bg-ink text-paper hover:bg-ink-2",
    /* 署名と送信のように取り消せない操作。主操作と同じ塗りにし、押す前の確認で区別する */
    commit: "bg-ink text-paper shadow-[0_0_0_3px_var(--rule)] hover:bg-ink-2",
    secondary: "bg-raised text-ink shadow-1 hover:bg-surface",
    ghost: "text-ink-2 hover:bg-hover hover:text-ink",
    /* BI に従い、エラーの色は線と文字だけに使い、面は塗らない */
    danger: "border border-danger text-ink hover:bg-hover",
}

const buttonSizes: Record<ButtonSize, string> = {
    sm: "h-7 px-3 text-[12.5px]",
    md: "h-9 px-4 text-[13px]",
    lg: "h-11 px-5 text-[14px]",
}

export function buttonClass(variant: ButtonVariant = "primary", size: ButtonSize = "md", extra = "") {
    return `${buttonBase} ${buttonVariants[variant]} ${buttonSizes[size]} ${extra}`
}

export type Tone = "neutral" | "ok" | "warn" | "danger" | "info" | "strong"

/* 状態は面を塗らず、印の色だけで示す。文字は常に K100。印は Badge と Notice が描く */
export const toneMark: Record<Tone, string> = {
    neutral: "text-ink-3",
    ok: "text-ok",
    warn: "text-warn",
    danger: "text-danger",
    info: "text-ink",
    strong: "text-ink",
}

export const toneClass: Record<Tone, string> = {
    neutral: "border-rule-strong text-ink",
    ok: "border-ok text-ink",
    warn: "border-rule-strong text-ink",
    danger: "border-danger text-ink",
    info: "border-rule-strong text-ink",
    strong: "border-ink text-ink",
}

export const inputClass =
    "h-10 w-full rounded-md border border-control bg-raised px-3 text-[14px] text-ink placeholder:text-ink-3 transition-[border-color,box-shadow] focus:border-ink focus:outline-none focus:shadow-[0_0_0_3px_var(--rule)] aria-invalid:border-danger"

/* 文字だけの小さな操作。コピーや共有に使う */
export const textActionClass =
    "inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] font-medium text-ink-2 transition-colors hover:bg-hover hover:text-ink"

export const eyebrowClass = "font-mono text-[11px] text-ink-3 tabular-nums"
export const pageTitleClass = "text-[21px] font-semibold leading-snug tracking-[-0.02em]"
export const sectionTitleClass = "text-[13px] font-semibold text-ink"
export const cardClass = "rounded-lg bg-raised shadow-1"
