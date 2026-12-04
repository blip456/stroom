<script lang="ts">
    import { onMount } from 'svelte';

    export interface EvChartPoint {
        label: string;
        kwh: number;
        reimbursed: number;
        ownCost: number;
    }

    let {
        points,
        showKwh = true,
        showReimbursed = true,
        showOwnCost = true,
        loading = false
    }: {
        points: EvChartPoint[];
        showKwh?: boolean;
        showReimbursed?: boolean;
        showOwnCost?: boolean;
        loading?: boolean;
    } = $props();

    let canvas: HTMLCanvasElement;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let chart: any = null;

    function apply() {
        if (!chart) return;
        chart.data.labels = points.map((p) => p.label);
        chart.data.datasets[0].data = points.map((p) => Math.round(p.kwh * 10) / 10);
        chart.data.datasets[0].hidden = !showKwh;
        chart.data.datasets[1].data = points.map((p) => Math.round(p.reimbursed * 100) / 100);
        chart.data.datasets[1].hidden = !showReimbursed;
        chart.data.datasets[2].data = points.map((p) => Math.round(p.ownCost * 100) / 100);
        chart.data.datasets[2].hidden = !showOwnCost;
        chart.options.scales.y.display = showKwh;
        chart.update('none');
    }

    onMount(() => {
        let destroyed = false;
        (async () => {
            const {
                Chart, BarController, BarElement, LineController, LineElement, PointElement,
                CategoryScale, LinearScale, Tooltip
            } = await import('chart.js');
            Chart.register(BarController, BarElement, LineController, LineElement, PointElement, CategoryScale, LinearScale, Tooltip);
            if (destroyed) return;

            chart = new Chart(canvas, {
                data: {
                    labels: [],
                    datasets: [
                        {
                            type: 'bar', label: 'kWh geladen', data: [], yAxisID: 'y', order: 3,
                            backgroundColor: 'rgba(59,130,246,0.35)', borderRadius: 5
                        },
                        {
                            type: 'line', label: 'Terugbetaald (€)', data: [], yAxisID: 'y2', order: 1,
                            borderColor: 'rgb(34,197,94)', backgroundColor: 'rgb(34,197,94)',
                            tension: 0.3, pointRadius: 4, borderWidth: 2
                        },
                        {
                            type: 'line', label: 'Eigen kost (€)', data: [], yAxisID: 'y2', order: 2,
                            borderColor: 'rgb(239,68,68)', backgroundColor: 'rgb(239,68,68)',
                            tension: 0.3, pointRadius: 4, borderWidth: 2
                        }
                    ]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    interaction: { mode: 'index', intersect: false },
                    plugins: { legend: { display: false } },
                    scales: {
                        x: { grid: { display: false } },
                        y: {
                            position: 'left', beginAtZero: true,
                            title: { display: true, text: 'kWh', color: '#94a3b8' },
                            grid: { color: 'rgba(148,163,184,0.15)' }
                        },
                        y2: {
                            position: 'right', beginAtZero: true,
                            title: { display: true, text: '€', color: '#94a3b8' },
                            grid: { display: false }
                        }
                    }
                }
            });
            apply();
        })();
        return () => { destroyed = true; chart?.destroy(); chart = null; };
    });

    $effect(() => {
        points; showKwh; showReimbursed; showOwnCost;
        apply();
    });
</script>

<div class="h-56 relative">
    <canvas bind:this={canvas} class="transition-opacity {loading ? 'opacity-30' : ''}"></canvas>
    {#if loading}
        <div class="absolute inset-0 flex items-center justify-center" role="status" aria-label="Prijzen laden">
            <span class="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin"></span>
        </div>
    {/if}
</div>
