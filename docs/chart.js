// Charts for a query result, drawn as SVG with no library: lines over time, bars for a short list.
// Colours come from classes in app.css, so the same chart follows the light and the dark theme.

const NS = 'http://www.w3.org/2000/svg';
const MAX_SERIES = 4;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

function svg(name, attrs = {}, text) {
  const node = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

function html(name, cls, text) {
  const node = document.createElement(name);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

const yearLike = (name) => /(^|_)(year|yr)(_|$)/i.test(name);
const idLike = (name) => /(^|_)id$/i.test(name);

export function fmtNum(v, name = '') {
  if (!Number.isFinite(v)) return String(v);
  if (Number.isInteger(v)) return (yearLike(name) || idLike(name)) && Math.abs(v) < 10000 ? String(v) : v.toLocaleString('en-US');
  return v.toLocaleString('en-US', { maximumFractionDigits: 6 });
}

export const words = (name) => name.replace(/_/g, ' ');

function tick(v) {
  const a = Math.abs(v);
  if (a >= 10000) return compact.format(v);
  return v.toLocaleString('en-US', { maximumFractionDigits: a < 10 ? 2 : 1 });
}

function niceStep(raw) {
  const pow = 10 ** Math.floor(Math.log10(raw));
  const m = raw / pow;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * pow;
}

function niceScale(lo, hi, count) {
  if (lo === hi) { hi = lo + 1; }
  const step = niceStep((hi - lo) / Math.max(1, count));
  const from = Math.floor(lo / step + 1e-9) * step;
  const to = Math.ceil(hi / step - 1e-9) * step;
  const ticks = [];
  for (let i = 0; from + i * step <= to + step * 1e-6; i++) ticks.push(Number((from + i * step).toPrecision(12)));
  return { from, to, ticks };
}

// A position on a time axis as a decimal year, or null if the value is not a date, a month, a quarter or a year.
function decimalYear(v, kind, name) {
  if (v === null) return null;
  if (typeof v === 'number') return yearLike(name) && Number.isInteger(v) && v > 1000 && v < 3000 ? v : null;
  if (typeof v !== 'string') return null;
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (m) {
    const start = Date.UTC(+m[1], 0, 1);
    return +m[1] + (Date.UTC(+m[1], +m[2] - 1, +m[3]) - start) / (Date.UTC(+m[1] + 1, 0, 1) - start);
  }
  m = /^(\d{4})-(\d{2})$/.exec(v);
  if (m) return +m[1] + (+m[2] - 1) / 12;
  m = /^(\d{4})-?Q([1-4])$/i.exec(v);
  if (m) return +m[1] + (+m[2] - 1) / 4;
  m = /^(\d{4})$/.exec(v);
  return m ? +m[1] : null;
}

function timeTicks(lo, hi, count) {
  const span = hi - lo;
  if (span >= 3) {
    const step = Math.max(1, niceStep(span / count));
    const out = [];
    for (let y = Math.ceil(lo / step - 1e-9) * step; y <= hi + 1e-9; y += step) out.push({ at: y, label: String(Math.round(y)) });
    return out;
  }
  const months = Math.max(1, [1, 2, 3, 6, 12].find((s) => (span * 12) / s <= count) || 12);
  const out = [];
  for (let i = Math.ceil(lo * 12 / months - 1e-9) * months; i <= hi * 12 + 1e-9; i += months) {
    out.push({ at: i / 12, label: `${MONTHS[((i % 12) + 12) % 12]} ${Math.floor(i / 12 + 1e-9)}` });
  }
  return out;
}

// Which chart suits a result when the query does not come with one: the first column is the axis, numbers after it are the series.
export function autoSpec(result, want = 'auto') {
  const { columns, rows } = result;
  if (want === 'none') return { none: '' };
  if (!rows.length || columns.length < 2) return { none: 'No chart: it needs a first column to put on the axis and at least one column of numbers.' };
  const x = columns[0];
  const y = columns.slice(1).filter((c) => c.kind === 'number' && !idLike(c.name)).slice(0, MAX_SERIES).map((c) => c.name);
  if (!y.length) return { none: 'No chart: after the first column there is no column of numbers.' };
  const asTime = rows.every((r) => r[0] === null || decimalYear(r[0], x.kind, x.name) !== null);
  const asNumber = x.kind === 'number';
  if (want === 'line' || (want === 'auto' && asTime)) {
    if (!asTime && !asNumber) return { none: 'No line chart: the first column has to be a date, a month, a year or a number.' };
    if (rows.length * y.length > 120000) return { none: 'No chart: too many points to draw. Group the rows by month or by year first.' };
    return { type: 'line', x: x.name, y };
  }
  if (rows.length > 40) return { none: 'No chart: bars need 40 rows or fewer. Put a date or a year in the first column for a line, or add LIMIT.' };
  const longest = Math.max(...rows.map((r) => String(r[0] ?? '').length));
  return { type: rows.length > 12 || longest > 10 ? 'hbar' : 'bar', x: x.name, y: y.slice(0, 3) };
}

class Tip {
  constructor(node) { this.node = node; }
  show(title, items, clientX, clientY) {
    const n = this.node;
    n.replaceChildren(html('b', '', title), ...items.map((it) => {
      const row = html('span');
      if (it.cls) row.append(html('i', it.cls));
      row.append(html('em', '', it.name), document.createTextNode(it.value));
      return row;
    }));
    n.hidden = false;
    const w = n.offsetWidth, h = n.offsetHeight;
    let left = clientX + 14, top = clientY - h - 12;
    if (left + w > window.innerWidth - 8) left = clientX - w - 14;
    if (left < 8) left = 8;
    if (top < 8) top = clientY + 16;
    n.style.left = `${left}px`;
    n.style.top = `${top}px`;
  }
  hide() { this.node.hidden = true; }
}

function head(figure, spec, series, named) {
  figure.replaceChildren();
  if (spec.label) figure.append(html('figcaption', '', spec.label));
  if (series.length > 1 && !named) {
    const legend = html('div', spec.type === 'line' ? 'legend' : 'legend bars');
    series.forEach((s, i) => { const item = html('span'); item.append(html('i', `c${i}`), document.createTextNode(words(s))); legend.append(item); });
    figure.append(legend);
  }
}

function frame(figure) {
  const cs = getComputedStyle(figure);
  return Math.max(260, Math.floor(figure.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)));
}

function drawLine(figure, result, spec, tip) {
  const names = result.columns.map((c) => c.name);
  const xi = names.indexOf(spec.x);
  const xcol = result.columns[xi];
  const series = spec.y.filter((n) => names.includes(n)).slice(0, MAX_SERIES);
  const yi = series.map((n) => names.indexOf(n));
  const isTime = result.rows.every((r) => r[xi] === null || decimalYear(r[xi], xcol.kind, xcol.name) !== null);
  const pts = result.rows.filter((r) => r[xi] !== null)
    .map((r) => ({ x: isTime ? decimalYear(r[xi], xcol.kind, xcol.name) : r[xi], raw: r[xi], ys: yi.map((i) => r[i]) }))
    .sort((a, b) => a.x - b.x);
  const all = pts.flatMap((p) => p.ys).filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (pts.length < 2 || !all.length) return 'No chart: fewer than two points to join.';

  const W = frame(figure), H = Math.round(Math.min(360, Math.max(220, W * 0.42)));
  head(figure, spec, series, series.length > 1 && W >= 560);
  const lo = Math.min(...all), hi = Math.max(...all);
  const lifted = lo > 0 && lo / hi > 0.6; // a narrow band far from zero is drawn on its own range
  const ys = niceScale(lifted ? lo : Math.min(0, lo), lifted ? hi : Math.max(0, hi), 5);
  // Lines are named at their right ends when there is room; the legend above stays for narrow screens.
  const named = series.length > 1 && W >= 560;
  const left = Math.max(...ys.ticks.map((t) => tick(t).length)) * 7 + 12, top = 8, bottom = 24;
  const right = named ? Math.max(...series.map((n) => words(n).length)) * 6.4 + 22 : 14;
  const x0 = pts[0].x, x1 = pts[pts.length - 1].x;
  const px = (v) => left + ((v - x0) / (x1 - x0 || 1)) * (W - left - right);
  const py = (v) => top + (1 - (v - ys.from) / (ys.to - ys.from)) * (H - top - bottom);
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${spec.label || 'Line chart'}: ${series.map(words).join(', ')} by ${words(spec.x)}` });

  for (const t of ys.ticks) {
    root.append(svg('line', { class: t === 0 ? 'base' : 'gridline', x1: left, x2: W - right, y1: py(t), y2: py(t) }));
    root.append(svg('text', { x: left - 8, y: py(t) + 4, 'text-anchor': 'end' }, tick(t)));
  }
  const count = Math.max(2, Math.floor((W - left - right) / 78));
  const xt = isTime ? timeTicks(x0, x1, count) : niceScale(x0, x1, count).ticks.filter((t) => t >= x0 && t <= x1).map((t) => ({ at: t, label: tick(t) }));
  for (const t of xt) {
    root.append(svg('line', { class: 'base', x1: px(t.at), x2: px(t.at), y1: H - bottom, y2: H - bottom + 4 }));
    root.append(svg('text', { x: px(t.at), y: H - 6, 'text-anchor': 'middle' }, t.label));
  }
  series.forEach((_, s) => {
    let d = '', pen = false;
    const lone = [];
    pts.forEach((p, i) => {
      const v = p.ys[s];
      if (typeof v !== 'number' || !Number.isFinite(v)) { pen = false; return; }
      d += `${pen ? 'L' : 'M'}${px(p.x).toFixed(1)} ${py(v).toFixed(1)}`;
      const next = pts[i + 1] && pts[i + 1].ys[s];
      if (!pen && typeof next !== 'number') lone.push(p);
      pen = true;
    });
    root.append(svg('path', { class: `ln l${s}`, d }));
    for (const p of lone) root.append(svg('circle', { class: `f${s}`, cx: px(p.x), cy: py(p.ys[s]), r: 2.5 }));
  });
  if (named) {
    const ends = series.map((n, s) => {
      const last = [...pts].reverse().find((p) => typeof p.ys[s] === 'number');
      return last ? { n, s, x: px(last.x), y: py(last.ys[s]), at: py(last.ys[s]) } : null;
    }).filter(Boolean).sort((a, b) => a.at - b.at);
    for (let i = 1; i < ends.length; i++) ends[i].at = Math.max(ends[i].at, ends[i - 1].at + 15);
    const over = ends.length ? ends[ends.length - 1].at - (H - bottom) : 0;
    if (over > 0) for (const e of ends) e.at -= over;
    for (let i = ends.length - 2; i >= 0; i--) ends[i].at = Math.min(ends[i].at, ends[i + 1].at - 15);
    for (const e of ends) {
      root.append(svg('path', { class: `lead l${e.s}`, d: `M${e.x + 3} ${e.y}L${e.x + 10} ${e.at}` }));
      root.append(svg('circle', { class: `f${e.s}`, cx: e.x + 13, cy: e.at, r: 3 }));
      root.append(svg('text', { class: 'cat', x: e.x + 20, y: e.at + 4 }, words(e.n)));
    }
  }
  const cross = svg('line', { class: 'cross', y1: top, y2: H - bottom, visibility: 'hidden' });
  const dots = series.map((_, s) => svg('circle', { class: `dot f${s}`, r: 4, visibility: 'hidden' }));
  const hit = svg('rect', { class: 'hit', x: left, y: top, width: W - left - right, height: H - top - bottom });
  root.append(cross, ...dots, hit);

  const move = (ev) => {
    const box = root.getBoundingClientRect();
    const at = x0 + (((ev.clientX - box.left) / box.width) * W - left) / (W - left - right) * (x1 - x0);
    let best = 0;
    for (let i = 1; i < pts.length; i++) if (Math.abs(pts[i].x - at) < Math.abs(pts[best].x - at)) best = i;
    const p = pts[best];
    cross.setAttribute('x1', px(p.x)); cross.setAttribute('x2', px(p.x)); cross.setAttribute('visibility', 'visible');
    dots.forEach((dot, s) => {
      const v = p.ys[s];
      if (typeof v === 'number') { dot.setAttribute('cx', px(p.x)); dot.setAttribute('cy', py(v)); dot.setAttribute('visibility', 'visible'); } else dot.setAttribute('visibility', 'hidden');
    });
    tip.show(typeof p.raw === 'number' ? fmtNum(p.raw, spec.x) : String(p.raw),
      series.map((n, s) => ({ cls: `c${s}`, name: words(n), value: typeof p.ys[s] === 'number' ? fmtNum(p.ys[s], n) : 'no value' })), ev.clientX, ev.clientY);
  };
  const leave = () => { cross.setAttribute('visibility', 'hidden'); dots.forEach((d) => d.setAttribute('visibility', 'hidden')); tip.hide(); };
  hit.addEventListener('pointermove', move);
  hit.addEventListener('pointerdown', move);
  hit.addEventListener('pointerleave', leave);
  figure.append(root);
  return '';
}

// A bar with its data end rounded and its base square, from the zero line to the value.
function barPath(x, y, w, h, r, upOrRight, horizontal) {
  r = horizontal ? Math.min(r, h / 2, w) : Math.min(r, w / 2, h);
  if (horizontal) {
    return upOrRight
      ? `M${x} ${y}h${w - r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - r)}z`
      : `M${x + w} ${y}h${-(w - r)}a${r} ${r} 0 0 0 ${-r} ${r}v${h - 2 * r}a${r} ${r} 0 0 0 ${r} ${r}h${w - r}z`;
  }
  return upOrRight
    ? `M${x} ${y + h}v${-(h - r)}a${r} ${r} 0 0 1 ${r} ${-r}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - r}z`
    : `M${x} ${y}v${h - r}a${r} ${r} 0 0 0 ${r} ${r}h${w - 2 * r}a${r} ${r} 0 0 0 ${r} ${-r}v${-(h - r)}z`;
}

function cut(text, chars) {
  return text.length > chars ? `${text.slice(0, Math.max(1, chars - 1))}…` : text;
}

function drawBars(figure, result, spec, tip) {
  const names = result.columns.map((c) => c.name);
  const xi = names.indexOf(spec.x);
  const series = spec.y.filter((n) => names.includes(n)).slice(0, 3);
  const yi = series.map((n) => names.indexOf(n));
  const rows = result.rows.slice(0, 40);
  const all = rows.flatMap((r) => yi.map((i) => r[i])).filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (!rows.length || !all.length) return 'No chart: no numbers to draw.';
  const label = (r) => (r[xi] === null ? 'null' : typeof r[xi] === 'number' ? fmtNum(r[xi], spec.x) : String(r[xi]));
  const horizontal = spec.type === 'hbar';
  if (horizontal) series.length = 1;

  head(figure, spec, series);
  const W = frame(figure);
  const scale = niceScale(Math.min(0, ...all), Math.max(0, ...all), horizontal ? Math.max(2, Math.floor(W / 150)) : 5);
  if (horizontal && Math.min(...all) >= 0 && Math.max(...all) > 0) {
    // Every bar carries its value, so the axis may end at the longest bar instead of the next round number.
    scale.to = Math.max(...all);
    scale.ticks = scale.ticks.filter((t) => t <= scale.to);
  }
  const tipFor = (r) => (ev) => tip.show(label(r), series.map((n, s) => ({ cls: series.length > 1 ? `c${s}` : '', name: words(n), value: typeof r[yi[s]] === 'number' ? fmtNum(r[yi[s]], n) : 'no value' })), ev.clientX, ev.clientY);
  let root;

  if (horizontal) {
    const pitch = 24, thick = 14, top = 4, bottom = 22;
    const H = top + rows.length * pitch + bottom;
    const chars = Math.max(8, Math.floor((W * 0.42) / 6.6));
    const left = Math.min(Math.max(...rows.map((r) => Math.min(label(r).length, chars))) * 6.6 + 12, W * 0.45);
    const right = Math.max(...all.map((v) => fmtNum(v, series[0]).length)) * 7 + 12;
    const px = (v) => left + ((v - scale.from) / (scale.to - scale.from)) * (W - left - right);
    root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${spec.label || words(series[0])} by ${words(spec.x)}` });
    for (const t of scale.ticks) {
      root.append(svg('line', { class: t === 0 ? 'base' : 'gridline', x1: px(t), x2: px(t), y1: top, y2: H - bottom }));
      root.append(svg('text', { x: px(t), y: H - 6, 'text-anchor': 'middle' }, tick(t)));
    }
    rows.forEach((r, i) => {
      const v = r[yi[0]], y = top + i * pitch + (pitch - thick) / 2;
      const g = svg('g');
      g.append(svg('text', { class: 'cat', x: left - 8, y: y + thick - 3, 'text-anchor': 'end' }, cut(label(r), chars)));
      if (typeof v === 'number') {
        const a = px(Math.min(0, v)), b = px(Math.max(0, v));
        if (b - a > 0.5) g.append(svg('path', { class: 'f0', d: barPath(a, y, b - a, thick, 4, v >= 0, true) }));
        g.append(svg('text', { class: 'val', x: (v >= 0 ? b : a) + (v >= 0 ? 6 : -6), y: y + thick - 3, 'text-anchor': v >= 0 ? 'start' : 'end' }, fmtNum(v, series[0])));
      }
      const hit = svg('rect', { class: 'hit', x: 0, y: top + i * pitch, width: W, height: pitch });
      const show = tipFor(r);
      hit.addEventListener('pointermove', (ev) => { g.classList.add('bar-on'); show(ev); });
      hit.addEventListener('pointerdown', show);
      hit.addEventListener('pointerleave', () => { g.classList.remove('bar-on'); tip.hide(); });
      g.append(hit);
      root.append(g);
    });
  } else {
    const H = Math.round(Math.min(340, Math.max(220, W * 0.4)));
    const left = Math.max(...scale.ticks.map((t) => tick(t).length)) * 7 + 12, right = 8, bottom = 24;
    const band = (W - left - right) / rows.length;
    const bar = Math.min(rows.length <= 6 ? 48 : 24, (band * 0.82 - (series.length - 1) * 2) / series.length);
    if (bar < 3) return 'No chart: too many bars for this width. Add LIMIT, or turn the phone sideways.';
    // The value stands on its bar when every one of them fits.
    const valued = Math.max(...rows.flatMap((r) => series.map((n, s) => (typeof r[yi[s]] === 'number' ? fmtNum(r[yi[s]], n).length : 0)))) * 6.8 <= bar + 2;
    const top = valued ? 20 : 8;
    const py = (v) => top + (1 - (v - scale.from) / (scale.to - scale.from)) * (H - top - bottom);
    root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${spec.label || 'Bar chart'}: ${series.map(words).join(', ')} by ${words(spec.x)}` });
    for (const t of scale.ticks) {
      if (t !== 0) root.append(svg('line', { class: 'gridline', x1: left, x2: W - right, y1: py(t), y2: py(t) }));
      root.append(svg('text', { x: left - 8, y: py(t) + 4, 'text-anchor': 'end' }, tick(t)));
    }
    const longest = Math.max(...rows.map((r) => label(r).length));
    const room = Math.max(14, Math.floor((band - 8) / 6.6));       // letters that fit under one group
    const every = Math.max(1, Math.ceil((Math.min(longest, room) * 6.6 + 8) / band));
    rows.forEach((r, i) => {
      const g = svg('g');
      const start = left + i * band + (band - (bar * series.length + 2 * (series.length - 1))) / 2;
      series.forEach((_, s) => {
        const v = r[yi[s]];
        if (typeof v !== 'number') return;
        const a = py(Math.max(0, v)), b = py(Math.min(0, v));
        if (b - a > 0.5) g.append(svg('path', { class: `f${s}`, d: barPath(start + s * (bar + 2), a, bar, b - a, 4, v >= 0, false) }));
        if (valued) g.append(svg('text', { class: 'cat', x: start + s * (bar + 2) + bar / 2, y: v >= 0 ? a - 5 : b + 13, 'text-anchor': 'middle' }, fmtNum(v, series[s])));
      });
      if (i % every === 0) g.append(svg('text', { class: 'cat', x: left + i * band + band / 2, y: H - 6, 'text-anchor': 'middle' }, cut(label(r), room)));
      const hit = svg('rect', { class: 'hit', x: left + i * band, y: top, width: band, height: H - top });
      const show = tipFor(r);
      hit.addEventListener('pointermove', (ev) => { g.classList.add('bar-on'); show(ev); });
      hit.addEventListener('pointerdown', show);
      hit.addEventListener('pointerleave', () => { g.classList.remove('bar-on'); tip.hide(); });
      g.append(hit);
      root.append(g);
    });
    root.append(svg('line', { class: 'base', x1: left, x2: W - right, y1: py(0), y2: py(0) }));
  }
  figure.append(root);
  return '';
}

// Draws the chart into the figure. Returns '' when drawn, or a sentence saying why there is none.
export function drawChart(figure, result, spec, tipNode) {
  const tip = new Tip(tipNode);
  tip.hide();
  if (!spec || spec.none !== undefined) { figure.replaceChildren(); return spec ? spec.none : ''; }
  const names = result.columns.map((c) => c.name);
  if (!names.includes(spec.x) || !spec.y.some((n) => names.includes(n))) return drawChart(figure, result, autoSpec(result), tipNode);
  const why = spec.type === 'line' ? drawLine(figure, result, spec, tip) : drawBars(figure, result, spec, tip);
  if (why) figure.replaceChildren();
  return why;
}
