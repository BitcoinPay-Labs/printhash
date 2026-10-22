import { defineConfig } from "vitest/config"

/* 単体テストは Node で動かす。#lib/* は package.json の imports で解決する */
export default defineConfig({
    test: {
        environment: "node",
        include: ["src/**/*.test.ts"],
        testTimeout: 120_000,
        hookTimeout: 120_000,
        pool: "forks",
    },
})
