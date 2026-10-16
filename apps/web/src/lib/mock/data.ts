/*
 * UI を確かめるためのモックのデータ。暗号処理とチェーンとの通信はまだ実装しない。
 * 値の形だけを本物に合わせている。鍵はどれも実在しない testnet 風の文字列。
 */

export type MockKey = {
    wif: string
    pub: string
    fp: string
    fpLong: string
}

export const myKey: MockKey = {
    wif: "cTdemoPrintHashKeyOnlyForUiPreviewNotARealWifXXXXXXXX",
    pub: "02a7f3c1d9e84b2f6a0c5e7d913b48f2c6e0a9d7b3f1e5c8a2d4b6f0e9c7a1b3d5",
    fp: "A7F3·C1D9",
    fpLong: "A7F3 C1D9 E84B 2F6A 0C5E 7D91 3B48 F2C6",
}

export const counterpartyKey: MockKey = {
    wif: "",
    pub: "03e1b9d4c7a26f08e5d3b1a9c74f2e6d0b8a5c3e1f7d9b2a4c6e8f0a1d3b5c7e9f",
    fp: "E1B9·D4C7",
    fpLong: "E1B9 D4C7 A26F 08E5 D3B1 A9C7 4F2E 6D0B",
}

export type ContractStatus =
    | "PENDING"
    | "SUBMITTED"
    | "EXECUTED"
    | "EXPIRED"
    | "LATE_ACCEPT"
    | "DECLINED"
    | "CANCELLED"
    | "INVALID_RESPONSE"
    | "INVALID"
    | "NOT_FOUND"
    | "NOT_A_PARTY"
    | "NOT_A_CONTRACT"
    | "UNAVAILABLE"
    | "BAD_ID"

export type Role = "issuer" | "counterparty"

export type ContractSummary = {
    txid: string
    title: string
    role: Role
    status: ContractStatus
    confirmations: number
    updatedAt: string
}

export const contracts: ContractSummary[] = [
    {
        txid: "9f2c4e1a7b3d5f6081c2e4a6b8d0f1e3c5a7b9d1f3e5c7a9b1d3f5e7c9a1b3d5",
        title: "業務委託契約書（2026 年度 Web 制作）",
        role: "issuer",
        status: "PENDING",
        confirmations: 3,
        updatedAt: "2026-10-16T11:42:00+09:00",
    },
    {
        txid: "4b8e0d2f6a1c3e5b7d9f0a2c4e6b8d0f2a4c6e8b0d2f4a6c8e0b2d4f6a8c0e2b",
        title: "秘密保持契約（NDA）",
        role: "counterparty",
        status: "EXECUTED",
        confirmations: 12,
        updatedAt: "2026-10-14T18:05:00+09:00",
    },
    {
        txid: "c1e3a5b7d9f1e3c5a7b9d1f3e5c7a9b1d3f5e7c9a1b3d5f7e9c1a3b5d7f9e1c3",
        title: "物品売買契約 第 3 回納品分",
        role: "issuer",
        status: "SUBMITTED",
        confirmations: 0,
        updatedAt: "2026-10-16T13:20:00+09:00",
    },
    {
        txid: "7d9f1b3d5f7a9c1e3b5d7f9a1c3e5b7d9f1a3c5e7b9d1f3a5c7e9b1d3f5a7c9e",
        title: "撮影協力に関する覚書",
        role: "counterparty",
        status: "DECLINED",
        confirmations: 8,
        updatedAt: "2026-10-09T09:12:00+09:00",
    },
    {
        txid: "2a4c6e8f0b2d4f6a8c0e2b4d6f8a0c2e4b6d8f0a2c4e6b8d0f2a4c6e8b0d2f4a",
        title: "賃貸借契約の更新合意書",
        role: "issuer",
        status: "EXPIRED",
        confirmations: 30,
        updatedAt: "2026-09-30T23:59:00+09:00",
    },
]

/* 契約書のページに描く本文のモック。文字の位置は pt 単位で、A4 は 595 x 842 */
export const sampleDocument = {
    title: "業務委託契約書",
    pages: 2,
    fileName: "業務委託契約書_2026.pdf",
    sizeBytes: 284_312,
    sha256: "3f9a6c1e8b2d4f7a0c5e9b1d3f6a8c2e4b7d9f0a1c3e5b7d9f2a4c6e8b0d1f3a",
    chars: 4_812,
    issuerName: "株式会社あすなろクリエイト",
    counterpartyName: "山田デザイン事務所",
    createdAt: "2026-10-16T11:40:00+09:00",
    expiry: "2026-10-31",
}

export function shortHash(value: string, head = 8, tail = 6) {
    if (value.length <= head + tail + 1) return value
    return `${value.slice(0, head)}…${value.slice(-tail)}`
}

/* 契約書のページに置く欄のモック。位置と大きさはページに対する割合で、0〜1 */
export type SheetField = {
    id: string
    kind: "signature" | "text" | "date" | "stamp"
    assignee: "issuer" | "counterparty"
    label: string
    page: number
    x: number
    y: number
    w: number
    h: number
    required: boolean
    filled?: boolean
    value?: string
}

export const sampleFields: SheetField[] = [
    {
        id: "f1",
        kind: "signature",
        assignee: "issuer",
        label: "委託者署名",
        page: 2,
        x: 0.1,
        y: 0.78,
        w: 0.34,
        h: 0.07,
        required: true,
    },
    {
        id: "f2",
        kind: "date",
        assignee: "issuer",
        label: "日付",
        page: 2,
        x: 0.1,
        y: 0.87,
        w: 0.2,
        h: 0.035,
        required: true,
    },
    {
        id: "f3",
        kind: "text",
        assignee: "counterparty",
        label: "住所",
        page: 2,
        x: 0.56,
        y: 0.7,
        w: 0.34,
        h: 0.035,
        required: false,
    },
    {
        id: "f4",
        kind: "signature",
        assignee: "counterparty",
        label: "受託者署名",
        page: 2,
        x: 0.56,
        y: 0.78,
        w: 0.34,
        h: 0.07,
        required: true,
    },
    {
        id: "f5",
        kind: "stamp",
        assignee: "counterparty",
        label: "印影",
        page: 2,
        x: 0.78,
        y: 0.87,
        w: 0.1,
        h: 0.07,
        required: false,
    },
]
