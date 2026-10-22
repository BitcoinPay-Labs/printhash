// wrangler.jsonc の alias で .svelte-kit/cloudflare/_worker.js（adapter-cloudflare の出力）を指す

declare module "sveltekit-worker" {
    const worker: {
        fetch(request: Request, env: unknown, ctx: unknown): Promise<Response>
    }
    export default worker
}
