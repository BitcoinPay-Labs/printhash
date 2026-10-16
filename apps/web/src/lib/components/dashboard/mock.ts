/* ダッシュボードだけで使うモック。状態の名前と、.bsc を開いた結果の見本を置く */

export type DashboardState =
    | "normal"
    | "empty"
    | "refreshing"
    | "refresh-done"
    | "warn-unreadable"
    | "warn-invalid-entries"
    | "warn-storage"
    | "warn-quota-trimmed"
    | "warn-quota"
    | "warn-session-ended"
    | "bsc-opening"
    | "bsc-confirmed"
    | "bsc-mismatch"
    | "bsc-too-large"
    | "relay-down"
    | "woc-fallback"

export type IndexWarning =
    | "UNREADABLE"
    | "INVALID_ENTRIES"
    | "STORAGE_UNAVAILABLE"
    | "QUOTA_TRIMMED"
    | "QUOTA"
    | "SESSION_ENDED"

export const warningByState: Partial<Record<DashboardState, IndexWarning>> = {
    "warn-unreadable": "UNREADABLE",
    "warn-invalid-entries": "INVALID_ENTRIES",
    "warn-storage": "STORAGE_UNAVAILABLE",
    "warn-quota-trimmed": "QUOTA_TRIMMED",
    "warn-quota": "QUOTA",
    "warn-session-ended": "SESSION_ENDED",
}

export type BscView =
    | { kind: "idle" }
    | { kind: "opening"; fileName: string }
    | { kind: "tooLarge" }
    | { kind: "confirmed"; fileName: string }
    | { kind: "mismatch"; fileName: string }

/* 1 MB を超えるファイルは .bsc として扱わない。本物の上限に合わせた見せ方だけを用意する */
export const BSC_MAX_BYTES = 1_000_000

export const bscFileName = "service-agreement-2026.bsc"

export type RefreshView = { kind: "idle" } | { kind: "running"; done: number } | { kind: "done" }
