<script lang="ts">
    import ArrowLeft from "@lucide/svelte/icons/arrow-left"
    import { page } from "$app/state"
    import Button from "#lib/components/ui/Button.svelte"
    import { i18n } from "#lib/i18n.svelte.js"

    const ja = $derived(i18n.locale === "ja")
    const notFound = $derived(page.status === 404)
</script>

<svelte:head><title>{page.status} · PrintHash.</title></svelte:head>

<section class="phi-grid">
    <div class="mx-auto flex min-h-[64vh] max-w-5xl flex-col justify-end px-4 pb-16 sm:px-8">
        <p class="font-mono text-[11px] text-ink-3">{page.status}</p>
        <h1 class="mt-4 text-[38px] leading-[1.12] font-medium tracking-[-0.035em] sm:text-[56px]">
            {notFound ? (ja ? "見つかりません" : "Not found") : (ja ? "表示できません" : "Something went wrong")}
        </h1>
        {#if !notFound && page.error?.message}<p class="mt-4 text-[13px] text-ink-3">{page.error.message}</p>{/if}
        <div class="mt-10 flex flex-wrap gap-2">
            <Button href="/" variant="secondary"><ArrowLeft class="size-4" />{i18n.t.secure.backToTop}</Button>
            <Button href="/dashboard" variant="ghost">{i18n.t.home.ctaDashboard}</Button>
        </div>
    </div>
</section>
