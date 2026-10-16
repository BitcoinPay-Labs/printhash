<script lang="ts">
    /*
     * ステップ 2。契約の相手の公開鍵、表示名、期限、証明ページの言語を決める。
     * 公開鍵が正しくても別人のものかもしれないので、指紋を大きく出して別の経路での照合を促す。
     */
    import CalendarClock from "@lucide/svelte/icons/calendar-clock"
    import Fingerprint from "@lucide/svelte/icons/fingerprint"
    import ShieldAlert from "@lucide/svelte/icons/shield-alert"
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert"
    import { untrack } from "svelte"
    import PaperSheet from "#lib/components/doc/PaperSheet.svelte"
    import Field from "#lib/components/ui/Field.svelte"
    import Notice from "#lib/components/ui/Notice.svelte"
    import Segmented from "#lib/components/ui/Segmented.svelte"
    import { cardClass, inputClass, sectionTitleClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { counterpartyKey, myKey, sampleDocument } from "#lib/mock/data.js"
    import { localIsoDate } from "./mock.js"

    let {
        view,
        canNext = $bindable(false),
        blocker = $bindable<string | null>(null),
    }: { view: string; canNext?: boolean; blocker?: string | null } = $props()

    const initial = untrack(() => view)
    const p = $derived(i18n.t.newContract.party)

    const presetPub: Record<string, string> = {
        filled: counterpartyKey.pub,
        expirySoon: counterpartyKey.pub,
        expiryPast: counterpartyKey.pub,
        address: "mzBc4XEFSdzCDcTxAgf6EZXgsZWpztRhef",
        wif: myKey.wif,
        self: myKey.pub,
        invalid: "04e1b9d4c7a26f08e5d3b1a9c74f2e6d",
    }
    let pub = $state(presetPub[initial] ?? "")
    let touched = $state(initial !== "empty")
    let issuerName = $state(initial === "empty" ? "" : sampleDocument.issuerName)
    let counterpartyName = $state(initial === "empty" ? "" : sampleDocument.counterpartyName)
    let expiryMode = $state<"none" | "date">(initial === "expirySoon" || initial === "expiryPast" || initial === "filled" ? "date" : "none")
    let expiry = $state(
        initial === "expirySoon" ? localIsoDate(0) : initial === "expiryPast" ? localIsoDate(-3) : localIsoDate(14),
    )
    let locale = $state<"ja" | "en">("ja")

    /* 形だけで見分ける。本物は曲線上の点かどうかまで確かめる */
    const pubError = $derived.by(() => {
        const value = pub.trim()
        const errors = i18n.t.pubErrors
        if (!value) return touched ? errors.EMPTY : null
        if (value === myKey.pub) return errors.SELF
        if (/^[mn1][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(value)) return errors.ADDRESS
        if (/^[cKL95][1-9A-HJ-NP-Za-km-z]{50,52}$/.test(value)) return errors.WIF
        if (!/^0[23][0-9a-fA-F]{64}$/.test(value)) return errors.NOT_COMPRESSED_PUBKEY
        return null
    })
    const pubOk = $derived(!pubError && pub.trim().length > 0)

    /* 指紋のモック。本物は公開鍵のハッシュから作る */
    const fpLong = $derived.by(() => {
        const value = pub.trim()
        if (value === counterpartyKey.pub) return counterpartyKey.fpLong
        return (value.slice(2, 34).toUpperCase().match(/.{1,4}/g) ?? []).join(" ")
    })
    const fpShort = $derived(fpLong.split(" ").slice(0, 2).join("·"))

    const expiryState = $derived.by(() => {
        if (expiryMode === "none") return { problem: null, soon: false }
        const problems = p.expiryProblems
        if (!expiry) return { problem: problems.MISSING, soon: false }
        const end = new Date(`${expiry}T23:59:59`)
        if (Number.isNaN(end.getTime())) return { problem: problems.INVALID, soon: false }
        const remaining = end.getTime() - Date.now()
        if (remaining <= 0) return { problem: problems.PAST, soon: false }
        return { problem: null, soon: remaining < 24 * 60 * 60 * 1000 }
    })

    const expiryLabel = $derived.by(() => {
        if (!expiry) return ""
        const date = new Date(`${expiry}T00:00:00`)
        if (Number.isNaN(date.getTime())) return expiry
        return date.toLocaleDateString(i18n.locale === "ja" ? "ja-JP" : "en-US", {
            year: "numeric",
            month: "long",
            day: "numeric",
            weekday: "short",
        })
    })

    $effect(() => {
        canNext = pubOk && !expiryState.problem
        blocker = null
    })
</script>

<div class="grid gap-8 lg:grid-cols-[minmax(0,1fr)_300px]">
    <div class="min-w-0 space-y-8">
        <!-- 公開鍵 -->
        <section class="space-y-4">
            <Field label={p.pubLabel} for="party-pub" error={pubError === i18n.t.pubErrors.WIF ? null : pubError}>
                <textarea
                    id="party-pub"
                    rows="2"
                    spellcheck="false"
                    autocomplete="off"
                    class="{inputClass} h-auto resize-none py-2.5 font-mono text-[13.5px] leading-relaxed break-all"
                    placeholder={p.pubPlaceholder}
                    bind:value={pub}
                    onblur={() => (touched = true)}
                    aria-invalid={pubError ? "true" : undefined}
                ></textarea>
            </Field>
            {#if pubError === i18n.t.pubErrors.WIF}
                <Notice tone="danger" icon={ShieldAlert}>{i18n.t.pubErrors.WIF}</Notice>
            {/if}

            {#if pubOk}
                <!-- 指紋は声に出して読み合わせやすいよう、4 文字ずつ大きく並べる -->
                <div class="rounded-lg border border-ai/25 bg-ai-soft p-5">
                    <p class="flex items-center gap-2 text-[13px] font-semibold text-ai">
                        <Fingerprint class="size-4" />{p.fpTitle}
                    </p>
                    <p class="mt-3 font-mono text-[12px] tracking-[0.12em] text-ink-3">fp {fpShort}</p>
                    <div class="mt-1 grid grid-cols-4 gap-x-3 gap-y-1.5 sm:gap-x-5">
                        {#each fpLong.split(" ") as group, index (index)}
                            <span
                                class="hash text-center text-[19px] font-semibold tracking-[0.08em] sm:text-[24px] {index % 2 === 1
                                    ? 'text-ink-2'
                                    : 'text-ink'}">{group}</span
                            >
                        {/each}
                    </div>
                    <p class="mt-4 flex items-start gap-2 border-t border-ai/20 pt-3 text-[12.5px] leading-relaxed text-ink-2">
                        <TriangleAlert class="mt-0.5 size-3.5 shrink-0 text-warn" />{p.fpLongCheck}
                    </p>
                </div>
            {/if}
        </section>

        <!-- 表示名 -->
        <section class="space-y-4 border-t border-rule pt-6">
            <h2 class={sectionTitleClass}>{p.namesTitle}</h2>
            <div class="grid gap-4 sm:grid-cols-2">
                <Field label={p.issuerNameLabel} for="party-issuer">
                    <input id="party-issuer" class={inputClass} bind:value={issuerName} maxlength="100" />
                </Field>
                <Field label={p.counterpartyNameLabel} for="party-counterparty">
                    <input id="party-counterparty" class={inputClass} bind:value={counterpartyName} maxlength="100" />
                </Field>
            </div>
        </section>

        <!-- 期限 -->
        <section class="space-y-3 border-t border-rule pt-6">
            <h2 class={sectionTitleClass}>{p.expiryLabel}</h2>
            <div class="max-w-[360px]">
                <Segmented
                    bind:value={expiryMode}
                    label={p.expiryLabel}
                    options={[
                        { value: "none", label: p.expiryNone },
                        { value: "date", label: p.expiryDate },
                    ]}
                />
            </div>
            {#if expiryMode === "date"}
                <div class="space-y-2">
                    <input
                        type="date"
                        class="{inputClass} max-w-[240px]"
                        bind:value={expiry}
                        aria-label={p.expiryDate}
                        aria-invalid={expiryState.problem ? "true" : undefined}
                    />
                    {#if expiryState.problem}
                        <p class="text-[12.5px] text-danger" role="alert">{expiryState.problem}</p>
                    {:else}
                        <p class="flex items-center gap-2 text-[13px] text-ink">
                            <CalendarClock class="size-4 text-ink-3" />{p.expiryUntil(expiryLabel)}
                        </p>
                    {/if}
                    {#if expiryState.soon}
                        <Notice tone="warn" icon={TriangleAlert}>{p.expirySoon}</Notice>
                    {/if}
                </div>
            {/if}
        </section>

        <!-- 証明ページの言語 -->
        <section class="space-y-3 border-t border-rule pt-6">
            <h2 class={sectionTitleClass}>{p.localeLabel}</h2>
            <div class="max-w-[360px]">
                <Segmented
                    bind:value={locale}
                    label={p.localeLabel}
                    options={[
                        { value: "ja", label: p.localeJa },
                        { value: "en", label: p.localeEn },
                    ]}
                />
            </div>
        </section>
    </div>

    <!-- 整えている書類と、その宛先。紙を手元に置いたまま相手を決める感覚にする -->
    <aside class="hidden lg:block">
        <div class="sticky top-24 space-y-3">
            <div class="{cardClass} p-4">
                <p class="text-[12px] text-ink-3">{i18n.t.newContract.steps.upload}</p>
                <p class="mt-0.5 truncate text-[14px] font-semibold">{sampleDocument.title}</p>
                <dl class="mt-3 space-y-1.5 border-t border-rule pt-3 text-[12.5px]">
                    <div class="flex justify-between gap-3">
                        <dt class="text-ink-3">{i18n.t.newContract.steps.party}</dt>
                        <dd class="hash text-right {pubOk ? 'text-ai' : 'text-ink-3'}">{pubOk ? fpShort : "—"}</dd>
                    </div>
                    <div class="flex justify-between gap-3">
                        <dt class="text-ink-3">{p.expiryLabel}</dt>
                        <dd class="text-right">{expiryMode === "none" ? p.expiryNone : expiry || "—"}</dd>
                    </div>
                </dl>
            </div>
            <div class="rotate-[1.2deg] px-3"><PaperSheet page={1} title={sampleDocument.title} /></div>
        </div>
    </aside>
</div>
