import { describe, it, expect } from 'vitest';
import { parseEvRows, parseEvCsv } from '../evParser.js';
import { allocateSession, buildEvHourly, computeEvMonths, billedPeak, computeMonthInvoice, withoutEv } from '../evCosts.js';
import { DEFAULT_TARIFF, tariffFor, normalizeTariffs } from '../tariffs.js';
import { parseFluviusCsv } from '../fluviusParser.js';
import { compileSpotFormula, formulaError } from '../formula.js';
import { supplierPriceCent } from '../tariffs.js';
import type { HourlyMeterData, HourlyPrice } from '../types.js';

const HEADER = ['ID ', 'Start date', 'End date', 'Location', 'Customer', 'Card', 'Energy (kWh)', 'Amount to receive'];
const utc = (s: string) => new Date(s + 'Z'); // xlsx dates: UTC fields == wall clock

const rows = [
    HEADER,
    ['427515693', utc('2026-11-28T22:43:38'), utc('2026-11-29T08:30:44'), 'Home', '***', 'BE1', 56.405, 18.19],
    ['391722091', utc('2026-08-04T20:04:49'), utc('2026-08-05T05:32:01'), 'Home', 'Me', 'BE2', 0.341, 0.11],
    ['bad', 'not a date', utc('2026-08-05T05:32:01'), 'Home', 'Me', 'BE2', 1, 1],
    [null, null, null, null, null, null, null, null]
];

describe('parseEvRows', () => {
    it('parses sessions, trims headers, skips bad rows', () => {
        const r = parseEvRows(rows);
        expect(r.error).toBeNull();
        expect(r.sessionsFound).toBe(2);
        expect(r.skipped).toBe(1);
        expect(r.sessions['427515693']).toMatchObject({
            start: '2026-11-28T22:43:38', end: '2026-11-29T08:30:44', kwh: 56.405, amount: 18.19
        });
        expect(r.dateFrom).toBe('2026-08-04');
        expect(r.dateTo).toBe('2026-11-29');
    });
    it('reports a missing header', () => {
        expect(parseEvRows([['a', 'b'], [1, 2]]).error).toBe('no_header');
    });
    it('rejects end before start', () => {
        const r = parseEvRows([HEADER, ['1', utc('2026-08-05T10:00:00'), utc('2026-08-05T09:00:00'), '', '', '', 5, 1]]);
        expect(r.sessionsFound).toBe(0);
    });
});

describe('parseEvCsv', () => {
    it('handles semicolons, decimal commas and dd-mm-yyyy dates', () => {
        const csv = 'ID;Start date;End date;Energy (kWh);Amount to receive\n1;28-11-2026 22:43:38;29-11-2026 08:30:44;56,405;18,19';
        const r = parseEvCsv(csv);
        expect(r.sessions['1']).toMatchObject({ start: '2026-11-28T22:43:38', kwh: 56.405, amount: 18.19 });
    });
});

describe('allocateSession', () => {
    const session = { id: 's', start: '2026-11-01T22:30:00', end: '2026-11-02T02:30:00', kwh: 20, amount: 6, card: '', location: '' };
    const sum = (h: Record<string, number[]>) => Object.values(h).flat().reduce((a, b) => a + b, 0);

    it('conserves kWh without meter data (even spread by overlap)', () => {
        const a = allocateSession(session, {});
        expect(sum(a)).toBeCloseTo(20, 6);
        expect(a['2026-11-01'][22]).toBeCloseTo(2.5, 6); // half hour of 4 h => 20 * 0.5/4
        expect(a['2026-11-02'][0]).toBeCloseTo(5, 6);
    });

    it('follows metered load and never exceeds it', () => {
        const meter: Record<string, HourlyMeterData[]> = {
            '2026-11-01': [{ hour: 23, consumptionKwh: 3, injectionKwh: 0 }],
            '2026-11-02': [
                { hour: 0, consumptionKwh: 9, injectionKwh: 0 },
                { hour: 1, consumptionKwh: 9, injectionKwh: 0 }
            ]
        };
        const a = allocateSession(session, meter);
        expect(sum(a)).toBeCloseTo(20, 6);
        expect(a['2026-11-01'][23]).toBeCloseTo((20 * 3) / 21, 6);
        expect(a['2026-11-01'][23]).toBeLessThanOrEqual(3);
    });

    it('places leftover when household load is lower than the session kWh', () => {
        const meter = { '2026-11-02': [{ hour: 0, consumptionKwh: 2, injectionKwh: 0 }] };
        const a = allocateSession(session, meter);
        expect(sum(a)).toBeCloseTo(20, 6);
        expect(a['2026-11-02'][0]).toBeGreaterThanOrEqual(2);
    });

    it('withoutEv floors at zero and keeps other fields', () => {
        const meter: HourlyMeterData[] = [{ hour: 1, consumptionKwh: 1, injectionKwh: 0.5 }];
        const ev = new Array(24).fill(0); ev[1] = 3;
        expect(withoutEv(meter, ev)).toEqual([{ hour: 1, consumptionKwh: 0, injectionKwh: 0.5 }]);
        expect(withoutEv(meter, undefined)).toBe(meter);
    });

    it('buildEvHourly sums sessions', () => {
        const h = buildEvHourly([session, { ...session, id: 't' }], {});
        expect(sum(h)).toBeCloseTo(40, 6);
    });
});

