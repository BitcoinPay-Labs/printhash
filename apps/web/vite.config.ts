import adapterCloudflare from "@sveltejs/adapter-cloudflare"
import adapterVercel from "@sveltejs/adapter-vercel"
import { sveltekit } from "@sveltejs/kit/vite"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig, type Plugin } from "vite"

/*
 * Rolldown は SSR の出力に CommonJS の require の代わりとして createRequire(import.meta.url) を差し込む。
 * Workers では import.meta.url が undefined なので、読み込んだ時点で例外になり全ページが 500 になる。
 * @bsv/sdk は require を try の中でしか呼ばないので、どこを指しても動く "/" に置き換える
 */
function workersRequireShim(): Plugin {
    return {
        name: "printhash-workers-require-shim",
        apply: "build",
        renderChunk(code) {
            if (this.environment.name !== "ssr" || !code.includes("createRequire(import.meta.url)")) return null
            return { code: code.replaceAll("createRequire(import.meta.url)", 'createRequire("/")'), map: null }
        },
    }
}

// Vercel のビルドでは VERCEL=1 が入る。リレー（Durable Object）は Workers にしかないので、Vercel では vercel.json で /v1/* を既存のモックリレーへ転送する
const onVercel = Boolean(process.env.VERCEL)

export default defineConfig({
    plugins: [
        tailwindcss(),
        ...(onVercel ? [] : [workersRequireShim()]),
        sveltekit({
            compilerOptions: {
                // Force runes mode for the project, except for libraries. Can be removed in svelte 6.
                runes: ({ filename }) => (filename.split(/[/\\]/).includes("node_modules") ? undefined : true),
            },
            adapter: onVercel ? adapterVercel() : adapterCloudflare({ config: "wrangler.adapter.jsonc" }),
        }),
    ],
    // 画面は import.meta.env.PUBLIC_PRINTHASH_NETWORK を読む
    envPrefix: ["VITE_", "PUBLIC_"],
    server: {
        // リレーは wrangler dev（wrangler.relay.jsonc）で 8787 番に立てる
        proxy: { "/v1": "http://127.0.0.1:8787", "/mcp": "http://127.0.0.1:8787" },
    },
})
