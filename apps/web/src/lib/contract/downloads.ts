/* 契約の PDF と .bsc を保存する。PDF は押したときに描画する */
import { makeBscFromStatus, type RenderInput, type StatusReport } from "@printhash/bsc"
import { downloadablePdf, renderContract } from "#lib/contract-render.js"
import { contractFileName, type DownloadMethod, downloadBytes, MIME_BSC, MIME_PDF } from "#lib/download.js"

/* 画面に出した PDF があればそれを使い、記録を確かめられなかった締結だけ透かし付きで描き直す */
export async function saveContractPdf(
    input: RenderInput,
    title: string,
    txid: string | null,
    screenPdf: Uint8Array | null = null,
): Promise<DownloadMethod> {
    const bytes = (await downloadablePdf(input, screenPdf)) ?? (await renderContract(input))
    return downloadBytes(bytes, contractFileName(title, txid, "pdf"), MIME_PDF)
}

/* SPEC §9.3 の .bsc。復号できた判定の結果から作る */
export async function saveContractBsc(report: StatusReport): Promise<DownloadMethod> {
    const r = makeBscFromStatus(report)
    if (!r.ok) return "failed"
    const title = report.contract?.doc.meta.title ?? ""
    return downloadBytes(r.value, contractFileName(title, report.id, "bsc"), MIME_BSC)
}
