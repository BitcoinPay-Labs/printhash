import { deriveLocalIndexKeys, fp, fpLong, fromHex, generatePrivateKey, toHex, toTestnetWif } from "@printhash/bsc"
import { beforeEach, describe, expect, it, vi } from "vitest"

import {
    adoptGeneratedKey,
    currentLocalIndexKeys,
    currentSessionKey,
    hydrateSession,
    type KeyValueStorage,
    loginWithInput,
    logout,
    onSessionCleared,
    resetSessionForTests,
    SESSION_STORAGE_KEY,
    sessionStore,
} from "../session.js"

class MemoryStorage implements KeyValueStorage {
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

const HEX = "11".repeat(32)
const N_HEX = "fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141"

beforeEach(() => {
    resetSessionForTests()
})

describe("hydrateSession (SPEC §8.1: neutral loading until sessionStorage is read)", () => {
    it("starts in loading and becomes anonymous without a stored key", () => {
        expect(sessionStore.getState().phase).toBe("loading")
        const s = new MemoryStorage()
        expect(hydrateSession(s).phase).toBe("anonymous")
        expect(currentSessionKey()).toBeNull()
    })

    it("keeps the key under printhash:session:v1 in sessionStorage", () => {
        expect(SESSION_STORAGE_KEY).toBe("printhash:session:v1")
    })

    it("restores a stored key and derives pub / fp / fpLong", () => {
        const s = new MemoryStorage()
        s.setItem(SESSION_STORAGE_KEY, HEX)
        const st = hydrateSession(s)
        expect(st.phase).toBe("ready")
        const key = currentSessionKey()
        expect(key).not.toBeNull()
        if (!key) return
        expect(toHex(key.priv32)).toBe(HEX)
        expect(key.pubHex).toMatch(/^0[23][0-9a-f]{64}$/)
        expect(key.fp).toBe(fp(key.pub33))
        expect(key.fpLong).toBe(fpLong(key.pub33))
        expect(key.fp).toHaveLength(8)
        expect(key.fpLong).toHaveLength(20)
    })

    it("removes an invalid stored value", () => {
        const s = new MemoryStorage()
        s.setItem(SESSION_STORAGE_KEY, N_HEX)
        expect(hydrateSession(s).phase).toBe("anonymous")
        expect(s.getItem(SESSION_STORAGE_KEY)).toBeNull()
    })

    it("runs only once", () => {
        const s = new MemoryStorage()
        hydrateSession(s)
        s.setItem(SESSION_STORAGE_KEY, HEX)
        expect(hydrateSession(s).phase).toBe("anonymous")
    })

    it("tolerates a throwing storage", () => {
        const s: KeyValueStorage = {
            getItem: () => {
                throw new Error("denied")
            },
            setItem: () => undefined,
            removeItem: () => undefined,
        }
        expect(hydrateSession(s).phase).toBe("anonymous")
    })
})

describe("loginWithInput (SPEC §1.2 via @printhash/bsc)", () => {
    it("accepts 64 hex and a testnet compressed WIF, storing only this tab’s sessionStorage", () => {
        const s = new MemoryStorage()
        const r = loginWithInput(`  ${HEX}\n`, s)
        expect(r.ok).toBe(true)
        expect(s.getItem(SESSION_STORAGE_KEY)).toBe(HEX)
        expect(sessionStore.getState().phase).toBe("ready")

        resetSessionForTests()
        const g = generatePrivateKey()
        const s2 = new MemoryStorage()
        const r2 = loginWithInput(g.wif, s2)
        expect(r2.ok).toBe(true)
        if (r2.ok) expect(r2.value.pubHex).toBe(toHex(g.pub33))
        expect(s2.getItem(SESSION_STORAGE_KEY)).toBe(toHex(g.priv32))
    })

    it.each([
        ["", "EMPTY"],
        ["00".repeat(32), "OUT_OF_RANGE"],
        [N_HEX, "OUT_OF_RANGE"],
        ["ff".repeat(32), "OUT_OF_RANGE"],
        ["1".repeat(63), "BAD_FORMAT"],
        ["1".repeat(65), "BAD_FORMAT"],
        ["5HueCGU8rMjxEXxiPuD5BDku4MkFqeZyd4dZ1jvhTVqvbTLvyTJ", "MAINNET_KEY"],
        ["KwdMAjGmerYanjeui5SHS7JkmpZvVipYvB2LJGU1ZxJwYvP98617", "MAINNET_KEY"],
    ])("rejects %j with %s and stores nothing", (input, code) => {
        const s = new MemoryStorage()
        const r = loginWithInput(input, s)
        expect(r.ok).toBe(false)
        if (!r.ok) expect(r.error.code).toBe(code)
        expect(s.map.size).toBe(0)
        expect(sessionStore.getState().phase).toBe("loading")
    })

    it("never throws on storage quota errors (key stays in memory)", () => {
        const s: KeyValueStorage = {
            getItem: () => null,
            setItem: () => {
                throw new Error("QuotaExceededError")
            },
            removeItem: () => undefined,
        }
        expect(loginWithInput(HEX, s).ok).toBe(true)
        expect(currentSessionKey()).not.toBeNull()
    })
})

describe("adoptGeneratedKey (SPEC §1.1)", () => {
    it("stores the generated key and keeps an independent copy of the scalar", () => {
        const g = generatePrivateKey()
        const s = new MemoryStorage()
        const k = adoptGeneratedKey(g, s)
        g.priv32.fill(0)
        expect(toHex(k.priv32)).not.toBe("00".repeat(32))
        expect(s.getItem(SESSION_STORAGE_KEY)).toBe(toHex(k.priv32))
        expect(toTestnetWif(k.priv)).toBe(g.wif)
    })
})

describe("logout (SPEC §1.1)", () => {
    it("clears sessionStorage, zeroes the scalar, drops local index keys and runs clean-up hooks", () => {
        const s = new MemoryStorage()
        loginWithInput(HEX, s)
        const key = currentSessionKey()
        const idx = currentLocalIndexKeys()
        expect(idx).not.toBeNull()
        const hook = vi.fn()
        const failing = vi.fn(() => {
            throw new Error("hook failure")
        })
        const later = vi.fn()
        onSessionCleared(hook)
        onSessionCleared(failing)
        onSessionCleared(later)
        logout(s)
        expect(s.getItem(SESSION_STORAGE_KEY)).toBeNull()
        expect(sessionStore.getState().phase).toBe("anonymous")
        expect(key && toHex(key.priv32)).toBe("00".repeat(32))
        expect(idx && toHex(idx.lEnc)).toBe("00".repeat(32))
        expect(hook).toHaveBeenCalledTimes(1)
        expect(failing).toHaveBeenCalledTimes(1)
        expect(later).toHaveBeenCalledTimes(1)
        expect(currentLocalIndexKeys()).toBeNull()
    })

    it("unregisters hooks", () => {
        const hook = vi.fn()
        const off = onSessionCleared(hook)
        off()
        logout(new MemoryStorage())
        expect(hook).not.toHaveBeenCalled()
    })
})

describe("currentLocalIndexKeys (SPEC §8.5)", () => {
    it("derives L_id / L_enc / storage key from priv32 and memoises them per key", () => {
        loginWithInput(HEX, new MemoryStorage())
        const a = currentLocalIndexKeys()
        const expected = deriveLocalIndexKeys(fromHex(HEX) as Uint8Array)
        expect(a?.storageKey).toBe(expected.storageKey)
        expect(a?.storageKey).toMatch(/^besign:idx:v1:[0-9a-f]{16}$/)
        expect(toHex(a?.lEnc ?? new Uint8Array())).toBe(toHex(expected.lEnc))
        expect(currentLocalIndexKeys()).toBe(a)
    })
})
