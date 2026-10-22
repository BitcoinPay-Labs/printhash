<script lang="ts">
    /*
     * 契約を表示できないときの全画面。色は状態の色に合わせ、赤は検証の失敗と当事者でない場合だけに使う。
     * 原因は 1 行ずつ示し、次に取れる操作をボタンで置く
     */
    import FileQuestion from "@lucide/svelte/icons/file-question"
    import FileSearch from "@lucide/svelte/icons/file-search"
    import FileX from "@lucide/svelte/icons/file-x"
    import KeyRound from "@lucide/svelte/icons/key-round"
    import LoaderCircle from "@lucide/svelte/icons/loader-circle"
    import RotateCw from "@lucide/svelte/icons/rotate-cw"
    import ShieldX from "@lucide/svelte/icons/shield-x"
    import WifiOff from "@lucide/svelte/icons/wifi-off"
    import type { ContractStatus, StatusReport } from "@printhash/bsc"
    import { statusTone } from "#lib/components/doc/status.js"
    import Button from "#lib/components/ui/Button.svelte"
    import HashStrip from "#lib/components/ui/HashStrip.svelte"
    import { cardClass, toneClass } from "#lib/components/ui/styles.js"
    import { statusReasonText } from "#lib/contract/status.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { session } from "#lib/session.svelte.js"

    let {
        report,
        txid,
        retrying = false,
        busy = false,
        onretry,
    }: {
        report: StatusReport
        txid: string
        /* NOT_FOUND を自動で探し直している間 */
        retrying?: boolean
        busy?: boolean
        onretry?: () => void
    } = $props()

    const t = $derived(i18n.t)
    const c = $derived(i18n.t.contractPage)
    const code = $derived<ContractStatus>(report.status)
    const icons: Partial<Record<ContractStatus, typeof FileX>> = {
        BAD_ID: FileX,
        NOT_FOUND: FileQuestion,
        NOT_A_CONTRACT: FileX,
        NOT_A_PARTY: KeyRound,
        UNAVAILABLE: WifiOff,
    }
    const Icon = $derived(icons[code] ?? ShieldX)
    const invalid = $derived(code === "INVALID" || code === "INVALID_RESPONSE")
    const title = $derived(invalid ? c.invalidTitle : retrying ? c.notFoundWaiting : t.status.labels[code])
    const reason = $derived(statusReasonText(t, report))
    const retryable = $derived(code === "NOT_FOUND" || code === "UNAVAILABLE")
</script>

<section class="container-page py-14 sm:py-20">
    <div class="{cardClass} mt-4 overflow-hidden">
        <div class="flex items-start gap-4 border-b border-rule p-5 sm:p-6">
            <span class="grid size-10 shrink-0 place-items-center rounded-full border {toneClass[statusTone[code]]}">
                {#if retrying}<LoaderCircle class="size-4 animate-spin" />{:else}<Icon class="size-4" />{/if}
            </span>
            <div class="min-w-0">
                <h1 class="text-[17px] leading-snug font-semibold tracking-[-0.01em]">{title}</h1>
                {#if code !== "BAD_ID"}
                    <p class="mt-2 text-[12px] text-ink-3">{c.address}</p>
                    <HashStrip value={txid} class="text-[12px] text-ink-2" />
                {/if}
            </div>
        </div>

        {#if reason && !retrying}
            <p class="px-5 pt-4 text-[13px] text-ink sm:px-6">{reason}</p>
        {/if}

        {#if code === "NOT_A_PARTY" && session.key}
            <div class="m-5 rounded-md bg-surface px-4 py-3 sm:mx-6">
                <p class="text-[12px] text-ink-3">{c.currentKey}</p>
                <p class="hash mt-0.5 text-[15px] font-medium">{session.key.fp}</p>
            </div>
        {/if}

        <div class="mt-4 flex flex-wrap gap-2 border-t border-rule p-4 sm:px-6">
            {#if code === "NOT_A_PARTY"}
                <Button disabled={session.logoutBlocked} onclick={() => session.logout()}
                    ><KeyRound class="size-4" />{c.switchKey}</Button
                >
            {/if}
            {#if retryable && !retrying}
                <Button disabled={busy} onclick={onretry}
                    >{#if busy}<LoaderCircle class="size-4 animate-spin" />{:else}<RotateCw class="size-4" />{/if}{t.common
                        .retry}</Button
                >
            {/if}
            <Button href="/c" variant="secondary"><FileSearch class="size-4" />{c.openTitle}</Button>
        </div>
    </div>
</section>
