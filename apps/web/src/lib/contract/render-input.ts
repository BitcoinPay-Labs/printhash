/*
 * RenderInput を作る（SPEC §9.2）。モードは §6 の状態から renderModeFor で決め、
 * 契約、チェーン上の応答、確定の事実だけを使う。今の時刻や見ている人は使わない
 */
import { type ContractPlain, type RenderInput, renderModeFor, type StatusReport } from "@printhash/bsc"

/* /new の確認。署名する文書のバイトそのものに PREVIEW の透かし、重ね描きなし */
export function previewRenderInput(contract: ContractPlain): RenderInput {
    return { contract, response: null, txid1: null, txid2: null, h2: null, inclusion2: null, mode: "PREVIEW" }
}

/*
 * 判定の結果からの RenderInput。描けない状態なら null。応答はチェーン上の答え（終わった状態）のときだけ含め、
 * まだ見えていない手元の応答（SUBMITTED）は描かない
 */
export function renderInputFromStatus(report: StatusReport): RenderInput | null {
    const mode = renderModeFor(report)
    if (mode === null || report.contract === undefined || report.id === null) return null
    const onChainAnswer =
        report.status === "EXECUTED" ||
        report.status === "LATE_ACCEPT" ||
        report.status === "DECLINED" ||
        report.status === "CANCELLED"
    const response = onChainAnswer ? (report.response ?? null) : null
    return {
        contract: report.contract,
        response,
        txid1: report.id,
        txid2: response !== null ? (report.txid2 ?? null) : null,
        h2: response !== null ? (report.tx2?.height ?? null) : null,
        inclusion2: response !== null ? report.inclusion2 : null,
        mode,
    }
}
