'use strict';

/* =====================================================================
   Small SVG charts, no library.

   A view registers a chart with chartBox(spec), which returns the HTML
   for its container. After render() puts that HTML on the page,
   mountCharts() draws every chart at the container's real width.

   spec = {
     type:   'line' | 'columns',
     label:  what is plotted, for screen readers,
     unit:   'kg' | 'reps',
     points: [{ t, v, title, sub }]   oldest first
             t = timestamp, v = value, title/sub = text in the readout
   }

   All text goes in through textContent, never as HTML.
   ===================================================================== */

const CHART_H = 210;
const CHART_PAD = { top: 30, right: 14, bottom: 26, left: 44 };
const SVG_NS = 'http://www.w3.org/2000/svg';
let chartSpecs = [];

function chartBox(spec) {
  chartSpecs.push(spec);
  return `<div class="chart" data-chart="${chartSpecs.length - 1}"></div>`;
}

function svgEl(tag, attrs = {}, text) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text !== undefined) n.textContent = text;
  return n;
}

/** Three to five round tick values covering lo..hi. */
function niceTicks(lo, hi) {
  if (hi === lo) { const pad = Math.max(1, Math.abs(hi) * 0.1); lo = Math.max(0, lo - pad); hi += pad; }
  const raw = (hi - lo) / 3;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].find((m) => m * mag >= raw - 1e-9) * mag;
  const ticks = [];
  for (let i = Math.floor(lo / step + 1e-9); i <= Math.ceil(hi / step - 1e-9); i++) ticks.push(+(i * step).toFixed(6));
  return ticks;
}

