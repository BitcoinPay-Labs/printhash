// 「署名して送信」はタブごとに 1 つだけ動き、確認の手順を離れても続く（WEB-3）。結果は押したセッションに属する（WEB-1）

import { type DocDraft, encodeDoc, type FetchLike, Locale, RelayClient } from "@printhash/bsc"
import { beforeEach, describe, expect, it } from "vitest"

import { loadMyIndex } from "#lib/contract-index.js"
import type { IndexStorage } from "#lib/local-index.js"
import {
    captureSession,
    type KeyValueStorage,
    loginWithInput,
    logout,
    logoutBlocked,
    resetSessionForTests,
} from "#lib/session.js"

import { COUNTERPARTY, completeDraft, ISSUER } from "../../__tests__/draft-fixtures.js"
import { FakeRelay } from "../../__tests__/fake-relay.js"
import { buildDocDraft, docDraftOf, PLACEHOLDER_ANCHOR, resolveStep, withAnchor } from "../draft.js"
import {
    beginSend,
    discardDraft,
    endSend,
    ensureOwner,
    INITIAL_NEW_CONTRACT_STATE,
    isDraftFrozen,
    newContractStore,
    updateDraft,
} from "../draft-store.js"
import { runContractSend } from "../send-run.js"

class MemoryStorage implements IndexStorage, KeyValueStorage {
    readonly map = new Map<string, string>()
    getItem(k: string): string | null {
        return this.map.get(k) ?? null
    }
    setItem(k: string, v: string): void {
        this.map.set(k, v)
    }
    removeItem(k: string): void {
        this.map.delete(k)
    }
}

const NOW = 1_790_000_000
const now = () => NOW
const noSleep = { sleep: async () => undefined }

function reviewed(): { docDraft: DocDraft; bytes: Uint8Array } {
    const built = buildDocDraft(completeDraft(), {
        issuerPub33: ISSUER.pub33,
        counterpartyPub33: COUNTERPARTY.pub33,
        locale: Locale.Ja,
        createdAt: NOW - 60,
    })
    if (!built.ok) throw new Error("build failed")
    const enc = encodeDoc(withAnchor(built.value, PLACEHOLDER_ANCHOR))
    if (!enc.ok) throw new Error("encode failed")
    return { docDraft: built.value, bytes: enc.value }
}

/* POST /v1/contracts が open() まで待つリレーのクライアント */
function gatedClient(relay: FakeRelay): { client: RelayClient; open: () => void } {
    let open!: () => void
    const gate = new Promise<void>((r) => (open = r))
    const fetch: FetchLike = async (url, init) => {
        if (init.method === "POST" && url.endsWith("/v1/contracts")) await gate
        return relay.fetch(url, init)
    }
    return { client: new RelayClient({ baseUrl: "http://relay.test", fetch }), open }
}

let ss: MemoryStorage
let ls: MemoryStorage

beforeEach(() => {
    resetSessionForTests()
    newContractStore.setState(INITIAL_NEW_CONTRACT_STATE)
    ss = new MemoryStorage()
    ls = new MemoryStorage()
    const key = loginWithInput("11".repeat(32), ss)
    if (!key.ok) throw new Error("login")
    ensureOwner(key.value.pubHex)
    updateDraft(() => completeDraft())
})

