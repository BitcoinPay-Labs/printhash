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
export const stepStates: Record<StepKey, { value: string; label: string }[]> = {
    upload: [
        { value: "empty", label: "未選択" },
        { value: "reading", label: "読み込み中" },
        { value: "converting", label: "変換中" },
        { value: "ready", label: "変換済み（問題なし）" },
        { value: "warnings", label: "変換済み（警告あり）" },
        { value: "onlyPdf", label: "エラー: PDF 以外" },
        { value: "tooLarge", label: "エラー: 大きすぎる" },
        { value: "password", label: "エラー: パスワード付き" },
        { value: "tooManyRuns", label: "エラー: 文字量が多すぎる" },
        { value: "tooComplex", label: "エラー: 複雑すぎる" },
    ],
    party: [
        { value: "empty", label: "未入力" },
        { value: "filled", label: "入力済み" },
        { value: "address", label: "エラー: アドレス" },
        { value: "wif", label: "エラー: 秘密鍵" },
        { value: "self", label: "エラー: 自分の公開鍵" },
        { value: "invalid", label: "エラー: 形式が違う" },
        { value: "expirySoon", label: "期限が 1 日以内" },
        { value: "expiryPast", label: "エラー: 期限が過去" },
    ],
    fields: [
        { value: "empty", label: "欄なし" },
        { value: "placed", label: "欄あり" },
        { value: "selected", label: "欄あり・選択中" },
        { value: "problems", label: "問題あり" },
    ],
    sign: [
        { value: "empty", label: "未記入" },
        { value: "partial", label: "一部記入" },
        { value: "done", label: "記入済み" },
        { value: "tooMany", label: "エラー: 点が多すぎる" },
    ],
    review: [
        { value: "normal", label: "通常" },
        { value: "sending", label: "送信中" },
        { value: "locked", label: "送信結果不明のロック" },
        { value: "over", label: "サイズ超過" },
        { value: "network", label: "エラー: 通信" },
        { value: "conflict", label: "エラー: 予約の競合" },
        { value: "rateLimited", label: "エラー: 要求が多すぎる" },
        { value: "expired", label: "エラー: 予約の期限切れ" },
        { value: "clockSkew", label: "端末の時計のずれ" },
    ],
    done: [{ value: "default", label: "完了" }],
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