describe('computeMonthInvoice (October 2026 Eneco invoice)', () => {
    // 567.69 kWh at a raw spot of 18.787 c/kWh: Eneco bills spot x 1.02 + 1.00 c = 20.16 c/kWh, peak 9.22 kW.
    const meter = { '2026-10-15': [{ hour: 3, consumptionKwh: 567.69, injectionKwh: 0 }] };
    const prices: Record<string, HourlyPrice[]> = {
        '2026-10-15': [{ hour: 3, eurMWh: 187.87, centPerKwh: 18.787, alertLevel: 'red', isoTimestamp: '' }]
    };
    const inv = computeMonthInvoice('2026-10', meter, prices, DEFAULT_TARIFF, 9.22);

    it('reproduces the invoice sections within pro-rata rounding', () => {
        expect(inv.kwh).toBeCloseTo(567.69, 2);
        expect(inv.energyVariable).toBeCloseTo(114.46, 1);
        expect(inv.energy).toBeCloseTo(130.63, 0);
        expect(inv.net).toBeCloseTo(76.91, 0);
        expect(inv.levies).toBeCloseTo(26.11, 1);
        expect(Math.abs(inv.subtotal - 233.65)).toBeLessThan(0.25);
        expect(Math.abs(inv.total - 247.67)).toBeLessThan(0.3);
    });
    it('flags incomplete months and applies the minimum peak', () => {
        expect(inv.isComplete).toBe(false);
        const noPeak = computeMonthInvoice('2026-10', meter, prices, DEFAULT_TARIFF, null);
        expect(noPeak.peakKw).toBe(DEFAULT_TARIFF.capacityMinKw);
        expect(noPeak.peakKnown).toBe(false);
    });
});

describe('computeEvMonths', () => {
    it('groups by end month and values hours at spot + per-kWh tariff', () => {
        const s = { id: 'a', start: '2026-10-31T23:00:00', end: '2026-11-01T01:00:00', kwh: 10, amount: 3.2, card: '', location: '' };
        const mk = (hour: number): HourlyPrice => ({ hour, eurMWh: 100, centPerKwh: 10, alertLevel: 'amber', isoTimestamp: '' });
        const prices = { '2026-10-31': [mk(23)], '2026-11-01': [mk(0)] };
        const [row] = computeEvMonths([s], {}, prices, [DEFAULT_TARIFF]);
        expect(row.month).toBe('2026-11');
        expect(row.reimbursed).toBeCloseTo(3.2);
        // (10 x 1.02 + 1 + 1.09 + 0.35 + 5.54 + 4.60) c = 22.78 c, x 1.06, x 10 kWh
        expect(row.ownCost).toBeCloseTo(0.2278 * 1.06 * 10, 4);
        expect(row.isComplete).toBe(true);
    });
});

describe('tariffs', () => {
    it('picks the latest set valid for the month', () => {
        const a = { ...DEFAULT_TARIFF, validFrom: '2026-01-01', afnameCent: 5 };
        const b = { ...DEFAULT_TARIFF, validFrom: '2026-07-01', afnameCent: 6 };
        expect(tariffFor('2026-06', [b, a]).afnameCent).toBe(5);
        expect(tariffFor('2026-07', [b, a]).afnameCent).toBe(6);
        expect(tariffFor('2025-12', [b, a]).afnameCent).toBe(5);
    });
    it('normalizes junk to a single default set', () => {
        expect(normalizeTariffs(null)).toHaveLength(1);
        expect(normalizeTariffs([{ validFrom: 'bad', vatPct: 'x' }])[0].vatPct).toBe(6);
    });
    it('upgrades legacy sets to a formula', () => {
        expect(normalizeTariffs([{ validFrom: '2026-01-01', supplierMarginCent: 0 }])[0].spotFormula).toBe(DEFAULT_TARIFF.spotFormula);
        expect(normalizeTariffs([{ validFrom: '2026-01-01', supplierMarginCent: 1.37 }])[0].spotFormula).toBe('spot + 1.37');
        expect(normalizeTariffs([{ validFrom: '2026-01-01', spotFactor: 1.02, supplierMarginCent: 1 }])[0].spotFormula).toBe('1.02 * spot + 1');
        expect(normalizeTariffs([{ validFrom: '2026-01-01', spotFormula: 'spot * 2' }])[0].spotFormula).toBe('spot * 2');
    });
});

