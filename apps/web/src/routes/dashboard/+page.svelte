<script lang="ts">
    /*
     * ダッシュボード（SPEC §8.1）。この鍵の暗号化した一覧（§8.5）、アドレスで開く、手で押す一括更新、.bsc を開く
     */
    import Plus from "@lucide/svelte/icons/plus"
    import RequireKey from "#lib/components/key/RequireKey.svelte"
    import Button from "#lib/components/ui/Button.svelte"
    import { pageTitleClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { relay } from "#lib/relay.svelte.js"
    import Dashboard from "./Dashboard.svelte"

    const d = $derived(i18n.t.dashboard)
</script>

<svelte:head>
    <title>{d.title} · PrintHash</title>
</svelte:head>

<RequireKey>
    <div class="container-page pt-10 pb-24 sm:pt-14">
        <header class="dash-rule flex flex-col gap-4 border-b pb-8 sm:flex-row sm:items-end sm:justify-between">
            <h1 class={pageTitleClass}>{d.title}</h1>
            <div class="shrink-0">
                <!-- リレーが使えない間は作成できないので、押せない形で見せる。理由はヘッダーの下の帯に出る -->
                <Button href={relay.writesEnabled ? "/new" : undefined} variant="primary" disabled={!relay.writesEnabled}>
                    <Plus class="size-4" />{i18n.t.newContract.upload.choose}
                </Button>
            </div>
        </header>
        <Dashboard />
    </div>
</RequireKey>
