<script lang="ts">
    import '../app.css';
    import { onMount } from 'svelte';
    import { settings } from '$lib/stores.svelte.js';
    import { meterStore } from '$lib/meterStore.svelte.js';
    import { evStore } from '$lib/evStore.svelte.js';
    import { priceStore } from '$lib/priceStore.svelte.js';
    import { browser } from '$app/environment';

    let { children, data } = $props();

    onMount(() => {
        settings.load();
        meterStore.load();
        evStore.load();
        priceStore.load();
    });

    $effect(() => {
        if (browser) settings.save();
    });
</script>

{@render children()}
