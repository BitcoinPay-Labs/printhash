/*
 * /new のメモリの中の状態（SPEC §8.2「下書きはメモリのみ」）。下書き、用意した送信（K と N を持つ）、最後に作った結果。
 * 保存しない。ログアウトと別の鍵で消す。
 * 「署名して送信」はタブで 1 つだけ（§7.1）。sending を部品ではなくここに置き、ステップを行き来しても 2 つ目の Tx1 を作らない。
 * 最初に押した時点から下書きを固める。見せたものが署名するもの
 */
import type { IndexReadWarning, IndexWriteWarning } from "#lib/local-index.js"
import { onSessionCleared } from "#lib/session.js"
import { createStore, type Store } from "#lib/store.js"
import { type Draft, EMPTY_DRAFT } from "./draft.js"
import { INITIAL_SEND_STATE, isLocked, type SendError, type SendStage, type SendState } from "./submit-contract.js"

export interface DoneInfo {
    readonly txid: string
    readonly title: string
    /* 索引に書けなかったときの警告。契約そのものはできている */
    readonly indexWarning: IndexReadWarning | IndexWriteWarning | null
    readonly clockSkewSeconds?: number | null
}

export interface NewContractState {
    readonly ownerPubHex: string | null
    readonly draft: Draft
    readonly send: SendState
    readonly done: DoneInfo | null
    /* /new で見た ?to=。相手の欄が空なら入れる */
    readonly prefillTo: string | null
    /* 確認を最初に作ったときに決めた META.createdAt */
    readonly createdAt: number | null
    /* 送信中の段。押した瞬間、予約の前に入れる */
    readonly sending: SendStage | null
    readonly sendError: SendError | null
    readonly clockSkewSeconds: number | null
}

export const INITIAL_NEW_CONTRACT_STATE: NewContractState = {
    ownerPubHex: null,
    draft: EMPTY_DRAFT,
    send: INITIAL_SEND_STATE,
    done: null,
    prefillTo: null,
    createdAt: null,
    sending: null,
    sendError: null,
    clockSkewSeconds: null,
}

export const newContractStore: Store<NewContractState> = createStore<NewContractState>(INITIAL_NEW_CONTRACT_STATE)

if (typeof window !== "undefined") {
    onSessionCleared(() => newContractStore.setState(INITIAL_NEW_CONTRACT_STATE))
}

function patch(p: Partial<NewContractState>): void {
    newContractStore.setState({ ...newContractStore.getState(), ...p })
}

/* ログイン中の鍵に結び付ける。別の鍵なら最初から */
export function ensureOwner(pubHex: string): void {
    const s = newContractStore.getState()
    if (s.ownerPubHex !== pubHex) newContractStore.setState({ ...INITIAL_NEW_CONTRACT_STATE, ownerPubHex: pubHex })
}

export function isDraftFrozen(s: NewContractState): boolean {
    return s.sending !== null || isLocked(s.send)
}

/* 固めているあいだは何もしない */
export function updateDraft(fn: (d: Draft) => Draft): void {
    const s = newContractStore.getState()
    if (isDraftFrozen(s)) return
    const next = fn(s.draft)
    if (next !== s.draft) newContractStore.setState({ ...s, draft: next, createdAt: null, sendError: null })
}

/* 送信の枠を同じ手番で確かめて取る。もう送っていれば false */
export function beginSend(): boolean {
    const s = newContractStore.getState()
    if (s.sending !== null) return false
    newContractStore.setState({ ...s, sending: "reserve", sendError: null })
    return true
}

export function setSendStage(stage: SendStage): void {
    const s = newContractStore.getState()
    if (s.sending !== null && s.sending !== stage) newContractStore.setState({ ...s, sending: stage })
}

export function endSend(): void {
    const s = newContractStore.getState()
    if (s.sending !== null) newContractStore.setState({ ...s, sending: null })
}

export function failSend(send: SendState, error: SendError, clockSkewSeconds: number | null): void {
    patch({ send, sendError: error, clockSkewSeconds })
}

export function setSendState(send: SendState): void {
    patch({ send })
}

export function setCreatedAt(createdAt: number): void {
    patch({ createdAt })
}

export function setPrefillTo(to: string | null): void {
    patch({ prefillTo: to })
}

/* 下書きを捨てて最初から。持ち主と ?to= は残す。送信中はしない */
export function discardDraft(): void {
    const s = newContractStore.getState()
    if (s.sending !== null) return
    newContractStore.setState({ ...INITIAL_NEW_CONTRACT_STATE, ownerPubHex: s.ownerPubHex, prefillTo: s.prefillTo })
}

/* 検証した POST のあと、下書き（と K、N）を捨てて結果だけを残す */
export function finishCreation(done: DoneInfo): void {
    const s = newContractStore.getState()
    newContractStore.setState({
        ...INITIAL_NEW_CONTRACT_STATE,
        ownerPubHex: s.ownerPubHex,
        done,
        clockSkewSeconds: done.clockSkewSeconds ?? null,
    })
}

export function clearDone(): void {
    const s = newContractStore.getState()
    if (s.done !== null) newContractStore.setState({ ...s, done: null })
}

export function resetNewContractForTests(): void {
    newContractStore.setState(INITIAL_NEW_CONTRACT_STATE)
}
