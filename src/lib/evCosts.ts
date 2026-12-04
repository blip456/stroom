import type { HourlyMeterData, HourlyPrice } from './types.js';
import type { EvSession } from './evParser.js';
import { tariffFor, supplierPriceCent, type TariffSet } from './tariffs.js';

/** date (YYYY-MM-DD) → 24 hourly kWh values (index = local hour). */
export type EvHourly = Record<string, number[]>;

const HOUR_MS = 3_600_000;
const pad = (n: number) => String(n).padStart(2, '0');

/** Wall-clock 'YYYY-MM-DDTHH:mm:ss' → ms, treating the wall clock as UTC (no DST maths). */
function wallMs(iso: string): number {
    const [d, t] = iso.split('T');
    const [y, mo, da] = d.split('-').map(Number);
    const [h, mi, s] = (t ?? '00:00:00').split(':').map(Number);
    return Date.UTC(y, mo - 1, da, h, mi, s || 0);
}

function slotKey(ms: number): { date: string; hour: number } {
    const dt = new Date(ms);
    return {
        date: `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`,
        hour: dt.getUTCHours()
    };
}

const MONTHS_NL = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];

/** "2026-05" → "mei 2026" */
export function monthLabel(month: string): string {
    const [y, m] = month.split('-').map(Number);
    return `${MONTHS_NL[m - 1]} ${y}`;
}

export const monthOf = (isoOrDate: string) => isoOrDate.slice(0, 7);

/**
 * Place one session's kWh on hours. The charger usually dominates the
 * household load while it runs, so kWh is spread proportional to the metered
 * consumption in each hour of the session window, never exceeding it. Any
 * remainder (or a window without meter data) is spread by time overlap.
 */
export function allocateSession(
    s: EvSession,
    meter: Record<string, HourlyMeterData[]>
): EvHourly {
    const startMs = wallMs(s.start);
    const endMs = Math.max(wallMs(s.end), startMs);
    const out: EvHourly = {};
    const add = (date: string, hour: number, kwh: number) => {
        (out[date] ??= new Array(24).fill(0))[hour] += kwh;
    };

    if (endMs === startMs) {
        const k = slotKey(startMs);
        add(k.date, k.hour, s.kwh);
        return out;
    }

    const slots: { date: string; hour: number; overlap: number; metered: number }[] = [];
    for (let t = Math.floor(startMs / HOUR_MS) * HOUR_MS; t < endMs; t += HOUR_MS) {
        const overlap = (Math.min(endMs, t + HOUR_MS) - Math.max(startMs, t)) / HOUR_MS;
        if (overlap <= 0) continue;
        const { date, hour } = slotKey(t);
        const metered = meter[date]?.find((h) => h.hour === hour)?.consumptionKwh ?? 0;
        slots.push({ date, hour, overlap, metered });
    }

    const sumMetered = slots.reduce((a, x) => a + x.metered, 0);
    const sumOverlap = slots.reduce((a, x) => a + x.overlap, 0);

    if (sumMetered >= s.kwh && sumMetered > 0) {
        for (const x of slots) add(x.date, x.hour, (s.kwh * x.metered) / sumMetered);
    } else {
        const rest = s.kwh - sumMetered;
        for (const x of slots) add(x.date, x.hour, x.metered + (rest * x.overlap) / sumOverlap);
    }
    return out;
}

export function buildEvHourly(
    sessions: EvSession[],
    meter: Record<string, HourlyMeterData[]>
): EvHourly {
    const total: EvHourly = {};
    for (const s of sessions) {
        for (const [date, hours] of Object.entries(allocateSession(s, meter))) {
            const t = (total[date] ??= new Array(24).fill(0));
            hours.forEach((v, h) => (t[h] += v));
        }
    }
    return total;
}

/** Meter data with the EV share removed (floored at 0). */
export function withoutEv(meter: HourlyMeterData[], ev: number[] | undefined): HourlyMeterData[] {
    if (!ev || meter.length === 0) return meter;
    return meter.map((m) => ({
        ...m,
        consumptionKwh: Math.max(0, Math.round((m.consumptionKwh - (ev[m.hour] ?? 0)) * 1000) / 1000)
    }));
}

