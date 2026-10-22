<script lang="ts">
    /*
     * 鍵が要るページを包む。安全な接続でなければ案内だけを、ログインしていなければ鍵の画面を出す。
     * ログアウトすると中身を外し、復号した状態を残さない
     */
    import ShieldAlert from "@lucide/svelte/icons/shield-alert"
    import type { Snippet } from "svelte"
    import Notice from "#lib/components/ui/Notice.svelte"
    import { i18n } from "#lib/i18n.svelte.js"
    import { session } from "#lib/session.svelte.js"
    import KeyGate from "./KeyGate.svelte"

    let { contractNote = false, children }: { contractNote?: boolean; children: Snippet } = $props()
</script>

{#if session.secure === "blocked"}
    <section class="container-page py-14 sm:py-20">
        <Notice tone="danger" icon={ShieldAlert} title={i18n.t.secure.title}>
            {i18n.t.secure.howTo}
            <a href="/" class="mt-3 block font-medium underline underline-offset-2">{i18n.t.secure.backToTop}</a>
        </Notice>
    </section>
{:else if session.ready}
    {#if session.key}
        {#key session.key.pubHex}
            {@render children()}
        {/key}
    {:else}
        <KeyGate {contractNote} />
    {/if}
{/if}
