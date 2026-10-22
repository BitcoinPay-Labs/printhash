import { defineConfig } from "vitest/config"

export default defineConfig({
    test: {
        environment: "node",
        include: ["test/**/*.test.ts"],
        // 5.7 MB のフォントを読む pdfjs と fontkit は初回が遅い
        testTimeout: 120_000,
        hookTimeout: 120_000,
        pool: "forks",
    },
})
