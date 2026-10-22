import {
    decodeDoc,
    encodeDoc,
    FieldType,
    fieldRectFromPercent,
    Locale,
    outpointFromTxidHex,
    Party,
    toHex,
} from "@printhash/bsc"
import { renderContractPdf } from "@printhash/pdf"
import { describe, expect, it } from "vitest"
import { fontBytes } from "#lib/contract/__tests__/fixtures.js"
import { previewRenderInput } from "#lib/contract/render-input.js"

import {
    COUNTERPARTY,
    COUNTERPARTY_SIG,
    completeDraft,
    draftPdf,
    ISSUER,
    ISSUER_SIG,
    STROKES,
} from "../../__tests__/draft-fixtures.js"
import {
    buildDocDraft,
    checkExpiry,
    checkMetaText,
    createDraftField,
    type Draft,
    defaultTitle,
    draftFieldsToDoc,
    draftPreviewContract,
    EMPTY_DRAFT,
    expiresAtOf,
    expiryFromDate,
    fieldsProblems,
    firstIncompleteStep,
    PLACEHOLDER_ANCHOR,
    parseStep,
    partyProblems,
    removeDraftField,
    resolveStep,
    sameDocExceptAnchor,
    setDraftFill,
    signProblems,
    updateDraftField,
    uploadProblems,
    withAnchor,
} from "../draft.js"

const NOW = Math.floor(new Date(2026, 9, 11, 12, 0, 0).getTime() / 1000)
const ctx = { selfPub33: ISSUER.pub33, nowSec: NOW, fits: null, hasDone: false, locked: false } as const

describe("steps", () => {
    it("parses ?step= and defaults to upload", () => {
        expect(parseStep("fields")).toBe("fields")
        expect(parseStep("done")).toBe("done")
        expect(parseStep(null)).toBe("upload")
        expect(parseStep("send")).toBe("upload")
    })

    it("redirects to upload while the draft is empty (SPEC §8.2)", () => {
        for (const s of ["party", "fields", "sign", "review"] as const)
            expect(resolveStep(s, EMPTY_DRAFT, ctx)).toBe("upload")
        expect(resolveStep("done", EMPTY_DRAFT, ctx)).toBe("upload")
    })

    it("shows done only for a finished creation", () => {
        expect(resolveStep("done", EMPTY_DRAFT, { ...ctx, hasDone: true })).toBe("done")
        // 下書きを捨てたあとの古い手順の URL も done に着く
        expect(resolveStep("review", EMPTY_DRAFT, { ...ctx, hasDone: true })).toBe("done")
        expect(resolveStep("upload", EMPTY_DRAFT, { ...ctx, hasDone: true })).toBe("upload")
    })

    it("does not skip incomplete steps but allows going back", () => {
        const d = completeDraft({ counterpartyInput: "" })
        expect(firstIncompleteStep(d, ctx)).toBe("party")
        expect(resolveStep("review", d, ctx)).toBe("party")
        expect(resolveStep("upload", d, ctx)).toBe("upload")
        const full = completeDraft()
        expect(firstIncompleteStep(full, ctx)).toBe("review")
        expect(resolveStep("review", full, ctx)).toBe("review")
        expect(resolveStep("fields", full, ctx)).toBe("fields")
    })

    it("locks the draft to the review step while a submission is pending", () => {
        const d = completeDraft()
        for (const s of ["upload", "party", "fields", "sign", "done"] as const)
            expect(resolveStep(s, d, { ...ctx, locked: true })).toBe("review")
    })

    it("requires the sign step (cannot be skipped)", () => {
        const d = completeDraft({ fills: {} })
        expect(firstIncompleteStep(d, ctx)).toBe("sign")
        expect(resolveStep("review", d, ctx)).toBe("sign")
    })
})

