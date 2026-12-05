/** Простые SVG-графики скорости и перемещения границы. */

const NS = 'http://www.w3.org/2000/svg';

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, parent?: Element) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  parent?.appendChild(e);
  return e;
}

/** Подпись деления с числом знаков, достаточным для шага сетки. */
function tickLabel(v: number, ticks: number[]): string {
  // нулевой шаг бывает у тождественно постоянной величины (например, s ≡ 0 при s0 = 0)
  const step = (ticks.length > 1 ? Math.abs(ticks[1] - ticks[0]) : 0) || Math.abs(v) || 1;
  const a = Math.max(...ticks.map(Math.abs));
  if (a !== 0 && (a < 1e-3 || a >= 1e5)) return v === 0 ? '0' : v.toExponential(Math.min(20, Math.max(0, Math.ceil(-Math.log10(step / a)))));
  const dec = Math.min(20, Math.max(0, Math.ceil(-Math.log10(step) - 1e-9)));
  return v.toFixed(dec);
}

function niceTicks(min: number, max: number, count = 4): number[] {
  // почти постоянная величина (разброс на уровне округления) — как постоянная, иначе деления совпадут
  if (max - min <= 1e-9 * Math.max(Math.abs(min), Math.abs(max))) {
    const d = Math.abs(min) || 1;
    min -= d * 0.5;
    max += d * 0.5;
  }
  const span = max - min;
  const step0 = span / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-12 * span; v += step) out.push(+v.toPrecision(12));
  return out;
}

export function fmt(v: number, digits = 4): string {
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e-3 && a < 1e4) return v.toFixed(Math.max(0, digits - Math.floor(Math.log10(a)) - 1));
  return v.toExponential(2);
}

export interface Series {
  label: string;
  x: number[];
  y: number[];
  color: string;
}

export function lineChart(opts: {
  xLabel: string;
  yLabel: string;
  series: Series[];
  xRange?: [number, number];
  height?: number;
  width?: number;
}): HTMLElement {
  const W = opts.width ?? 720;
  const H = opts.height ?? 300;
  const m = { l: 66, r: 14, t: 12, b: 38 };
  const box = document.createElement('div');
  box.className = 'chart';
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': opts.yLabel }, box);
  const xs = opts.series.flatMap((s) => s.x);
  const ys = opts.series.flatMap((s) => s.y);
  if (!xs.length) {
    el('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle' }, svg).textContent = 'Нет решений в этом диапазоне';
    return box;
  }
  const [x0, x1] = opts.xRange ?? [Math.min(...xs), Math.max(...xs)];
  let y0 = Math.min(...ys);
  let y1 = Math.max(...ys);
  if (y1 - y0 < 1e-15 * Math.max(1, Math.abs(y1))) {
    // все значения одинаковы: показать от нуля до значения с запасом
    y0 = Math.min(0, y0);
    y1 = y1 > 0 ? y1 * 1.25 : y1 < 0 ? 0 : 1;
  }
  const pad = (y1 - y0) * 0.08;
  y0 = y0 < 0 ? y0 - pad : Math.max(0, y0 - pad);
  y1 += pad;
  const X = (x: number) => m.l + ((x - x0) / (x1 - x0 || 1)) * (W - m.l - m.r);
  const Y = (y: number) => m.t + ((y1 - y) / (y1 - y0 || 1)) * (H - m.t - m.b);
  const ticksY = niceTicks(y0, y1, 6);
  for (const t of ticksY) {
    el('line', { x1: m.l, x2: W - m.r, y1: Y(t), y2: Y(t), class: 'axis', 'stroke-opacity': 0.5 }, svg);
    el('text', { x: m.l - 6, y: Y(t) + 4, 'text-anchor': 'end' }, svg).textContent = tickLabel(t, ticksY);
  }
  const ticksX = niceTicks(x0, x1, 8);
  for (const t of ticksX) {
    el('line', { x1: X(t), x2: X(t), y1: H - m.b, y2: H - m.b + 4, class: 'axis' }, svg);
    el('text', { x: X(t), y: H - m.b + 16, 'text-anchor': 'middle' }, svg).textContent = tickLabel(t, ticksX);
  }
  el('line', { x1: m.l, x2: W - m.r, y1: H - m.b, y2: H - m.b, class: 'axis' }, svg);
  el('text', { x: (m.l + W - m.r) / 2, y: H - 4, 'text-anchor': 'middle' }, svg).textContent = opts.xLabel;
  el('text', { x: 12, y: (m.t + H - m.b) / 2, 'text-anchor': 'middle', transform: `rotate(-90 12 ${(m.t + H - m.b) / 2})` }, svg).textContent =
    opts.yLabel;
  for (const s of opts.series) {
    if (s.x.length > 1)
      el('polyline', {
        points: s.x.map((x, i) => `${X(x)},${Y(s.y[i])}`).join(' '),
        fill: 'none',
        stroke: s.color,
        'stroke-width': 2,
        'stroke-linecap': 'round',
      }, svg);
  }
  const leg = document.createElement('div');
  leg.className = 'legend-inline';
  for (const s of opts.series) {
    const sp = document.createElement('span');
    sp.style.color = s.color;
    sp.textContent = s.label;
    leg.appendChild(sp);
  }
  box.appendChild(leg);
  return box;
}
