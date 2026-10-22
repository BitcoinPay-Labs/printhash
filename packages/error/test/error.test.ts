import { describe, expect, it } from "vitest"
import { conflictWith, defaultStatus, ERROR_CODES, ErrorCode, RelayError, upstreamTimeout } from "../src/index"

describe("error codes (SPEC §7.1)", () => {
    it("map to the normative HTTP statuses", () => {
        expect(Object.fromEntries(ERROR_CODES.map((c) => [c, defaultStatus(c)]))).toEqual({
            BAD_SHAPE: 400,
            TOO_LARGE: 400,
            SCRIPT_FAILED: 400,
            NOT_FOUND: 404,
            CONFLICT: 409,
            RESERVATION_INVALID: 409,
            RATE_LIMITED: 429,
            NO_FUNDS: 503,
            BROADCAST_FAILED: 502,
            UPSTREAM: 502,
        })
    })

    it("renders the error body", () => {
        expect(new RelayError(ErrorCode.BadShape, "x").toJSON()).toEqual({ error: { code: "BAD_SHAPE", message: "x" } })
        expect(conflictWith("ab", "y").toJSON()).toEqual({
            error: { code: "CONFLICT", message: "y", spendingTxid: "ab" },
        })
        expect(conflictWith("", "y").toJSON()).toEqual({ error: { code: "CONFLICT", message: "y" } })
        expect(upstreamTimeout("t").status).toBe(504)
        expect(new RelayError(ErrorCode.Upstream, "u").status).toBe(502)
    })
})
