<script lang="ts">
    /*
     * ステップ 2。契約の相手の公開鍵、表示名、期限、証明ページの言語を決める（SPEC §8.2、§1.3）。
     * 公開鍵が正しくても別人のものかもしれないので、指紋を大きく出して別の経路での照合を促す
     */
    import CalendarClock from "@lucide/svelte/icons/calendar-clock"
    import Check from "@lucide/svelte/icons/check"
    import Fingerprint from "@lucide/svelte/icons/fingerprint"
    import Info from "@lucide/svelte/icons/info"
    import ShieldAlert from "@lucide/svelte/icons/shield-alert"
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert"
    import UserPlus from "@lucide/svelte/icons/user-plus"
    import Users from "@lucide/svelte/icons/users"
    import { fp, fpLong, Locale as DocLocale, NAME_MAX_CHARS, parseCounterpartyPub, toHex } from "@printhash/bsc"
    import Button from "#lib/components/ui/Button.svelte"
    import Field from "#lib/components/ui/Field.svelte"
    import Notice from "#lib/components/ui/Notice.svelte"
    import Segmented from "#lib/components/ui/Segmented.svelte"
    import { inputClass, sectionTitleClass } from "#lib/components/ui/styles.js"
    import { localDateValue } from "#lib/contract/fill-input.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { checkExpiry, checkMetaText, expiryFromDate } from "#lib/new/draft.js"
    import { updateDraft } from "#lib/new/draft-store.js"
    import { newContract } from "#lib/new/state.svelte.js"
    import { session } from "#lib/session.svelte.js"
    import type { ContactEntry } from "#lib/vault.js"

    let { nowSec }: { nowSec: number } = $props()

    const p = $derived(i18n.t.newContract.party)
    const draft = $derived(newContract.draft)
    let touched = $state(false)
    let savingContact = $state(false)

    const parsed = $derived(parseCounterpartyPub(draft.counterpartyInput, session.key?.pub33))
    const parsedHex = $derived(parsed.ok ? toHex(parsed.value.pub33) : null)
    const selectableContacts = $derived(session.contacts.filter((c) => c.pubHex !== "" || c.name !== ""))
    const alreadyInContacts = $derived(
        parsedHex !== null && session.contacts.some((c) => c.pubHex === parsedHex),
    )

    function applyContact(contact: ContactEntry) {
        updateDraft((d) => ({
            ...d,
            counterpartyInput: contact.pubHex || d.counterpartyInput,
            counterpartyName: contact.name || d.counterpartyName,
        }))
    }

    async function saveCurrentAsContact() {
        if (!parsedHex || savingContact) return
        savingContact = true
        try {
            await session.upsertContact({
                name: draft.counterpartyName.trim(),
                pubHex: parsedHex,
            })
        } finally {
            savingContact = false
        }
    }
    const pubError = $derived(
        parsed.ok || (!touched && parsed.error.code === "EMPTY") ? null : i18n.t.pubErrors[parsed.error.code],
    )
    const isWif = $derived(!parsed.ok && parsed.error.code === "WIF")
    const fpLongText = $derived(parsed.ok ? fpLong(parsed.value.pub33).toUpperCase() : "")
    const fpGroups = $derived(fpLongText.match(/.{1,4}/g) ?? [])
    const prefilled = $derived(
        newContract.state.prefillTo !== null && newContract.state.prefillTo === draft.counterpartyInput.trim(),
    )

    const expiryProblem = $derived(checkExpiry(draft.expiry, nowSec))
    const expiryEnd = $derived(draft.expiry.kind === "date" ? expiryFromDate(draft.expiry.date) : null)
    const expirySoon = $derived(expiryEnd !== null && expiryProblem === null && expiryEnd - nowSec < 24 * 60 * 60)
    const expiryLabel = $derived(
        expiryEnd === null
            ? ""
            : new Date(expiryEnd * 1000).toLocaleDateString(i18n.tag, {
                  year: "numeric",
                  month: "long",
                  day: "numeric",
                  weekday: "short",
              }),
    )
    const issuerNameProblem = $derived(checkMetaText(draft.issuerName, 0, NAME_MAX_CHARS))
    const counterpartyNameProblem = $derived(checkMetaText(draft.counterpartyName, 0, NAME_MAX_CHARS))
    const locale = $derived(newContract.docLocale === DocLocale.Ja ? "ja" : "en")
