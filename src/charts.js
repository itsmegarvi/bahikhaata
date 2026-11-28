// Chart.js wrappers: a category donut and a spend bar chart. Chart.js is the vendored UMD
// build (no CDN), loaded on first use so the other tabs do not pay for it. Colours follow the
// app's CSS variables, so charts match the light or dark theme.
import { formatRupees } from './money.js';

const CHART_SRC = new URL('../vendor/chartjs/4.5.1/chart.umd.min.js', import.meta.url).href;

let loading = null;
function loadChart() {
  if (globalThis.Chart) return Promise.resolve(globalThis.Chart);
  loading ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = CHART_SRC;
    s.onload = () => resolve(globalThis.Chart);
    s.onerror = () => { loading = null; s.remove(); reject(new Error('Could not load the charts library')); };
    document.head.appendChild(s);
  });
  return loading;
}

const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export const themeColors = () => ({
  text: cssVar('--text'), muted: cssVar('--muted'), line: cssVar('--line'),
  accent: cssVar('--accent'), surface: cssVar('--surface'),
});

/** Resolves a colour from household data (hex or 'var(--x)') to something canvas understands. */
function canvasColor(c) {
  const m = /^var\((--[\w-]+)\)$/.exec(c || '');
  return m ? cssVar(m[1]) : c;
}

// One live chart per canvas. Rendering again, or destroy(), releases the previous instance.
const instances = new WeakMap();
function release(canvas) {
  instances.get(canvas)?.destroy();
  instances.delete(canvas);
}
/** Releases the chart on this canvas, if any. */
export const destroyChart = release;
const rupeesLabel = (ctx) => ` ${formatRupees(ctx.parsed.y ?? ctx.parsed)}`;

/**
 * isStale (optional) is checked once the library has loaded: if the caller has moved on, nothing is drawn.
 * @param {HTMLCanvasElement} canvas
 * @param {{label: string, paise: number, color: string}[]} slices
 * @param {{onSelect?: (index: number) => void, isStale?: () => boolean}} [opts]
 */
export async function renderDonut(canvas, slices, { onSelect, isStale } = {}) {
  const Chart = await loadChart();
  if (isStale?.()) return;
  release(canvas);
  const t = themeColors();
  const chart = new Chart(canvas, {
    type: 'doughnut',
    data: {
      labels: slices.map((s) => s.label),
      datasets: [{
        data: slices.map((s) => s.paise),
        backgroundColor: slices.map((s) => canvasColor(s.color)),
        borderColor: t.surface,
        borderWidth: 2,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      cutout: '62%',
      plugins: {
        legend: { display: false }, // the list under the chart is the legend (and the tap targets)
        tooltip: { callbacks: { label: (ctx) => ` ${ctx.label}: ${formatRupees(ctx.parsed)}` } },
      },
      onClick: (_evt, els) => { if (els.length && onSelect) onSelect(els[0].index); },
      onHover: (evt, els) => { evt.native.target.style.cursor = els.length && onSelect ? 'pointer' : 'default'; },
    },
  });
  instances.set(canvas, chart);
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {{label: string, paise: number}[]} points
 * @param {{isStale?: () => boolean}} [opts]
 */
export async function renderBar(canvas, points, { isStale } = {}) {
  const Chart = await loadChart();
  if (isStale?.()) return;
  release(canvas);
  const t = themeColors();
  const chart = new Chart(canvas, {
    type: 'bar',
    data: {
      labels: points.map((p) => p.label),
      datasets: [{ data: points.map((p) => p.paise), backgroundColor: t.accent, borderRadius: 4, maxBarThickness: 36 }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: rupeesLabel } } },
      scales: {
        x: { ticks: { color: t.muted }, grid: { display: false }, border: { color: t.line } },
        y: {
          beginAtZero: true,
          ticks: { color: t.muted, maxTicksLimit: 5, callback: (v) => `₹${new Intl.NumberFormat('en-IN', { notation: 'compact' }).format(v / 100)}` },
          grid: { color: t.line },
          border: { display: false },
        },
      },
    },
  });
  instances.set(canvas, chart);
}

/** Calls cb when the system light/dark preference changes. Returns the unsubscribe function. */
export function onThemeChange(cb) {
  const mq = matchMedia('(prefers-color-scheme: dark)');
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
}
