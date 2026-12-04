<script lang="ts">
    import { ArrowLeft, Upload, TrendingUp, TrendingDown } from '@lucide/svelte';
    import Seo from '$lib/components/Seo.svelte';
    import EvChart from '$lib/components/EvChart.svelte';
    import { settings } from '$lib/stores.svelte.js';
    import { meterStore } from '$lib/meterStore.svelte.js';
    import { priceStore } from '$lib/priceStore.svelte.js';
    import { evStore } from '$lib/evStore.svelte.js';
    import { useEvPrices } from '$lib/evPrices.svelte.js';
    import { computeEvMonths, monthLabel } from '$lib/evCosts.js';
    import { fmtEur } from '$lib/priceUtils.js';

    const BREAK_EVEN_EUR = 1;

    // ── Prices for every date we need (EV hours + metered days since 2026) ───
    const prices = useEvPrices();
    const isLoadingPrices = $derived(prices.loading);

    // ── EV result per month ──────────────────────────────────────────────────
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
                diff: reimbursed - r.ownCost,
                rate: r.kwh > 0 ? reimbursed / r.kwh : 0,
                ownRate: r.kwh > 0 ? r.ownCost / r.kwh : 0,
                confirmed: evStore.reimbursed[r.month]?.confirmed ?? false
            };
        })
    );

    const totals = $derived.by(() => {
        let kwh = 0, reimbursed = 0, ownCost = 0;
        for (const r of rows) { kwh += r.kwh; reimbursed += r.reimbursedEff; ownCost += r.ownCost; }
        return {
            kwh, reimbursed, ownCost, diff: reimbursed - ownCost,
            rate: kwh > 0 ? reimbursed / kwh : 0,
            ownRate: kwh > 0 ? ownCost / kwh : 0
        };
    });
    const verdict = $derived(
        Math.abs(totals.diff) < BREAK_EVEN_EUR ? 'even' : totals.diff > 0 ? 'gain' : 'loss'
    );

    const chartPoints = $derived(
        rows.map((r) => ({ label: monthLabel(r.month), kwh: r.kwh, reimbursed: r.reimbursedEff, ownCost: r.ownCost }))
    );
    const tableRows = $derived([...rows].reverse());

    /** €/kWh as cents with 2 decimals, e.g. 32.20 */
    const fmtRate = (v: number) => (v * 100).toFixed(2);

    let showKwh = $state(true);
    let showReimbursed = $state(true);
    let showOwnCost = $state(true);
</script>

