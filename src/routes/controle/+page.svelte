<script lang="ts">
    import { ArrowLeft, ChevronDown, ChevronRight, Check, Circle, Upload } from '@lucide/svelte';
    import Seo from '$lib/components/Seo.svelte';
    import { settings } from '$lib/stores.svelte.js';
    import { meterStore } from '$lib/meterStore.svelte.js';
    import { priceStore } from '$lib/priceStore.svelte.js';
    import { evStore } from '$lib/evStore.svelte.js';
    import { useEvPrices, COVERAGE_FROM } from '$lib/evPrices.svelte.js';
    import { computeEvMonths, computeMonthInvoice, monthOf, monthLabel } from '$lib/evCosts.js';
    import { tariffFor } from '$lib/tariffs.js';
    import { getTodayBelgian, fmtEur } from '$lib/priceUtils.js';
    import { trackEvent } from '$lib/analytics.js';

    const currentMonth = getTodayBelgian().slice(0, 7);
    const round2 = (v: number) => Math.round(v * 100) / 100;

    useEvPrices();

    // ── Reimbursement per month ──────────────────────────────────────────────
    const evMonths = $derived(
        computeEvMonths(evStore.sessionList, meterStore.data, priceStore.data, settings.tariffs)
    );
    const rows = $derived(
        evMonths.map((r) => {
            const reimbursed = evStore.reimbursed[r.month]?.amount ?? r.reimbursed;
            return {
                ...r,
                proposal: r.reimbursed,
                reimbursedEff: reimbursed,
                rate: r.kwh > 0 ? reimbursed / r.kwh : 0,
                confirmed: evStore.reimbursed[r.month]?.confirmed ?? false
            };
        })
    );
    const tableRows = $derived([...rows].reverse());

    // ── Controle: utility invoice ────────────────────────────────────────────
    type Tab = 'factuur' | 'terugbetaling';
    let tab = $state<Tab>('factuur');
    let expanded = $state<string | null>(null);
    let calibInput = $state('');

    const invoiceRows = $derived.by(() => {
        const months = new Set<string>();
        for (const d of Object.keys(meterStore.data)) if (d >= COVERAGE_FROM) months.add(monthOf(d));
        return [...months].sort().reverse().map((month) => {
            const entry = evStore.invoice[month];
            const billed = meterStore.billedPeakFor(month);
            const inv = computeMonthInvoice(
                month,
                meterStore.data,
                priceStore.data,
                tariffFor(month, settings.tariffs),
                entry?.peakKw ?? billed.kw
            );
            return {
                month,
                inv,
                billed,
                value: entry?.amount ?? inv.total,
                changed: entry?.amount != null && Math.abs(entry.amount - inv.total) >= 0.005,
                confirmed: entry?.confirmed ?? false,
                running: month === currentMonth
            };
        });
    });

    const lastValidatedInvoice = $derived(invoiceRows.find((r) => r.confirmed)?.month ?? null);
    const lastValidatedReimb = $derived(rows.slice().reverse().find((r) => r.confirmed)?.month ?? null);

    function parseAmount(raw: string): number | null {
        const v = parseFloat(raw.replace(',', '.'));
        return isNaN(v) ? null : round2(v);
    }

    function setInvoiceAmount(month: string, raw: string) {
        evStore.setInvoice(month, { amount: parseAmount(raw) });
    }
    function toggleInvoice(month: string, value: number, confirmed: boolean) {
        // Freeze the amount on confirm so later tariff edits do not change a validated month
        evStore.setInvoice(month, confirmed ? { confirmed: false } : { confirmed: true, amount: round2(value) });
        trackEvent('ev_invoice_confirm', { confirmed: !confirmed });
    }
    function setPeak(month: string, raw: string) {
        const v = parseFloat(raw.replace(',', '.'));
        evStore.setInvoice(month, { peakKw: isNaN(v) ? null : v });
    }
    function applyMargin(month: string, spotAvgCent: number) {
        const target = parseFloat(calibInput.replace(',', '.'));
        if (isNaN(target)) return;
        const t = tariffFor(month, settings.tariffs);
        t.supplierMarginCent = Math.max(0, Math.round((target - spotAvgCent) * 100) / 100);
        calibInput = '';
        trackEvent('ev_calibrate_margin');
    }

    function setReimbursedAmount(month: string, raw: string) {
        evStore.setReimbursed(month, { amount: parseAmount(raw) });
    }
    function toggleReimbursed(month: string, value: number, confirmed: boolean) {
        evStore.setReimbursed(month, confirmed ? { confirmed: false } : { confirmed: true, amount: round2(value) });
        trackEvent('ev_reimbursed_confirm', { confirmed: !confirmed });
    }

    function toggleExpanded(month: string) {
        expanded = expanded === month ? null : month;
        calibInput = '';
    }
