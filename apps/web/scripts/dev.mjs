// pnpm dev: リレー（wrangler dev、8787 番）と vite dev を同時に動かす。どちらかが終わったら両方止める
import { spawn } from "node:child_process"

const procs = [
    spawn("pnpm", ["exec", "wrangler", "dev", "-c", "wrangler.relay.jsonc", "--port", "8787"], { stdio: "inherit" }),
    spawn("pnpm", ["exec", "vite", "dev", ...process.argv.slice(2).filter((a) => a !== "--")], { stdio: "inherit" }),
]
let stopping = false
const stop = (code) => {
    if (stopping) return
    stopping = true
    for (const p of procs) if (p.exitCode === null) p.kill("SIGTERM")
    process.exitCode = code ?? 0
}
for (const p of procs) p.on("exit", (code) => stop(code))
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => stop(0))
