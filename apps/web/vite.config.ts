import adapter from "@sveltejs/adapter-cloudflare"
import { sveltekit } from "@sveltejs/kit/vite"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vite"

export default defineConfig({
    plugins: [
        tailwindcss(),
        sveltekit({
            compilerOptions: {
                // Force runes mode for the project, except for libraries. Can be removed in svelte 6.
                runes: ({ filename }) => (filename.split(/[/\\]/).includes("node_modules") ? undefined : true),
            },
            adapter: adapter({ config: "wrangler.adapter.jsonc" }),
        }),
    ],
    // 画面は import.meta.env.PUBLIC_PRINTHASH_NETWORK を読む
    envPrefix: ["VITE_", "PUBLIC_"],
    server: {
        // リレーは wrangler dev（wrangler.relay.jsonc）で 8787 番に立てる
        proxy: { "/v1": "http://127.0.0.1:8787" },
    },
})
