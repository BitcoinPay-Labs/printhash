<script lang="ts">
    /* ハッシュなしで /c を開いたときの入口。形式だけを確かめ、ハッシュに入れて同じページで開く */
    import FileSearch from "@lucide/svelte/icons/file-search"
    import { goto } from "$app/navigation"
    import Button from "#lib/components/ui/Button.svelte"
    import Field from "#lib/components/ui/Field.svelte"
    import { cardClass, eyebrowClass, inputClass, pageTitleClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"

    const c = $derived(i18n.t.contractPage)
    const id = $props.id()

    let value = $state("")
    let error = $state<string | null>(null)

    function submit(event: SubmitEvent) {
        event.preventDefault()
        const txid = value.trim().toLowerCase()
        if (!/^[0-9a-f]{64}$/.test(txid)) {
            error = i18n.t.status.reasons.BAD_ID
            return
        }
        error = null
        // 確認用の ?state= を外し、ハッシュだけで契約を開く
        goto(`/c#${txid}`, { replace: false })
    }
</script>

<section class="mx-auto max-w-xl px-4 py-14 sm:px-6 sm:py-20">
    <p class={eyebrowClass}>{c.eyebrow}</p>
    <h1 class="{pageTitleClass} mt-2">{c.openTitle}</h1>
    <form class="{cardClass} trim-marks mt-8 space-y-4 p-5 sm:p-6" onsubmit={submit} novalidate>
        <Field label={c.openLabel} for="{id}-txid" {error}>
            <input
                id="{id}-txid"
                class="{inputClass} hash text-[13px]"
                placeholder={c.openPlaceholder}
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                aria-invalid={error ? "true" : undefined}
                bind:value
                oninput={() => (error = null)}
            />
        </Field>
        <Button type="submit" class="w-full"><FileSearch class="size-4" />{c.openTitle}</Button>
    </form>
</section>
