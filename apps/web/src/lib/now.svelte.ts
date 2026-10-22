/* 端末の時刻の UNIX 秒。一定の間隔と、タブが見えたときに読み直す（期限の締め切り、§8.3） */
export class NowSec {
    current = $state(Math.floor(Date.now() / 1000))

    constructor(intervalMs = 10_000) {
        $effect(() => {
            const tick = () => {
                this.current = Math.floor(Date.now() / 1000)
            }
            const id = setInterval(tick, intervalMs)
            const onVisible = () => {
                if (document.visibilityState === "visible") tick()
            }
            document.addEventListener("visibilitychange", onVisible)
            return () => {
                clearInterval(id)
                document.removeEventListener("visibilitychange", onVisible)
            }
        })
    }
}
