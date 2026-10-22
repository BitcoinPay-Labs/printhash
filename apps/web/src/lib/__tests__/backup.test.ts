import { describe, expect, it } from "vitest"

import { type BackupState, backupComplete } from "../backup.js"

const s = (over: Partial<BackupState>): BackupState => ({
    saved: false,
    saveFailed: false,
    copied: false,
    clipboard: true,
    confirmed: true,
    ...over,
})

describe("backupComplete (SPEC §1.1)", () => {
    it("requires the explicit confirmation", () => {
        expect(backupComplete(s({ saved: true, copied: true, confirmed: false }))).toBe(false)
    })

    it("requires copy and file when the clipboard works", () => {
        expect(backupComplete(s({ saved: true, copied: true }))).toBe(true)
        expect(backupComplete(s({ saved: true }))).toBe(false)
        expect(backupComplete(s({ copied: true }))).toBe(false)
    })

    it("accepts the file alone without a clipboard (the text is selectable)", () => {
        expect(backupComplete(s({ clipboard: false, saved: true }))).toBe(true)
        expect(backupComplete(s({ clipboard: false }))).toBe(false)
    })

    it("accepts the copy when no file can be saved in this browser", () => {
        expect(backupComplete(s({ saveFailed: true, copied: true }))).toBe(true)
        expect(backupComplete(s({ saveFailed: true }))).toBe(false)
    })
})
