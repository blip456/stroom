import { compileSpotFormula } from './formula.js';

/**
 * Electricity tariff components, modelled on a Belgian (Flemish) monthly
 * invoice. All amounts are excl. VAT. Gas is not modelled.
 */
export interface TariffSet {
    /** First day (YYYY-MM-DD) this tariff set applies. */
    validFrom: string;

    // Energiekost (supplier)
    /**
     * Supplier price for one hour in ¢/kWh excl. VAT, as a formula of the spot price.
     * Variables: BELPEX (€/MWh) and spot (¢/kWh). Eneco Zon & Wind Dynamisch rate card:
     * (0,102 × BELPEX-H + 1) × 1,06 → drop the × 1,06 here, VAT is applied via vatPct.
     */
    spotFormula: string;
    fixedFeeYear: number;       // €/year "vaste vergoeding"
    greenCertCent: number;      // ¢/kWh "kosten groene stroom"
    wkkCent: number;            // ¢/kWh "kosten WKK"

    // Nettarieven (distribution)
    afnameCent: number;         // ¢/kWh "afnametarief"
    capacityPerKw: number;      // €/kW per month "capaciteitstarief"
    capacityMinKw: number;      // minimum billed peak (kW)
    dataMgmtYear: number;       // €/year "databeheer"

    // Heffingen
    exciseCent: number;         // ¢/kWh "bijzondere accijns"
    energyFundYear: number;     // €/year "bijdrage energiefonds"

    vatPct: number;             // % VAT on everything
}

/** Prefilled from an Eneco "Zon & Wind Dynamisch" invoice, October 2026. */
export const DEFAULT_TARIFF: TariffSet = {
    validFrom: '2026-01-01',
    spotFormula: '0,102 * BELPEX + 1',
    fixedFeeYear: 94.34,
    greenCertCent: 1.09,
    wkkCent: 0.35,
    afnameCent: 5.54,
    capacityPerKw: 4.77,
    capacityMinKw: 2.5,
    dataMgmtYear: 19.0,
    exciseCent: 4.6,
    energyFundYear: 0,
    vatPct: 6
};

export const TARIFF_FIELDS: {
    key: Exclude<keyof TariffSet, 'validFrom' | 'spotFormula'>;
    label: string;
    unit: string;
    group: 'Energiekost' | 'Nettarieven' | 'Heffingen' | 'BTW';
    step: number;
}[] = [
    { key: 'fixedFeeYear', label: 'Vaste vergoeding', unit: '€/jaar', group: 'Energiekost', step: 0.01 },
    { key: 'greenCertCent', label: 'Kosten groene stroom', unit: '¢/kWh', group: 'Energiekost', step: 0.01 },
    { key: 'wkkCent', label: 'Kosten WKK', unit: '¢/kWh', group: 'Energiekost', step: 0.01 },
    { key: 'afnameCent', label: 'Afnametarief', unit: '¢/kWh', group: 'Nettarieven', step: 0.01 },
    { key: 'capacityPerKw', label: 'Capaciteitstarief', unit: '€/kW/maand', group: 'Nettarieven', step: 0.01 },
    { key: 'capacityMinKw', label: 'Minimum gefactureerd piekvermogen', unit: 'kW', group: 'Nettarieven', step: 0.1 },
    { key: 'dataMgmtYear', label: 'Databeheer', unit: '€/jaar', group: 'Nettarieven', step: 0.01 },
    { key: 'exciseCent', label: 'Bijzondere accijns', unit: '¢/kWh', group: 'Heffingen', step: 0.01 },
    { key: 'energyFundYear', label: 'Bijdrage energiefonds', unit: '€/jaar', group: 'Heffingen', step: 0.01 },
    { key: 'vatPct', label: 'BTW', unit: '%', group: 'BTW', step: 1 }
];

/** Supplier price (¢/kWh excl. VAT) for one hour at the given spot price (¢/kWh). Falls back to the default formula if the saved one is invalid. */
export function supplierPriceCent(t: TariffSet, spotCent: number): number {
    const fn = compileSpotFormula(t.spotFormula) ?? compileSpotFormula(DEFAULT_TARIFF.spotFormula)!;
    return fn(spotCent);
}

/** Sanitize tariff sets from storage: fill missing fields, sort, never empty. */
export function normalizeTariffs(raw: unknown): TariffSet[] {
    const list = Array.isArray(raw) ? raw : [];
    const out: TariffSet[] = [];
    for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const t = { ...DEFAULT_TARIFF } as TariffSet;
        const rec = item as Record<string, unknown>;
        for (const [k, v] of Object.entries(item)) {
            if (k === 'validFrom' && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) t.validFrom = v;
            else if (k === 'spotFormula' && typeof v === 'string' && v.trim() !== '') t.spotFormula = v;
            else if (k in DEFAULT_TARIFF && k !== 'validFrom' && k !== 'spotFormula' && typeof v === 'number' && isFinite(v))
                (t as unknown as Record<string, number>)[k] = v;
        }
        // Sets saved before the formula existed: carry the old factor / hand-calibrated
        // margin over; an untouched set gets the default (Eneco) formula.
        if (typeof rec.spotFormula !== 'string') {
            const factor = typeof rec.spotFactor === 'number' ? rec.spotFactor : null;
            const margin = typeof rec.supplierMarginCent === 'number' ? rec.supplierMarginCent : 0;
            if (factor !== null) t.spotFormula = `${factor} * spot + ${margin}`;
            else if (margin > 0) t.spotFormula = `spot + ${margin}`;
        }
        out.push(t);
    }
    if (out.length === 0) out.push({ ...DEFAULT_TARIFF });
    return out.sort((a, b) => a.validFrom.localeCompare(b.validFrom));
}

/** Tariff set valid for a month (YYYY-MM): latest one starting on/before the 1st; else the earliest. */
export function tariffFor(month: string, tariffs: TariffSet[]): TariffSet {
    const sorted = [...tariffs].sort((a, b) => a.validFrom.localeCompare(b.validFrom));
    const first = `${month}-01`;
    let found = sorted[0] ?? DEFAULT_TARIFF;
    for (const t of sorted) if (t.validFrom <= first) found = t;
    return found;
}
