<script lang="ts">
    /*
     * 契約ページ（SPEC §8.1、§8.3）。アドレスは location.hash から読み、hashchange と popstate で追う。?id= も受ける。
     * 鍵の画面でフラグメントを落とすブラウザがあるので、開いたアドレスをこのタブの sessionStorage にも残す
     */
    import FailureView from "#lib/components/contract/FailureView.svelte"
    import OpenForm from "#lib/components/contract/OpenForm.svelte"
    import RequireKey from "#lib/components/key/RequireKey.svelte"
    import { type ContractTarget, contractTarget, PENDING_TARGET_KEY, resolveTarget } from "#lib/c/logic.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import ContractSession from "./ContractSession.svelte"

    let target = $state<ContractTarget | null>(null)

    function readPending(): string | null {
        try {
            return window.sessionStorage.getItem(PENDING_TARGET_KEY)
        } catch {
            return null
        }
    }

    $effect(() => {
        const read = () => {
            const next = resolveTarget(contractTarget(window.location.hash, window.location.search), readPending())
            // 取り戻したアドレスを URL に戻し、再読み込みと共有で使えるようにする
            if (next.kind === "id" && window.location.hash.slice(1) !== next.id) {
                window.history.replaceState(window.history.state, "", `${window.location.pathname}#${next.id}`)
            }
            if (next.kind === "id") {
                try {
                    window.sessionStorage.setItem(PENDING_TARGET_KEY, next.id)
                } catch {
                    // 残せなくても開ける
                }
            }
            target = next
        }
        read()
        window.addEventListener("hashchange", read)
        window.addEventListener("popstate", read)
        return () => {
            window.removeEventListener("hashchange", read)
            window.removeEventListener("popstate", read)
        }
    })

    const badReport = {
        status: "BAD_ID",
        id: null,
        role: null,
        markerCheck: null,
        tx1: null,
        tx2: null,
        tx1Finality: null,
        tx2Finality: null,
        inclusion1: null,
        inclusion2: null,
        provisional: false,
        reason: { code: "BAD_ID", message: "" },
        warnings: [],
    } as const
</script>

<svelte:head>
    <title>{i18n.t.contractPage.openTitle} · PrintHash</title>
</svelte:head>

<RequireKey contractNote>
    {#if target?.kind === "none"}
        <OpenForm />
    {:else if target?.kind === "bad"}
        <FailureView report={badReport} txid="" />
    {:else if target?.kind === "id"}
        {#key target.id}
            <ContractSession id={target.id} />
        {/key}
    {/if}
</RequireKey>
