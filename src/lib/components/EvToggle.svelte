<script lang="ts">
    import { EvCharger } from '@lucide/svelte';
    import { settings } from '$lib/stores.svelte.js';
    import { evStore } from '$lib/evStore.svelte.js';
    import { trackEvent } from '$lib/analytics.js';
</script>

{#if evStore.sessionCount > 0}
    <button
        onclick={() => { settings.includeEv = !settings.includeEv; trackEvent('ev_toggle', { include: settings.includeEv }); }}
        aria-pressed={settings.includeEv}
        title={settings.includeEv ? 'Verbruik inclusief EV-laden' : 'EV-laden uitgesloten (geschat op basis van je laadsessies)'}
        class="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-lg transition-colors
            {settings.includeEv
                ? 'bg-foreground text-background'
                : 'bg-accent text-accent-foreground hover:bg-border'}"
    >
        <EvCharger size={13} />
        {settings.includeEv ? 'Incl. EV' : 'Excl. EV (geschat)'}
    </button>
{/if}