// ── Monthly utility invoice proposal ─────────────────────────────────────────

export interface MonthInvoice {
    month: string;
    kwh: number;
    injectionKwh: number;
    spotAvgCent: number;       // consumption-weighted spot average over priced hours
    peakKw: number;            // billed peak (>= minimum)
    peakKnown: boolean;
    // Energiekost
    energyVariable: number;
    injectionCredit: number;   // negative or 0
    fixedFee: number;
    green: number;
    wkk: number;
    energy: number;
    // Nettarieven
    afname: number;
    capacity: number;
    dataMgmt: number;
    net: number;
    // Heffingen
    excise: number;
    fund: number;
    levies: number;
    subtotal: number;
    vat: number;
    total: number;
    daysWithData: number;
    daysInMonth: number;
    isComplete: boolean;       // every calendar day has meter data and every hour a price
}

/** The 12 months ending at `month` (inclusive), oldest first. */
function trailingMonths(month: string, count = 12): string[] {
    const [y, m] = month.split('-').map(Number);
    const out: string[] = [];
    for (let i = count - 1; i >= 0; i--) {
        const d = new Date(Date.UTC(y, m - 1 - i, 1));
        out.push(`${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`);
    }
    return out;
}

/**
 * Billed capacity for a month: the average of the monthly peaks (highest
 * quarter-hour power, kW) of the last 12 months including this one. Months
 * without imported data are skipped, so `months` tells how reliable it is.
 */
export function billedPeak(
    dailyPeaks: Record<string, number>,
    month: string
): { kw: number | null; months: number; monthPeak: number | null } {
    const monthly = new Map<string, number>();
    for (const [date, kw] of Object.entries(dailyPeaks)) {
        const m = date.slice(0, 7);
        if (kw > (monthly.get(m) ?? 0)) monthly.set(m, kw);
    }
    const peaks = trailingMonths(month).map((m) => monthly.get(m)).filter((v): v is number => v !== undefined);
    return {
        kw: peaks.length > 0 ? peaks.reduce((a, b) => a + b, 0) / peaks.length : null,
        months: peaks.length,
        monthPeak: monthly.get(month) ?? null
    };
}

