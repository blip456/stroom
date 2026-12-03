/** One charging session from the charge-point provider's export. */
export interface EvSession {
    id: string;
    start: string; // local wall-clock 'YYYY-MM-DDTHH:mm:ss'
    end: string;
    kwh: number;
    amount: number; // € reimbursed for this session
    card: string;
    location: string;
}

export interface EvParseResult {
    sessions: Record<string, EvSession>;
    rowsRead: number;
    sessionsFound: number;
    skipped: number;
    dateFrom: string | null; // YYYY-MM-DD
    dateTo: string | null;
    error: 'no_header' | 'no_data' | null;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Excel dates arrive as Date with UTC fields equal to the wall-clock time. */
function toLocalIso(v: unknown): string | null {
    if (v instanceof Date && !isNaN(v.getTime())) {
        return `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}T${pad(v.getUTCHours())}:${pad(v.getUTCMinutes())}:${pad(v.getUTCSeconds())}`;
    }
    if (typeof v !== 'string') return null;
    const s = v.trim();
    // 2026-11-28 22:43:38 | 2026-11-28T22:43:38
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? '00'}`;
    // 28-11-2026 22:43[:38] or 28/11/2026 22:43
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (m) return `${m[3]}-${pad(+m[2])}-${pad(+m[1])}T${pad(+m[4])}:${m[5]}:${m[6] ?? '00'}`;
    return null;
}

function toNumber(v: unknown): number | null {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (typeof v !== 'string') return null;
    const s = v.trim().replace(/\s/g, '');
    if (!s) return null;
    // Belgian "1.234,56" or "12,5" vs "12.5"
    const n = s.includes(',') ? parseFloat(s.replace(/\./g, '').replace(',', '.')) : parseFloat(s);
    return isNaN(n) ? null : n;
}

const norm = (h: unknown) => String(h ?? '').trim().toLowerCase();

function findCol(header: string[], tests: RegExp[]): number {
    for (const t of tests) {
        const i = header.findIndex((h) => t.test(h));
        if (i >= 0) return i;
    }
    return -1;
}

/**
 * Parse a table (array of rows, first row = header) from the provider's
 * session export. Works for rows read from .xlsx or from CSV.
 */
export function parseEvRows(rows: unknown[][]): EvParseResult {
    const empty = (error: EvParseResult['error']): EvParseResult => ({
        sessions: {}, rowsRead: 0, sessionsFound: 0, skipped: 0, dateFrom: null, dateTo: null, error
    });
    if (rows.length < 2) return empty('no_data');

    const header = rows[0].map(norm);
    const iId = findCol(header, [/^id$/]);
    const iStart = findCol(header, [/^start/]);
    const iEnd = findCol(header, [/^end/, /^stop/]);
    const iKwh = findCol(header, [/kwh/, /^energy/]);
    const iAmount = findCol(header, [/amount to receive/, /^amount/, /^bedrag/]);
    const iCard = findCol(header, [/^card/, /^kaart/]);
    const iLoc = findCol(header, [/^location/, /^locatie/]);
    if (iStart < 0 || iEnd < 0 || iKwh < 0) return empty('no_header');

    const sessions: Record<string, EvSession> = {};
    let rowsRead = 0;
    let skipped = 0;

    for (const row of rows.slice(1)) {
        if (!row || row.every((c) => c === null || c === undefined || c === '')) continue;
        rowsRead++;
        const start = toLocalIso(row[iStart]);
        const end = toLocalIso(row[iEnd]);
        const kwh = toNumber(row[iKwh]);
        if (!start || !end || kwh === null || kwh < 0 || end < start) { skipped++; continue; }
        const id = iId >= 0 && row[iId] != null && String(row[iId]).trim() !== ''
            ? String(row[iId]).trim()
            : `${start}|${end}|${kwh}`;
        sessions[id] = {
            id,
            start,
            end,
            kwh,
            amount: iAmount >= 0 ? (toNumber(row[iAmount]) ?? 0) : 0,
            card: iCard >= 0 ? String(row[iCard] ?? '').trim() : '',
            location: iLoc >= 0 ? String(row[iLoc] ?? '').trim() : ''
        };
    }

    const dates = Object.values(sessions).flatMap((s) => [s.start.slice(0, 10), s.end.slice(0, 10)]).sort();
    const sessionsFound = Object.keys(sessions).length;
    return {
        sessions,
        rowsRead,
        sessionsFound,
        skipped,
        dateFrom: dates[0] ?? null,
        dateTo: dates[dates.length - 1] ?? null,
        error: sessionsFound === 0 ? 'no_data' : null
    };
}

/** Minimal CSV/TSV reader (quoted fields supported) for the same export as .csv. */
export function parseEvCsv(text: string): EvParseResult {
    const cleaned = text.startsWith('﻿') ? text.slice(1) : text;
    const lines = cleaned.split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < 2) return parseEvRows([]);
    const first = lines[0];
    const sep = first.includes('\t') ? '\t' : first.split(';').length >= first.split(',').length ? ';' : ',';

    const split = (line: string): string[] => {
        const out: string[] = [];
        let cur = '';
        let inQ = false;
        for (let i = 0; i < line.length; i++) {
            const c = line[i];
            if (c === '"') {
                if (inQ && line[i + 1] === '"') { cur += '"'; i++; } else inQ = !inQ;
            } else if (c === sep && !inQ) { out.push(cur); cur = ''; }
            else cur += c;
        }
        out.push(cur);
        return out;
    };
    return parseEvRows(lines.map(split));
}
