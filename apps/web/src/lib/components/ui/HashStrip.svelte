<script lang="ts">
    /* アドレスや指紋を、4 文字ごとに区切った等幅の列で見せる。読み合わせしやすくするため */
    let { value, group = 4, class: className = "" }: { value: string; group?: number; class?: string } = $props()
    const chunks = $derived(value.match(new RegExp(`.{1,${group}}`, "g")) ?? [value])
</script>

<code class="hash flex flex-wrap gap-x-[0.6ch] gap-y-0.5 text-[12px] leading-5 text-ink {className}">
    {#each chunks as chunk, index (index)}
        <span class={index % 2 === 1 ? "text-ink-3" : undefined}>{chunk}</span>
    {/each}
</code>
