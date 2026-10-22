import type { ChainError, RelayHealth } from "@printhash/bsc"
import { describe, expect, it } from "vitest"

import {
    applyHealthResult,
    INITIAL_RELAY_STATUS,
    isUnreachableError,
    networkBadge,
    networkMismatch,
    type RelayStatusState,
    writesAllowed,
} from "../relay-status.js"
import { createStore } from "../store.js"

const health = (network: "test" | "mock"): RelayHealth => ({
    network,
    sponsorAddress: "mxxx",
    balanceSat: 1000,
    feeSatPerKb: 10,
    maxPayloadBytes: 1_048_576,
    maxResponsePayloadBytes: 262_144,
})

const err = (code: ChainError["code"], extra: Partial<ChainError> = {}): ChainError => ({
    code,
    message: code,
    source: "relay",
    ...extra,
})

describe("network badge (SPEC §0, §7.4)", () => {
    it("shows TESTNET unless the build or the relay is mock", () => {
        expect(networkBadge("test", null)).toBe("TESTNET")
        expect(networkBadge("test", health("test"))).toBe("TESTNET")
        expect(networkBadge("test", health("mock"))).toBe("MOCK")
        expect(networkBadge("mock", null)).toBe("MOCK")
        expect(networkBadge("mock", health("test"))).toBe("MOCK")
    })

    it("flags a relay on a different network", () => {
        expect(networkMismatch("test", null)).toBe(false)
        expect(networkMismatch("test", health("test"))).toBe(false)
        expect(networkMismatch("test", health("mock"))).toBe(true)
        expect(networkMismatch("mock", health("test"))).toBe(true)
    })
})

describe("writesAllowed (SPEC §7.4, §8.1)", () => {
    const base: RelayStatusState = INITIAL_RELAY_STATUS
    it("requires a reachable relay on the build network", () => {
        expect(writesAllowed(base, "test")).toBe(false)
        expect(writesAllowed({ ...base, reachability: "ok", health: health("test") }, "test")).toBe(true)
        expect(writesAllowed({ ...base, reachability: "ok", health: health("mock") }, "test")).toBe(false)
        expect(writesAllowed({ ...base, reachability: "unreachable", health: health("test") }, "test")).toBe(false)
        expect(writesAllowed({ ...base, reachability: "ok", health: null }, "test")).toBe(false)
    })
})

describe("applyHealthResult", () => {
    it("records success and failure without losing the WoC flag", () => {
        const store = createStore<RelayStatusState>({ ...INITIAL_RELAY_STATUS, wocFallback: true })
        applyHealthResult(store, { ok: true, value: health("test") }, 1000)
        expect(store.getState()).toMatchObject({
            reachability: "ok",
            health: health("test"),
            checkedAt: 1000,
            wocFallback: true,
        })
        applyHealthResult(store, { ok: false, error: err("NETWORK") }, 2000)
        expect(store.getState()).toMatchObject({ reachability: "unreachable", checkedAt: 2000, wocFallback: true })
        // 札のために最後の health は残す
        expect(store.getState().health).toEqual(health("test"))
    })
})

describe("isUnreachableError", () => {
    it("treats only transport failures as unreachable", () => {
        expect(isUnreachableError(err("NETWORK"))).toBe(true)
        expect(isUnreachableError(err("TIMEOUT"))).toBe(true)
        expect(isUnreachableError(err("SERVER_ERROR", { httpStatus: 502 }))).toBe(true)
        expect(isUnreachableError(err("UPSTREAM", { httpStatus: 502 }))).toBe(false)
        expect(isUnreachableError(err("NO_FUNDS", { httpStatus: 503 }))).toBe(false)
        expect(isUnreachableError(err("NOT_FOUND", { httpStatus: 404 }))).toBe(false)
        expect(isUnreachableError({ ...err("NETWORK"), source: "woc" })).toBe(false)
    })
})
