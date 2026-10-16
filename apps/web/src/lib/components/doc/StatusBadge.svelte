<script lang="ts">
    import Badge from "#lib/components/ui/Badge.svelte"
    import { i18n } from "#lib/i18n.svelte.js"
    import type { ContractStatus } from "#lib/mock/data.js"
    import { statusTone } from "./status.js"

    let { status, class: className = "" }: { status: ContractStatus; class?: string } = $props()
</script>

<Badge tone={statusTone[status]} dot class={className}>{i18n.t.status.labels[status]}</Badge>
