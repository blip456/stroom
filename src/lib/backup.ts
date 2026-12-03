import { browser } from '$app/environment';

/** localStorage keys that make up the user's own data (the price cache is rebuilt on demand). */
export const BACKUP_KEYS = ['ew-settings', 'ew-meter-data', 'ew-meter-peaks', 'ew-ev-data'];

export function createBackup(): string {
    const data: Record<string, unknown> = {};
    for (const key of BACKUP_KEYS) {
        const raw = browser ? localStorage.getItem(key) : null;
        if (raw) {
            try { data[key] = JSON.parse(raw); } catch { /* skip corrupt entry */ }
        }
    }
    return JSON.stringify({ app: 'stroom', version: 1, exportedAt: new Date().toISOString(), data }, null, 2);
}

/** Restore a backup into localStorage. Returns the number of restored keys, or null if invalid. */
export function restoreBackup(text: string): number | null {
    try {
        const parsed = JSON.parse(text);
        if (parsed?.app !== 'stroom' || typeof parsed.data !== 'object' || parsed.data === null) return null;
        let n = 0;
        for (const key of BACKUP_KEYS) {
            if (key in parsed.data) {
                localStorage.setItem(key, JSON.stringify(parsed.data[key]));
                n++;
            }
        }
        return n;
    } catch {
        return null;
    }
}
