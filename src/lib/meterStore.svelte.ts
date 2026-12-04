import { browser } from '$app/environment';
import { billedPeak } from './evCosts.js';
import type { HourlyMeterData } from './types.js';

const STORAGE_KEY = 'ew-meter-data';
const PEAKS_KEY = 'ew-meter-peaks';

class MeterStore {
    data = $state<Record<string, HourlyMeterData[]>>({});
    /** Highest quarter-hour consumption power per day (kW), for the capacity tariff. */
    peaks = $state<Record<string, number>>({});

    load() {
        if (!browser) return;
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (raw) this.data = JSON.parse(raw);
            const rawPeaks = localStorage.getItem(PEAKS_KEY);
            if (rawPeaks) this.peaks = JSON.parse(rawPeaks);
        } catch {}
    }

    merge(incoming: Record<string, HourlyMeterData[]>, incomingPeaks: Record<string, number> = {}) {
        this.data = { ...this.data, ...incoming };
        this.peaks = { ...this.peaks, ...incomingPeaks };
        this.persist();
    }

    clear() {
        this.data = {};
        this.peaks = {};
        if (browser) {
            localStorage.removeItem(STORAGE_KEY);
            localStorage.removeItem(PEAKS_KEY);
        }
    }

    forDate(date: string): HourlyMeterData[] {
        return this.data[date] ?? [];
    }

    /** Highest daily peak (kW) in a month (YYYY-MM), or null if no peaks were imported. */
    peakForMonth(month: string): number | null {
        let max: number | null = null;
        for (const [date, kw] of Object.entries(this.peaks)) {
            if (date.startsWith(month) && (max === null || kw > max)) max = kw;
        }
        return max;
    }

    /** Billed capacity (kW) for a month: average of the last 12 monthly peaks. */
    billedPeakFor(month: string) {
        return billedPeak(this.peaks, month);
    }

    get dateCount() { return Object.keys(this.data).length; }

    get dateRange(): { from: string; to: string } | null {
        const dates = Object.keys(this.data).sort();
        if (dates.length === 0) return null;
        return { from: dates[0], to: dates[dates.length - 1] };
    }

    private persist() {
        if (!browser) return;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.data));
        localStorage.setItem(PEAKS_KEY, JSON.stringify(this.peaks));
    }
}

export const meterStore = new MeterStore();
