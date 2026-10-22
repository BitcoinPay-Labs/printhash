import type { ResponseType } from "@printhash/bsc"

export type DialogKind = "accept" | "decline" | "cancel"

/* 応答の欄の上に出す知らせ */
export type ContractNotice =
    | { readonly kind: "sent"; readonly type: ResponseType }
    | {
          readonly kind: "text"
          readonly tone: "warn" | "danger"
          readonly text: string
          readonly mayStillApply?: boolean
      }