describe('fluvius peaks', () => {
    it('keeps the highest quarter-hour power per day', () => {
        const head = 'Van (datum);Van (tijdstip);Tot (datum);Tot (tijdstip);Contract;Meter;Meterstand;Register;Volume;Eenheid';
        const row = (t: string, reg: string, v: string) => `01-10-2026;${t};01-10-2026;00:15:00;1;2;3;${reg};${v};kWh`;
        const csv = [head, row('00:00:00', 'Afname Nacht', '0,500'), row('00:15:00', 'Afname Nacht', '2,305'), row('00:15:00', 'Injectie Nacht', '9')].join('\n');
        const r = parseFluviusCsv(csv);
        expect(r.peaks['2026-10-01']).toBeCloseTo(9.22, 2);
        expect(r.data['2026-10-01'][0].consumptionKwh).toBeCloseTo(2.805, 3);
    });
});

describe('billedPeak', () => {
    it('averages the monthly peaks of the trailing 12 months, not the month itself', () => {
        const peaks = { '2026-08-03': 6, '2026-08-20': 8, '2026-09-10': 7, '2026-10-05': 12, '2026-10-06': 4, '2025-09-01': 100 };
        const r = billedPeak(peaks, '2026-10');
        // Aug 8, Sep 7, Oct 12 → 9; Sep 2025 falls outside the 12-month window
        expect(r.kw).toBeCloseTo(9, 5);
        expect(r.months).toBe(3);
        expect(r.monthPeak).toBe(12);
    });
    it('returns null without data', () => {
        expect(billedPeak({}, '2026-10')).toEqual({ kw: null, months: 0, monthPeak: null });
    });
});

describe('computeMonthInvoice with unpriced hours', () => {
    it('values hours without a price at the month average instead of dropping them', () => {
        const meter = {
            '2026-10-01': [
                { hour: 1, consumptionKwh: 10, injectionKwh: 0 },
                { hour: 2, consumptionKwh: 10, injectionKwh: 0 }
            ]
        };
        const prices: Record<string, HourlyPrice[]> = {
            '2026-10-01': [{ hour: 1, eurMWh: 100, centPerKwh: 10, alertLevel: 'amber', isoTimestamp: '' }]
        };
        const inv = computeMonthInvoice('2026-10', meter, prices, { ...DEFAULT_TARIFF, spotFormula: 'spot + 1' }, 5);
        // 20 kWh × (10 + 1) c = 2.20 €, not 1.10 €
        expect(inv.energyVariable).toBeCloseTo(2.2, 5);
        expect(inv.spotAvgCent).toBeCloseTo(10, 5);
        expect(inv.isComplete).toBe(false);
    });
});

describe('spot price formula', () => {
    const f = (src: string, spotCent: number) => compileSpotFormula(src)!(spotCent);

    it('evaluates the Eneco rate card formula in €/MWh with comma decimals', () => {
        expect(f('0,102 * BELPEX + 1', 17.46)).toBeCloseTo(18.8092, 4);
        expect(f('(0,102 × BELPEX-H + 1)', 17.46)).toBeCloseTo(18.8092, 4);
        expect(supplierPriceCent(DEFAULT_TARIFF, 1.905)).toBeCloseTo(2.9431, 4);
    });
    it('supports spot in ¢/kWh, precedence, unary minus, power and functions', () => {
        expect(f('1.02 * spot + 1', 10)).toBeCloseTo(11.2, 6);
        expect(f('2 + 3 * 4', 0)).toBe(14);
        expect(f('-(2 + 3) * 2', 0)).toBe(-10);
        expect(f('2 ^ 3 ^ 1', 0)).toBe(8);
        expect(f('max(spot * 1,1; 5) + min(1; 2)', 10)).toBeCloseTo(12, 6);
        expect(f('max(spot; 0)', -3)).toBe(0);
    });
    it('rejects bad input without evaluating code', () => {
        expect(compileSpotFormula('process.exit()')).toBeNull();
        expect(compileSpotFormula('spot +')).toBeNull();
        expect(compileSpotFormula('foo * 2')).toBeNull();
        expect(compileSpotFormula('(1 + 2')).toBeNull();
        expect(compileSpotFormula('1 / 0')).toBeNull();
        expect(formulaError('spot * 2')).toBeNull();
        expect(formulaError('spot *')).not.toBeNull();
    });
    it('falls back to the default formula when the saved one is invalid', () => {
        expect(supplierPriceCent({ ...DEFAULT_TARIFF, spotFormula: 'nonsense(' }, 17.46)).toBeCloseTo(18.8092, 4);
    });
});