export function daysInMonth(month: string): number {
    const [y, m] = month.split('-').map(Number);
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function daysInYear(month: string): number {
    const y = Number(month.slice(0, 4));
    return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 366 : 365;
}

/**
 * Electricity invoice for a month, mirroring the sections of a Flemish bill:
 * Energiekost + Nettarieven + Heffingen, then VAT.
 * `peakKw` is the billed capacity in kW: the Flemish capacity tariff charges the
 * average of the last 12 monthly peaks, not the month's own peak (null → minimum).
 */
export function computeMonthInvoice(
    month: string,
    meter: Record<string, HourlyMeterData[]>,
    prices: Record<string, HourlyPrice[]>,
    tariff: TariffSet,
    peakKw: number | null
): MonthInvoice {
    const dim = daysInMonth(month);
    const prorata = dim / daysInYear(month);

    let kwh = 0, injection = 0, spotCost = 0, pricedKwh = 0, supplierCost = 0, credit = 0;
    let daysWithData = 0, missingHours = 0;

    for (let d = 1; d <= dim; d++) {
        const date = `${month}-${pad(d)}`;
        const day = meter[date];
        if (!day || day.length === 0) continue;
        daysWithData++;
        const byHour = new Map((prices[date] ?? []).map((p) => [p.hour, p.centPerKwh]));
        for (const m of day) {
            kwh += m.consumptionKwh;
            injection += m.injectionKwh;
            const cent = byHour.get(m.hour);
            if (cent === undefined) { missingHours++; continue; }
            spotCost += (m.consumptionKwh * cent) / 100;
            supplierCost += (m.consumptionKwh * supplierPriceCent(tariff, cent)) / 100;
            pricedKwh += m.consumptionKwh;
            credit += (m.injectionKwh * cent) / 100;
        }
    }

    // Hours without a known price still cost something: value them at the
    // month's average spot price instead of dropping them (the month stays
    // flagged as incomplete).
    const unpricedKwh = kwh - pricedKwh;
    if (unpricedKwh > 0 && pricedKwh > 0) {
        spotCost += (unpricedKwh * spotCost) / pricedKwh;
        supplierCost += (unpricedKwh * supplierCost) / pricedKwh;
    }

    const energyVariable = supplierCost;
    const injectionCredit = -credit;
    const fixedFee = tariff.fixedFeeYear * prorata;
    const green = (kwh * tariff.greenCertCent) / 100;
    const wkk = (kwh * tariff.wkkCent) / 100;
    const energy = energyVariable + injectionCredit + fixedFee + green + wkk;

    const billedKw = Math.max(peakKw ?? 0, tariff.capacityMinKw);
    const afname = (kwh * tariff.afnameCent) / 100;
    const capacity = billedKw * tariff.capacityPerKw;
    const dataMgmt = tariff.dataMgmtYear * prorata;
    const net = afname + capacity + dataMgmt;

    const excise = (kwh * tariff.exciseCent) / 100;
    const fund = tariff.energyFundYear * prorata;
    const levies = excise + fund;

    const subtotal = energy + net + levies;
    const vat = (subtotal * tariff.vatPct) / 100;

    return {
        month, kwh, injectionKwh: injection,
        spotAvgCent: kwh > 0 ? (spotCost / kwh) * 100 : 0,
        peakKw: billedKw, peakKnown: peakKw !== null,
        energyVariable, injectionCredit, fixedFee, green, wkk, energy,
        afname, capacity, dataMgmt, net,
        excise, fund, levies,
        subtotal, vat, total: subtotal + vat,
        daysWithData, daysInMonth: dim,
        isComplete: daysWithData === dim && missingHours === 0
    };
}

// ── EV: reimbursement vs own cost per month ──────────────────────────────────

export interface EvMonth {
    month: string;
    kwh: number;
    sessions: number;
    reimbursed: number;   // sum of the sessions' "amount to receive"
    ownCost: number;      // € incl. VAT, per-kWh components only (no fixed fees / capacity)
    missingKwh: number;   // kWh in hours without a known price
    isComplete: boolean;
}

/** EUR per kWh at the given spot price for the per-kWh parts of the tariff, incl. VAT. */
export function marginalCostPerKwh(spotCent: number, t: TariffSet): number {
    const cent = supplierPriceCent(t, spotCent) + t.greenCertCent + t.wkkCent + t.afnameCent + t.exciseCent;
    return (cent / 100) * (1 + t.vatPct / 100);
}

/**
 * Group sessions by the month of their end date. Own cost values every
 * allocated EV hour at its actual spot price plus the per-kWh tariff parts.
 */
export function computeEvMonths(
    sessions: EvSession[],
    meter: Record<string, HourlyMeterData[]>,
    prices: Record<string, HourlyPrice[]>,
    tariffs: TariffSet[]
): EvMonth[] {
    const map = new Map<string, EvMonth>();
    for (const s of sessions) {
        const month = monthOf(s.end);
        const row = map.get(month) ?? {
            month, kwh: 0, sessions: 0, reimbursed: 0, ownCost: 0, missingKwh: 0, isComplete: true
        };
        const tariff = tariffFor(month, tariffs);
        row.kwh += s.kwh;
        row.sessions += 1;
        row.reimbursed += s.amount;
        for (const [date, hours] of Object.entries(allocateSession(s, meter))) {
            const byHour = new Map((prices[date] ?? []).map((p) => [p.hour, p.centPerKwh]));
            hours.forEach((k, h) => {
                if (k <= 0) return;
                const cent = byHour.get(h);
                if (cent === undefined) row.missingKwh += k;
                else row.ownCost += k * marginalCostPerKwh(cent, tariff);
            });
        }
        map.set(month, row);
    }
    return [...map.values()]
        .map((r) => ({ ...r, isComplete: r.missingKwh < 0.001 }))
        .sort((a, b) => a.month.localeCompare(b.month));
}