describe("runContractSend (SPEC §8.2, §7.1 single flight)", () => {
    it("a second press — e.g. after leaving review and coming back — sends nothing while the first is in flight", async () => {
        const relay = new FakeRelay({ now })
        const { client, open } = gatedClient(relay)
        const { docDraft, bytes } = reviewed()
        const input = {
            relay: client,
            issuerPriv: ISSUER.priv,
            docDraft,
            reviewedDocBytes: bytes,
            now,
            resend: noSleep,
            storage: ls,
        }

        const first = runContractSend(input)
        // 付け直した確認の画面は、タブで共有の状態をストアから読む
        expect(newContractStore.getState().sending).not.toBeNull()
        expect(await runContractSend(input)).toBe("busy")
        expect(beginSend()).toBe(false)

        open()
        expect(await first).toBe("done")
        expect(relay.reservations).toHaveLength(1)
        expect(relay.posts.filter((p) => p.path === "/v1/contracts")).toHaveLength(1)
        const s = newContractStore.getState()
        expect(s.sending).toBeNull()
        expect(s.done?.title).toBe(docDraft.meta.title)
        expect((await loadMyIndex(ls)).entries.map((e) => e.txid1)).toEqual([s.done?.txid])
    })

    it("freezes the draft from the first press and resolves /new to review while sending", async () => {
        const relay = new FakeRelay({ now })
        const { client, open } = gatedClient(relay)
        const { docDraft, bytes } = reviewed()
        const running = runContractSend({
            relay: client,
            issuerPriv: ISSUER.priv,
            docDraft,
            reviewedDocBytes: bytes,
            now,
            resend: noSleep,
            storage: ls,
        })

        const before = newContractStore.getState().draft
        expect(isDraftFrozen(newContractStore.getState())).toBe(true)
        updateDraft((d) => ({ ...d, title: "edited during the send", counterpartyInput: "" }))
        expect(newContractStore.getState().draft).toBe(before)
        discardDraft()
        expect(newContractStore.getState().draft).toBe(before)

        const ctx = {
            selfPub33: ISSUER.pub33,
            nowSec: NOW,
            fits: null,
            hasDone: false,
            locked: false,
            sending: true,
        } as const
        for (const step of ["upload", "party", "fields", "sign", "done"] as const)
            expect(resolveStep(step, before, ctx)).toBe("review")

        open()
        expect(await running).toBe("done")
        // 成功すると、空の下書きと done で done の手順になる（送信そのものは移動しない）
        const s = newContractStore.getState()
        expect(resolveStep("review", s.draft, { ...ctx, sending: false, hasDone: true })).toBe("done")
    })

    it("refuses logout while the send is in flight, so its address is never lost", async () => {
        const relay = new FakeRelay({ now })
        const { client, open } = gatedClient(relay)
        const { docDraft, bytes } = reviewed()
        const cap = captureSession()
        const running = runContractSend({
            relay: client,
            issuerPriv: ISSUER.priv,
            docDraft,
            reviewedDocBytes: bytes,
            now,
            resend: noSleep,
            storage: ls,
        })
        expect(logoutBlocked()).toBe(true)
        expect(logout(ss)).toBe(false)
        open()
        expect(await running).toBe("done")
        expect(newContractStore.getState().done).not.toBeNull()
        expect(logoutBlocked()).toBe(false)
        expect(logout(ss)).toBe(true)
        expect(cap).not.toBeNull()
    })

    it("keeps the failure in the store (shown again on re-entry) and unlocks the slot", async () => {
        const relay = new FakeRelay({ now })
        relay.queue("POST /v1/contracts", 503, { error: { code: "UPSTREAM", message: "down" } }, 3)
        const { docDraft, bytes } = reviewed()
        const errors: string[] = []
        const out = await runContractSend({
            relay: relay.client(),
            issuerPriv: ISSUER.priv,
            docDraft,
            reviewedDocBytes: bytes,
            now,
            resend: noSleep,
            storage: ls,
            onRelayError: (e) => errors.push(e.code),
        })
        expect(out).toBe("failed")
        const s = newContractStore.getState()
        expect(s.sending).toBeNull()
        expect(s.sendError).toMatchObject({ kind: "submit", action: "RESEND_SAME_BYTES" })
        expect(errors).toEqual(["UPSTREAM"])
        // 固定中は、再送で送る Doc を確認の画面に出す
        expect(s.send.created).not.toBeNull()
        expect(docDraftOf((s.send.created as NonNullable<typeof s.send.created>).doc).meta.title).toBe(
            docDraft.meta.title,
        )
        expect(isDraftFrozen(s)).toBe(true)
        endSend()
        expect(newContractStore.getState().sending).toBeNull()
    })

    it("a locked resend uses the signed Doc; a RESERVATION_INVALID rebuild from it still passes the reviewed-bytes check", async () => {
        const relay = new FakeRelay({ now })
        relay.queue("POST /v1/contracts", 503, { error: { code: "UPSTREAM", message: "down" } }, 3)
        const first = reviewed()
        expect(
            await runContractSend({
                relay: relay.client(),
                issuerPriv: ISSUER.priv,
                docDraft: first.docDraft,
                reviewedDocBytes: first.bytes,
                now,
                resend: noSleep,
                storage: ls,
            }),
        ).toBe("failed")
        const locked = newContractStore.getState().send.created
        if (locked === null) throw new Error("not locked")
        // 固定中の確認の画面が作るもの。署名済みの Doc からアンカーを外し、仮のアンカーにしたバイト
        const docDraft = docDraftOf(locked.doc)
        const enc = encodeDoc(withAnchor(docDraft, PLACEHOLDER_ANCHOR))
        if (!enc.ok) throw new Error("encode")
        relay.queue("POST /v1/contracts", 409, { error: { code: "RESERVATION_INVALID", message: "expired" } })
        expect(
            await runContractSend({
                relay: relay.client(),
                issuerPriv: ISSUER.priv,
                docDraft,
                reviewedDocBytes: enc.value,
                now,
                resend: noSleep,
                storage: ls,
            }),
        ).toBe("done")
        expect(relay.reservations).toHaveLength(2)
        expect(newContractStore.getState().done?.title).toBe(locked.doc.meta.title)
    })
})