</script>

<Seo
    title="Controle | Stroom"
    description="Controleer je energiefactuur en je EV-terugbetaling per maand."
    noindex
/>

<div class="min-h-screen bg-background">
    <div class="mx-auto max-w-2xl px-4 py-6 pb-safe flex flex-col gap-5">

        <!-- Header -->
        <div class="flex items-center gap-2">
            <a
                href="/"
                class="p-2 -ml-2 rounded-xl hover:bg-accent transition-colors text-muted-foreground hover:text-foreground"
                aria-label="Terug"
            >
                <ArrowLeft size={20} />
            </a>
            <span class="font-semibold text-lg text-foreground">Controle</span>
        </div>

        {#if meterStore.dateCount === 0 && evStore.sessionCount === 0}
            <div class="bg-card rounded-2xl border shadow-sm p-6 flex flex-col items-center gap-3 text-center">
                <Upload size={24} class="text-muted-foreground" />
                <p class="text-sm text-muted-foreground">
                    Importeer je Fluvius-verbruiksdata en de laadsessies van je laadpaalaanbieder om facturen en terugbetalingen te controleren.
                </p>
                <a href="/settings" class="text-sm font-medium px-3 py-2 rounded-xl bg-foreground text-background hover:opacity-90 transition-opacity">
                    Naar instellingen
                </a>
            </div>
        {:else}
                <div class="bg-card rounded-2xl border shadow-sm overflow-hidden">
                <div class="flex items-center justify-between gap-2 flex-wrap px-4 py-3 border-b">
                    <h2 class="text-sm font-medium text-foreground">Controle</h2>
                    <div class="flex gap-1">
                        {#each ([['factuur', 'Factuur'], ['terugbetaling', 'Terugbetaling']] as const) as [key, label]}
                            <button
                                onclick={() => (tab = key)}
                                class="text-xs font-medium px-2.5 py-1 rounded-lg transition-colors
                                    {tab === key ? 'bg-foreground text-background' : 'text-muted-foreground hover:bg-accent hover:text-foreground'}"
                            >{label}</button>
                        {/each}
                    </div>
                </div>

                {#if tab === 'factuur'}
                    <p class="px-4 pt-3 text-xs text-muted-foreground">
                        {lastValidatedInvoice ? `Laatst gevalideerd: ${monthLabel(lastValidatedInvoice)}` : 'Nog geen maand gevalideerd'}
                        · totaal elektriciteit incl. BTW (zonder gas)
                    </p>
                    {#if invoiceRows.length === 0}
                        <p class="p-4 text-sm text-muted-foreground">Importeer je Fluvius-verbruiksdata om maandfacturen te berekenen.</p>
                    {:else}
                        <div class="overflow-x-auto">
                            <table class="w-full text-xs tabular-nums mt-2">
                                <thead>
                                    <tr class="text-muted-foreground text-right">
                                        <th class="text-left font-medium px-4 py-2">Maand</th>
                                        <th class="font-medium px-2 py-2">Voorstel</th>
                                        <th class="font-medium px-2 py-2">Factuur (€)</th>
                                        <th class="font-medium px-4 py-2">OK</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {#each invoiceRows as r (r.month)}
                                        <tr class="border-t text-right">
                                            <td class="text-left px-4 py-2 font-medium text-foreground whitespace-nowrap">
                                                <button onclick={() => toggleExpanded(r.month)} class="inline-flex items-center gap-1" aria-expanded={expanded === r.month}>
                                                    {#if expanded === r.month}<ChevronDown size={12} />{:else}<ChevronRight size={12} />{/if}
                                                    {monthLabel(r.month)}{#if r.running}<span class="text-muted-foreground font-normal"> (lopend)</span>{:else if !r.inv.isComplete}<span title="Niet alle dagen of prijzen beschikbaar" class="text-amber-600"> *</span>{/if}
                                                </button>
                                            </td>
                                            <td class="px-2 py-2 text-muted-foreground">{fmtEur(r.inv.total)}</td>
                                            <td class="px-2 py-2">
                                                <input
                                                    type="number" inputmode="decimal" step="0.01" min="0"
                                                    value={r.value.toFixed(2)}
                                                    disabled={r.confirmed}
                                                    onchange={(e) => setInvoiceAmount(r.month, e.currentTarget.value)}
                                                    aria-label="Bedrag op de factuur voor {monthLabel(r.month)}"
                                                    class="w-24 rounded-lg border bg-background px-2 py-1 text-right disabled:opacity-60
                                                        {r.changed ? 'border-amber-400' : ''}"
                                                />
                                            </td>
                                            <td class="px-4 py-2">
                                                <button
                                                    onclick={() => toggleInvoice(r.month, r.value, r.confirmed)}
                                                    aria-pressed={r.confirmed}
                                                    aria-label={r.confirmed ? 'Bevestiging ongedaan maken' : 'Bedrag bevestigen'}
                                                    class="p-1 rounded-lg hover:bg-accent transition-colors"
                                                >
                                                    {#if r.confirmed}
                                                        <Check size={18} class="text-green-600" />
                                                    {:else}
                                                        <Circle size={18} class="text-muted-foreground" />
                                                    {/if}
                                                </button>
                                            </td>
                                        </tr>
                                        {#if expanded === r.month}
                                            <tr class="bg-muted/40">
                                                <td colspan="4" class="px-4 py-3 text-left">
                                                    <div class="grid grid-cols-2 gap-x-4 gap-y-1">
                                                        <span class="text-muted-foreground">Verbruik</span><span class="text-right">{r.inv.kwh.toFixed(2)} kWh</span>
                                                        <span class="text-muted-foreground">Gem. spotprijs</span><span class="text-right">{r.inv.spotAvgCent.toFixed(2)} ¢/kWh</span>
                                                        <span class="text-muted-foreground">Energiekost</span><span class="text-right">{fmtEur(r.inv.energy)}</span>
                                                        <span class="text-muted-foreground">Nettarieven</span><span class="text-right">{fmtEur(r.inv.net)}</span>
                                                        <span class="text-muted-foreground">Heffingen</span><span class="text-right">{fmtEur(r.inv.levies)}</span>
                                                        <span class="text-muted-foreground">Subtotaal excl. BTW</span><span class="text-right">{fmtEur(r.inv.subtotal)}</span>
                                                        <span class="text-muted-foreground">BTW</span><span class="text-right">{fmtEur(r.inv.vat)}</span>
                                                        <span class="font-semibold">Totaal</span><span class="text-right font-semibold">{fmtEur(r.inv.total)}</span>
                                                    </div>

                                                    <div class="mt-3 flex items-center justify-between gap-3">
                                                        <label class="text-muted-foreground" for="peak-{r.month}">
                                                            Gefactureerd piekvermogen (kW){#if !r.inv.peakKnown} <span class="text-amber-600">niet bekend, minimum gebruikt</span>{/if}
                                                        </label>
                                                        <input
                                                            id="peak-{r.month}"
                                                            type="number" inputmode="decimal" step="0.01" min="0"
                                                            value={evStore.invoice[r.month]?.peakKw ?? (r.billed.kw !== null ? r.billed.kw.toFixed(2) : '')}
                                                            onchange={(e) => setPeak(r.month, e.currentTarget.value)}
                                                            class="w-20 rounded-lg border bg-background px-2 py-1 text-right"
                                                        />
                                                    </div>
                                                    <p class="mt-1 text-[11px] text-muted-foreground leading-relaxed">
                                                        Het capaciteitstarief rekent het gemiddelde van de maandpieken van de laatste 12 maanden aan
                                                        (hier: {r.billed.months} {r.billed.months === 1 ? 'maand' : 'maanden'} data{#if r.billed.monthPeak !== null}, piek deze maand {r.billed.monthPeak.toFixed(2)} kW{/if}).
                                                        {#if r.billed.months < 12}Met minder dan 12 maanden data is dit een schatting: vul het gefactureerde vermogen van je factuur in als het afwijkt.{/if}
                                                    </p>

                                                    <div class="mt-3 border-t pt-3">
                                                        <p class="text-muted-foreground mb-1.5">
                                                            Marge berekenen: vul de gemiddelde energieprijs van je factuur in (de lijn "Verbruik", ¢/kWh).
                                                        </p>
                                                        <div class="flex items-center gap-2">
                                                            <input
                                                                type="number" inputmode="decimal" step="0.01" min="0"
                                                                placeholder="bv. 20,16"
                                                                bind:value={calibInput}
                                                                class="w-24 rounded-lg border bg-background px-2 py-1 text-right"
                                                            />
                                                            {#if calibInput !== '' && !isNaN(parseFloat(String(calibInput)))}
                                                                <span class="text-muted-foreground">
                                                                    marge = {(parseFloat(String(calibInput)) - r.inv.spotAvgCent).toFixed(2)} ¢/kWh
                                                                </span>
                                                                <button
                                                                    onclick={() => applyMargin(r.month, r.inv.spotAvgCent)}
                                                                    class="px-2 py-1 rounded-lg bg-foreground text-background font-medium hover:opacity-90"
                                                                >Gebruik</button>
                                                            {/if}
                                                        </div>
                                                    </div>
                                                </td>
                                            </tr>
                                        {/if}
                                    {/each}
                                </tbody>
                            </table>
                        </div>
                    {/if}
                    <p class="px-4 py-3 border-t text-[11px] text-muted-foreground leading-relaxed">
                        Het voorstel gebruikt je tariefinstellingen, de uurprijzen en je Fluvius-verbruik.
                        Is je factuur anders, pas het bedrag aan (oranje rand) en bevestig met het vinkje: een bevestigd bedrag wordt vastgezet.
                    </p>

                {:else}
                    <p class="px-4 pt-3 text-xs text-muted-foreground">
                        {lastValidatedReimb ? `Laatst gevalideerd: ${monthLabel(lastValidatedReimb)}` : 'Nog geen maand gevalideerd'}
                        · voorstel = som van de bedragen uit je laadsessies
                    </p>
                    <div class="overflow-x-auto">
                        <table class="w-full text-xs tabular-nums mt-2">
                            <thead>
                                <tr class="text-muted-foreground text-right">
                                    <th class="text-left font-medium px-4 py-2">Maand</th>
                                    <th class="font-medium px-2 py-2">Voorstel</th>
                                    <th class="font-medium px-2 py-2">Ontvangen (€)</th>
                                    <th class="font-medium px-2 py-2" title="Gemiddelde terugbetaling per geladen kWh">€/kWh</th>
                                    <th class="font-medium px-4 py-2">OK</th>
                                </tr>
                            </thead>
                            <tbody>
                                {#each tableRows as r (r.month)}
                                    <tr class="border-t text-right">
                                        <td class="text-left px-4 py-2 font-medium text-foreground whitespace-nowrap">{monthLabel(r.month)}</td>
                                        <td class="px-2 py-2 text-muted-foreground">{fmtEur(r.proposal)}</td>
                                        <td class="px-2 py-2">
                                            <input
                                                type="number" inputmode="decimal" step="0.01" min="0"
                                                value={r.reimbursedEff.toFixed(2)}
                                                disabled={r.confirmed}
                                                onchange={(e) => setReimbursedAmount(r.month, e.currentTarget.value)}
                                                aria-label="Ontvangen bedrag voor {monthLabel(r.month)}"
                                                class="w-24 rounded-lg border bg-background px-2 py-1 text-right disabled:opacity-60
                                                    {Math.abs(r.reimbursedEff - r.proposal) >= 0.005 ? 'border-amber-400' : ''}"
                                            />
                                        </td>
                                        <td class="px-2 py-2 text-muted-foreground">{r.kwh > 0 ? `€${r.rate.toFixed(4)}` : '–'}</td>
                                        <td class="px-4 py-2">
                                            <button
                                                onclick={() => toggleReimbursed(r.month, r.reimbursedEff, r.confirmed)}
                                                aria-pressed={r.confirmed}
                                                aria-label={r.confirmed ? 'Bevestiging ongedaan maken' : 'Bedrag bevestigen'}
                                                class="p-1 rounded-lg hover:bg-accent transition-colors"
                                            >
                                                {#if r.confirmed}
                                                    <Check size={18} class="text-green-600" />
                                                {:else}
                                                    <Circle size={18} class="text-muted-foreground" />
                                                {/if}
                                            </button>
                                        </td>
                                    </tr>
                                {/each}
                            </tbody>
                        </table>
                    </div>
                    <p class="px-4 py-3 border-t text-[11px] text-muted-foreground leading-relaxed">
                        Wijkt wat er echt op je rekening kwam af van het voorstel? Pas het aan en bevestig. Het resultaat hierboven gebruikt het bedrag uit deze kolom.
                    </p>
                {/if}
            </div>
        {/if}
    </div>
</div>
