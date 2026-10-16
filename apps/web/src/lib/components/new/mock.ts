/*
 * 新規契約ウィザードだけで使うモック。ステップの並びと、ステップごとに切り替えられる状態を決める。
 * 暗号処理と PDF の変換はしないので、値は見た目を確かめるための固定値にしている。
 */
import { contracts, type SheetField, sampleFields } from "#lib/mock/data.js"

export const stepKeys = ["upload", "party", "fields", "sign", "review", "done"] as const
export type StepKey = (typeof stepKeys)[number]

/* A4 の大きさ。欄の位置を pt で見せるときに使う */
export const PAGE_W = 595
export const PAGE_H = 842

/* 自分の欄を 1 つ足し、テキストと日付の記入も確かめられるようにする */
export const draftFields: SheetField[] = [
    ...sampleFields,
    {
        id: "f6",
        kind: "text",
        assignee: "issuer",
        label: "Client name",
        page: 2,
        x: 0.1,
        y: 0.7,
        w: 0.34,
        h: 0.035,
        required: false,
    },
]

export const draftTxid = contracts[0]?.txid ?? ""

/* 状態の一覧。StatePicker は本番の機能ではないので、ラベルは日本語に固定する */
export const stepStates: Record<StepKey, { value: string }[]> = {
    upload: [
        { value: "empty" },
        { value: "reading" },
        { value: "converting" },
        { value: "ready" },
        { value: "warnings" },
        { value: "onlyPdf" },
        { value: "tooLarge" },
        { value: "password" },
        { value: "tooManyRuns" },
        { value: "tooComplex" },
    ],
    party: [
        { value: "empty" },
        { value: "filled" },
        { value: "address" },
        { value: "wif" },
        { value: "self" },
        { value: "invalid" },
        { value: "expirySoon" },
        { value: "expiryPast" },
    ],
    fields: [{ value: "empty" }, { value: "placed" }, { value: "selected" }, { value: "problems" }],
    sign: [{ value: "empty" }, { value: "partial" }, { value: "done" }, { value: "tooMany" }],
    review: [
        { value: "normal" },
        { value: "sending" },
        { value: "locked" },
        { value: "over" },
        { value: "network" },
        { value: "conflict" },
        { value: "rateLimited" },
        { value: "expired" },
        { value: "clockSkew" },
    ],
    done: [{ value: "default" }],
}

/* 端末の時刻で YYYY-MM-DD を作る。期限の入力欄の値に合わせる */
export function localIsoDate(offsetDays = 0) {
    const date = new Date()
    date.setDate(date.getDate() + offsetDays)
    const y = date.getFullYear()
    const m = String(date.getMonth() + 1).padStart(2, "0")
    const d = String(date.getDate()).padStart(2, "0")
    return `${y}-${m}-${d}`
}

/* 署名のモックの線。正規化した座標で、記入済みの状態の見本に使う */
export function sampleStrokes(): [number, number][][] {
    const first: [number, number][] = []
    for (let i = 0; i <= 40; i += 1) {
        const t = i / 40
        first.push([0.08 + t * 0.5, 0.55 - Math.sin(t * Math.PI * 3) * 0.25 * (1 - t * 0.4)])
    }
    const second: [number, number][] = []
    for (let i = 0; i <= 30; i += 1) {
        const t = i / 30
        second.push([0.55 + t * 0.37, 0.6 - Math.sin(t * Math.PI * 2) * 0.18 + t * 0.05])
    }
    return [first, second]
}
