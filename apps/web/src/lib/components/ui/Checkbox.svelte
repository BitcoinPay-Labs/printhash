<script lang="ts">
    let { label, checked = $bindable(false) }: { label: string; checked?: boolean } = $props()
    const id = $props.id()
</script>

<div class="flex items-start gap-2.5">
    <input {id} type="checkbox" class="mt-[3px] size-4 shrink-0 accent-[var(--ink)]" bind:checked />
    <label for={id} class="text-[13px] leading-relaxed text-ink">{label}</label>
</div>
