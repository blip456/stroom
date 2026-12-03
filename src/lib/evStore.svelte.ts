import { browser } from '$app/environment';
import type { HourlyMeterData } from './types.js';
import type { EvSession } from './evParser.js';
import { buildEvHourly, withoutEv, type EvHourly } from './evCosts.js';
import { meterStore } from './meterStore.svelte.js';

const STORAGE_KEY = 'ew-ev-data';

export interface MonthConfirm {
    /** Manual override of the amount (€); null = use the proposal. */
    amount: number | null;
    confirmed: boolean;
}
export interface InvoiceEntry extends MonthConfirm {
    /** Manual override of the month's peak power (kW). */
    peakKw?: number | null;
}

class EvStore {
    sessions = $state<Record<string, EvSession>>({});
    /** What actually arrived from the third party, per month (YYYY-MM). */
    reimbursed = $state<Record<string, MonthConfirm>>({});
    /** The real electricity invoice (incl. VAT), per month. */
    invoice = $state<Record<string, InvoiceEntry>>({});

    /** Hourly EV kWh per date, placed using the metered household load. */
    evHourly = $derived.by<EvHourly>(() => buildEvHourly(Object.values(this.sessions), meterStore.data));

    load() {
        if (!browser) return;
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (!raw) return;
            const d = JSON.parse(raw);
            if (d.sessions && typeof d.sessions === 'object') this.sessions = d.sessions;
            if (d.reimbursed && typeof d.reimbursed === 'object') this.reimbursed = d.reimbursed;
            if (d.invoice && typeof d.invoice === 'object') this.invoice = d.invoice;
        } catch {}
    }

    mergeSessions(incoming: Record<string, EvSession>) {
        this.sessions = { ...this.sessions, ...incoming };
        this.persist();
    }

    clearSessions() {
        this.sessions = {};
        this.persist();
    }

    setReimbursed(month: string, patch: Partial<MonthConfirm>) {
        const cur = this.reimbursed[month] ?? { amount: null, confirmed: false };
        this.reimbursed = { ...this.reimbursed, [month]: { ...cur, ...patch } };
        this.persist();
    }

    setInvoice(month: string, patch: Partial<InvoiceEntry>) {
        const cur = this.invoice[month] ?? { amount: null, confirmed: false };
        this.invoice = { ...this.invoice, [month]: { ...cur, ...patch } };
        this.persist();
    }

    /** Meter data for a date, with EV charging removed when `includeEv` is false. */
    meterFor(date: string, includeEv: boolean): HourlyMeterData[] {
        const meter = meterStore.forDate(date);
        return includeEv ? meter : withoutEv(meter, this.evHourly[date]);
    }

    get sessionList(): EvSession[] {
        return Object.values(this.sessions).sort((a, b) => a.start.localeCompare(b.start));
    }

    get sessionCount() { return Object.keys(this.sessions).length; }

    get sessionRange(): { from: string; to: string } | null {
        const list = this.sessionList;
        if (list.length === 0) return null;
        return { from: list[0].start.slice(0, 10), to: list[list.length - 1].end.slice(0, 10) };
    }

    private persist() {
        if (!browser) return;
        localStorage.setItem(
            STORAGE_KEY,
            JSON.stringify({
                sessions: $state.snapshot(this.sessions),
                reimbursed: $state.snapshot(this.reimbursed),
                invoice: $state.snapshot(this.invoice)
            })
        );
    }
}

export const evStore = new EvStore();
