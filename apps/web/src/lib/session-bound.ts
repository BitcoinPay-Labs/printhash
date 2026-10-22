/*
 * 始めたセッションに縛ったチェーンの読み取り（SPEC §1.1）。
 * セッションが終わったら、以降の読み取りと途中で返ってきた答えをエラーに差し替える。
 * determineStatus が UNAVAILABLE で止まり、古い鍵でそれ以上復号しないようにするため
 */
import type {
    ChainError,
    ChainReader,
    ChainResult,
    HeaderInfo,
    SpentInfo,
    TscProof,
    TxStatusInfo,
} from "@printhash/bsc"
import { isSessionCurrent, type SessionCapture } from "./session.js"

const SESSION_ENDED_ERROR: ChainError = { code: "NETWORK", message: "the session ended", source: "relay" }

export class SessionBoundReader implements ChainReader {
    constructor(
        private readonly inner: ChainReader,
        private readonly session: SessionCapture | null,
    ) {}

    get fallbackUsed(): boolean {
        return (this.inner as { fallbackUsed?: unknown }).fallbackUsed === true
    }

    get budgetMs(): number | undefined {
        const b = (this.inner as { budgetMs?: unknown }).budgetMs
        return typeof b === "number" ? b : undefined
    }

    get live(): boolean {
        return isSessionCurrent(this.session)
    }

    private async call<T>(f: () => Promise<ChainResult<T>>): Promise<ChainResult<T>> {
        if (!this.live) return { ok: false, error: SESSION_ENDED_ERROR }
        const r = await f()
        return this.live ? r : { ok: false, error: SESSION_ENDED_ERROR }
    }

    getTx(txid: string): Promise<ChainResult<Uint8Array>> {
        return this.call(() => this.inner.getTx(txid))
    }

    getSpent(txid: string, vout: number): Promise<ChainResult<SpentInfo>> {
        return this.call(() => this.inner.getSpent(txid, vout))
    }

    getTxStatus(txid: string): Promise<ChainResult<TxStatusInfo>> {
        return this.call(() => this.inner.getTxStatus(txid))
    }

    getProof(txid: string, blockHashHint?: string | null): Promise<ChainResult<TscProof>> {
        return this.call(() => this.inner.getProof(txid, blockHashHint))
    }

    getHeader(hash: string): Promise<ChainResult<HeaderInfo>> {
        return this.call(() => this.inner.getHeader(hash))
    }
}
