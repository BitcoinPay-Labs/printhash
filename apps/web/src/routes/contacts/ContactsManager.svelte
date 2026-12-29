<script lang="ts">
    import Building2 from "@lucide/svelte/icons/building-2"
    import FilePlus2 from "@lucide/svelte/icons/file-plus-2"
    import Fingerprint from "@lucide/svelte/icons/fingerprint"
    import Mail from "@lucide/svelte/icons/mail"
    import Pencil from "@lucide/svelte/icons/pencil"
    import Plus from "@lucide/svelte/icons/plus"
    import Search from "@lucide/svelte/icons/search"
    import ShieldAlert from "@lucide/svelte/icons/shield-alert"
    import StickyNote from "@lucide/svelte/icons/sticky-note"
    import Trash2 from "@lucide/svelte/icons/trash-2"
    import { fp, fromHex, parseCounterpartyPub, toHex } from "@printhash/bsc"
    import Button from "#lib/components/ui/Button.svelte"
    import CopyButton from "#lib/components/ui/CopyButton.svelte"
    import Dialog from "#lib/components/ui/Dialog.svelte"
    import Field from "#lib/components/ui/Field.svelte"
    import Notice from "#lib/components/ui/Notice.svelte"
    import { cardClass, inputClass, pageTitleClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { relay } from "#lib/relay.svelte.js"
    import { session } from "#lib/session.svelte.js"
    import { type ContactEntry, hasContactContent } from "#lib/vault.js"

    const c = $derived(i18n.t.contacts)

    let query = $state("")
    let dialogOpen = $state(false)
    let editingId = $state<string | null>(null)
    let deleteTarget = $state<ContactEntry | null>(null)

    let nameInput = $state("")
    let companyInput = $state("")
    let emailInput = $state("")
    let pubInput = $state("")
    let noteInput = $state("")
    let formError = $state<string | null>(null)
    let saving = $state(false)

    const pubTrimmed = $derived(pubInput.trim())
    const pubParsed = $derived(pubTrimmed === "" ? null : parseCounterpartyPub(pubTrimmed, session.key?.pub33))
    const pubError = $derived(pubParsed && !pubParsed.ok ? i18n.t.pubErrors[pubParsed.error.code] : null)
    const isWif = $derived(pubParsed !== null && !pubParsed.ok && pubParsed.error.code === "WIF")
    const pubFp = $derived(pubParsed?.ok ? fp(pubParsed.value.pub33).toUpperCase() : null)

    const filtered = $derived.by(() => {
        const q = query.trim().toLowerCase()
        if (!q) return session.contacts
        return session.contacts.filter((item) =>
            [item.name, item.company, item.email, item.pubHex, item.note].some((v) => v.toLowerCase().includes(q)),
        )
    })

    function contactTitle(item: ContactEntry): string {
        return item.name || item.company || item.email || (item.pubHex ? shortPub(item.pubHex) : "") || item.note || c.unnamed
    }

    function shortPub(hex: string): string {
        if (hex.length <= 18) return hex
        return `${hex.slice(0, 10)}…${hex.slice(-8)}`
    }

    function pubFingerprint(hex: string): string | null {
        const bytes = fromHex(hex)
        if (!bytes || bytes.length !== 33) return null
        return fp(bytes).toUpperCase()
    }

    function openAdd() {
        editingId = null
        nameInput = ""
        companyInput = ""
        emailInput = ""
        pubInput = ""
        noteInput = ""
        formError = null
        dialogOpen = true
    }

    function openEdit(item: ContactEntry) {
        editingId = item.id
        nameInput = item.name
        companyInput = item.company
        emailInput = item.email
        pubInput = item.pubHex
        noteInput = item.note
        formError = null
        dialogOpen = true
    }

    function closeDialog() {
        dialogOpen = false
        formError = null
    }

    async function handleSave(event: SubmitEvent) {
        event.preventDefault()
        formError = null

        const input = {
            name: nameInput.trim(),
            company: companyInput.trim(),
            email: emailInput.trim(),
            pubHex: pubTrimmed,
            note: noteInput.trim(),
        }

        if (!hasContactContent(input)) {
            formError = c.emptyError
            return
        }

        let normalizedPub = ""
        if (pubTrimmed !== "") {
            const parsed = parseCounterpartyPub(pubTrimmed, session.key?.pub33)
            if (!parsed.ok) return
            normalizedPub = toHex(parsed.value.pub33)
        }

        saving = true
        try {
            await session.upsertContact(
                {
                    name: input.name,
                    company: input.company,
                    email: input.email,
                    pubHex: normalizedPub,
                    note: input.note,
                },
                editingId ?? undefined,
            )
            dialogOpen = false
        } finally {
            saving = false
        }
    }

    async function confirmDelete() {
        if (!deleteTarget) return
        const id = deleteTarget.id
        deleteTarget = null
        await session.removeContact(id)
    }
</script>

<header class="dash-rule flex flex-col gap-4 border-b pb-8 sm:flex-row sm:items-end sm:justify-between">
    <div class="flex items-baseline gap-3">
        <h1 class={pageTitleClass}>{c.title}</h1>
        {#if session.contacts.length > 0}
            <span class="font-mono text-[12px] text-ink-3 tabular-nums">{c.count(session.contacts.length)}</span>
        {/if}
    </div>
    <div class="shrink-0">
        <Button variant="primary" onclick={openAdd}>
            <Plus class="size-4" />{c.add}
        </Button>
    </div>
</header>

<div class="mt-8 space-y-4">
    {#if session.contacts.length > 0}
        <div class="relative max-w-sm">
            <Search class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
            <input
                type="search"
                bind:value={query}
                placeholder={c.searchPlaceholder}
                aria-label={c.searchPlaceholder}
                class="{inputClass} pl-9"
            />
        </div>
    {/if}

    {#if filtered.length > 0}
        <ul class="{cardClass} divide-y divide-rule">
            {#each filtered as item (item.id)}
                {@const title = contactTitle(item)}
                {@const itemFp = item.pubHex ? pubFingerprint(item.pubHex) : null}
                <li class="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between sm:p-5">
                    <div class="min-w-0 flex-1 space-y-1.5">
                        <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                            <p class="truncate text-[15px] font-semibold text-ink">{title}</p>
                            {#if item.company && item.company !== title}
                                <span class="inline-flex items-center gap-1 text-[13px] text-ink-2">
                                    <Building2 class="size-3.5 shrink-0 text-ink-3" />
                                    <span class="truncate">{item.company}</span>
                                </span>
                            {/if}
                        </div>

                        <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-ink-2">
                            {#if item.email && item.email !== title}
                                <span class="inline-flex min-w-0 items-center gap-1.5">
                                    <Mail class="size-3.5 shrink-0 text-ink-3" />
                                    <span class="truncate">{item.email}</span>
                                </span>
                            {/if}
                            {#if item.pubHex}
                                <span class="inline-flex min-w-0 items-center gap-1.5 font-mono text-[12px] text-ink-3">
                                    <Fingerprint class="size-3.5 shrink-0" />
                                    {#if itemFp}<span>{itemFp}</span>{/if}
                                    <span class="truncate">{shortPub(item.pubHex)}</span>
                                </span>
                            {/if}
                        </div>

                        {#if item.note && item.note !== title}
                            <p class="flex items-start gap-1.5 text-[12.5px] leading-relaxed text-ink-3">
                                <StickyNote class="mt-0.5 size-3.5 shrink-0" />
                                <span class="whitespace-pre-wrap break-words">{item.note}</span>
                            </p>
                        {/if}
                    </div>

                    <div class="flex shrink-0 flex-wrap items-center gap-1.5">
                        {#if item.pubHex}
                            <CopyButton value={item.pubHex} label={c.copyPub} />
                            <Button
                                href={relay.writesEnabled ? `/new?to=${item.pubHex}` : undefined}
                                variant="secondary"
                                size="sm"
                                disabled={!relay.writesEnabled}
                            >
                                <FilePlus2 class="size-3.5" />{c.createContract}
                            </Button>
                        {/if}
                        <button
                            type="button"
                            onclick={() => openEdit(item)}
                            aria-label={c.edit}
                            title={c.edit}
                            class="grid size-8 place-items-center rounded-full text-ink-3 transition-colors hover:bg-hover hover:text-ink"
                        >
                            <Pencil class="size-3.5" />
                        </button>
                        <button
                            type="button"
                            onclick={() => (deleteTarget = item)}
                            aria-label={c.delete}
                            title={c.delete}
                            class="grid size-8 place-items-center rounded-full text-ink-3 transition-colors hover:bg-hover hover:text-danger"
                        >
                            <Trash2 class="size-3.5" />
                        </button>
                    </div>
                </li>
            {/each}
        </ul>
    {:else if session.contacts.length === 0}
        <div class="{cardClass} flex flex-col items-start gap-4 p-6">
            <Button variant="secondary" onclick={openAdd}>
                <Plus class="size-4" />{c.add}
            </Button>
        </div>
    {/if}
</div>

<Dialog open={dialogOpen} onclose={closeDialog} title={editingId ? c.editTitle : c.addTitle} width="md">
    <form onsubmit={handleSave} class="mt-2 space-y-4" novalidate>
        <Field label={c.nameLabel} for="contact-name" hint={c.optional}>
            <input
                id="contact-name"
                type="text"
                autocomplete="off"
                placeholder={c.namePlaceholder}
                bind:value={nameInput}
                oninput={() => (formError = null)}
                class={inputClass}
            />
        </Field>

        <Field label={c.companyLabel} for="contact-company" hint={c.optional}>
            <input
                id="contact-company"
                type="text"
                autocomplete="off"
                placeholder={c.companyPlaceholder}
                bind:value={companyInput}
                oninput={() => (formError = null)}
                class={inputClass}
            />
        </Field>

        <Field label={c.emailLabel} for="contact-email" hint={c.optional}>
            <input
                id="contact-email"
                type="email"
                autocomplete="off"
                placeholder={c.emailPlaceholder}
                bind:value={emailInput}
                oninput={() => (formError = null)}
                class={inputClass}
            />
        </Field>

        <Field label={c.pubLabel} for="contact-pub" hint={c.optional} error={isWif ? null : pubError}>
            <textarea
                id="contact-pub"
                rows="2"
                spellcheck="false"
                autocomplete="off"
                placeholder={c.pubPlaceholder}
                bind:value={pubInput}
                oninput={() => (formError = null)}
                aria-invalid={pubError ? "true" : undefined}
                class="{inputClass} h-auto resize-none py-2.5 font-mono text-[13px] leading-relaxed break-all"
            ></textarea>
        </Field>

        {#if isWif}
            <Notice tone="danger" icon={ShieldAlert}>{i18n.t.pubErrors.WIF}</Notice>
        {:else if pubFp}
            <p class="flex items-center gap-1.5 font-mono text-[12px] text-ink-3">
                <Fingerprint class="size-3.5" />fp {pubFp}
            </p>
        {/if}

        <Field label={c.noteLabel} for="contact-note" hint={c.optional}>
            <textarea
                id="contact-note"
                rows="2"
                placeholder={c.notePlaceholder}
                bind:value={noteInput}
                oninput={() => (formError = null)}
                class="{inputClass} h-auto resize-y py-2"
            ></textarea>
        </Field>

        {#if formError}
            <p class="text-[12.5px] text-danger" role="alert">{formError}</p>
        {/if}

        <div class="flex items-center justify-end gap-2 pt-2">
            <Button variant="ghost" onclick={closeDialog}>{i18n.t.common.cancel}</Button>
            <Button type="submit" variant="primary" disabled={saving || pubError !== null}>{c.save}</Button>
        </div>
    </form>
</Dialog>

<Dialog
    open={deleteTarget !== null}
    onclose={() => (deleteTarget = null)}
    title={c.delete}
    width="sm"
>
    {#if deleteTarget}
        <div class="mt-2 space-y-5">
            <p class="text-[13.5px] text-ink-2">{c.deleteConfirm}</p>
            <p class="truncate rounded-md bg-surface px-3 py-2 text-[13.5px] font-medium text-ink">
                {contactTitle(deleteTarget)}
            </p>
            <div class="flex items-center justify-end gap-2">
                <Button variant="ghost" onclick={() => (deleteTarget = null)}>{i18n.t.common.cancel}</Button>
                <Button variant="danger" onclick={confirmDelete}>{c.delete}</Button>
            </div>
        </div>
    {/if}
</Dialog>
