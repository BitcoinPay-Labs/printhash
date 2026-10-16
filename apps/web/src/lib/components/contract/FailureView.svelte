<script lang="ts">
    /*
     * 契約を表示できないときの全画面。色は状態の色に合わせ、赤は検証の失敗と当事者でない場合だけに使う。
     * 原因は 1 行ずつ示し、次に取れる操作をボタンで置く。
     */
    import CircleAlert from "@lucide/svelte/icons/circle-alert"
    import Download from "@lucide/svelte/icons/download"
    import FileQuestion from "@lucide/svelte/icons/file-question"
    import FileSearch from "@lucide/svelte/icons/file-search"
    import FileX from "@lucide/svelte/icons/file-x"
    import KeyRound from "@lucide/svelte/icons/key-round"
    import RotateCw from "@lucide/svelte/icons/rotate-cw"
    import ShieldX from "@lucide/svelte/icons/shield-x"
    import WifiOff from "@lucide/svelte/icons/wifi-off"
    import { statusTone } from "#lib/components/doc/status.js"
    import Button from "#lib/components/ui/Button.svelte"
    import HashStrip from "#lib/components/ui/HashStrip.svelte"
    import { cardClass, eyebrowClass, toneClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { session } from "#lib/session.svelte.js"
    import { type FailureCode, failureReasons } from "./mock.js"

    let { code, txid, onretry }: { code: FailureCode; txid: string; onretry?: () => void } = $props()

    const t = $derived(i18n.t)
    const c = $derived(i18n.t.contractPage)
    const icons = {
        BAD_ID: FileX,
        NOT_FOUND: FileQuestion,
        NOT_A_CONTRACT: FileX,
        NOT_A_PARTY: KeyRound,
        UNAVAILABLE: WifiOff,
        INVALID: ShieldX,
    }
    const Icon = $derived(icons[code])
    const title = $derived(code === "INVALID" ? c.invalidTitle : t.status.labels[code])
    const retryable = $derived(code === "NOT_FOUND" || code === "UNAVAILABLE")
</script>

<section class="mx-auto max-w-xl px-4 py-14 sm:px-6 sm:py-20">
    <p class={eyebrowClass}>{c.eyebrow}</p>
    <div class="{cardClass} mt-4 overflow-hidden">
        <div class="flex items-start gap-4 border-b border-rule p-5 sm:p-6">
            <span class="grid size-10 shrink-0 place-items-center rounded-full border {toneClass[statusTone[code]]}">
                <Icon class="size-4" />
            </span>
            <div class="min-w-0">
                <h1 class="text-[17px] leading-snug font-semibold tracking-[-0.01em]">{title}</h1>
                {#if code !== "BAD_ID"}
                    <p class="mt-2 text-[12px] text-ink-3">{c.address}</p>
                    <HashStrip value={txid} class="text-[12px] text-ink-2" />
                {/if}
            </div>
        </div>

        {#if code !== "NOT_A_PARTY"}
        <ul class="space-y-2 p-5 sm:px-6">
            {#each failureReasons[code] as reason (reason)}
                <li class="flex gap-2.5 text-[13.5px] text-ink-2">
                    <CircleAlert class="mt-1 size-4 shrink-0 text-ink-3" />{t.status.reasons[reason]}
                </li>
            {/each}
        </ul>
        {/if}

        {#if code === "NOT_A_PARTY" && session.key}
            <div class="m-5 rounded-md bg-surface px-4 py-3 sm:mx-6">
                <p class="text-[12px] text-ink-3">{c.currentKey}</p>
                <p class="hash mt-0.5 text-[15px] font-medium">{session.key.fp}</p>
            </div>
        {/if}

        <div class="flex flex-wrap gap-2 border-t border-rule p-4 sm:px-6">
            {#if code === "NOT_A_PARTY"}
                <Button onclick={() => session.logout()}><KeyRound class="size-4" />{c.switchKey}</Button>
            {/if}
            {#if retryable}
                <Button onclick={onretry}><RotateCw class="size-4" />{t.common.retry}</Button>
            {/if}
            {#if code === "INVALID"}
                <Button variant="secondary"><Download class="size-4" />{c.downloads.pdfInvalid}</Button>
            {/if}
            <Button href="/c" variant="secondary"><FileSearch class="size-4" />{c.openTitle}</Button>
        </div>
    </div>
</section>
