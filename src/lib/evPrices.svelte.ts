import { untrack } from 'svelte';
import { meterStore } from './meterStore.svelte.js';
import { priceStore } from './priceStore.svelte.js';
import { evStore } from './evStore.svelte.js';
import { loadMissingPrices } from './priceLoader.js';
import { getTodayBelgian } from './priceUtils.js';

export const COVERAGE_FROM = '2026-01-01';

/**
 * Loads the prices every EV calculation needs (metered days since
 * COVERAGE_FROM plus all EV hours). Call during component init; `loading`
 * is true while requests are in flight.
 */
export function useEvPrices() {
    const today = getTodayBelgian();
    let pending = $state(0);

    $effect(() => {
        const dates = new Set<string>();
        for (const d of Object.keys(meterStore.data)) if (d >= COVERAGE_FROM && d <= today) dates.add(d);
        for (const d of Object.keys(evStore.evHourly)) if (d <= today) dates.add(d);
        const missing = [...dates].filter((d) => !priceStore.data[d]);
        if (missing.length === 0) return;
        // `pending++` reads the counter too — untracked, or the effect would re-trigger itself
        untrack(() => { pending++; });
        loadMissingPrices(missing).finally(() => { pending--; });
    });

    return {
        get loading() { return pending > 0; }
    };
}