const chartNum = (n) => (Math.round(n * 100) / 100).toLocaleString();
/** Compact (12.5k) for big numbers, unless the axis steps are too small to tell apart that way. */
const chartAxisNum = (n, max, step = 100) => (max >= 10000 && step >= 100 ? (n ? `${+(n / 1000).toFixed(1)}k` : '0') : chartNum(n));
function chartDate(t, span) {
  return new Date(t).toLocaleDateString(undefined, span > 300 * 864e5 ? { month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' });
}

function drawChart(box, spec) {
  const W = Math.floor(box.clientWidth), H = CHART_H, P = CHART_PAD;
  if (!W) return;
  const pts = spec.points, n = pts.length, columns = spec.type === 'columns';
  const plotW = W - P.left - P.right, plotH = H - P.top - P.bottom, base = P.top + plotH;

  const values = pts.map((p) => p.v);
  const ticks = niceTicks(columns ? 0 : Math.min(...values), Math.max(...values)); // columns always start at zero
  const lo = ticks[0], hi = ticks[ticks.length - 1];
  const y = (v) => base - ((v - lo) / (hi - lo)) * plotH;

  // Lines use real dates, so a three-week break looks like one. Columns are evenly spaced weeks.
  const t0 = pts[0].t, span = pts[n - 1].t - t0, band = plotW / n;
  const x = pts.map((p, i) => (columns ? P.left + band * (i + 0.5) : span ? P.left + ((p.t - t0) / span) * plotW : P.left + plotW / 2));

  const last = pts[n - 1];
  const svg = svgEl('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img',
    'aria-label': `${spec.label}. ${n} points, from ${chartNum(pts[0].v)} to ${chartNum(last.v)} ${spec.unit}.` });

  for (const t of ticks) {
    svg.append(svgEl('line', { class: 'c-grid', x1: P.left, x2: W - P.right, y1: y(t), y2: y(t) }));
    svg.append(svgEl('text', { class: 'c-tick', x: P.left - 8, y: y(t) + 4, 'text-anchor': 'end' }, chartAxisNum(t, hi, ticks[1] - ticks[0])));
  }
  const xLabel = (px, anchor, t) => svg.append(svgEl('text', { class: 'c-tick', x: px, y: H - 6, 'text-anchor': anchor }, chartDate(t, span)));
  if (columns) {
    xLabel(x[0], n > 6 ? 'start' : 'middle', t0);
    if (n >= 5) xLabel(x[Math.floor(n / 2)], 'middle', pts[Math.floor(n / 2)].t);
    if (n > 1) xLabel(n > 6 ? W - P.right : x[n - 1], n > 6 ? 'end' : 'middle', last.t);
  } else {
    xLabel(P.left, 'start', t0);
    if (plotW > 230 && span > 6 * 864e5) xLabel(P.left + plotW / 2, 'middle', t0 + span / 2);
    xLabel(W - P.right, 'end', last.t);
  }

  const cross = svgEl('line', { class: 'c-cross', y1: P.top, y2: base, visibility: 'hidden' });
  const marks = [];
  if (columns) {
    const bw = Math.min(24, band - 2);
    pts.forEach((p, i) => {
      const h = base - y(p.v), r = Math.min(4, h, bw / 2), l = x[i] - bw / 2;
      marks.push(svgEl('path', { class: 'c-col', d: h <= 0 ? ''
        : `M${l} ${base}V${base - h + r}q0 ${-r} ${r} ${-r}h${bw - 2 * r}q${r} 0 ${r} ${r}V${base}Z` }));
    });
    svg.append(...marks);
  } else {
    const path = pts.map((p, i) => `${i ? 'L' : 'M'}${x[i].toFixed(1)} ${y(p.v).toFixed(1)}`).join('');
    svg.append(svgEl('path', { class: 'c-area', d: `${path}L${x[n - 1].toFixed(1)} ${base}L${x[0].toFixed(1)} ${base}Z` }));
    svg.append(cross, svgEl('path', { class: 'c-line', d: path }));
    pts.forEach((p, i) => {
      // With many workouts, only the newest dot stays visible; the others appear when selected.
      const dot = svgEl('circle', { class: `c-dot${n > 16 && i < n - 1 ? ' quiet' : ''}`, cx: x[i], cy: y(p.v), r: 4.5 });
      marks.push(dot); svg.append(dot);
    });
  }

  // One direct label: the newest value. Below the dot when the line comes down into it.
  const falling = !columns && n > 1 && pts[n - 2].v > last.v && y(last.v) + 20 < base;
  if (last.v > 0) {
    const half = columns ? 20 : 0;
    svg.append(svgEl('text', { class: 'c-value', x: columns ? Math.min(x[n - 1], W - half) : W - 2, y: y(last.v) + (falling ? 21 : -10),
      'text-anchor': columns ? 'middle' : 'end' }, columns ? chartAxisNum(last.v, last.v) : chartNum(last.v)));
  }

  /* ----- Readout: tap, drag, hover or arrow keys ----- */
  const tip = document.createElement('div');
  tip.className = 'chart-tip'; tip.hidden = true; tip.setAttribute('role', 'status');
  const [tv, tt, ts] = ['b', 'span', 'small'].map((tag) => tip.appendChild(document.createElement(tag)));
  let sel = -1;
  function select(i) {
    if (sel >= 0) marks[sel].classList.remove('on');
    sel = i;
    tip.hidden = i < 0;
    cross.setAttribute('visibility', i < 0 ? 'hidden' : 'visible');
    if (i < 0) return;
    marks[i].classList.add('on');
    cross.setAttribute('x1', x[i]); cross.setAttribute('x2', x[i]);
    tv.textContent = `${chartNum(pts[i].v)} ${spec.unit}`;
    tt.textContent = pts[i].title;
    ts.textContent = pts[i].sub || '';
    // Sits on the side away from the finger, clear of the point it describes.
    const right = x[i] < W / 2;
    tip.style.left = right ? `${Math.min(x[i] + 14, W - tip.offsetWidth)}px` : `${Math.max(0, x[i] - 14 - tip.offsetWidth)}px`;
    tip.style.top = `${P.top}px`;
  }
  const nearest = (e) => {
    const px = e.clientX - box.getBoundingClientRect().left;
    let best = 0;
    x.forEach((v, i) => { if (Math.abs(v - px) < Math.abs(x[best] - px)) best = i; });
    select(best);
  };
  svg.addEventListener('pointerdown', nearest);
  svg.addEventListener('pointermove', nearest);
  svg.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') select(-1); }); // on touch it stays readable
  box.onkeydown = (e) => {
    const to = { ArrowLeft: Math.max(0, (sel < 0 ? n : sel) - 1), ArrowRight: Math.min(n - 1, sel + 1), Home: 0, End: n - 1, Escape: -1 }[e.key];
    if (to === undefined) return;
    e.preventDefault(); select(to);
  };
  box.onblur = () => select(-1);
  box.tabIndex = 0;
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', `${spec.label}. Use the arrow keys to read each value.`);
  box.replaceChildren(svg, tip);
}

function mountCharts() {
  document.querySelectorAll('[data-chart]').forEach((box) => {
    const spec = chartSpecs[+box.dataset.chart];
    if (spec?.points.length) drawChart(box, spec);
  });
}

let chartWidth = window.innerWidth;
window.addEventListener('resize', () => {
  if (window.innerWidth === chartWidth) return; // phones fire this when the address bar hides
  chartWidth = window.innerWidth;
  mountCharts();
});
