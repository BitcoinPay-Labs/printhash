<script lang="ts" generics="T extends string">
    /* beautifului のピル型の切り替え。選んだ項目だけが浮き上がる */
    let {
        value = $bindable(),
        options,
        label,
        size = "md",
        class: className = "",
    }: {
        value: T
        options: { value: T; label: string }[]
        label: string
        size?: "sm" | "md"
        class?: string
    } = $props()
</script>

<div role="tablist" aria-label={label} class="inline-flex rounded-full bg-sunken p-0.5 {className}">
    {#each options as option (option.value)}
        {@const selected = option.value === value}
        <button
            type="button"
            role="tab"
            aria-selected={selected}
            onclick={() => (value = option.value)}
            class="flex-1 rounded-full px-3 font-medium whitespace-nowrap transition-colors {size === 'sm'
                ? 'h-6 text-[11.5px]'
                : 'h-8 text-[12.5px]'} {selected ? 'bg-raised text-ink shadow-1' : 'text-ink-3 hover:text-ink'}"
        >
            {option.label}
        </button>
    {/each}
</div>
