<script lang="ts">
    /* 契約アドレスを貼り付けて契約ページへ移る。形式だけをここで確かめ、中身の検証は契約ページに任せる */
    import ArrowRight from "@lucide/svelte/icons/arrow-right"
    import { normalizeContractId } from "@printhash/bsc"
    import { goto } from "$app/navigation"
    import Button from "#lib/components/ui/Button.svelte"
    import Field from "#lib/components/ui/Field.svelte"
    import { cardClass, inputClass, sectionTitleClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"

    const d = $derived(i18n.t.dashboard)
    const id = $props.id()

    let value = $state("")
    let error = $state<string | null>(null)

    function submit(event: SubmitEvent) {
        event.preventDefault()
        const txid = normalizeContractId(value)
        if (txid === null) {
            error = d.badId
            return
        }
        error = null
        goto(`/c#${txid}`)
    }
</script>

<section class="{cardClass} p-5" aria-labelledby="{id}-title">
    <h2 id="{id}-title" class={sectionTitleClass}>{d.openTitle}</h2>
    <form class="mt-4 space-y-3" onsubmit={submit} novalidate>
        <Field label={d.openLabel} for="{id}-txid" {error}>
            <input
                id="{id}-txid"
                class="{inputClass} hash text-[13px]"
                placeholder={d.openPlaceholder}
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                aria-invalid={error ? "true" : undefined}
                bind:value
                oninput={() => (error = null)}
            />
        </Field>
        <Button type="submit" variant="secondary" class="w-full">{d.openSubmit}<ArrowRight class="size-4" /></Button>
    </form>
</section>
