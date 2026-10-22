import { describe, expect, it } from "vitest"
import { logAccess, memoryLogger, scrubString } from "../src/index"

describe("logger", () => {
    it("never writes IPs or raw transactions", () => {
        const { logger, records } = memoryLogger()
        const raw = "01000000".repeat(40)
        logger.info("rejected 203.0.113.9 and 2001:db8::1", {
            ip: "203.0.113.9",
            rawTx: raw,
            note: `peer 198.51.100.7 sent ${raw}`,
            txid: "a".repeat(64),
        })
        const s = JSON.stringify(records)
        expect(s).not.toContain("203.0.113.9")
        expect(s).not.toContain("198.51.100.7")
        expect(s).not.toContain("2001:db8")
        expect(s).not.toContain(raw)
        expect(s).toContain("a".repeat(64))
        expect(records[0]?.level).toBe("info")
    })

    it("access log has route, status and latency only", () => {
        const { logger, records } = memoryLogger()
        logAccess(logger, { route: "GET /v1/tx/:txid/hex", status: 200, ms: 3.4 })
        const { time: _t, ...rest } = records[0] ?? { time: "" }
        expect(rest).toEqual({ level: "info", msg: "http", route: "GET /v1/tx/:txid/hex", status: 200, ms: 3 })
    })

    it("levels and children", () => {
        const { logger, records } = memoryLogger("warn")
        logger.info("x")
        logger.child({ c: 1 }).warn("y")
        expect(records.map((r) => [r.msg, r.c])).toEqual([["y", 1]])
        expect(scrubString("10.0.0.1:80")).toBe("[ip]:80")
    })
})
