import { Party, ResponseType, type StatusReport, type TxFinalityInfo } from "@printhash/bsc"
import { describe, expect, it } from "vitest"

import { previewRenderInput, renderInputFromStatus } from "../render-input.js"
import { testContract } from "./fixtures.js"

const TX2 = "d4".repeat(32)

function finality(confirmations: number, height: number | null): TxFinalityInfo {
    return {
        txid: TX2,
        confirmations,
        finality: confirmations >= 1 ? "1conf" : "unconfirmed",
        inclusion: height === null ? null : "RELAY_ONLY",
        inclusionProblem: null,
        blockHash: null,
        height,
        blockTime: null,
    }
}

function report(status: StatusReport["status"], over: Partial<Record<keyof StatusReport, unknown>> = {}): StatusReport {
    const contract = testContract()
    return {
        status,
        id: "a1".repeat(32),
        role: Party.Counterparty,
        markerCheck: "MATCH",
        contract,
        tx1: null,
        tx2: null,
        tx1Finality: null,
        tx2Finality: null,
        inclusion1: null,
        inclusion2: null,
        provisional: true,
        warnings: [],
        ...over,
    } as unknown as StatusReport
}

describe("RenderInput builders (SPEC §9.2)", () => {
    it("preview: PREVIEW mode, no txids, no response", () => {
        const c = testContract()
        expect(previewRenderInput(c)).toEqual({
            contract: c,
            response: null,
            txid1: null,
            txid2: null,
            h2: null,
            inclusion2: null,
            mode: "PREVIEW",
        })
    })

    it("derives the mode from the status and includes only on-chain answers", () => {
        const response = { type: ResponseType.Accept } as unknown
        const executed = renderInputFromStatus(
            report("EXECUTED", { response, txid2: TX2, tx2: finality(1, 120), inclusion2: "RELAY_ONLY" }),
        )
        expect(executed).toMatchObject({
            mode: "EXECUTED",
            txid1: "a1".repeat(32),
            txid2: TX2,
            h2: 120,
            inclusion2: "RELAY_ONLY",
        })
        expect(executed?.response).toBe(response)

        const unconfirmed = renderInputFromStatus(report("EXECUTED", { response, txid2: TX2, tx2: finality(0, null) }))
        expect(unconfirmed?.mode).toBe("EXECUTED") // ブロックを待たずに締結
        expect(unconfirmed?.h2).toBeNull()

        const submitted = renderInputFromStatus(report("SUBMITTED", { response, txid2: TX2 }))
        expect(submitted).toMatchObject({ mode: "SUBMITTED", response: null, txid2: null })

        expect(renderInputFromStatus(report("PENDING"))?.mode).toBe("PENDING")
        expect(renderInputFromStatus(report("INVALID_RESPONSE"))).toMatchObject({ mode: "INVALID", response: null })
        expect(renderInputFromStatus(report("NOT_A_PARTY", { contract: undefined }))).toBeNull()
        expect(renderInputFromStatus(report("INVALID", { contract: undefined }))).toBeNull()
    })
})