<Seo
    title="EV opladen | Stroom"
    description="Vergelijk wat je terugkrijgt voor thuisladen met wat het je kost."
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
            <span class="font-semibold text-lg text-foreground">EV opladen</span>
        </div>

        {#if evStore.sessionCount === 0}
            <div class="bg-card rounded-2xl border shadow-sm p-6 flex flex-col items-center gap-3 text-center">
                <Upload size={24} class="text-muted-foreground" />
                <p class="text-sm text-muted-foreground">
                    Importeer eerst de laadsessies van je laadpaalaanbieder om terugbetaling en kost te vergelijken.
                </p>
                <a href="/settings" class="text-sm font-medium px-3 py-2 rounded-xl bg-foreground text-background hover:opacity-90 transition-opacity">
                    Naar instellingen
                </a>
            </div>
        {:else}

            {#if meterStore.dateCount === 0}
                <div class="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-700">
                    Zonder Fluvius-verbruiksdata worden de laaduren gelijkmatig over de sessie verdeeld. Importeer ook je Fluvius-bestand voor een nauwkeuriger resultaat.
                </div>
            {/if}

            <!-- ── Summary ───────────────────────────────────────────────── -->
            <div class="bg-card rounded-2xl border shadow-sm p-4 flex items-start justify-between gap-3">
                <div>
                    <p class="text-xs text-muted-foreground mb-0.5">
                        Resultaat over {rows.length} {rows.length === 1 ? 'maand' : 'maanden'}
                    </p>
                    <p class="font-bold text-2xl tabular-nums
                        {verdict === 'gain' ? 'text-green-600' : verdict === 'loss' ? 'text-red-600' : 'text-foreground'}">
                        {totals.diff > 0 ? '+' : ''}{fmtEur(totals.diff)}
                    </p>
                    <p class="text-xs text-muted-foreground mt-1">
                        {fmtEur(totals.reimbursed)} terugbetaald tegenover {fmtEur(totals.ownCost)} eigen kost
                        · {fmtRate(totals.rate)} ¢/kWh terug
                    </p>
                </div>
                <span class="flex-shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium border
                    {verdict === 'gain' ? 'bg-green-100 text-green-700 border-green-200'
                    : verdict === 'loss' ? 'bg-red-100 text-red-700 border-red-200'
                    : 'bg-accent text-accent-foreground border-border'}">
                    {#if verdict === 'gain'}<TrendingUp size={12} /> Winst
                    {:else if verdict === 'loss'}<TrendingDown size={12} /> Verlies
                    {:else}Break-even{/if}
                </span>
            </div>

            <!-- ── Chart ─────────────────────────────────────────────────── -->
            <div class="bg-card rounded-2xl border shadow-sm overflow-hidden">
                <div class="flex items-center justify-between gap-2 flex-wrap px-4 py-3 border-b">
                    <h2 class="text-sm font-medium text-foreground">Maandoverzicht</h2>
                    <div class="flex gap-1 flex-wrap">
                        <button
                            onclick={() => (showKwh = !showKwh)}
                            class="text-xs font-medium px-2.5 py-1 rounded-lg transition-colors
                                {showKwh ? 'bg-blue-500 text-white' : 'text-muted-foreground hover:bg-accent'}"
                        >kWh</button>
                        <button
                            onclick={() => (showReimbursed = !showReimbursed)}
                            class="text-xs font-medium px-2.5 py-1 rounded-lg transition-colors
                                {showReimbursed ? 'bg-green-500 text-white' : 'text-muted-foreground hover:bg-accent'}"
                        >Terugbetaald</button>
                        <button
                            onclick={() => (showOwnCost = !showOwnCost)}
                            class="text-xs font-medium px-2.5 py-1 rounded-lg transition-colors
                                {showOwnCost ? 'bg-red-500 text-white' : 'text-muted-foreground hover:bg-accent'}"
                        >Eigen kost</button>
                    </div>
                </div>
                <div class="px-4 py-3">
                    <EvChart points={chartPoints} {showKwh} {showReimbursed} {showOwnCost} loading={isLoadingPrices} />
                </div>
            </div>

            <!-- ── Result per month ──────────────────────────────────────── -->
            <div class="bg-card rounded-2xl border shadow-sm overflow-hidden">
                <div class="px-4 py-3 border-b flex items-center justify-between">
                    <h2 class="text-sm font-medium text-foreground">Resultaat per maand</h2>
                    {#if isLoadingPrices}
                        <span class="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin"></span>
                    {/if}
                </div>
                <div class="overflow-x-auto">
                    <table class="w-full text-xs tabular-nums whitespace-nowrap">
                        <thead>
                            <tr class="text-muted-foreground text-right">
                                <th class="text-left font-medium pl-3 pr-1.5 py-2">Maand</th>
                                <th class="font-medium px-1.5 py-2">kWh</th>
                                <th class="font-medium px-1.5 py-2" title="Terugbetaald">Terug</th>
                                <th class="font-medium px-1.5 py-2" title="Wat je per kWh terugbetaald krijgt">¢/kWh terug</th>
                                <th class="font-medium px-1.5 py-2" title="Eigen kost">Kost</th>
                                <th class="font-medium px-1.5 py-2" title="Wat het je per kWh zelf kost (incl. BTW)">¢/kWh kost</th>
                                <th class="font-medium pl-1.5 pr-3 py-2">Verschil</th>
                            </tr>
                        </thead>
                        <tbody>
                            {#each tableRows as r (r.month)}
                                <tr class="border-t text-right">
                                    <td class="text-left pl-3 pr-1.5 py-2 font-medium text-foreground whitespace-nowrap">
                                        {monthLabel(r.month)}{#if !r.isComplete}<span title="Voor een deel van de laaduren ontbreekt de prijs" class="text-amber-600"> *</span>{/if}
                                    </td>
                                    <td class="px-1.5 py-2">{r.kwh.toFixed(1)}</td>
                                    <td class="px-1.5 py-2">{fmtEur(r.reimbursedEff)}</td>
                                    <td class="px-1.5 py-2 text-muted-foreground">{fmtRate(r.rate)}</td>
                                    <td class="px-1.5 py-2">{fmtEur(r.ownCost)}</td>
                                    <td class="px-1.5 py-2 text-muted-foreground">{fmtRate(r.ownRate)}</td>
                                    <td class="pl-1.5 pr-3 py-2 font-semibold {r.diff >= 0 ? 'text-green-600' : 'text-red-600'}">
                                        {r.diff > 0 ? '+' : ''}{fmtEur(r.diff)}
                                    </td>
                                </tr>
                            {/each}
                        </tbody>
                        <tfoot>
                            <tr class="border-t-2 text-right font-semibold">
                                <td class="text-left pl-3 pr-1.5 py-2">Totaal</td>
                                <td class="px-1.5 py-2">{totals.kwh.toFixed(1)}</td>
                                <td class="px-1.5 py-2">{fmtEur(totals.reimbursed)}</td>
                                <td class="px-1.5 py-2">{fmtRate(totals.rate)}</td>
                                <td class="px-1.5 py-2">{fmtEur(totals.ownCost)}</td>
                                <td class="px-1.5 py-2">{fmtRate(totals.ownRate)}</td>
                                <td class="pl-1.5 pr-3 py-2 {totals.diff >= 0 ? 'text-green-600' : 'text-red-600'}">
                                    {totals.diff > 0 ? '+' : ''}{fmtEur(totals.diff)}
                                </td>
                            </tr>
                        </tfoot>
                    </table>
                </div>
                <p class="px-4 py-3 border-t text-[11px] text-muted-foreground leading-relaxed">
                    <strong>Eigen kost</strong> = kWh per laaduur × (energieprijs van dat uur volgens je prijsformule, groene stroom, WKK, afnametarief en accijns) incl. BTW. <strong>¢/kWh terug</strong> is wat je per kWh terugbetaald krijgt, <strong>¢/kWh kost</strong> wat het je zelf per kWh kost.
                    Vaste vergoedingen en het capaciteitstarief zijn niet meegerekend. De uren zijn geschat uit je laadsessies en je Fluvius-verbruik.
                    Sessies horen bij de maand waarin ze eindigen. Een <span class="text-amber-600">*</span> betekent dat voor sommige uren de prijs nog ontbreekt.
                </p>
            </div>
        {/if}
    </div>
</div>
