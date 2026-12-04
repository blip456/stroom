import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { fetchFromEneco, fetchFromApx, fetchFromEntsoe, fetchRangeFromEneco } from '$lib/apiParser.js';
import { DEFAULT_THRESHOLDS, getTodayBelgian, getTomorrowBelgian } from '$lib/priceUtils.js';
import { env } from '$env/dynamic/private';
import type { HourlyPrice } from '$lib/types.js';

async function fetchDay(date: string, entsoeKey: string | undefined): Promise<HourlyPrice[]> {
    try { return await fetchFromEneco(date, DEFAULT_THRESHOLDS); } catch { /* try next */ }
    try { return await fetchFromApx(date, DEFAULT_THRESHOLDS); } catch { /* try next */ }
    if (entsoeKey) {
        try { return await fetchFromEntsoe(date, entsoeKey, DEFAULT_THRESHOLDS); } catch { /* give up */ }
    }
    return [];
}

export const GET: RequestHandler = async ({ url }) => {
    const from = url.searchParams.get('from') ?? '';
    const to   = url.searchParams.get('to')   ?? '';

    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
        throw error(400, 'Expected from and to as YYYY-MM-DD with from ≤ to');
    }

    const today   = getTodayBelgian();
    const entsoeKey = env.ENTSOE_API_KEY;

    // Collect dates in range, capped at tomorrow (day-ahead prices publish
    // around 13:00 CET; before that, tomorrow simply returns no data) and
    // max 366 days.
    const tomorrow = getTomorrowBelgian();
    const dates: string[] = [];
    const cursor = new Date(from + 'T00:00:00Z');
    const end    = new Date(to   + 'T00:00:00Z');
    while (cursor <= end && dates.length < 366) {
        const iso = cursor.toISOString().slice(0, 10);
        if (iso <= tomorrow) dates.push(iso);
        cursor.setUTCDate(cursor.getUTCDate() + 1);
    }

    if (dates.length === 0) return json({ prices: {} });

    const prices: Record<string, HourlyPrice[]> = {};
    try {
        // Fast path: the whole range in a single upstream request
        const wanted = new Set(dates);
        const all = await fetchRangeFromEneco(dates[0], dates[dates.length - 1]);
        for (const [d, p] of Object.entries(all)) if (wanted.has(d) && p.length > 0) prices[d] = p;
    } catch {
        // Slow path: per-day lookups through the full fallback chain
        const results = await Promise.all(dates.map((d) => fetchDay(d, entsoeKey)));
        dates.forEach((d, i) => { if (results[i].length > 0) prices[d] = results[i]; });
    }

    // Ranges that end before today are immutable — cache them for a week.
    const cacheControl = to < today
        ? 'public, s-maxage=604800, stale-while-revalidate=86400'
        : 'public, s-maxage=3600, stale-while-revalidate=600';

    return json({ prices }, {
        headers: { 'Cache-Control': cacheControl }
    });
};
