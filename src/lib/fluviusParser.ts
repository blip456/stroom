import type { HourlyMeterData } from './types.js';

export type FluviusFileType = 'kwartiertotalen' | 'dagtotalen' | 'unknown';

export interface ParseResult {
    data: Record<string, HourlyMeterData[]>; // keyed by YYYY-MM-DD
    peaks: Record<string, number>;           // highest quarter-hour consumption power per day (kW)
    rowsRead: number;
    daysFound: number;
    daysSkipped: number; // days present in file but with no valid readings (e.g. "Geen verbruik")
    dateFrom: string | null; // earliest YYYY-MM-DD with data
    dateTo: string | null;   // latest YYYY-MM-DD with data
    fileType: FluviusFileType;
}

/**
 * Parse a Fluvius digital-meter CSV/TSV export.
 * Handles both tab-separated and semicolon-separated files.
 * Aggregates 15-min intervals into hourly totals.
 * Rows with empty Volume (e.g. "Geen verbruik") are skipped and counted separately.
 */
export function parseFluviusCsv(text: string): ParseResult {
    // Strip UTF-8 BOM if present
    const cleaned = text.startsWith('﻿') ? text.slice(1) : text;
    const lines = cleaned.split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < 2) return { data: {}, peaks: {}, rowsRead: 0, daysFound: 0, daysSkipped: 0, dateFrom: null, dateTo: null, fileType: 'unknown' };

    // Auto-detect separator from header line
    const sep = lines[0].includes('\t') ? '\t' : ';';
    const dataLines = lines.slice(1); // skip header

    // Detect file type by comparing From date (col 0) and To date (col 2) on first data row.
    // kwartiertotalen: same date, 15-min apart. dagtotalen: to-date is the next calendar day.
    let fileType: FluviusFileType = 'unknown';
    const firstCols = dataLines[0]?.split(sep);
    if (firstCols && firstCols.length >= 4) {
        fileType = firstCols[0].trim() === firstCols[2].trim() ? 'kwartiertotalen' : 'dagtotalen';
    }

    // Dagtotalen files have no hourly breakdown — reject early with a clear signal.
    if (fileType === 'dagtotalen') {
        return { data: {}, peaks: {}, rowsRead: 0, daysFound: 0, daysSkipped: 0, dateFrom: null, dateTo: null, fileType };
    }

    // Track dates that appear in the file (for skipped-day count)
    const seenDates = new Set<string>();

    // Accumulate per date → hour → {consumption, injection}
    const acc: Record<string, Record<number, { consumption: number; injection: number }>> = {};
    // Per quarter-hour consumption (all Afname registers summed) → daily peak power
    const quarters: Record<string, number> = {}; // `${isoDate}|${HH:MM}` → kWh
    let rowsRead = 0;

    for (const line of dataLines) {
        const cols = line.split(sep);
        if (cols.length < 10) continue;

        const fromDate  = cols[0].trim(); // DD-MM-YYYY
        const fromTime  = cols[1].trim(); // HH:MM:SS
        const register  = cols[7].trim(); // "Afname Nacht", "Injectie Dag", …
        const volumeStr = cols[8].trim(); // "0,026" (Belgian decimal comma)

        if (!fromDate || !fromTime || !register) continue;

        // "01-05-2026" → "2026-05-01"
        const parts = fromDate.split('-');
        if (parts.length !== 3) continue;
        const isoDate = `${parts[2]}-${parts[1]}-${parts[0]}`;

        seenDates.add(isoDate);

        // Skip rows with no volume (e.g. "Geen verbruik" status)
        if (!volumeStr) continue;

        const hour = parseInt(fromTime.split(':')[0], 10);
        if (isNaN(hour)) continue;

        const volume = parseFloat(volumeStr.replace(',', '.'));
        if (isNaN(volume)) continue;

        const isConsumption = register.startsWith('Afname');
        const isInjection   = register.startsWith('Injectie');
        if (!isConsumption && !isInjection) continue;

        acc[isoDate] ??= {};
        acc[isoDate][hour] ??= { consumption: 0, injection: 0 };

        if (isConsumption) {
            acc[isoDate][hour].consumption += volume;
            const qKey = `${isoDate}|${fromTime.slice(0, 5)}`;
            quarters[qKey] = (quarters[qKey] ?? 0) + volume;
        }
        if (isInjection)   acc[isoDate][hour].injection   += volume;

        rowsRead++;
    }

    const data: Record<string, HourlyMeterData[]> = {};
    for (const [date, hours] of Object.entries(acc)) {
        data[date] = Object.entries(hours)
            .map(([h, v]) => ({
                hour:            parseInt(h, 10),
                consumptionKwh:  Math.round(v.consumption * 1000) / 1000,
                injectionKwh:    Math.round(v.injection   * 1000) / 1000
            }))
            .sort((a, b) => a.hour - b.hour);
    }

    // Quarter-hour kWh × 4 = average power in kW; keep the daily maximum
    const peaks: Record<string, number> = {};
    for (const [key, kwh] of Object.entries(quarters)) {
        const date = key.split('|')[0];
        const kw = Math.round(kwh * 4 * 1000) / 1000;
        if (kw > (peaks[date] ?? 0)) peaks[date] = kw;
    }

    const daysFound  = Object.keys(data).length;
    const daysSkipped = seenDates.size - daysFound;
    const sortedDates = Object.keys(data).sort();

    return {
        data,
        peaks,
        rowsRead,
        daysFound,
        daysSkipped,
        dateFrom: sortedDates[0] ?? null,
        dateTo:   sortedDates[sortedDates.length - 1] ?? null,
        fileType,
    };
}