describe("upload step", () => {
    it("derives the default title from the file name", () => {
        expect(defaultTitle("業務委託契約書.pdf")).toBe("業務委託契約書")
        expect(defaultTitle("a.b.PDF")).toBe("a.b")
        expect(defaultTitle(".pdf")).toBe("")
        expect(defaultTitle("tab\there‮.pdf")).toBe("tab here")
        expect([...defaultTitle(`${"あ".repeat(250)}.pdf`)].length).toBe(200)
    })

    it("checks META text: sanitised, trimmed, length in scalar values", () => {
        expect(checkMetaText("  ", 1, 200)).toBe("EMPTY")
        expect(checkMetaText("", 0, 100)).toBeNull()
        expect(checkMetaText("😀".repeat(100), 0, 100)).toBeNull()
        expect(checkMetaText("😀".repeat(101), 0, 100)).toBe("TOO_LONG")
    })

    it("stops on quality errors and requires the confirmation for warnings", () => {
        expect(uploadProblems(EMPTY_DRAFT)).toEqual(["NO_PDF"])
        const errPdf = draftPdf({
            quality: { ok: false, charCount: 0, undrawableCount: 0, errors: [{ code: "E1" }], warnings: [] },
        })
        expect(uploadProblems(completeDraft({ pdf: errPdf }))).toContain("QUALITY_ERROR")
        const warnPdf = draftPdf({
            quality: { ok: true, charCount: 5, undrawableCount: 0, errors: [], warnings: [{ code: "W2", pages: [1] }] },
        })
        expect(uploadProblems(completeDraft({ pdf: warnPdf, qualityAck: false }))).toEqual(["ACK_REQUIRED"])
        expect(uploadProblems(completeDraft({ pdf: warnPdf, qualityAck: true }))).toEqual([])
        expect(uploadProblems(completeDraft({ title: " " }))).toEqual(["TITLE_EMPTY"])
        expect(uploadProblems(completeDraft({ title: "x".repeat(201) }))).toEqual(["TITLE_TOO_LONG"])
    })
})

describe("party step", () => {
    it("parses the counterparty key (§1.3) and rejects my own key", () => {
        expect(partyProblems(completeDraft(), ISSUER.pub33, NOW)).toEqual([])
        expect(
            partyProblems(
                completeDraft({ counterpartyInput: ` ${toHex(COUNTERPARTY.pub33).toUpperCase()} ` }),
                ISSUER.pub33,
                NOW,
            ),
        ).toEqual([])
        expect(partyProblems(completeDraft({ counterpartyInput: toHex(ISSUER.pub33) }), ISSUER.pub33, NOW)).toEqual([
            { kind: "counterparty", code: "SELF" },
        ])
        expect(partyProblems(completeDraft({ counterpartyInput: "" }), ISSUER.pub33, NOW)).toEqual([
            { kind: "counterparty", code: "EMPTY" },
        ])
        expect(
            partyProblems(completeDraft({ counterpartyInput: `04${"11".repeat(64)}` }), ISSUER.pub33, NOW)[0],
        ).toMatchObject({ kind: "counterparty" })
    })

    it("limits the display names to 100 characters", () => {
        expect(partyProblems(completeDraft({ issuerName: "x".repeat(101) }), ISSUER.pub33, NOW)).toEqual([
            { kind: "issuerName", code: "TOO_LONG" },
        ])
        expect(partyProblems(completeDraft({ counterpartyName: "y".repeat(101) }), ISSUER.pub33, NOW)).toEqual([
            { kind: "counterpartyName", code: "TOO_LONG" },
        ])
    })

    it("expiry: 23:59:59 local time on the chosen day, strictly after now", () => {
        const t = expiryFromDate("2026-10-11")
        expect(t).not.toBeNull()
        const d = new Date((t as number) * 1000)
        expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()]).toEqual([
            2026, 9, 11, 23, 59, 59,
        ])
        expect(expiryFromDate("2026-02-30")).toBeNull()
        expect(expiryFromDate("1969-12-31")).toBeNull()
        expect(expiryFromDate("26-10-11")).toBeNull()
        expect(checkExpiry({ kind: "none" }, NOW)).toBeNull()
        expect(checkExpiry({ kind: "date", date: "" }, NOW)).toBe("MISSING")
        expect(checkExpiry({ kind: "date", date: "2026-13-01" }, NOW)).toBe("INVALID")
        expect(checkExpiry({ kind: "date", date: "2026-10-10" }, NOW)).toBe("PAST")
        expect(checkExpiry({ kind: "date", date: "2026-10-11" }, NOW)).toBeNull()
        expect(expiresAtOf({ kind: "none" })).toBe(0)
        expect(expiresAtOf({ kind: "date", date: "2026-10-11" })).toBe(t)
    })
})

