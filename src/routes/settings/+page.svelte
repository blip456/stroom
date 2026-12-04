<script lang="ts">
    import { ArrowLeft, Bell, BellOff, Zap, Upload, Trash2, EvCharger, Receipt, Download, Plus } from '@lucide/svelte';
    import { browser } from '$app/environment';
    import { settings } from '$lib/stores.svelte.js';
    import { meterStore } from '$lib/meterStore.svelte.js';
    import { parseFluviusCsv } from '$lib/fluviusParser.js';
    import { evStore } from '$lib/evStore.svelte.js';
    import { parseEvRows, parseEvCsv, type EvParseResult } from '$lib/evParser.js';
    import { TARIFF_FIELDS, DEFAULT_TARIFF, supplierPriceCent, tariffFor, type TariffSet } from '$lib/tariffs.js';
    import { marginalCostPerKwh } from '$lib/evCosts.js';
    import { formulaError } from '$lib/formula.js';
    import { createBackup, restoreBackup } from '$lib/backup.js';
    import { subscribeToPush, unsubscribeFromPush, getNotificationPermission } from '$lib/notifications.js';
    import { formatEuroPrice, getTodayBelgian, ALERT_NAMES } from '$lib/priceUtils.js';
    import { trackEvent } from '$lib/analytics.js';
    import Seo from '$lib/components/Seo.svelte';

    let { data } = $props();

    let notifStatus = $state<'idle' | 'loading' | 'error'>('idle');
    let testStatus = $state<'idle' | 'loading' | 'success' | 'error'>('idle');
    let permissionState = $state<NotificationPermission>('default');

    $effect(() => {
        if (browser) {
            getNotificationPermission().then((p) => (permissionState = p));
        }
    });

    async function toggleNotifications() {
        if (!data.vapidPublicKey) {
            alert('VAPID key niet geconfigureerd. Stel PUBLIC_VAPID_KEY in als omgevingsvariabele.');
            return;
        }

        notifStatus = 'loading';
        try {
            if (settings.notificationsEnabled) {
                await unsubscribeFromPush();
                settings.notificationsEnabled = false;
                trackEvent('notifications_toggle', { enabled: false });
            } else {
                const ok = await subscribeToPush(data.vapidPublicKey, settings.thresholds);
                if (ok) {
                    settings.notificationsEnabled = true;
                    permissionState = await getNotificationPermission();
                    trackEvent('notifications_toggle', { enabled: true });
                } else {
                    notifStatus = 'error';
                    return;
                }
            }
            notifStatus = 'idle';
        } catch (e) {
            console.error(e);
            notifStatus = 'error';
        }
    }

    async function testNotification() {
        if (!('serviceWorker' in navigator)) return;
        testStatus = 'loading';
        try {
            const registration = await navigator.serviceWorker.ready;
            const sub = await registration.pushManager.getSubscription();
            if (!sub) { testStatus = 'error'; return; }
            const res = await fetch('/api/notify/test', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ subscription: sub.toJSON() })
            });
            testStatus = res.ok ? 'success' : 'error';
            trackEvent('notification_test', { success: res.ok });
        } catch {
            testStatus = 'error';
        }
        setTimeout(() => (testStatus = 'idle'), 3000);
    }

    function clamp(value: number, min: number, max: number) {
        return Math.min(Math.max(value, min), max);
    }

    let uploadStatus = $state<'idle' | 'success' | 'error'>('idle');
    let uploadMsg    = $state('');

    function formatDate(iso: string) {
        const [y, m, d] = iso.split('-');
        return `${d}/${m}/${y}`;
    }

    async function handleFileUpload(e: Event) {
        const file = (e.target as HTMLInputElement).files?.[0];
        if (!file) return;
        uploadStatus = 'idle';
        try {
            const text   = await file.text();
            const result = parseFluviusCsv(text);
            if (result.fileType === 'dagtotalen') {
                uploadStatus = 'error';
                uploadMsg    = 'Dit is een dagtotalen-bestand. Onze app heeft kwartiertotalen nodig voor uurlijkse grafieken. Exporteer opnieuw via Mijn Fluvius en kies "kwartiertotalen".';
                trackEvent('fluvius_import', { status: 'error', reason: 'dagtotalen' });
                return;
            }
            if (result.daysFound === 0) {
                uploadStatus = 'error';
                uploadMsg    = 'Geen geldige Fluvius-data gevonden in het bestand.';
                trackEvent('fluvius_import', { status: 'error', reason: 'no_data' });
                return;
            }
            meterStore.merge(result.data, result.peaks);
            uploadStatus = 'success';
            trackEvent('fluvius_import', { status: 'success', days: result.daysFound });
            const range  = result.dateFrom && result.dateTo
                ? ` (${formatDate(result.dateFrom)} – ${formatDate(result.dateTo)})`
                : '';
            const skipped = result.daysSkipped > 0
                ? `, ${result.daysSkipped} dag${result.daysSkipped !== 1 ? 'en' : ''} zonder metingen overgeslagen`
                : '';
            uploadMsg = `${result.daysFound} dag${result.daysFound !== 1 ? 'en' : ''} geïmporteerd${range}${skipped}.`;
        } catch {
            uploadStatus = 'error';
            uploadMsg    = 'Bestand kon niet worden verwerkt.';
            trackEvent('fluvius_import', { status: 'error', reason: 'parse_failed' });
        }
        // Reset file input so the same file can be re-imported
        (e.target as HTMLInputElement).value = '';
    }

    // ── EV charging sessions import (.xlsx or .csv) ─────────────────────────
    let evStatus = $state<'idle' | 'success' | 'error'>('idle');
    let evMsg    = $state('');

    async function handleEvUpload(e: Event) {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        if (!file) return;
        evStatus = 'idle';
        try {
            let result: EvParseResult;
            if (/\.xlsx$/i.test(file.name)) {
                const { readSheet } = await import('read-excel-file/browser');
                result = parseEvRows(await readSheet(file));
            } else {
                result = parseEvCsv(await file.text());
            }
            if (result.error === 'no_header') {
                evStatus = 'error';
                evMsg = 'Kolommen niet herkend. Verwacht: Start date, End date en Energy (kWh) (en Amount to receive).';
                trackEvent('ev_import', { status: 'error', reason: 'no_header' });
            } else if (result.error === 'no_data') {
                evStatus = 'error';
                evMsg = 'Geen geldige laadsessies gevonden in het bestand.';
                trackEvent('ev_import', { status: 'error', reason: 'no_data' });
            } else {
                evStore.mergeSessions(result.sessions);
                evStatus = 'success';
                const range = result.dateFrom && result.dateTo ? ` (${formatDate(result.dateFrom)} – ${formatDate(result.dateTo)})` : '';
                const skipped = result.skipped > 0 ? `, ${result.skipped} rij${result.skipped !== 1 ? 'en' : ''} overgeslagen` : '';
                evMsg = `${result.sessionsFound} laadsessie${result.sessionsFound !== 1 ? 's' : ''} geïmporteerd${range}${skipped}.`;
                trackEvent('ev_import', { status: 'success', sessions: result.sessionsFound });
            }
        } catch {
            evStatus = 'error';
            evMsg = 'Bestand kon niet worden verwerkt.';
            trackEvent('ev_import', { status: 'error', reason: 'parse_failed' });
        }
        input.value = '';
    }

    // Full cost per kWh (incl. all per-kWh tariff parts and VAT) for a spot threshold,
    // using the tariff valid today — shown in brackets next to each threshold.
    const todayTariff = $derived(tariffFor(getTodayBelgian().slice(0, 7), settings.tariffs));
    const fullCost = (spotCent: number) => formatEuroPrice(marginalCostPerKwh(spotCent, todayTariff) * 100);

    // ── Tariff periods ──────────────────────────────────────────────────────
    let tariffIdx = $state(0);
    const tariff = $derived(settings.tariffs[Math.min(tariffIdx, settings.tariffs.length - 1)]);

    function setTariffNumber(key: Exclude<keyof TariffSet, 'validFrom' | 'spotFormula'>, raw: string) {
        const v = parseFloat(raw.replace(',', '.'));
        if (!isNaN(v) && v >= 0) tariff[key] = v;
    }

    const formulaErr = $derived(formulaError(tariff.spotFormula));
    const formulaExample = $derived(formulaErr ? null : supplierPriceCent(tariff, 17.46));

    function setTariffDate(value: string) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
        const current = tariff;
        current.validFrom = value;
        settings.tariffs = [...settings.tariffs].sort((a, b) => a.validFrom.localeCompare(b.validFrom));
        tariffIdx = settings.tariffs.indexOf(settings.tariffs.find((t) => t === current || t.validFrom === value)!);
    }

    function addTariffPeriod() {
        const last = settings.tariffs[settings.tariffs.length - 1];
        const year = Number(last.validFrom.slice(0, 4)) + 1;
        settings.tariffs = [...settings.tariffs, { ...$state.snapshot(last), validFrom: `${year}-01-01` }];
        tariffIdx = settings.tariffs.length - 1;
    }

    function removeTariffPeriod() {
        if (settings.tariffs.length <= 1) return;
        settings.tariffs = settings.tariffs.filter((t) => t !== tariff);
        tariffIdx = Math.max(0, tariffIdx - 1);
    }

    // ── Backup ──────────────────────────────────────────────────────────────
    let backupMsg = $state('');
    let backupOk  = $state(true);

    function downloadBackup() {
        const blob = new Blob([createBackup()], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `stroom-backup-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
        trackEvent('backup_export');
    }

    async function handleRestore(e: Event) {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        if (!file) return;
        const n = restoreBackup(await file.text());
        input.value = '';
        if (n === null) {
            backupOk = false;
            backupMsg = 'Dit is geen geldig Stroom-backupbestand.';
            return;
        }
        backupOk = true;
        backupMsg = `Backup hersteld (${n} onderdelen). De pagina wordt herladen…`;
        trackEvent('backup_restore');
        setTimeout(() => location.reload(), 800);
    }
</script>

<Seo
    title="Instellingen | Stroom"
    description="Stel prijswaarschuwingen en drempelwaarden in en importeer je Fluvius-verbruiksdata."
    noindex
/>

<div class="min-h-screen bg-background">
    <div class="mx-auto max-w-2xl px-4 py-6 flex flex-col gap-6">

        <!-- Header -->
        <div class="flex items-center gap-3">
            <a
                href="/"
                class="p-2 rounded-xl hover:bg-accent transition-colors text-muted-foreground hover:text-foreground"
                aria-label="Terug"
            >
                <ArrowLeft size={20} />
            </a>
            <h1 class="text-lg font-semibold text-foreground">Instellingen</h1>
        </div>

        <!-- Notifications section -->
        <section class="bg-card rounded-2xl border shadow-sm overflow-hidden">
            <div class="px-4 py-3 border-b">
                <h2 class="text-sm font-semibold text-foreground flex items-center gap-2">
                    <Bell size={16} />
                    Meldingen
                </h2>
            </div>

            <div class="p-4 flex flex-col gap-4">
                {#if permissionState === 'denied'}
                    <div class="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 p-3 text-sm text-amber-700 dark:text-amber-300">
                        Meldingen zijn geblokkeerd in je browser. Sta ze toe via iPhone-instellingen → Safari → Meldingen.
                    </div>
                {/if}

                {#if !browser || !('PushManager' in window)}
                    <div class="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 p-3 text-sm text-amber-700 dark:text-amber-300">
                        Meldingen vereisen dat je de app toevoegt aan je beginscherm (iOS 16.4+).
                    </div>
                {/if}

                <div class="flex items-start justify-between gap-4">
                    <div>
                        <p class="text-sm font-medium text-foreground">Prijswaarschuwingen</p>
                        <p class="text-xs text-muted-foreground mt-0.5">
                            Ontvang meldingen bij groene (verdien geld), blauwe (bijna gratis) en rode (dure) prijzen, ook als de app gesloten is.
                        </p>
                    </div>
                    <button
                        onclick={toggleNotifications}
                        disabled={notifStatus === 'loading' || permissionState === 'denied'}
                        class="flex-shrink-0 flex items-center gap-2 px-3 py-2 rounded-xl text-sm font-medium transition-colors disabled:opacity-50
                            {settings.notificationsEnabled
                                ? 'bg-primary text-primary-foreground hover:bg-primary/90'
                                : 'bg-accent text-accent-foreground hover:bg-border'}"
                    >
                        {#if notifStatus === 'loading'}
                            <span class="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin"></span>
                        {:else if settings.notificationsEnabled}
                            <Bell size={14} />
                            Aan
                        {:else}
                            <BellOff size={14} />
                            Uit
                        {/if}
                    </button>
                </div>

                {#if notifStatus === 'error'}
                    <p class="text-xs text-destructive">
                        Kon meldingen niet inschakelen. Controleer of je de permissie hebt gegeven.
                    </p>
                {/if}

                {#if settings.notificationsEnabled}
                    <div class="flex items-center justify-between">
                        <p class="text-xs text-muted-foreground">Stuur een testmelding naar dit apparaat.</p>
                        <button
                            onclick={testNotification}
                            disabled={testStatus === 'loading'}
                            class="flex-shrink-0 flex items-center gap-2 px-3 py-2 rounded-xl text-sm font-medium bg-accent text-accent-foreground hover:bg-border transition-colors disabled:opacity-50"
                        >
                            {#if testStatus === 'loading'}
                                <span class="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin"></span>
                            {:else if testStatus === 'success'}
                                ✓ Verzonden!
                            {:else if testStatus === 'error'}
                                ✗ Mislukt
                            {:else}
                                <Bell size={14} />
                                Test melding
                            {/if}
                        </button>
                    </div>
                {/if}
            </div>
        </section>

        <!-- Alert thresholds section -->
        <section class="bg-card rounded-2xl border shadow-sm overflow-hidden">
            <div class="px-4 py-3 border-b flex items-center justify-between">
                <h2 class="text-sm font-semibold text-foreground flex items-center gap-2">
                    <Zap size={16} />
                    Drempelwaarden (€/kWh)
                </h2>
                <button
                    onclick={() => { settings.reset(); trackEvent('thresholds_reset'); }}
                    class="text-xs px-2.5 py-1 rounded-lg bg-accent hover:bg-border text-muted-foreground hover:text-foreground transition-colors"
                >
                    Standaard herstellen
                </button>
            </div>

            <div class="p-4 flex flex-col gap-5">

                <!-- Green threshold -->
                <div>
                    <div class="flex items-center justify-between mb-2">
                        <div class="text-sm font-medium text-foreground flex items-center gap-1.5">
                            <span class="w-2 h-2 rounded-full bg-green-500"></span>
                            Groen — {ALERT_NAMES.green.toLowerCase()}
                        </div>
                        <div class="flex flex-col items-end gap-0.5">
                            <div class="flex items-center gap-1">
                                <button
                                    onclick={() => { settings.earn = clamp(settings.earn - 1, -100, settings.nearFree - 1); settings.save(); }}
                                    class="w-7 h-7 rounded-lg bg-accent hover:bg-border flex items-center justify-center text-sm font-bold transition-colors"
                                >−</button>
                                <span class="text-sm font-mono w-24 text-center tabular-nums">
                                    ≤ {formatEuroPrice(settings.earn)}
                                </span>
                                <button
                                    onclick={() => { settings.earn = clamp(settings.earn + 1, -100, settings.nearFree - 1); settings.save(); }}
                                    class="w-7 h-7 rounded-lg bg-accent hover:bg-border flex items-center justify-center text-sm font-bold transition-colors"
                                >+</button>
                            </div>
                            <span class="text-[11px] text-muted-foreground tabular-nums" title="Volledige kost per kWh incl. BTW, groene stroom, WKK, afnametarief en accijns">({fullCost(settings.earn)} incl. alles)</span>
                        </div>
                    </div>
                    <p class="text-xs text-muted-foreground">Prijs is negatief genoeg dat u effectief geld verdient.</p>
                </div>

                <div class="border-t"></div>

                <!-- Amber threshold -->
                <div>
                    <div class="flex items-center justify-between mb-2">
                        <div class="text-sm font-medium text-foreground flex items-center gap-1.5">
                            <span class="w-2 h-2 rounded-full bg-blue-500"></span>
                            Blauw — {ALERT_NAMES.blue.toLowerCase()}
                        </div>
                        <div class="flex flex-col items-end gap-0.5">
                            <div class="flex items-center gap-1">
                                <button
                                    onclick={() => { settings.nearFree = clamp(settings.nearFree - 1, settings.earn + 1, settings.cheap - 1); settings.save(); }}
                                    class="w-7 h-7 rounded-lg bg-accent hover:bg-border flex items-center justify-center text-sm font-bold transition-colors"
                                >−</button>
                                <span class="text-sm font-mono w-24 text-center tabular-nums">
                                    ≤ {formatEuroPrice(settings.nearFree)}
                                </span>
                                <button
                                    onclick={() => { settings.nearFree = clamp(settings.nearFree + 1, settings.earn + 1, settings.cheap - 1); settings.save(); }}
                                    class="w-7 h-7 rounded-lg bg-accent hover:bg-border flex items-center justify-center text-sm font-bold transition-colors"
                                >+</button>
                            </div>
                            <span class="text-[11px] text-muted-foreground tabular-nums" title="Volledige kost per kWh incl. BTW, groene stroom, WKK, afnametarief en accijns">({fullCost(settings.nearFree)} incl. alles)</span>
                        </div>
                    </div>
                    <p class="text-xs text-muted-foreground">Prijs is (bijna) gratis, maar nog niet negatief genoeg om geld te verdienen.</p>
                </div>

                <div class="border-t"></div>

                <!-- Blue threshold -->
                <div>
                    <div class="flex items-center justify-between mb-2">
                        <div class="text-sm font-medium text-foreground flex items-center gap-1.5">
                            <span class="w-2 h-2 rounded-full bg-amber-500"></span>
                            Oranje — {ALERT_NAMES.amber.toLowerCase()}
                        </div>
                        <div class="flex flex-col items-end gap-0.5">
                            <div class="flex items-center gap-1">
                                <button
                                    onclick={() => { settings.cheap = clamp(settings.cheap - 1, settings.nearFree + 1, 200); settings.save(); }}
                                    class="w-7 h-7 rounded-lg bg-accent hover:bg-border flex items-center justify-center text-sm font-bold transition-colors"
                                >−</button>
                                <span class="text-sm font-mono w-24 text-center tabular-nums">
                                    ≤ {formatEuroPrice(settings.cheap)}
                                </span>
                                <button
                                    onclick={() => { settings.cheap = clamp(settings.cheap + 1, settings.nearFree + 1, 200); settings.save(); }}
                                    class="w-7 h-7 rounded-lg bg-accent hover:bg-border flex items-center justify-center text-sm font-bold transition-colors"
                                >+</button>
                            </div>
                            <span class="text-[11px] text-muted-foreground tabular-nums" title="Volledige kost per kWh incl. BTW, groene stroom, WKK, afnametarief en accijns">({fullCost(settings.cheap)} incl. alles)</span>
                        </div>
                    </div>
                    <p class="text-xs text-muted-foreground">Prijs is positief maar nog goedkoop genoeg om voordelig te zijn.</p>
                </div>

                <div class="border-t"></div>

                <!-- Info row -->
                <div class="rounded-xl bg-muted p-3 text-xs text-muted-foreground space-y-1">
                    <p>🔴 <strong>Rood</strong>: prijs boven de oranje (goedkoop) drempel — duur, melding verzonden.</p>
                </div>
            </div>
        </section>

        <!-- Fluvius meter data -->
        <section class="bg-card rounded-2xl border shadow-sm overflow-hidden">
            <div class="px-4 py-3 border-b">
                <h2 class="text-sm font-semibold text-foreground flex items-center gap-2">
                    <Upload size={16} />
                    Fluvius verbruiksdata
                </h2>
            </div>
            <div class="p-4 flex flex-col gap-4">
                <p class="text-xs text-muted-foreground">
                    Importeer een CSV-export van Mijn Fluvius (digitale meter, kwartierwaarden).
                    Uw verbruik verschijnt als blauwe lijn op de grafiek samen met de energiekost per uur.
                </p>

                {#if meterStore.dateCount > 0 && meterStore.dateRange}
                    <div class="rounded-xl bg-blue-50 border border-blue-200 p-3 flex items-center justify-between gap-3">
                        <div>
                            <p class="text-xs font-medium text-blue-700">
                                {meterStore.dateCount} dag{meterStore.dateCount !== 1 ? 'en' : ''} geladen
                            </p>
                            <p class="text-xs text-blue-600/70 mt-0.5">
                                {formatDate(meterStore.dateRange.from)} – {formatDate(meterStore.dateRange.to)}
                            </p>
                        </div>
                        <button
                            onclick={() => { meterStore.clear(); uploadStatus = 'idle'; trackEvent('fluvius_clear'); }}
                            class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-blue-700 hover:bg-blue-100 transition-colors"
                        >
                            <Trash2 size={12} />
                            Wissen
                        </button>
                    </div>
                {/if}

                <label class="flex items-center justify-center gap-2 px-4 py-3 rounded-xl border-2 border-dashed border-muted hover:border-primary/50 hover:bg-accent/50 transition-colors cursor-pointer text-sm font-medium text-muted-foreground hover:text-foreground">
                    <Upload size={16} />
                    {meterStore.dateCount > 0 ? 'Meer data importeren' : 'CSV-bestand kiezen'}
                    <input
                        type="file"
                        accept=".csv,.txt,text/plain,text/csv"
                        class="hidden"
                        onchange={handleFileUpload}
                    />
                </label>

                {#if uploadStatus === 'success'}
                    <p class="text-xs text-green-600 dark:text-green-400">✓ {uploadMsg}</p>
                {:else if uploadStatus === 'error'}
                    <p class="text-xs text-destructive">{uploadMsg}</p>
                {/if}
            </div>
        </section>

        <!-- EV charging sessions -->
        <section class="bg-card rounded-2xl border shadow-sm overflow-hidden">
            <div class="px-4 py-3 border-b">
                <h2 class="text-sm font-semibold text-foreground flex items-center gap-2">
                    <EvCharger size={16} />
                    EV-laadsessies
                </h2>
            </div>
            <div class="p-4 flex flex-col gap-4">
                <p class="text-xs text-muted-foreground">
                    Importeer de export van je laadpaalaanbieder (.xlsx of .csv, één rij per laadsessie met start, einde, kWh en bedrag).
                    Hiermee zie je op de EV-pagina wat je terugkreeg tegenover wat het laden je kostte.
                </p>

                {#if evStore.sessionCount > 0 && evStore.sessionRange}
                    <div class="rounded-xl bg-green-50 border border-green-200 p-3 flex items-center justify-between gap-3">
                        <div>
                            <p class="text-xs font-medium text-green-700">
                                {evStore.sessionCount} laadsessie{evStore.sessionCount !== 1 ? 's' : ''} geladen
                            </p>
                            <p class="text-xs text-green-600/70 mt-0.5">
                                {formatDate(evStore.sessionRange.from)} – {formatDate(evStore.sessionRange.to)}
                            </p>
                        </div>
                        <button
                            onclick={() => { evStore.clearSessions(); evStatus = 'idle'; trackEvent('ev_clear'); }}
                            class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-green-700 hover:bg-green-100 transition-colors"
                        >
                            <Trash2 size={12} />
                            Wissen
                        </button>
                    </div>
                {/if}

                <label class="flex items-center justify-center gap-2 px-4 py-3 rounded-xl border-2 border-dashed border-muted hover:border-primary/50 hover:bg-accent/50 transition-colors cursor-pointer text-sm font-medium text-muted-foreground hover:text-foreground">
                    <Upload size={16} />
                    {evStore.sessionCount > 0 ? 'Meer sessies importeren' : 'Excel- of CSV-bestand kiezen'}
                    <input
                        type="file"
                        accept=".xlsx,.csv,.txt,text/csv"
                        class="hidden"
                        onchange={handleEvUpload}
                    />
                </label>

                {#if evStatus === 'success'}
                    <p class="text-xs text-green-600 dark:text-green-400">✓ {evMsg}</p>
                {:else if evStatus === 'error'}
                    <p class="text-xs text-destructive">{evMsg}</p>
                {/if}
            </div>
        </section>

        <!-- Tariff settings -->
        <section class="bg-card rounded-2xl border shadow-sm overflow-hidden">
            <div class="px-4 py-3 border-b flex items-center justify-between gap-2">
                <h2 class="text-sm font-semibold text-foreground flex items-center gap-2">
                    <Receipt size={16} />
                    Tariefinstellingen (elektriciteit)
                </h2>
                <button
                    onclick={() => { settings.tariffs = [{ ...DEFAULT_TARIFF }]; tariffIdx = 0; }}
                    class="text-xs px-2.5 py-1 rounded-lg bg-accent hover:bg-border text-muted-foreground hover:text-foreground transition-colors"
                >
                    Standaard herstellen
                </button>
            </div>
            <div class="p-4 flex flex-col gap-4">
                <p class="text-xs text-muted-foreground">
                    Hiermee berekent de app het verwachte bedrag van je maandfactuur (bedragen exclusief BTW, zoals op je factuur).
                    De standaardwaarden komen van een Eneco-factuur (oktober 2026): pas ze aan aan je eigen tariefkaart.
                    Netto- en accijnstarieven wijzigen vaak op 1 januari: voeg dan een nieuwe periode toe.
                </p>

                <div class="flex items-center gap-1 flex-wrap">
                    {#each settings.tariffs as t, i}
                        <button
                            onclick={() => (tariffIdx = i)}
                            class="text-xs font-medium px-2.5 py-1 rounded-lg transition-colors
                                {tariff === t ? 'bg-foreground text-background' : 'text-muted-foreground hover:bg-accent hover:text-foreground'}"
                        >{formatDate(t.validFrom)}</button>
                    {/each}
                    <button
                        onclick={addTariffPeriod}
                        class="p-1.5 rounded-lg bg-accent hover:bg-border text-muted-foreground hover:text-foreground transition-colors"
                        aria-label="Periode toevoegen"
                    ><Plus size={14} /></button>
                </div>

                <label class="flex items-center justify-between gap-3 text-sm">
                    <span class="text-foreground">Geldig vanaf</span>
                    <input
                        type="date"
                        value={tariff.validFrom}
                        onchange={(e) => setTariffDate(e.currentTarget.value)}
                        class="rounded-lg border bg-background px-2 py-1 text-sm"
                    />
                </label>

                {#each ['Energiekost', 'Nettarieven', 'Heffingen', 'BTW'] as group}
                    <div class="border-t pt-3 flex flex-col gap-2">
                        <p class="text-xs font-semibold text-muted-foreground uppercase tracking-wide">{group}</p>
                        {#if group === 'Energiekost'}
                            <div class="flex flex-col gap-1">
                                <label class="flex flex-col gap-1 text-sm">
                                    <span class="text-foreground">Prijsformule spotprijs <span class="text-xs text-muted-foreground">(¢/kWh excl. BTW)</span></span>
                                    <input
                                        type="text"
                                        spellcheck="false"
                                        autocomplete="off"
                                        value={tariff.spotFormula}
                                        oninput={(e) => (tariff.spotFormula = e.currentTarget.value)}
                                        class="w-full rounded-lg border bg-background px-2 py-1.5 text-sm font-mono
                                            {formulaErr ? 'border-destructive' : ''}"
                                    />
                                </label>
                                {#if formulaErr}
                                    <p class="text-xs text-destructive">{formulaErr}. Zolang de formule ongeldig is, wordt de standaardformule gebruikt.</p>
                                {:else if formulaExample !== null}
                                    <p class="text-xs text-muted-foreground">Voorbeeld: spotprijs 17,46 ¢/kWh (BELPEX 174,6 €/MWh) → {formulaExample.toFixed(4)} ¢/kWh.</p>
                                {/if}
                                <p class="text-xs text-muted-foreground">
                                    Variabelen: <code>BELPEX</code> (€/MWh, zoals op de tariefkaart) en <code>spot</code> (¢/kWh = BELPEX ÷ 10).
                                    Operatoren <code>+ - * / ^ ( )</code>, functies <code>max(a; b)</code>, <code>min(a; b)</code>, <code>abs(x)</code>, <code>round(x)</code>; komma of punt als decimaal.
                                    Tariefkaart Eneco: <em>(0,102 × BELPEX-H + 1) × 1,06</em> → vul <code>0,102 * BELPEX + 1</code> in: de × 1,06 is de BTW, die staat hieronder apart.
                                    Verandert je tariefkaart, voeg dan een nieuwe periode toe.
                                </p>
                            </div>
                        {/if}
                        {#each TARIFF_FIELDS.filter((f) => f.group === group) as f}
                            <label class="flex items-center justify-between gap-3 text-sm">
                                <span class="text-foreground">{f.label}</span>
                                <span class="flex items-center gap-2">
                                    <input
                                        type="number"
                                        inputmode="decimal"
                                        step={f.step}
                                        min="0"
                                        value={tariff[f.key]}
                                        onchange={(e) => setTariffNumber(f.key, e.currentTarget.value)}
                                        class="w-24 rounded-lg border bg-background px-2 py-1 text-sm text-right tabular-nums"
                                    />
                                    <span class="text-xs text-muted-foreground w-20">{f.unit}</span>
                                </span>
                            </label>
                        {/each}
                    </div>
                {/each}

                {#if settings.tariffs.length > 1}
                    <button
                        onclick={removeTariffPeriod}
                        class="self-start flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-destructive hover:bg-destructive/10 transition-colors"
                    >
                        <Trash2 size={12} />
                        Deze periode verwijderen
                    </button>
                {/if}
            </div>
        </section>

        <!-- Backup -->
        <section class="bg-card rounded-2xl border shadow-sm overflow-hidden">
            <div class="px-4 py-3 border-b">
                <h2 class="text-sm font-semibold text-foreground flex items-center gap-2">
                    <Download size={16} />
                    Back-up
                </h2>
            </div>
            <div class="p-4 flex flex-col gap-3">
                <p class="text-xs text-muted-foreground">
                    Je gegevens (instellingen, verbruik, laadsessies en bevestigde bedragen) staan alleen op dit toestel.
                    Maak een back-up om ze te bewaren of naar een ander toestel te verhuizen.
                </p>
                <div class="flex flex-wrap gap-2">
                    <button
                        onclick={downloadBackup}
                        class="flex items-center gap-2 px-3 py-2 rounded-xl text-sm font-medium bg-accent text-accent-foreground hover:bg-border transition-colors"
                    >
                        <Download size={14} />
                        Back-up downloaden
                    </button>
                    <label class="flex items-center gap-2 px-3 py-2 rounded-xl text-sm font-medium bg-accent text-accent-foreground hover:bg-border transition-colors cursor-pointer">
                        <Upload size={14} />
                        Back-up herstellen
                        <input type="file" accept=".json,application/json" class="hidden" onchange={handleRestore} />
                    </label>
                </div>
                {#if backupMsg}
                    <p class="text-xs {backupOk ? 'text-green-600' : 'text-destructive'}">{backupMsg}</p>
                {/if}
            </div>
        </section>

        <!-- Info -->
        <div class="flex flex-col items-center gap-1">
            <p class="text-xs text-center text-muted-foreground">
                Prijsbron: EPEX Spot Belgium (Belpex). Prijzen in €/kWh (euro per kilowattuur), exclusief vaste kosten.
            </p>
            <a
                href="/changelog"
                class="text-xs text-center text-muted-foreground/60 font-mono hover:text-foreground transition-colors underline-offset-2 hover:underline"
            >
                v{__APP_VERSION__} · build {__APP_BUILD__}
            </a>
            <a href="/changelog" class="text-xs text-muted-foreground hover:text-foreground transition-colors">
                Wat is er nieuw →
            </a>
        </div>

    </div>
</div>
