<script lang="ts">
    import { Receipt, Zap } from '@lucide/svelte';
    import { settings } from '$lib/stores.svelte.js';
    import { trackEvent } from '$lib/analytics.js';
</script>

<button
    onclick={() => { settings.fullCost = !settings.fullCost; trackEvent('price_basis_toggle', { fullCost: settings.fullCost }); }}
    aria-pressed={settings.fullCost}
    title={settings.fullCost
        ? 'Volledige kost per kWh incl. BTW: prijsformule + groene stroom, WKK, afnametarief en accijns (volgens je tariefinstellingen)'
        : 'Ruwe spotprijs zoals die uit de API komt, excl. BTW en toeslagen'}
    class="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-lg transition-colors
        {settings.fullCost
            ? 'bg-foreground text-background'
            : 'bg-accent text-accent-foreground hover:bg-border'}"
>
    {#if settings.fullCost}<Receipt size={13} />{:else}<Zap size={13} />{/if}
    {settings.fullCost ? 'Volledige kost incl. BTW' : 'Spotprijs'}
</button>