describe("fields step", () => {
    it("requires a required signature field for each party (SPEC §8.2)", () => {
        expect(fieldsProblems(completeDraft())).toEqual([])
        expect(fieldsProblems(completeDraft({ fields: [ISSUER_SIG] }))).toEqual(["NO_COUNTERPARTY_SIGNATURE"])
        expect(fieldsProblems(completeDraft({ fields: [COUNTERPARTY_SIG] }))).toEqual(["NO_ISSUER_SIGNATURE"])
        // 任意の署名と印は数えない
        const optional = { ...COUNTERPARTY_SIG, required: false }
        const stamp = { ...COUNTERPARTY_SIG, id: "s", type: FieldType.Stamp }
        expect(fieldsProblems(completeDraft({ fields: [ISSUER_SIG, optional, stamp] }))).toEqual([
            "NO_COUNTERPARTY_SIGNATURE",
        ])
    })

    it("rejects rectangles below 40 q or outside the page", () => {
        const tiny = { ...COUNTERPARTY_SIG, id: "t", rect: { xPct: 1, yPct: 1, widthPct: 0.1, heightPct: 0.1 } }
        expect(fieldsProblems(completeDraft({ fields: [ISSUER_SIG, COUNTERPARTY_SIG, tiny] }))).toContain("BAD_RECT")
        const otherPage = { ...COUNTERPARTY_SIG, id: "p", page: 2 }
        expect(fieldsProblems(completeDraft({ fields: [ISSUER_SIG, COUNTERPARTY_SIG, otherPage] }))).toContain(
            "BAD_RECT",
        )
    })

    it("creates required fields centred on the click, clamped to the page", () => {
        const pages = draftPdf().pages
        const f = createDraftField(
            pages,
            { type: FieldType.Signature, assignee: Party.Counterparty, page: 1, xPct: 99, yPct: 99 },
            "x",
        )
        expect(f).not.toBeNull()
        expect(f?.required).toBe(true)
        expect((f?.rect.xPct ?? 0) + (f?.rect.widthPct ?? 0)).toBeLessThanOrEqual(100)
        expect((f?.rect.yPct ?? 0) + (f?.rect.heightPct ?? 0)).toBeLessThanOrEqual(100)
        expect(
            createDraftField(pages, { type: FieldType.Text, assignee: Party.Issuer, page: 3, xPct: 1, yPct: 1 }),
        ).toBeNull()
    })

    it("keeps fills when a field moves, drops them when its size, assignee or font size changes", () => {
        const d = completeDraft()
        const moved = updateDraftField(d, ISSUER_SIG.id, { rect: { ...ISSUER_SIG.rect, xPct: 12 } })
        expect(moved.fills[ISSUER_SIG.id]).toBeDefined()
        const relabelled = updateDraftField(d, ISSUER_SIG.id, { label: "new", required: false })
        expect(relabelled.fills[ISSUER_SIG.id]).toBeDefined()
        const resized = updateDraftField(d, ISSUER_SIG.id, { rect: { ...ISSUER_SIG.rect, widthPct: 20 } })
        expect(resized.fills[ISSUER_SIG.id]).toBeUndefined()
        const reassigned = updateDraftField(d, ISSUER_SIG.id, { assignee: Party.Counterparty })
        expect(reassigned.fills[ISSUER_SIG.id]).toBeUndefined()
        expect(removeDraftField(d, ISSUER_SIG.id).fills).toEqual({})
        expect(updateDraftField(d, "nope", { label: "x" })).toBe(d)
    })

    it("orders FIELDS by page, top edge, then left edge and converts with §3.8", () => {
        const pages = draftPdf().pages
        const lower = { ...ISSUER_SIG, id: "low", rect: { xPct: 5, yPct: 90, widthPct: 20, heightPct: 5 } }
        const upperRight = { ...COUNTERPARTY_SIG, id: "ur", rect: { xPct: 60, yPct: 10, widthPct: 20, heightPct: 5 } }
        const upperLeft = {
            ...COUNTERPARTY_SIG,
            id: "ul",
            type: FieldType.Text,
            fontSize_qq: 48,
            rect: { xPct: 5, yPct: 10, widthPct: 20, heightPct: 5 },
        }
        const { fields, ids } = draftFieldsToDoc(pages, [lower, upperRight, upperLeft])
        expect(ids).toEqual(["ul", "ur", "low"])
        expect(fields[2]).toMatchObject({
            ...fieldRectFromPercent(pages[0] as (typeof pages)[number], lower.rect),
            fontSize_qq: 0,
            required: true,
            label: "発行者署名",
        })
        expect(fields[0]?.fontSize_qq).toBe(48)
    })
})