</script>

<div>
    <div class="min-w-0 space-y-8">
        <!-- 公開鍵 -->
        <section class="space-y-4">
            {#if selectableContacts.length > 0}
                <div class="space-y-2">
                    <p class="flex items-center gap-1.5 text-[12.5px] font-medium text-ink-2">
                        <Users class="size-3.5 text-ink-3" />{p.pickContact}
                    </p>
                    <div class="flex flex-wrap gap-1.5">
                        {#each selectableContacts as contact (contact.id)}
                            {@const label =
                                contact.name ||
                                contact.company ||
                                contact.email ||
                                `${contact.pubHex.slice(0, 10)}…`}
                            {@const selected = parsedHex !== null && contact.pubHex === parsedHex}
                            <button
                                type="button"
                                onclick={() => applyContact(contact)}
                                class="inline-flex h-8 max-w-full items-center gap-1.5 rounded-full border px-3 text-[12.5px] font-medium transition-colors {selected
                                    ? 'border-ink bg-ink text-paper'
                                    : 'border-rule-strong bg-raised text-ink hover:bg-hover'}"
                            >
                                <span class="truncate">{label}</span>
                                {#if contact.company && contact.name}
                                    <span class="truncate text-[11.5px] {selected ? 'text-paper/75' : 'text-ink-3'}"
                                        >{contact.company}</span
                                    >
                                {/if}
                            </button>
                        {/each}
                    </div>
                </div>
            {/if}

            <Field label={p.pubLabel} for="party-pub" error={isWif ? null : pubError}>
                <textarea
                    id="party-pub"
                    rows="2"
                    spellcheck="false"
                    autocomplete="off"
                    class="{inputClass} h-auto resize-none py-2.5 font-mono text-[13.5px] leading-relaxed break-all"
                    placeholder={p.pubPlaceholder}
                    value={draft.counterpartyInput}
                    oninput={(event) => {
                        const value = event.currentTarget.value
                        updateDraft((d) => ({ ...d, counterpartyInput: value }))
                    }}
                    onblur={() => (touched = true)}
                    aria-invalid={pubError ? "true" : undefined}
                ></textarea>
            </Field>
            {#if isWif}
                <Notice tone="danger" icon={ShieldAlert}>{i18n.t.pubErrors.WIF}</Notice>
            {/if}
            {#if prefilled}
                <p class="flex items-center gap-2 text-[12.5px] text-ink-3"><Info class="size-3.5" />{p.prefilled}</p>
            {/if}

            {#if parsed.ok}
                <!-- 指紋は声に出して読み合わせやすいよう、4 文字ずつ大きく並べる -->
                <div class="rounded-lg border border-note/25 bg-note-soft p-5">
                    <p class="flex items-center gap-2 text-[13px] font-semibold text-note">
                        <Fingerprint class="size-4" />{p.fpTitle}
                    </p>
                    <p class="mt-3 font-mono text-[12px] tracking-[0.12em] text-ink-3">fp {fp(parsed.value.pub33).toUpperCase()}</p>
                    <div class="mt-1 grid grid-cols-5 gap-x-3 gap-y-1.5 sm:gap-x-5">
                        {#each fpGroups as group, index (index)}
                            <span
                                class="hash text-center text-[19px] font-semibold tracking-[0.08em] sm:text-[24px] {index % 2 === 1
                                    ? 'text-ink-2'
                                    : 'text-ink'}">{group}</span
                            >
                        {/each}
                    </div>
                    <p class="mt-4 flex items-start gap-2 border-t border-note/20 pt-3 text-[12.5px] leading-relaxed text-ink-2">
                        <TriangleAlert class="mt-0.5 size-3.5 shrink-0 text-warn" />{p.fpLongCheck}
                    </p>
                </div>
                <div class="flex items-center">
                    {#if alreadyInContacts}
                        <span class="inline-flex items-center gap-1.5 text-[12.5px] text-ink-3">
                            <Check class="size-3.5 text-ok" />{p.savedAsContact}
                        </span>
                    {:else}
                        <Button
                            variant="secondary"
                            size="sm"
                            disabled={savingContact}
                            onclick={saveCurrentAsContact}
                        >
                            <UserPlus class="size-3.5" />{p.saveAsContact}
                        </Button>
                    {/if}
                </div>
            {/if}
        </section>

        <!-- 表示名 -->
        <section class="space-y-4 border-t border-rule pt-6">
            <h2 class={sectionTitleClass}>{p.namesTitle}</h2>
            <div class="grid gap-4 sm:grid-cols-2">
                <Field
                    label={p.issuerNameLabel}
                    for="party-issuer"
                    error={issuerNameProblem ? i18n.t.newContract.textProblems[issuerNameProblem] : null}
                >
                    <input
                        id="party-issuer"
                        class={inputClass}
                        value={draft.issuerName}
                        oninput={(event) => {
                            const value = event.currentTarget.value
                            updateDraft((d) => ({ ...d, issuerName: value }))
                        }}
                    />
                </Field>
                <Field
                    label={p.counterpartyNameLabel}
                    for="party-counterparty"
                    error={counterpartyNameProblem ? i18n.t.newContract.textProblems[counterpartyNameProblem] : null}
                >
                    <input
                        id="party-counterparty"
                        class={inputClass}
                        value={draft.counterpartyName}
                        oninput={(event) => {
                            const value = event.currentTarget.value
                            updateDraft((d) => ({ ...d, counterpartyName: value }))
                        }}
                    />
                </Field>
            </div>
        </section>

        <!-- 期限 -->
        <section class="space-y-3 border-t border-rule pt-6">
            <h2 class={sectionTitleClass}>{p.expiryLabel}</h2>
            <div class="max-w-[360px]">
                <Segmented
                    bind:value={
                        () => draft.expiry.kind,
                        (kind) =>
                            updateDraft((d) => ({
                                ...d,
                                expiry: kind === "none" ? { kind: "none" } : { kind: "date", date: localDateValue(new Date(Date.now() + 14 * 86_400_000)) },
                            }))
                    }
                    label={p.expiryLabel}
                    options={[
                        { value: "none", label: p.expiryNone },
                        { value: "date", label: p.expiryDate },
                    ]}
                />
            </div>
            {#if draft.expiry.kind === "date"}
                <div class="space-y-2">
                    <input
                        type="date"
                        class="{inputClass} max-w-[240px]"
                        value={draft.expiry.date}
                        oninput={(event) => {
                            const date = event.currentTarget.value
                            updateDraft((d) => ({ ...d, expiry: { kind: "date", date } }))
                        }}
                        aria-label={p.expiryDate}
                        aria-invalid={expiryProblem ? "true" : undefined}
                    />
                    {#if expiryProblem}
                        <p class="text-[12.5px] text-ink" role="alert">{p.expiryProblems[expiryProblem]}</p>
                    {:else}
                        <p class="flex items-center gap-2 text-[13px] text-ink">
                            <CalendarClock class="size-4 text-ink-3" />{p.expiryUntil(expiryLabel)}
                        </p>
                    {/if}
                    {#if expirySoon}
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
                    bind:value={
                        () => locale,
                        (v) => updateDraft((d) => ({ ...d, locale: v === "ja" ? DocLocale.Ja : DocLocale.En }))
                    }
                    label={p.localeLabel}
                    options={[
                        { value: "ja", label: p.localeJa },
                        { value: "en", label: p.localeEn },
                    ]}
                />
            </div>
        </section>
    </div>

</div>
