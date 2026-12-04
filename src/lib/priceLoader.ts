import { priceStore } from './priceStore.svelte.js';
import type { HourlyPrice } from './types.js';

// Months already requested this session. Days that stay empty (tomorrow before
// 13:00, gaps upstream) must not trigger a refetch every time the store changes.
const attempted = new Map<string, Promise<void>>();

function monthRange(month: string): { from: string; to: string } {
    const [y, m] = month.split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

/**
 * Fetch prices for the given dates that are not in the store yet.
 *
 * Requests are aligned to whole calendar months. The URL for a past month is
 * therefore identical for every visitor and every visit, so the CDN can serve
 * it from cache (the endpoint marks finished ranges as immutable), and the
 * server answers each month with a single upstream call.
 */
export async function loadMissingPrices(dates: string[]): Promise<void> {
    const months = new Set<string>();
    for (const d of new Set(dates)) {
        if (!priceStore.data[d]) months.add(d.slice(0, 7));
    }

    await Promise.all(
        [...months].sort().map((month) => {
            const existing = attempted.get(month);
            if (existing) return existing;

            const { from, to } = monthRange(month);
            const request = fetch(`/api/prices/range?from=${from}&to=${to}`)
                .then((res) => {
                    if (!res.ok) throw new Error(`HTTP ${res.status}`);
                    return res.json();
                })
                .then((body: { prices: Record<string, HourlyPrice[]> }) => priceStore.merge(body.prices))
                .catch(() => {
                    // Allow a retry on the next call; callers render with what is available
                    attempted.delete(month);
                });
            attempted.set(month, request);
            return request;
        })
    );
}
