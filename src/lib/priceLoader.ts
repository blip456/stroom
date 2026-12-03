import { priceStore } from './priceStore.svelte.js';
import type { HourlyPrice } from './types.js';

const requested = new Set<string>();

/**
 * Fetch prices for the given dates that are not in the store yet, in
 * contiguous chunks of at most 31 days via /api/prices/range.
 */
export async function loadMissingPrices(dates: string[]): Promise<void> {
    const missing = [...new Set(dates)].filter((d) => !priceStore.data[d]).sort();
    if (missing.length === 0) return;

    const ranges: { from: string; to: string }[] = [];
    let start = missing[0];
    let prev = missing[0];
    for (const d of missing.slice(1)) {
        const span = (Date.parse(d) - Date.parse(start)) / 86_400_000;
        if (span >= 31) {
            ranges.push({ from: start, to: prev });
            start = d;
        }
        prev = d;
    }
    ranges.push({ from: start, to: prev });

    const todo = ranges.filter((r) => !requested.has(`${r.from}:${r.to}`));
    if (todo.length === 0) return;
    for (const r of todo) requested.add(`${r.from}:${r.to}`);

    await Promise.all(
        todo.map((r) =>
            fetch(`/api/prices/range?from=${r.from}&to=${r.to}`)
                .then((res) => res.json())
                .then((body: { prices: Record<string, HourlyPrice[]> }) => priceStore.merge(body.prices))
                .catch(() => { /* callers render with what is available */ })
        )
    );
}