describe("sign step", () => {
    it("requires every required issuer field to be filled with an acceptable value", () => {
        expect(signProblems(completeDraft(), null)).toEqual([])
        expect(signProblems(completeDraft({ fills: {} }), null)).toEqual(["MISSING_REQUIRED"])
        const outside = setDraftFill(completeDraft(), ISSUER_SIG.id, {
            kind: "strokes",
            strokes: [
                [
                    [0, 0],
                    [99999, 0],
                ],
            ],
        })
        expect(signProblems(outside, null)).toEqual(["INVALID_FILL"])
        const wrongKind = setDraftFill(completeDraft(), ISSUER_SIG.id, { kind: "text", value: "x" })
        expect(signProblems(wrongKind, null)).toEqual(["INVALID_FILL"])
    })

    it("checks text fills with the fit function when available", () => {
        const text = { ...ISSUER_SIG, id: "txt", type: FieldType.Text, required: true }
        const d = setDraftFill(completeDraft({ fields: [ISSUER_SIG, COUNTERPARTY_SIG, text] }), "txt", {
            kind: "text",
            value: "hello",
        })
        expect(signProblems(d, () => true)).toEqual([])
        expect(signProblems(d, () => false)).toEqual(["INVALID_FILL"])
        expect(signProblems(d, null)).toEqual([])
    })

    it("enforces the Σ nPoints ≤ 131072 budget over all issuer fills (§3.9)", () => {
        const many: DraftFieldLike[] = []
        const fills: Record<string, Draft["fills"][string]> = { ...completeDraft().fills }
        const stroke = Array.from({ length: 2048 }, (_, i) => [i % 1000, (i * 7) % 400] as const)
        for (let k = 0; k < 9; k++) {
            const id = `big${k}`
            many.push({
                ...ISSUER_SIG,
                id,
                required: false,
                rect: { xPct: 1 + k * 10, yPct: 2, widthPct: 25, heightPct: 6 },
            })
            fills[id] = { kind: "strokes", strokes: Array.from({ length: 8 }, () => stroke) }
        }
        const d = completeDraft({ fields: [ISSUER_SIG, COUNTERPARTY_SIG, ...many], fills })
        expect(signProblems(d, null)).toContain("TOO_MANY_POINTS")
    })
})

type DraftFieldLike = Draft["fields"][number]

describe("Doc building", () => {
    const bctx = {
        issuerPub33: ISSUER.pub33,
        counterpartyPub33: COUNTERPARTY.pub33,
        locale: Locale.Ja,
        createdAt: 1_760_000_000,
    }

    it("builds a strictly valid Doc with the issuer fills mapped to field indexes", () => {
        const built = buildDocDraft(completeDraft({ issuerName: "  発行者 ", title: " 業務委託契約書 " }), bctx)
        expect(built.ok).toBe(true)
        if (!built.ok) return
        expect(built.value.meta).toMatchObject({
            title: "業務委託契約書",
            issuerName: "発行者",
            expiresAt: 0,
            locale: Locale.Ja,
            renderProfile: 1,
            createdAt: 1_760_000_000,
        })
        expect(built.value.fills).toEqual([{ fieldIndex: 0, kind: "strokes", strokes: STROKES }])
        const enc = encodeDoc(withAnchor(built.value, PLACEHOLDER_ANCHOR))
        expect(enc.ok).toBe(true)
        if (enc.ok) expect(decodeDoc(enc.value).ok).toBe(true)
    })

    it("refuses drafts without a PDF or with invalid rectangles", () => {
        expect(buildDocDraft(EMPTY_DRAFT, bctx)).toEqual({ ok: false, error: "NO_PDF" })
        const tiny = { ...COUNTERPARTY_SIG, id: "t", rect: { xPct: 1, yPct: 1, widthPct: 0.1, heightPct: 0.1 } }
        expect(buildDocDraft(completeDraft({ fields: [ISSUER_SIG, tiny] }), bctx)).toEqual({
            ok: false,
            error: "BAD_RECT",
        })
    })

    it("detects any difference between the signed and the reviewed Doc except the anchor", () => {
        const built = buildDocDraft(completeDraft(), bctx)
        if (!built.ok) throw new Error("build failed")
        const reviewed = encodeDoc(withAnchor(built.value, PLACEHOLDER_ANCHOR))
        if (!reviewed.ok) throw new Error("encode failed")
        const anchor = outpointFromTxidHex("ab".repeat(32), 3)
        if (anchor === null) throw new Error("anchor")
        expect(sameDocExceptAnchor(withAnchor(built.value, anchor), reviewed.value)).toBe(true)
        const changed = { ...built.value, meta: { ...built.value.meta, title: "other" } }
        expect(sameDocExceptAnchor(withAnchor(changed, anchor), reviewed.value)).toBe(false)
    })

    it("renders the display-only draft preview (content pages, PREVIEW watermark)", async () => {
        const pdf = draftPdf()
        const contract = draftPreviewContract(pdf, {
            title: pdf.fileName,
            issuerPub33: ISSUER.pub33,
            locale: Locale.En,
        })
        expect(contract.doc.fields).toEqual([])
        expect(contract.docBytes.length).toBe(0)
        const bytes = await renderContractPdf(previewRenderInput(contract), { font: fontBytes() })
        expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-")
    })
})
