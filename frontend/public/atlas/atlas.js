/* Probaho Signal Atlas — core: data model, graph, mini-visualisations, detail panel, directory, search, sim clock.
   Every value on screen is read from window.SNAPSHOT; motion is deterministic (index / hash based). */
(() => {
'use strict';
const S = window.SNAPSHOT;
const A = window.ATLAS = {};
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
A.REDUCED = REDUCED;
if (!S || !Array.isArray(S.states)) { document.body.insertAdjacentHTML('afterbegin', '<p style="padding:20px">data/snapshot.js did not load.</p>'); return; }

/* ── constants (structural labels only) ─────────────────────────── */
const STAGES = [
  { id: 'signals', name: 'Signals', sub: 'raw feeds arrive' },
  { id: 'intercept', name: 'Intercept', sub: 'ingest gate' },
  { id: 'discover', name: 'Discover', sub: 'four roles read' },
  { id: 'detect', name: 'Detect', sub: 'fusion policy' },
  { id: 'act', name: 'Act', sub: 'suggest only' },
];
const ROLE_KEYS = ['temporal', 'hydraulic', 'reports', 'impact'];
const ROLE_FAM = { temporal: 'flow', hydraulic: 'pressure', reports: 'voice', impact: 'ops' };
const ROLE_ICON = { temporal: 'clock', hydraulic: 'activity', reports: 'chat', impact: 'target' };
const RULE_FAM = { F1: 'crit', F2: 'voice', F3: 'warn', F4: 'flow', F5: 'ops', F6: 'pressure', F7: 'pressure', F8: 'flow', F9: 'flow', F10: 'ok', F11: 'warn', F12: 'brand' };
const PATTERN_FAM = { physical_loss: 'crit', demand_plus_loss: 'ops', demand_surge: 'ops', data_artifact: 'warn', report_driven_unverified: 'voice', normal: 'ok' };
const FACTOR_KEYS = ['risk', 'impact', 'urgency', 'corroboration'];
const SCN_COLOR = { baseline: 'var(--ink)', A: 'var(--warn)', B: 'var(--voice)', C: 'var(--pressure)', D: 'var(--ops)', E: 'var(--ok)', BC: 'var(--crit)' };
const ICONS = {
  wave: 'M2 10c2.5-3.5 5-3.5 7.5 0s5 3.5 7.5 0 3.5-2.6 5-1.3M2 16c2.5-3.5 5-3.5 7.5 0s5 3.5 7.5 0 3.5-2.6 5-1.3',
  msg: 'M4 5h16v11H9l-5 4Z', chat: 'M4 5h16v11H9l-5 4ZM8 9h8M8 12h5',
  wrench: 'M14.7 6.3a4 4 0 0 0-5.4 5.1L4 16.7 7.3 20l5.3-5.3a4 4 0 0 0 5.1-5.4l-2.6 2.6-2.4-.4-.4-2.4Z',
  gauge: 'M4 17a8 8 0 1 1 16 0M12 17l4-5M7 17h.01M17 17h.01',
  radio: 'M12 12h.01M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8',
  cross: 'M9 3h6v6h6v6h-6v6H9v-6H3V9h6Z', pin: 'M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21ZM12 7.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4',
  map: 'M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2ZM9 4v14M15 6v14', filex: 'M6 2h9l5 5v15H6ZM14 2v6h6M10 12l4 4M14 12l-4 4',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6ZM9 12l2 2 4-4', flask: 'M9 3h6M10 3v6L4.5 18.5A1.6 1.6 0 0 0 6 21h12a1.6 1.6 0 0 0 1.5-2.5L14 9V3M7.5 15h9',
  xoct: 'M8 3h8l5 5v8l-5 5H8l-5-5V8ZM9 9l6 6M15 9l-6 6', sliders: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M16 4v4M10 10v4M18 16v4',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12ZM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 7v5l3.5 2', activity: 'M3 12h4l3-8 4 16 3-8h4',
  target: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10ZM12 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2',
  cpu: 'M7 7h10v10H7ZM10 10h4v4h-4ZM9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3',
  tree: 'M12 3l5 7h-3l4 6H6l4-6H7ZM12 16v5', hex: 'M12 2l8.7 5v10L12 22l-8.7-5V7ZM12 8l3.5 2v4L12 16l-3.5-2v-4Z',
  zap: 'M13 2 4 14h7l-1 8 9-12h-7Z', drop: 'M12 3c3.5 4.6 6.5 8.2 6.5 12A6.5 6.5 0 0 1 5.5 15C5.5 11.2 8.5 7.6 12 3Z',
  users: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM2 21c0-4 3-6 7-6s7 2 7 6M16 3.5a4 4 0 0 1 0 7.5M22 21c0-3-1.7-5-4.5-5.7',
  route: 'M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM18 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM6 15V9a4 4 0 0 1 4-4h6M18 9v6a4 4 0 0 1-4 4H8',
  play: 'm8 5 11 7-11 7Z', pause: 'M8 5v14M16 5v14', close: 'm6 6 12 12M6 18 18 6', arrow: 'M7 17 17 7M7 7h10v10',
};
const icon = (k, cls = '') => `<svg class="icon ${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[k] || ICONS.hex}"/></svg>`;

/* ── helpers ─────────────────────────────────────────────────────── */
const NA = 'not available';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const has = v => v !== null && v !== undefined && v !== '' && !(typeof v === 'number' && !isFinite(v));
const T = v => has(v) ? esc(v) : `<span class="muted">${NA}</span>`;
const num = (v, d = 0) => has(v) && isFinite(+v) ? Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : NA;
const p2 = v => num(v, 2), p3 = v => num(v, 3);
const pct = (v, d = 0) => has(v) ? num(v * 100, d) + '%' : NA;
const ms = v => !has(v) ? NA : v >= 1000 ? num(v / 1000, 1) + ' s' : v < 10 ? num(v, 1) + ' ms' : num(v, 0) + ' ms';
const lab = s => has(s) ? String(s).replace(/_/g, ' ') : NA;
const short = id => String(id || '').replace(/^DMA-/, '');
const tiny = id => short(id).replace(/-0*/, '');
const isBn = s => /[ঀ-৿]/.test(s || '');
const hash = str => { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return ((h >>> 0) % 100000) / 100000; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const fmtTs = ts => has(ts) ? String(ts).replace('T', ' ').replace(/:00Z$/, 'Z').replace(/:00\+00:00$/, ' UTC') : NA;
Object.assign(A, { S, $, $$, esc, has, T, num, p2, p3, pct, ms, lab, short, tiny, isBn, hash, clamp, icon, NA, STAGES, ROLE_KEYS, ROLE_FAM, ROLE_ICON, RULE_FAM, PATTERN_FAM, FACTOR_KEYS, fmtTs });

const STATES = Object.fromEntries(S.states.map(s => [s.id, s]));
const CATALOG = Object.fromEntries((S.scenario_catalog || []).map(c => [c.id, c]));
const DMAS = S.dmas || [];
const DMA_BY = Object.fromEntries(DMAS.map(d => [d.dma_id, d]));
const BASE = STATES.baseline || S.states[0];
const VALIDATION = (S.states.find(s => s.validation) || {}).validation || null;
// live temporal models: the pattern classifier (soft-vote ensemble) and the anomaly ensemble; PAT_RT = the role's own
// runtime card (features, conformal coverage per split)
const PAT = (S.models || {}).pattern_v2 || null;
const ANOM = (S.models || {}).anomaly_v2 || null;
const PAT_RT = ((((BASE.roles || {}).temporal || {}).extra || {}).model) || {};
const ANOM_NAME = { iforest: 'IsolationForest', lof: 'LOF', mcd: 'robust Mahalanobis', abs_robust_z: 'robust z', cusum: 'CUSUM' };
const anomName = k => ANOM_NAME[k] || lab(k);
const anomChosen = () => ANOM ? (ANOM.chosen_members || []).map(anomName).join(' + ') : '';
const covLab = () => PAT && has(PAT.coverage_target) ? pct(PAT.coverage_target) + ' ' : '';
const baseRank = Object.fromEntries((BASE.queue.items || []).map(i => [i.dma_id, i.rank]));
Object.assign(A, { STATES, CATALOG, DMAS, DMA_BY, BASE, VALIDATION, PAT, ANOM, anomChosen, baseRank });

/* ── colours from CSS custom properties (canvas needs concrete values) ── */
A.colors = {};
function readColors() {
  const cs = getComputedStyle(document.documentElement);
  ['bg', 'surface', 'ink', 'muted', 'accent', 'accent2', 'brand-a', 'brand-b', 'flow', 'pressure', 'ops', 'voice', 'warn', 'crit', 'ok', 'discover', 'gen', 'starter', 'line-2']
    .forEach(k => { A.colors[k] = cs.getPropertyValue('--' + k).trim(); });
  A.colors.brand = A.colors.accent;
  A.dark = document.documentElement.dataset.theme === 'dark';
}
A.rgba = (hex, a) => {
  hex = String(hex || '#888').trim();
  if (hex.startsWith('rgb')) return hex;
  let h = hex.replace('#', ''); if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const n = parseInt(h, 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};
A.famColor = f => A.colors[f === 'brand' ? 'accent' : f] || A.colors.accent;

/* ── metric rows ─────────────────────────────────────────────────── */
function metricRows(st, dma) {
  const m = st.metrics && st.metrics[dma]; if (!m) return [];
  const c = n => m.cols.indexOf(n);
  const iTs = c('ts'), iK = c('obs_kind'), iS = c('source'), iN = c('night_flow_kl_h'), iI = c('inflow_kl'), iM = c('metered_consumption_kl'), iF = c('data_quality_flags'), iG = c('is_generated');
  return m.rows.map(r => ({ ts: r[iTs], kind: r[iK], source: r[iS], night: r[iN], inflow: r[iI], metered: r[iM], flags: Array.isArray(r[iF]) ? r[iF] : (r[iF] ? [r[iF]] : []), gen: r[iG] === true || r[iS] === 'generated_v1' }));
}
A.metricRows = metricRows;

/* ── mini visualisations ─────────────────────────────────────────── */
function spark(st, dma, w = 120, h = 26, opts = {}) {
  const rows = metricRows(st, dma).filter(r => has(r.night));
  if (rows.length < 2) return '';
  const vals = rows.map(r => r.night); let lo = Math.min(...vals), hi = Math.max(...vals); if (hi - lo < 1e-6) { hi += 1; lo -= 1; }
  const pad = opts.pad ?? 2.5;
  const X = i => (i / (rows.length - 1)) * (w - pad * 2) + pad, Y = v => h - pad - ((v - lo) / (hi - lo)) * (h - pad * 2);
  let g = '', o = '', lastGen = -1;
  rows.forEach((r, i) => { if (r.gen) { g += (g ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(r.night).toFixed(1); lastGen = i; } });
  rows.forEach((r, i) => { if (!r.gen) { if (!o) o = lastGen >= 0 ? 'M' + X(lastGen).toFixed(1) + ' ' + Y(rows[lastGen].night).toFixed(1) + 'L' : 'M'; else o += 'L'; o += X(i).toFixed(1) + ' ' + Y(r.night).toFixed(1); } });
  const dots = rows.map((r, i) => !r.gen && r.source !== 'starter' ? `<circle cx="${X(i).toFixed(1)}" cy="${Y(r.night).toFixed(1)}" r="${opts.big ? 3.6 : 2.4}" style="fill:var(--surface);stroke:var(--accent2);stroke-width:1.6"/>` : (!r.gen && opts.big ? `<circle cx="${X(i).toFixed(1)}" cy="${Y(r.night).toFixed(1)}" r="2.3" style="fill:var(--starter)"/>` : '')).join('');
  const sw = opts.big ? 1.6 : 1.1;
  return `<svg class="spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><path d="${g}" style="fill:none;stroke:var(--gen);stroke-width:${sw};stroke-dasharray:${opts.big ? '4 3' : '2.4 2'};opacity:.85"/><path d="${o}" style="fill:none;stroke:var(--starter);stroke-width:${sw + 0.9};stroke-linecap:round;stroke-linejoin:round"/>${dots}</svg>`;
}
function donut(weights, size = 96) {
  const r = size / 2 - 7, c = size / 2, keys = FACTOR_KEYS.filter(k => has(weights[k]));
  const tot = keys.reduce((s, k) => s + weights[k], 0) || 1; let a0 = -Math.PI / 2;
  const segs = keys.map(k => {
    const a1 = a0 + (weights[k] / tot) * Math.PI * 2, gap = 0.04;
    const p = (a) => `${(c + r * Math.cos(a)).toFixed(2)} ${(c + r * Math.sin(a)).toFixed(2)}`;
    const d = `M${p(a0 + gap)}A${r} ${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${p(a1 - gap)}`; a0 = a1;
    return `<path d="${d}" style="fill:none;stroke:var(--f-${k});stroke-width:11;stroke-linecap:round"/>`;
  }).join('');
  return `<svg class="donut" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true"><circle cx="${c}" cy="${c}" r="${r}" style="fill:none;stroke:var(--line);stroke-width:11"/>${segs}</svg>`;
}
function stackBar(item) {
  return `<span class="stack" title="priority composition">${(item.factors || []).map(f => `<i class="k-${esc(f.key)}" style="width:${clamp(f.contribution * 100, 0, 100).toFixed(1)}%"></i>`).join('')}</span>`;
}
function mapSVG(st, opts = {}) {
  const W = opts.w || 140, H = opts.h || 220, pad = opts.pad ?? 14;
  const pts = []; DMAS.forEach(d => { pts.push([d.centroid_lon, d.centroid_lat]); ((d.boundary && d.boundary.geometry && d.boundary.geometry.coordinates) || [[]])[0].forEach(p => pts.push(p)); });
  const lons = pts.map(p => p[0]), lats = pts.map(p => p[1]);
  const lo0 = Math.min(...lons), lo1 = Math.max(...lons), la0 = Math.min(...lats), la1 = Math.max(...lats);
  const k = Math.cos(((la0 + la1) / 2) * Math.PI / 180);
  const sx = (W - pad * 2) / ((lo1 - lo0) * k), sy = (H - pad * 2) / (la1 - la0), s = Math.min(sx, sy);
  const ox = (W - (lo1 - lo0) * k * s) / 2, oy = (H - (la1 - la0) * s) / 2;
  const P = (lon, lat) => [ox + (lon - lo0) * k * s, H - oy - (lat - la0) * s];
  const items = Object.fromEntries((st.queue.items || []).map(i => [i.dma_id, i]));
  // the real boundaries are ~500 m squares, a few px at this scale: each is drawn scaled about its centroid to a
  // minimum on-screen size (same shape, same place), and the legend says so
  const minS = opts.big ? 28 : 12; let grown = false;
  const polys = DMAS.map(d => {
    const ring = ((d.boundary && d.boundary.geometry && d.boundary.geometry.coordinates) || [[]])[0];
    if (!ring.length) return '';
    const pts = ring.map(p => P(p[0], p[1])), [cx, cy] = P(d.centroid_lon, d.centroid_lat);
    const size = Math.max(Math.max(...pts.map(p => p[0])) - Math.min(...pts.map(p => p[0])), Math.max(...pts.map(p => p[1])) - Math.min(...pts.map(p => p[1])));
    const k = size < minS ? minS / Math.max(size, 0.01) : 1; if (k > 1) grown = true;
    const hl = opts.highlight === d.dma_id;
    return `<path class="map-poly${d.boundary.generated ? ' gen' : ''}${hl ? ' hl' : ''}" d="M${pts.map(([x, y]) => `${(cx + (x - cx) * k).toFixed(1)} ${(cy + (y - cy) * k).toFixed(1)}`).join('L')}Z"/>`;
  }).join('');
  const dots = DMAS.map(d => {
    const it = items[d.dma_id]; const [x, y] = P(d.centroid_lon, d.centroid_lat); const pr = it ? it.priority : 0;
    const fam = it ? (PATTERN_FAM[it.pattern] || 'brand') : 'brand';
    const r = 1.6 + Math.sqrt(pr) * (opts.big ? 9.5 : 4); const hl = opts.highlight === d.dma_id;
    return `<g><circle class="map-dot" data-node="dma:${esc(d.dma_id)}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}" style="fill:${A.rgba(A.famColor(fam), hl ? .95 : .8)};${hl ? 'stroke:var(--ink);stroke-width:2' : ''}"><title>${esc(d.name)} (${esc(d.dma_id)}) priority ${p2(pr)}</title></circle>${opts.big || pr >= 0.25 ? `<text class="map-lbl" x="${(x + minS / 2 + 3).toFixed(1)}" y="${(y + 3).toFixed(1)}">${esc(opts.big ? `${tiny(d.dma_id)} ${it ? '#' + it.rank : ''}` : tiny(d.dma_id))}</text>` : ''}</g>`;
  }).join('');
  A.mapGrown = grown;
  return `<svg viewBox="0 0 ${W} ${H}" width="${opts.fluid ? '100%' : W}" height="${opts.fluid ? '100%' : H}" role="img" aria-label="Dhaka DMA mini-map: organizer polygons solid, generated squares dashed, dots sized by priority${grown ? '; boundaries enlarged to stay visible' : ''}">${polys}${dots}</svg>`;
}
Object.assign(A, { spark, donut, stackBar, mapSVG });

/* ── graph model ─────────────────────────────────────────────────── */
function buildGraph(st) {
  const nodes = [], edges = [], by = new Map();
  const add = n => { if (by.has(n.id)) return by.get(n.id); n.dmas = n.dmas || []; nodes.push(n); by.set(n.id, n); return n; };
  const rel = (a, b, stage, kind) => { if (by.has(a) && by.has(b)) edges.push({ a, b, stage, kind }); };
  const raw = st.raw || {}, Q = st.queue, R = st.roles || {};
  const nlp = new Map(((R.reports && R.reports.extra && R.reports.extra.reports) || []).map(r => [r.report_id, r]));
  // 1 · Signals
  DMAS.forEach(d => {
    const tr = R.temporal && R.temporal.dmas && R.temporal.dmas[d.dma_id];
    add({ id: 'feed:' + d.dma_id, stage: 0, kind: 'feed', fam: 'flow', icon: 'wave', title: d.name, sub: d.dma_id, dmas: [d.dma_id], ref: d, text: [d.name, d.dma_id, d.zone_code, 'metric feed night flow', tr && tr.finding, tr && tr.summary].join(' ') });
  });
  (raw.citizen_reports || []).forEach(r => {
    const t = nlp.get(r.report_id) || {}; const dma = (t.geo && t.geo.dma_id) || r.dma_id_hint;
    add({ id: 'rpt:' + r.report_id, stage: 0, kind: 'report', fam: 'voice', icon: 'msg', title: r.text, sub: `${r.report_id} · ${lab(r.channel)}`, dmas: dma ? [dma] : [], ref: r, nlp: t, isNew: r.source !== 'starter', bn: isBn(r.text),
      text: [r.report_id, r.text, r.channel, r.landmark, dma, t.canonical, t.category, (t.concepts || []).join(' '), t.language_detected].join(' ') });
  });
  (raw.work_orders || []).forEach(w => add({ id: 'wo:' + w.wo_id, stage: 0, kind: 'wo', fam: 'ops', icon: 'wrench', title: `${lab(w.type)}`, sub: `${w.wo_id} · ${w.status}`, dmas: [w.dma_id], ref: w, isNew: w.source !== 'starter', text: [w.wo_id, w.type, w.status, w.dma_id, w.resolution_code, w.notes].join(' ') }));
  (raw.pressure_events || []).forEach(e => add({ id: 'pe:' + e.event_id, stage: 0, kind: 'pe', fam: 'pressure', icon: 'gauge', title: `${e.event_id} · ${num(e.pressure_kpa)} kPa`, sub: `${e.severity} · ${short(e.dma_id)}`, dmas: [e.dma_id], ref: e, text: [e.event_id, e.dma_id, e.severity, e.sensor_id, 'pressure event'].join(' ') }));
  (st.sensors || []).forEach(s => add({ id: 'sns:' + s.sensor_id, stage: 0, kind: 'sensor', fam: 'pressure', icon: 'radio', title: s.sensor_id, sub: `${s.feed_status} · ${short(s.dma_id)}`, dmas: [s.dma_id], ref: s, isNew: String(s.source || '').startsWith('scenario'), text: [s.sensor_id, s.dma_id, s.feed_status, 'sensor pressure feed'].join(' ') }));
  (raw.critical_sites || []).forEach(c => add({ id: 'site:' + c.site_id, stage: 0, kind: 'site', fam: 'ops', icon: 'cross', title: c.name, sub: `${c.site_id} · ${c.site_type}`, dmas: [c.dma_id], ref: c, text: [c.site_id, c.name, c.site_type, c.dma_id, 'critical site'].join(' ') }));
  (raw.landmark_gazetteer || []).forEach(l => add({ id: 'lm:' + l.landmark_id, stage: 0, kind: 'landmark', fam: 'voice', icon: 'pin', title: l.landmark, sub: `${l.landmark_id} · ${short(l.dma_id)}`, dmas: [l.dma_id], ref: l, text: [l.landmark_id, l.landmark, l.aliases, l.dma_id, 'gazetteer landmark'].join(' ') }));
  // 2 · Intercept
  const tot = (st.summary && st.summary.totals) || {};
  add({ id: 'gate', stage: 1, kind: 'gate', fam: 'crit', icon: 'shield', hub: true, title: 'Ingest gate', sub: `${num(tot.accepted)} accepted · ${st.global_ingest_status}`, text: 'ingest gate json schema dma reference checks accepted rejected ' + st.global_ingest_status });
  add({ id: 'quirks', stage: 1, kind: 'quirks', fam: 'brand', icon: 'sliders', title: 'Documented quirks', sub: `${num(Object.values((st.summary && st.summary.quirks) || {}).reduce((a, b) => a + b, 0))} coercions`, text: 'quirks coerced ' + Object.keys((st.summary && st.summary.quirks) || {}).join(' ') });
  add({ id: 'watch', stage: 1, kind: 'watch', fam: 'pressure', icon: 'eye', title: 'Feed watchdog', sub: `global ingest ${st.global_ingest_status}`, text: 'feed watchdog stale offline degraded ' + st.global_ingest_status + ' ' + ((Q.degraded && Q.degraded.notes) || []).join(' ') });
  add({ id: 'quarantine', stage: 1, kind: 'quarantine', fam: 'warn', icon: 'flask', title: 'Ground-truth quarantine', sub: `${num(tot.ground_truth_quarantined)} tags · validation-only`, text: 'quarantine ground truth tag validation only store organizer tags' });
  const inv = S.intercept_invalid || {};
  (inv.rejections || []).forEach(r => {
    const codes = (r.reasons || []).map(x => x.code);
    add({ id: 'rej:' + r.row_number, stage: 1, kind: 'rejected', fam: 'crit', icon: 'xoct', title: codes.join(' + '), sub: `${inv.filename} · row ${r.row_number}`, dmas: r.row_preview && DMA_BY[r.row_preview.dma_id] ? [r.row_preview.dma_id] : [], ref: r,
      text: ['rejected', inv.filename, 'row ' + r.row_number, ...(r.reasons || []).map(x => `${x.code} ${x.field} ${x.message}`), JSON.stringify(r.row_preview || {})].join(' ') });
  });
  // 3 · Discover
  ROLE_KEYS.forEach(k => {
    const r = R[k]; if (!r) return;
    const ds = Object.values(r.dmas || {});
    add({ id: 'role:' + k, stage: 2, kind: 'role', role: k, fam: ROLE_FAM[k], icon: ROLE_ICON[k], hub: true, title: r.title || k, sub: `v${r.version} · ${r.status} · ${ms(r.latency_ms)}`, ref: r,
      text: [r.title, k, r.version, r.status, (r.techniques || []).join(' '), ...ds.map(d => `${d.dma_id} ${d.finding} ${d.summary}`)].join(' ') });
  });
  if (PAT) add({ id: 'model:pattern', stage: 2, kind: 'model', fam: 'flow', icon: 'cpu', title: PAT.name, sub: `${(PAT.members || []).length}-model ${lab(PAT.combiner)} · T ${p3(PAT.temperature)}`, ref: PAT,
    text: [PAT.name, 'model classifier ensemble calibrated temperature conformal prediction set member disagreement', PAT.combiner, PAT.final_config, ...(PAT.members || []), ...Object.values(PAT.members_detail || {}).map(m => m.family), (PAT.classes || []).join(' '), (PAT_RT.features || []).join(' '), PAT.replaced && 'replaces ' + PAT.replaced.name].join(' ') });
  if (ANOM) add({ id: 'model:anomaly', stage: 2, kind: 'anomaly', fam: 'flow', icon: 'tree', title: ANOM.name, sub: `${anomChosen()} chosen of ${Object.keys(ANOM.members || {}).length}`, ref: ANOM,
    text: [ANOM.name, ANOM.family, ANOM.question, 'anomaly ensemble percentile', ...Object.keys(ANOM.members || {}).map(k => k + ' ' + anomName(k)), (ANOM.columns || []).join(' ')].join(' ') });
  // 4 · Detect
  add({ id: 'fusion', stage: 3, kind: 'fusion', fam: 'brand', icon: 'hex', hub: true, title: `Fusion policy`, sub: `${Q.policy_version} · ranker ${Q.ranker}`, text: `fusion policy ${Q.policy_version} ${Q.ranker} rules weights` });
  const rules = new Map();
  (Q.items || []).forEach(it => (it.rules_fired || []).forEach(r => { if (!rules.has(r.id)) rules.set(r.id, { ...r, dmas: [], details: [] }); const x = rules.get(r.id); x.dmas.push(it.dma_id); x.details.push({ dma: it.dma_id, detail: r.detail, effect: r.effect }); }));
  [...rules.values()].sort((a, b) => parseInt(a.id.slice(1)) - parseInt(b.id.slice(1))).forEach(r => add({ id: 'rule:' + r.id, stage: 3, kind: 'rule', fam: RULE_FAM[r.id] || 'brand', icon: 'zap', title: `${r.id} ${r.name}`, sub: r.dmas.map(short).join(', '), dmas: r.dmas, ref: r, text: [r.id, r.name, r.effect, ...r.details.map(d => d.dma + ' ' + d.detail)].join(' ') }));
  (Q.items || []).forEach(it => add({ id: 'dma:' + it.dma_id, stage: 3, kind: 'dma', fam: PATTERN_FAM[it.pattern] || 'brand', icon: 'drop', title: it.name, sub: `#${it.rank} · ${it.dma_id}`, dmas: [it.dma_id], ref: it,
    text: [it.dma_id, it.name, it.pattern, it.pattern_label, it.confidence_band, it.review_required ? 'review required' : '', ...(it.rules_fired || []).map(r => r.id + ' ' + r.name), ...Object.values(it.roles || {}).map(r => r.finding + ' ' + r.summary), it.next_step && it.next_step.label].join(' ') }));
  // 5 · Act
  const cp = Q.crew_plan || {};
  add({ id: 'crewplan', stage: 4, kind: 'crewplan', fam: 'ops', icon: 'route', hub: true, title: 'Crew plan', sub: `${(cp.assignments || []).length} suggestions · suggest only`, text: 'crew plan hungarian assignment ' + (cp.method || '') + ' ' + (cp.note || '') });
  (cp.crews || []).forEach(c => {
    const asg = (cp.assignments || []).filter(a => a.crew_id === c.crew_id);
    add({ id: 'crew:' + c.crew_id, stage: 4, kind: 'crew', fam: 'ops', icon: 'users', title: c.crew_name, sub: `${c.crew_id} · ${lab(c.status)}`, dmas: asg.map(a => a.dma_id), ref: c, asg, text: [c.crew_id, c.crew_name, c.crew_type, c.status, ...asg.map(a => a.dma_id + ' ' + a.reason)].join(' ') });
  });
  // edges
  const reads = { feed: ['temporal', 'hydraulic', 'impact'], report: ['reports'], landmark: ['reports'], wo: ['hydraulic', 'impact'], pe: ['hydraulic', 'impact'], sensor: ['hydraulic'], site: ['impact'] };
  nodes.filter(n => n.stage === 0).forEach(n => { rel(n.id, 'gate', 0, 'ingest'); (reads[n.kind] || []).forEach(k => rel(n.id, 'role:' + k, 2, 'read')); });
  nodes.filter(n => n.kind === 'sensor').forEach(n => rel(n.id, 'watch', 1, n.ref.feed_status === 'live' ? 'intercept' : 'stale'));
  nodes.filter(n => n.kind === 'rejected').forEach(n => rel(n.id, 'gate', 1, 'reject'));
  rel('gate', 'quarantine', 1, 'quarantine'); rel('gate', 'quirks', 1, 'intercept'); rel('gate', 'watch', 1, 'intercept');
  rel('quarantine', 'model:pattern', 1, 'validate');
  rel('model:pattern', 'role:temporal', 2, 'model'); rel('model:anomaly', 'role:temporal', 2, 'model');
  ROLE_KEYS.forEach(k => rel('role:' + k, 'fusion', 3, 'score'));
  nodes.filter(n => n.kind === 'rule').forEach(n => { rel('fusion', n.id, 3, 'rule'); n.dmas.forEach(d => rel(n.id, 'dma:' + d, 3, 'fire')); });
  nodes.filter(n => n.kind === 'dma').forEach(n => rel('fusion', n.id, 3, 'rank'));
  rel('fusion', 'crewplan', 4, 'crew');
  (cp.assignments || []).forEach(a => rel('dma:' + a.dma_id, 'crew:' + a.crew_id, 4, 'assign'));
  nodes.filter(n => n.kind === 'crew').forEach(n => rel('crewplan', n.id, 4, 'crew'));
  nodes.forEach(n => { n.search = [n.id, n.title, n.sub, n.text].join(' ').normalize('NFC').toLowerCase(); });   // Bangla: one canonical form both sides
  return { nodes, edges, by };
}
A.buildGraph = buildGraph;

/* ── card mini-viz (network + directory) ─────────────────────────── */
function vizFor(n, st) {
  const r = n.ref || {}, it = n.kind === 'dma' ? r : null;
  switch (n.kind) {
    case 'feed': {
      const rows = metricRows(st, r.dma_id), g = rows.filter(x => x.gen).length;
      return `<span class="vz"><span class="vt">${spark(st, r.dma_id, 156, 42)}</span><span>${num(g)} generated · ${num(rows.length - g)} organizer</span></span>`;
    }
    case 'report': { const t = n.nlp || {}; return `<span class="vz"><span class="vt"><span class="chip solid f-voice">${esc(lab(r.channel))}</span><span class="chip ${t.language_mismatch ? 'f-warn' : 'f-ok'}">${esc(r.language)} → ${esc(t.language_detected || r.language)}</span></span><span style="color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(t.canonical || r.landmark)}</span><span>weight ${p2(t.weight)}${t.duplicate_of_explicit || t.duplicate_of_inferred ? ' · dup of ' + esc(t.duplicate_of_explicit || t.duplicate_of_inferred) : ''}</span></span>`; }
    case 'wo': return `<span class="vz"><span class="vt"><span class="vbig">${num(r.sla_hours_remaining)}<span class="unit"> h SLA</span></span></span><span class="vt"><span class="chip ${r.status === 'closed' ? 'f-ok' : 'f-ops'}">${esc(r.status)}</span><span>${esc(r.priority_hint)} · ${esc(short(r.dma_id))}</span></span></span>`;
    case 'pe': return `<span class="vz"><span class="vt"><span class="vbig">${num(r.pressure_kpa)}<span class="unit"> kPa</span></span></span><span class="vt"><span class="chip ${r.severity === 'high' ? 'f-crit' : r.severity === 'medium' ? 'f-warn' : 'f-pressure'}">${esc(r.severity)}</span><span>${r.ts_end ? 'ended' : 'ongoing'}</span></span></span>`;
    case 'sensor': { const c = r.feed_status === 'live' ? 'ok' : r.feed_status === 'stale' ? 'warn' : 'crit'; return `<span class="vz"><span class="vt"><span class="lamp f-${c}${r.feed_status !== 'live' ? ' blink' : ''}"></span><span class="vbig f-${c}" style="color:var(--c)">${esc(r.feed_status)}</span></span><span>${has(r.silent_minutes) && r.silent_minutes > 0 ? 'silent ' + num(r.silent_minutes) + ' min' : esc(short(r.dma_id))}</span></span>`; }
    case 'site': return `<span class="vz"><span class="vt"><span class="ico f-ops">${icon('cross')}</span><span class="chip f-ops">${esc(r.site_type)}</span></span><span>${esc(short(r.dma_id))} · ${num(r.lat, 4)}, ${num(r.lon, 4)}</span></span>`;
    case 'landmark': { const bn = String(r.aliases || '').split('|').find(isBn); return `<span class="vz"><span class="quote" lang="bn">${esc(bn || r.landmark)}</span><span>${esc(short(r.dma_id))} · ${String(r.aliases || '').split('|').length} aliases</span></span>`; }
    case 'gate': { const t = st.summary.totals; return `<span class="vz"><span class="vt"><span class="vbig">${num(t.accepted)}</span><span>accepted · ${num(t.batches)} batches</span></span><span class="vt"><span class="chip f-crit">${num((S.intercept_invalid || {}).rejected)} rejected</span><span class="chip ${st.global_ingest_status === 'ok' ? 'f-ok' : 'f-warn'}">${esc(st.global_ingest_status)}</span></span></span>`; }
    case 'quirks': { const q = Object.entries(st.summary.quirks || {}).sort((a, b) => b[1] - a[1]).slice(0, 3); const mx = q.length ? q[0][1] : 1; return `<span class="vz">${q.map(([k, v]) => `<span class="ent" style="grid-template-columns:1fr 46px 24px"><span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(k)}</span><span class="mbar f-brand"><i style="width:${(Math.log1p(v) / Math.log1p(mx) * 100).toFixed(0)}%"></i></span><b>${num(v)}</b></span>`).join('')}</span>`; }
    case 'watch': return `<span class="vz"><span class="lamps">${(st.sensors || []).map(s => `<span><span class="lamp f-${s.feed_status === 'live' ? 'ok' : s.feed_status === 'stale' ? 'warn' : 'crit'}"></span>${esc(tiny(s.dma_id))}</span>`).join('')}</span><span class="vt"><span class="chip ${st.global_ingest_status === 'ok' ? 'f-ok' : 'f-warn'}">ingest ${esc(st.global_ingest_status)}</span></span></span>`;
    case 'quarantine': { const ot = (VALIDATION && VALIDATION.organizer_tags) || {}; return `<span class="vz"><span class="vt"><span class="vbig">${num(st.summary.totals.ground_truth_quarantined)}</span><span>tags held apart</span></span>${qtags(ot, true)}${has(ot.scored) ? `<span>${esc(tagModel())} ${num(ot.correct)}/${num(ot.scored)} · small sample</span>` : ''}</span>`; }
    case 'rejected': { const x = (r.reasons || [])[0] || {}; return `<span class="vz"><span class="vt"><span class="codechip lit">${esc(x.code)}</span></span><span style="white-space:normal;line-height:1.25">${esc((String(x.message || '').startsWith(x.field + ':') ? '' : x.field + ': ') + String(x.message || '').slice(0, 58))}</span></span>`; }
    case 'role': { const top = Object.values(r.dmas || {}).sort((a, b) => (b.score || 0) - (a.score || 0))[0]; return `<span class="vz"><span class="vt"><span class="status-badge ${r.status === 'ok' ? '' : r.status === 'degraded' ? 'degraded' : 'down'}">${esc(r.status)}</span><span class="ell">${top && top.score > 0 ? `top <b>${esc(tiny(top.dma_id))}</b> ${esc(lab(top.finding))} ${p2(top.score)}` : 'no DMA above zero'}</span></span>${roleBars(st, n.role, 30)}</span>`; }
    case 'model': { const m = r.metrics || {}, v1 = r.replaced || {}, cv = ((PAT_RT.conformal || {}).test || {}).coverage; return `<span class="vz"><span class="vt"><span class="vbig">${p2(m.test && m.test.macro_f1)}</span><span>macro-F1 test${has(v1.test_macro_f1) ? `<br>was ${p2(v1.test_macro_f1)} in v1` : ''}</span></span><span class="vt" style="gap:3px">${(r.members || []).map(k => `<span class="chip f-flow" title="${esc(((r.members_detail || {})[k] || {}).family)}">${esc(k.replace(/^ens_ctx_/, ''))}</span>`).join('')}</span>${has(cv) ? `<span>${esc(covLab())}sets cover ${p2(cv)} on test</span>` : ''}</span>`; }
    case 'anomaly': { const ch = (((r.metrics || {}).test || {}).ensemble_chosen) || {}; return `<span class="vz"><span class="vt"><span class="vbig">${p3(ch.auroc)}</span><span>AUROC test<br>${esc(anomChosen())}</span></span>${anomBars(st, 30)}</span>`; }
    case 'fusion': { const q = st.queue; return `<span class="vz" style="flex-direction:row;align-items:center;gap:10px">${donut(q.weights || {}, 70)}<span style="display:grid;gap:2px">${FACTOR_KEYS.map(k => `<span><i class="k-${k}" style="display:inline-block;width:7px;height:7px;border-radius:2px"></i> ${k} ${p2(q.weights[k])}</span>`).join('')}</span></span>`; }
    case 'rule': return `<span class="vz"><span class="vt"><span class="vbig">${esc(r.id)}</span><span style="font-weight:700">${esc(r.name)}</span></span><span style="white-space:normal;line-height:1.25">${esc(r.effect)}</span></span>`;
    case 'dma': return `<span class="vz"><span class="vt"><span class="vbig">#${esc(it.rank)}</span><span class="band band-${esc(it.confidence_band)}">${esc(it.confidence_band)}</span>${it.review_required ? '<span class="review">review</span>' : ''}${deltaChip(it)}</span><span class="vt" style="gap:6px"><span style="flex:1">${stackBar(it)}</span><b style="color:var(--ink)">${p2(it.priority)}</b></span><span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(it.pattern_label)}</span></span>`;
    case 'crewplan': { const cp = st.queue.crew_plan || {}; return `<span class="vz"><span class="vt"><span class="vbig">${(cp.assignments || []).length}</span><span>suggested jobs</span></span><span>${(cp.excluded || []).length} excluded · ${(cp.unassigned || []).length} unassigned</span></span>`; }
    case 'crew': return `<span class="vz"><span class="vt"><span class="lamp f-${r.on_shift ? (r.status === 'busy' ? 'warn' : 'ok') : 'crit'}"></span><span>${esc(lab(r.status))}</span></span><span class="crew"><span class="cap">${Array.from({ length: r.capacity || 0 }, (_, i) => `<i class="${i < r.assigned ? 'on' : ''}"></i>`).join('')}</span></span><span>${esc(lab(r.crew_type))}</span></span>`;
  }
  return '';
}
function roleBars(st, k, h = 34) {
  const r = st.roles[k] || {}, ds = r.dmas || {};
  return `<span class="rbars" style="height:${h}px">${DMAS.map(d => { const x = ds[d.dma_id] || {}; const sc = has(x.score) ? x.score : 0; return `<span class="rbar" title="${esc(d.dma_id)} score ${p2(x.score)} · confidence ${p2(x.confidence)}"><i style="height:${Math.max(4, sc * 100).toFixed(0)}%;opacity:${(0.35 + 0.65 * (has(x.confidence) ? x.confidence : 0)).toFixed(2)}"></i><span>${esc(tiny(d.dma_id))}</span></span>`; }).join('')}</span>`;
}
// anomaly_v2 percentile per DMA in this state (vs normal days), from the temporal envelope
function anomBars(st, h = 30) {
  const ds = ((st.roles.temporal || {}).dmas) || {};
  return `<span class="rbars" style="height:${h}px" title="anomaly percentile vs normal days">${DMAS.map(d => { const ap = (((ds[d.dma_id] || {}).details) || {}).anomaly_percentile; return `<span class="rbar" title="${esc(d.dma_id)} anomaly percentile ${p3(ap)}"><i data-k="a:${esc(d.dma_id)}" style="height:${Math.max(4, (has(ap) ? ap : 0) * 100).toFixed(0)}%"></i><span>${esc(tiny(d.dma_id))}</span></span>`; }).join('')}</span>`;
}
// organizer-tag check (baseline validation): one chip per tagged row, ✓ / ✗ as the platform scored it
const tagModel = () => (VALIDATION && VALIDATION.model && VALIDATION.model.name) || (PAT && PAT.name) || 'pattern model';
const qtags = (ot, compact) => `<span class="qtags">${(ot.rows || []).map(r => `<span class="qtag" title="${esc(r.tag)} → ${esc(r.predicted)}">${esc(tiny(r.dma_id))}${compact ? '' : ' ' + esc(String(r.tag).split('_')[0])}<span class="${r.correct ? 'ok' : 'bad'}">${r.correct ? '✓' : '✗'}</span></span>`).join('')}</span>`;
const pulseDur = lat =>has(lat) ? clamp(0.8 + 0.36 * Math.log10(Math.max(1, lat)), 0.9, 2.6).toFixed(2) : '1.4';
function deltaChip(it) {
  const b = baseRank[it.dma_id]; if (!has(b) || cur === 'baseline') return '';
  const d = b - it.rank;
  return d === 0 ? `<span class="delta" title="rank change vs baseline">=0</span>` : `<span class="delta ${d > 0 ? 'up' : 'down'}" title="rank change vs baseline (was #${b})">${d > 0 ? '▲' : '▼'}${Math.abs(d)}</span>`;
}
/* card shell shared by Network and Directory: type eyebrow (or a solid header band on hubs) + viz + labels */
const KIND_LABEL = { feed: 'Metric feed', report: 'Citizen report', wo: 'Work order', pe: 'Pressure event', sensor: 'Pressure feed', site: 'Critical site', landmark: 'Gazetteer landmark', gate: 'Ingest gate', quirks: 'Quirk coercion', watch: 'Feed watchdog', quarantine: 'Quarantine', rejected: 'Rejected row', model: 'Model · classifier', anomaly: 'Model · anomaly', fusion: 'Fusion policy', rule: 'Rule fired', dma: 'DMA verdict', crewplan: 'Act · crew plan', crew: 'Crew' };
const ROLE_SHORT = { temporal: 'Temporal', hydraulic: 'Hydraulic', reports: 'Report NLP', impact: 'Impact' };
const HUB_LABEL = { gate: 'Intercept', fusion: 'Detect', crewplan: 'Act' };
const kindLabel = n => n.kind === 'role' ? `Role · ${ROLE_SHORT[n.role] || n.role}` : HUB_LABEL[n.kind] || KIND_LABEL[n.kind] || n.kind;
const typeName = n => n.kind === 'role' ? kindLabel(n) : KIND_LABEL[n.kind] || n.kind;   // for aria labels
function hubPill(n, st) {
  if (n.kind === 'role') return `<span class="hpill" title="latency"><span class="pulse" style="--pd:${pulseDur(n.ref.latency_ms)}s"></span>${ms(n.ref.latency_ms)}</span>`;
  if (n.kind === 'gate') return `<span class="hpill">${esc(st.global_ingest_status)}</span>`;
  if (n.kind === 'fusion') return `<span class="hpill">${esc(st.queue.policy_version)}</span>`;
  if (n.kind === 'crewplan') return `<span class="hpill">suggest only</span>`;
  return '';
}
// compact label for a back-of-sphere chip in the Network view
const chipLabel = n => { const r = n.ref || {}; if (n.hub) return n.kind === 'role' ? ROLE_SHORT[n.role] || n.title : n.title; return ({ feed: short(r.dma_id), report: r.report_id, wo: r.wo_id, pe: r.event_id, sensor: r.sensor_id, site: r.site_id, landmark: r.landmark_id, rejected: `row ${r.row_number}`, rule: r.id, dma: `#${r.rank} ${short(r.dma_id)}`, crew: r.crew_id })[n.kind] || n.title; };
function cardInner(n, st) {
  const lbl = `${icon(n.icon)}<b>${esc(kindLabel(n))}</b>`;
  const head = n.hub ? `<span class="ghead">${lbl}${hubPill(n, st)}</span>` : '';
  const eb = n.hub ? '' : `<span class="geb">${lbl}${n.isNew ? '<span class="gnew">new</span>' : ''}</span>`;
  return `${head}<span class="gviz">${eb}${vizFor(n, st)}</span><span class="glabels"><span class="gname"${n.bn ? ' lang="bn"' : ''}>${esc(n.title)}</span><span class="gid"><span class="sdot"></span>${esc(n.sub)}</span></span><span class="gchip"><span class="ico">${icon(n.icon)}</span>${esc(chipLabel(n))}</span>`;
}
Object.assign(A, { vizFor, roleBars, anomBars, qtags, tagModel, pulseDur, deltaChip, cardInner, kindLabel, typeName });

/* ── app state ───────────────────────────────────────────────────── */
let cur = 'baseline', st = BASE, graph = buildGraph(st), view = 'flow', selected = null;
let query = '', filter = '';
A.get = () => ({ cur, st, graph, view, selected });

/* ── simulation clock (shared by Flow + Network) ─────────────────── */
// e = seconds into the current stage, decorative (always runs, so a held stage keeps animating);
// p = the stage's sequence clock, stopped by Pause; t = p / duration, capped at 1. Playing = auto-advance.
const SIM = A.SIM = { stage: 0, e: 0, p: 0, t: 0, time: 0, playing: !REDUCED, run: true, dur: [6.2, 6.4, 6.6, 6.8, 5.8], replay: null };
function simTick(dt) {
  SIM.time += dt; SIM.e += dt; if (SIM.run) SIM.p += dt; SIM.t = Math.min(1, SIM.p / SIM.dur[SIM.stage]);
  if (SIM.playing && SIM.p >= SIM.dur[SIM.stage]) { setStage((SIM.stage + 1) % 5); if (SIM.stage === 0) SIM.replay = null; }
}
function setStage(s) {
  SIM.stage = (s + 5) % 5; SIM.t = 0; SIM.e = 0; SIM.p = 0; SIM.run = true; SIM.events = stageEvents(SIM.stage); SIM.evShown = -1;
  renderStepper(); renderCaption(); tickLog();
  if (flow) flow.onStage(SIM.stage);
  if (net) net.dirty = true;   // reduced motion draws static stage paths only when dirty
}
function setPlaying(on) {
  SIM.playing = on; SIM.run = on;
  if (on && SIM.p >= SIM.dur[SIM.stage]) { SIM.p = 0; SIM.e = 0; SIM.evShown = -1; }   // a finished held stage replays before advancing
  renderStepper(); renderCaption();
}
// live per-stage counters for the stepper chips (all from the current state)
function stageCounters() {
  const t = st.summary.totals || {}, Q = st.queue, cp = Q.crew_plan || {}, R = st.roles || {}, inv = S.intercept_invalid || {};
  const down = (st.sensors || []).filter(s => s.feed_status !== 'live').length;
  const lat = ROLE_KEYS.map(k => R[k] && R[k].latency_ms).filter(has);
  const rules = new Set((Q.items || []).flatMap(i => (i.rules_fired || []).map(r => r.id)));
  return [
    `${num(t.accepted)} rows · ${num(t.batches)} batches`,
    `sample ${num(inv.rejected)} rejected · ${num(t.ground_truth_quarantined)} held${down ? ` · ${down} feeds down` : ''}`,
    `${ROLE_KEYS.filter(k => R[k]).length} roles · slowest ${lat.length ? ms(Math.max(...lat)) : NA}`,
    `${rules.size} rules · ${(Q.items || []).filter(i => i.review_required).length} review`,
    `${(cp.assignments || []).length} suggested · ${(cp.excluded || []).length} excluded${(cp.unassigned || []).length ? ` · ${(cp.unassigned || []).length} unassigned` : ''}`,
  ];
}
function renderStepper() {
  const c = stageCounters(), ol = $('#stepper');
  if (!ol.children.length) {
    ol.innerHTML = STAGES.map((g, i) => `<li class="step st-${i}"><button type="button" data-stage="${i}"><span class="sn">${i + 1}</span><span class="stx"><span class="sl">${g.name}</span><small class="sc"></small></span><span class="sp"></span></button></li>`).join('');
    $$('#stepper button').forEach(b => b.onclick = () => { setStage(+b.dataset.stage); });
  }
  // updated in place, never re-rendered, so a focused stage button keeps focus while autoplay advances
  [...ol.children].forEach((li, i) => {
    li.className = `step st-${i}${i === SIM.stage ? ' active' : i < SIM.stage ? ' done' : ''}`;
    const b = li.firstElementChild; b.setAttribute('aria-current', i === SIM.stage ? 'step' : 'false'); b.setAttribute('aria-label', `Stage ${i + 1} ${STAGES[i].name}: ${c[i]}`);
    b.querySelector('.sc').textContent = c[i]; if (i !== SIM.stage) b.querySelector('.sp').style.width = '';
  });
  const pb = $('#sim-play'); pb.innerHTML = icon(SIM.playing ? 'pause' : 'play'); pb.setAttribute('aria-label', SIM.playing ? 'Pause simulation' : 'Play simulation');
}
// event log: real batch, rejection, role, rule and crew lines for the current stage, revealed one by one
function stageEvents(i) {
  const Q = st.queue, R = st.roles || {}, inv = S.intercept_invalid || {}, cp = Q.crew_plan || {}, ev = [];
  if (i === 0) {
    (st.replay ? st.replay.results || [] : []).forEach(r => (r.batches || []).forEach(b => ev.push({ cls: 'new', t: `${b.filename} → ${num(b.accepted)} accepted, ${num(b.rejected)} rejected` })));
    (st.summary.entities || []).forEach(e => ev.push({ cls: (e.by_source || {}).generated_v1 ? 'gen' : '', t: `${e.label} · ${num(e.rows)} rows (${Object.entries(e.by_source || {}).map(([a, b]) => `${num(b)} ${a}`).join(', ')})` }));
  } else if (i === 1) {
    (inv.rejections || []).forEach(r => ev.push({ cls: 'crit', t: `REJECT ${inv.filename} row ${r.row_number} · ${(r.reasons || []).map(x => `${x.code} (${x.field})`).join(', ')}` }));
    ev.push({ cls: 'warn', t: `${num(st.summary.totals.ground_truth_quarantined)} ground_truth_tag values → validation-only store` });
    (st.sensors || []).filter(s => s.feed_status !== 'live').forEach(s => ev.push({ cls: 'warn', t: `${s.sensor_id} ${s.feed_status}${has(s.silent_minutes) ? ` · silent ${num(s.silent_minutes)} min` : ''}` }));
  } else if (i === 2) {
    ROLE_KEYS.forEach(k => { const r = R[k]; if (r) ev.push({ cls: r.status !== 'ok' ? 'warn' : 'brand', t: `${r.title} · ${r.status} · ${ms(r.latency_ms)}` }); });
    const T = R.temporal || {}, x = T.extra || {}, rp = x.row_predictions;
    const td = Object.values(T.dmas || {}), by = key => td.filter(d => has((d.details || {})[key])).sort((a, b) => b.details[key] - a.details[key]);
    if (rp) ev.push({ cls: 'flow', t: `${(x.model && x.model.name) || 'pattern model'} classified ${num(rp.length)} organizer metric rows · ${num(rp.filter(p => (p.conformal_set || []).length > 1).length)} with a multi-class conformal set` });
    const ap = by('anomaly_percentile').slice(0, 2), sp = by('member_spread')[0];
    if (ap.length) ev.push({ cls: 'flow', t: `${ANOM ? ANOM.name : 'anomaly model'} most unusual: ${ap.map(d => `${short(d.dma_id)} ${p3(d.details.anomaly_percentile)}`).join(', ')} (percentile vs normal days)` });
    if (sp) ev.push({ cls: sp.status !== 'ok' ? 'warn' : 'flow', t: `widest member spread: ${short(sp.dma_id)} ${p3(sp.details.member_spread)}` });
  } else if (i === 3) {
    const rules = new Map(); (Q.items || []).forEach(it => (it.rules_fired || []).forEach(r => { if (!rules.has(r.id)) rules.set(r.id, { name: r.name, d: [] }); rules.get(r.id).d.push(short(it.dma_id)); }));
    rules.forEach((r, id) => ev.push({ t: `${id} ${r.name} → ${r.d.join(', ')}` }));
    (Q.items || []).slice(0, 3).forEach(it => ev.push({ cls: 'brand', t: `#${it.rank} ${short(it.dma_id)} · priority ${p2(it.priority)} · ${it.confidence_band}${it.review_required ? ' · review' : ''}` }));
  } else {
    (cp.assignments || []).forEach(a => ev.push({ cls: 'ops', t: `suggest ${a.crew_id} → ${short(a.dma_id)} (job ${a.job_no})` }));
    (cp.unassigned || []).forEach(u => ev.push({ cls: 'warn', t: `${short(u.dma_id)} unassigned: needs ${lab(u.needs)}` }));
    ev.push({ t: `${num((cp.excluded || []).length)} DMAs held back · a coordinator decides` });
  }
  return ev;
}
function tickLog() {
  const evs = SIM.events || [], cap = Math.min(9, evs.length);
  const k = REDUCED ? cap : clamp(Math.floor(SIM.p / 0.36) + 1, 0, cap);
  if (k === SIM.evShown) return;
  const log = $('#evlog'); if (!log) return;
  if (SIM.evShown < 0 || k < SIM.evShown) { log.innerHTML = ''; SIM.evShown = 0; }
  for (let i = SIM.evShown; i < k; i++) log.insertAdjacentHTML('beforeend', `<li class="${evs[i].cls || ''}">${esc(evs[i].t)}</li>`);
  while (log.children.length > 3) log.firstElementChild.remove();
  SIM.evShown = k;
}
function renderCaption() {
  const c = $('#caption'); c.className = 'caption st-' + SIM.stage; c.innerHTML = captionHTML(SIM.stage);
  c.setAttribute('aria-live', SIM.playing ? 'off' : 'polite');   // autoplay narrates silently; stepping by hand is announced
}
function updateCounters() {
  const sp = $('#stepper .step.active .sp'); if (sp) sp.style.width = (SIM.t * 100).toFixed(1) + '%';
  tickLog();
}
// narration states final values straight away (no count-up inside sentences)
const cnt = (v, d = 0) => `<b>${has(v) ? num(v, d) : NA}</b>`;
function replayNote() {
  if (!st.replay || !SIM.replay) return '';
  return `<span class="replay">replaying ${esc(cur === 'BC' ? 'B + C' : cur)}</span>`;
}
function captionHTML(s) {
  const t = st.summary.totals || {}, inv = S.intercept_invalid || {}, Q = st.queue, R = st.roles;
  const g = STAGES[s]; let body = '';
  if (s === 0) {
    const ent = Object.fromEntries((st.summary.entities || []).map(e => [e.entity, e]));
    const live = (st.sensors || []).filter(x => x.feed_status === 'live').length;
    body = `${cnt(t.accepted)} rows arrive from ${cnt(t.source_types)} source types in ${cnt(t.batches)} batches: ${cnt(t.generated_metric_rows)} generated history rows (hollow) and ${cnt(t.starter_metric_rows)} organizer metric rows (solid), ${cnt(ent.citizen_reports && ent.citizen_reports.rows)} citizen reports, ${cnt(ent.work_orders && ent.work_orders.rows)} work orders, ${cnt(ent.pressure_events && ent.pressure_events.rows)} pressure events; ${cnt(live)} of ${num((st.sensors || []).length)} pressure feeds live.`;
    if (st.replay) { const bs = (st.replay.results || []).flatMap(r => r.batches || []); body += ` Replay adds ${cnt(bs.reduce((a, b) => a + (b.accepted || 0), 0))} rows from ${esc([...new Set(bs.map(b => String(b.filename).replace(/ \(.*\)$/, '')))].join(', '))}.`; }
  } else if (s === 1) {
    const codes = [...new Set((inv.rejections || []).flatMap(r => (r.reasons || []).map(x => x.code)))];
    const qsum = Object.values(st.summary.quirks || {}).reduce((a, b) => a + b, 0);
    body = `Each row is checked against JSON-Schema and the DMA reference list. ${esc(inv.filename)}: ${cnt(inv.accepted)} accepted, <span class="cr">${cnt(inv.rejected)} rejected</span> with ${cnt(codes.length)} distinct codes. <span class="cw">${cnt(t.ground_truth_quarantined)} ground_truth tags</span> diverted to a validation-only store; ${cnt(qsum)} documented quirks coerced.`;
    if (Q.degraded && Q.degraded.active) body += ` <span class="cw">Ingest degraded: ${esc((Q.degraded.stale_feeds || []).map(f => `${f.sensor_id} ${f.feed_status}`).join(', '))}.</span>`;
  } else if (s === 2) {
    const top = k => { const ds = Object.values((R[k] && R[k].dmas) || {}).sort((a, b) => (b.score || 0) - (a.score || 0))[0]; return ds && ds.score > 0 ? ` → ${esc(short(ds.dma_id))} ${esc(lab(ds.finding))} ${p2(ds.score)}` : ''; };
    const mods = [];
    if (PAT) {
      const M = PAT.metrics || {}, v1 = PAT.replaced || {}, sh = Object.keys(M).filter(k => k.startsWith('shifted')), f1 = k => p2(M[k] && M[k].macro_f1);
      mods.push(`${esc(PAT.name)} macro-F1 <b>${f1('test')}</b> test, <b>${sh.map(f1).join('</b>/<b>')}</b> shifted ${esc(sh.map(k => k.replace('shifted_', '')).join('/'))}${v1.name ? ` (${esc(v1.name)} was ${p2(v1.test_macro_f1)}, ${sh.map(k => p2(v1[k + '_macro_f1'])).join('/')})` : ''}`);
    }
    if (ANOM) mods.push(`${esc(ANOM.name)} (${esc(anomChosen())}) AUROC <b>${p3((((ANOM.metrics || {}).test || {}).ensemble_chosen || {}).auroc)}</b> test`);
    body = ROLE_KEYS.filter(k => R[k]).map(k => `${esc(R[k].title)} <b>${ms(R[k].latency_ms)}</b>${top(k)}`).join(' · ') + '.' + (mods.length ? ' ' + mods.join('; ') + '.' : '');
  } else if (s === 3) {
    const items = Q.items || [], top = items[0] || {};
    const rules = [...new Set(items.flatMap(i => (i.rules_fired || []).map(r => r.id)))];
    const dmas = items.filter(i => (i.rules_fired || []).length).length, rev = items.filter(i => i.review_required).length;
    body = `${esc(Q.policy_version)} fires <b>${esc(rules.join(', ') || 'no rules')}</b> on ${cnt(dmas)} DMAs. #1 ${esc(top.name)} (${esc(short(top.dma_id))}) priority <b>${p2(top.priority)}</b>, ${esc(top.confidence_band)} confidence: ${esc(top.pattern_label)}. ${cnt(rev)} flagged for human review.`;
  } else {
    const cp = Q.crew_plan || {}, a = cp.assignments || [];
    // held-back DMAs summarised per reason (review / no crew needed / unassigned), each naming its DMAs
    const ex = cp.excluded || [], un = cp.unassigned || [], ids = l => l.map(x => esc(short(x.dma_id))).join(', ');
    const rev = ex.filter(x => /^review required/.test(x.reason)), rest = ex.filter(x => !/^review required/.test(x.reason));
    const held = [rev.length && `${cnt(rev.length)} need review (${ids(rev)})`, rest.length && `${cnt(rest.length)} need no crew for their next step`, un.length && `${cnt(un.length)} unassigned: ${esc(un[0].reason)} (${ids(un)})`].filter(Boolean).join('; ');
    body = (a.length ? `Hungarian assignment over on-shift crews: ${a.map(x => `<b>${esc(x.crew_id)}</b> → ${esc(short(x.dma_id))} (job ${esc(x.job_no)})`).join(', ')}.` : 'No crew suggestion this cycle.') + (held ? ` Held back: ${held}.` : '') + ` ${esc(cp.note)}`;
  }
  return `${replayNote()}<span class="cap-stage">${s + 1} · ${g.name}</span>${body}`;
}

/* ── header, rail, brief, degraded ───────────────────────────────── */
const SCN_ORDER = ['baseline', 'A', 'B', 'C', 'D', 'E', 'BC'].filter(id => STATES[id]);
const scnTitle = id => id === 'baseline' ? 'Baseline' : id === 'BC' ? 'B + C' : (CATALOG[id] ? CATALOG[id].title : id);
function renderRail() {
  const rail = $('#rail');
  if (rail.children.length) { $$('.scn', rail).forEach(b => b.setAttribute('aria-pressed', String(b.dataset.scn === cur))); return; }   // in place: focus stays put
  rail.innerHTML = SCN_ORDER.map(id => {
    const c = CATALOG[id]; const k = id === 'baseline' ? '◎' : id === 'BC' ? 'B+C' : id;
    const t = id === 'BC' ? ['B', 'C'].map(scnTitle).join(' + ') : scnTitle(id);
    return `<button class="scn" type="button" data-scn="${id}" aria-pressed="${id === cur}" style="--sc:${SCN_COLOR[id] || 'var(--accent)'}"><span class="scn-k${k.length > 1 ? ' wide' : ''}">${esc(k)}</span>${esc(t)}${c && c.demo_pick ? '<span class="pick">demo</span>' : ''}</button>`;
  }).join('');
  $$('#rail .scn').forEach(b => b.onclick = () => setScenario(b.dataset.scn));
}
function renderBrief() {
  const el = $('#brief');
  if (cur === 'baseline') {
    const t = st.summary.totals;
    el.innerHTML = `<span class="b-title">Baseline <em>no overlay</em></span><p><b>Condition</b>The organizers' starter Data_Pack with ${num(t.generated_metric_rows)} labelled generated history rows; clock basis: ${esc(st.clock.basis)}.</p><p><b class="exp">Pick a scenario</b>Each one replays its organizer files through the same gate, roles and policy, and the queue re-ranks with Δ vs this baseline.</p>`;
  } else {
    const ids = cur === 'BC' ? ['B', 'C'] : [cur];
    el.innerHTML = `<span class="b-title">${esc(scnTitle(cur))} <em>${esc(ids.map(i => (CATALOG[i] && CATALOG[i].files || []).join(', ')).join(' · '))}</em></span><p><b>Condition</b>${esc(ids.map(i => CATALOG[i] && CATALOG[i].condition).filter(Boolean).join(' '))}</p><p><b class="exp">Expected</b>${esc(ids.map(i => CATALOG[i] && CATALOG[i].expected).filter(Boolean).join(' '))}</p>`;
  }
  const d = st.queue.degraded || {}, dg = $('#degraded');
  dg.hidden = !d.active;
  dg.innerHTML = d.active ? `<strong>${icon('radio')} Degraded ingest</strong><ul>${(d.notes || []).map(n => `<li title="${esc(n)}">${esc(n)}</li>`).join('')}</ul>` : '';
}
function renderPills() {
  $('#pill-clock').textContent = st.clock.local || NA;
  $('#pill-clock').parentElement.title = `Platform clock (${st.clock.basis || ''})`;
  $('#pill-policy').textContent = st.queue.policy_version || NA;
  $('#pill-ranker').textContent = st.queue.ranker || NA;
  const src = S.source || {};
  $('#foot-gen').textContent = `snapshot generated ${fmtTs(S.generated_at)}${src.branch || src.commit ? ` · computed from ${src.branch || NA} @ ${src.commit || NA}` : ''}`;
}

/* ── filters & search ────────────────────────────────────────────── */
function renderFilterOptions() {
  $('#filter').innerHTML = `<option value="">All stages</option>` + STAGES.map((g, i) => `<option value="stage:${i}">${i + 1} · ${g.name}</option>`).join('') +
    `<optgroup label="DMA">` + DMAS.map(d => `<option value="dma:${esc(d.dma_id)}">${esc(short(d.dma_id))} · ${esc(d.name)}</option>`).join('') + `</optgroup>`;
}
function matchFn() {
  const q = query.normalize('NFC').trim().toLowerCase();
  if (!q && !filter) return null;
  return n => {
    if (filter.startsWith('stage:') && n.stage !== +filter.slice(6)) return false;
    if (filter.startsWith('dma:')) { const d = filter.slice(4); if (!(n.hub || n.dmas.includes(d))) return false; }
    return !q || n.search.includes(q);
  };
}
A.matchFn = matchFn;
function applyFilter() {
  const fn = matchFn();
  const vis = new Set(graph.nodes.filter(n => !fn || fn(n)).map(n => n.id));
  const ecount = graph.edges.filter(e => vis.has(e.a) && vis.has(e.b)).length;
  $('#count-nodes').textContent = `${vis.size} ${vis.size === 1 ? 'node' : 'nodes'}`;
  $('#count-edges').textContent = `${ecount} ${ecount === 1 ? 'edge' : 'edges'}`;
  $('#count-extra').textContent = fn ? ` · of ${graph.nodes.length}` : '';
  $('#no-results').hidden = vis.size > 0;
  if (flow) flow.setFilter(fn ? vis : null);
  if (net) net.setFilter(fn ? (n => vis.has(n.id)) : null);
  if (view === 'directory') renderDirectory(vis);
  if (net && view === 'network' && fn && vis.size && vis.size <= 24) net.focus([...vis]);
  if (fn) announce(`${vis.size} nodes match.`);
}

/* ── directory ───────────────────────────────────────────────────── */
function cardButton(n, cls) {
  return `<button type="button" class="${cls} k-${n.kind} f-${n.fam} st-${n.stage}${n.hub ? ' is-hub' : ''}${selected === n.id ? ' selected' : ''}" data-node="${esc(n.id)}" aria-label="${esc(STAGES[n.stage].name)}: ${esc(typeName(n))}, ${esc(n.title)} (${esc(n.sub)})" aria-pressed="${selected === n.id}">${cardInner(n, st)}</button>`;
}
A.cardButton = cardButton;
function renderDirectory(vis) {
  const fn = matchFn(); vis = vis || new Set(graph.nodes.filter(n => !fn || fn(n)).map(n => n.id));
  $('#directory').innerHTML = STAGES.map((g, i) => {
    const ns = graph.nodes.filter(n => n.stage === i && vis.has(n.id));
    if (!ns.length) return '';
    return `<section class="dsec st-${i}"><h3><span class="n">${i + 1}</span>${g.name}<span class="cnt">${ns.length}</span><span class="d">${g.sub}</span></h3><div class="dgrid">${ns.map(n => cardButton(n, 'dcard')).join('')}</div></section>`;
  }).join('');
}

/* ── detail panel ────────────────────────────────────────────────── */
const sec = (title, body, right = '') => body ? `<div class="d-sec"><h4><span>${title}</span>${right ? `<span>${right}</span>` : ''}</h4>${body}</div>` : '';
const kv = pairs => `<dl class="kv">${pairs.filter(p => p).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;
const linkrow = (id, label, meta = '', fam = '') => { const n = graph.by.get(id); return `<button type="button" class="linkrow f-${fam || (n && n.fam) || 'brand'}" data-node="${esc(id)}"><span class="ico">${icon((n && n.icon) || 'hex')}</span><span class="lt${isBn(label) ? ' bn-t' : ''}">${esc(label)}</span><span class="lm">${meta}</span></button>`; };
const bul = arr => arr && arr.length ? `<ul class="bul">${arr.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '';
const evList = ev => ev && ev.length ? `<ul class="evl">${ev.map(e => `<li><span class="k ${esc(e.kind)}">${esc(e.kind)}</span><span>${esc(e.label)}: <span class="v">${has(e.value) ? esc(typeof e.value === 'number' ? num(e.value, Math.abs(e.value) < 10 ? 3 : 1) : e.value) : NA}${e.unit ? ' ' + esc(e.unit) : ''}${has(e.baseline) ? ` (baseline ${esc(typeof e.baseline === 'number' ? num(e.baseline, Math.abs(e.baseline) < 10 ? 3 : 1) : e.baseline)})` : ''}</span></span></li>`).join('')}</ul>` : '';
// temporal envelope extras from pattern_v2 / anomaly_v2 (only the fields this DMA has)
const setTxt = s => s && s.length ? `{${s.map(lab).join(', ')}}` : NA;
function tempLine(x) {
  const d = (x && x.details) || {};
  return [d.conformal_set && `${covLab()}set ${setTxt(d.conformal_set)}`, has(d.member_spread) && `spread ${p3(d.member_spread)}`, has(d.anomaly_percentile) && `anomaly ${p3(d.anomaly_percentile)}`].filter(Boolean).join(' · ');
}
function tempBlock(x) {
  const d = (x && x.details) || {}, f = x && x.finding, mem = Object.entries(d.members || {}), cf = Object.entries(d.confidence_factors || {});
  const chips = (d.conformal_set ? `<span class="chip f-flow" title="conformal prediction set">${esc(covLab())}set ${esc(setTxt(d.conformal_set))}</span>` : '') +
    (has(d.member_spread) ? `<span class="chip">member spread ${p3(d.member_spread)}</span>` : '') +
    (has(d.anomaly_percentile) ? `<span class="chip" title="${esc(ANOM ? ANOM.name : '')}: more unusual than this share of normal days">anomaly percentile ${p3(d.anomaly_percentile)}</span>` : '');
  const bars = f && mem.length ? `<div class="tmem"><span class="muted mono">P(${esc(lab(f))}) per ensemble member</span>${mem.map(([k, p]) => `<div class="hyp"><span class="mono">${esc(k)}</span><span class="mbar f-flow"><i style="width:${clamp(((p || {})[f] || 0) * 100, 0, 100)}%"></i></span><b>${p3((p || {})[f])}</b></div>`).join('')}</div>` : '';
  const cfs = cf.length ? `<p class="muted mono tcf">confidence factors: ${cf.map(([k, v]) => `${esc(k)} ${p2(v)}`).join(' · ')}</p>` : '';
  return chips || bars || cfs ? `<div class="tblock">${chips ? `<div class="featchips">${chips}</div>` : ''}${bars}${cfs}</div>` : '';
}
// organizer tags vs the live pattern model; misses are spelled out, not hidden
function tagCheck(ot) {
  const rows = ot.rows || [], day = r => `${short(r.dma_id)} ${String(r.ts).slice(5, 10)}`;
  const miss = rows.filter(r => !r.correct).map(r => `<p class="note">${esc(day(r))} · <b>${esc(r.tag)}</b>: expected ${esc(lab(r.expected))}, ${esc(tagModel())} predicted ${esc(lab(r.predicted))} at ${p2((r.probs || {})[r.predicted])} (${esc(lab(r.expected))} ${p2((r.probs || {})[r.expected])})${has(r.in_set) ? `; ${esc(lab(r.expected))} is ${r.in_set ? 'inside' : 'outside'} the ${esc(covLab())}conformal set ${esc(setTxt(r.conformal_set))}` : ''}.</p>`).join('');
  const mark = v => has(v) ? `<td class="${v ? 'ok' : 'bad'}">${v ? '✓' : '✗'}</td>` : '<td></td>';
  return `<table class="tbl"><tr><th>DMA · day</th><th>tag</th><th>predicted</th><th>top-1</th><th>in ${esc(covLab())}set</th></tr>${rows.map(r => `<tr${r.correct ? '' : ' class="miss"'} title="${esc(covLab())}set ${esc(setTxt(r.conformal_set))}"><td>${esc(day(r))}</td><td>${esc(r.tag).replace(/_/g, '_<wbr>')}</td><td>${esc(lab(r.predicted))}</td>${mark(r.correct)}${mark(r.in_set)}</tr>`).join('')}</table>${miss}<p class="note">${esc(ot.note)}</p>`;
}
function connections(id) {
  const ins = graph.edges.filter(e => e.b === id), outs = graph.edges.filter(e => e.a === id);
  const row = (e, other) => { const n = graph.by.get(other); return n ? linkrow(other, n.title, `${esc(e.kind)} · ${STAGES[e.stage].name}`) : ''; };
  const all = [...ins.map(e => row(e, e.a)), ...outs.map(e => row(e, e.b))];
  return all.length ? sec('Connected', all.slice(0, 14).join('') + (all.length > 14 ? `<p class="muted">+${all.length - 14} more edges</p>` : ''), `${all.length} edges`) : '';
}
function head(n, extra = {}) {
  return `<div class="d-top st-${n.stage}"><span class="d-eyebrow"><span class="sdot"></span>${STAGES[n.stage].name} · ${esc(extra.entity || n.kind)}</span><button class="icon-button" id="close-detail" type="button" aria-label="Close details (Escape)" title="Close (Esc)">${icon('close')}</button></div>
  <div class="d-head f-${n.fam}"><span class="ico">${icon(n.icon)}</span><div><h2${n.bn || isBn(extra.title || n.title) ? ' class="bn" lang="bn"' : ''}>${esc(extra.title || n.title)}</h2><div class="d-sub">${esc(extra.sub || n.sub)}</div></div></div>`;
}
function detailDMA(n) {
  const it = n.ref, id = it.dma_id, d = DMA_BY[id] || {};
  const cp = st.queue.crew_plan || {};
  const asg = (cp.assignments || []).filter(a => a.dma_id === id), un = (cp.unassigned || []).find(a => a.dma_id === id), ex = (cp.excluded || []).find(a => a.dma_id === id);
  const b = baseRank[id];
  let h = head(n, { entity: 'DMA verdict' });
  h += `<div class="d-chips"><span class="chip solid f-${n.fam}">rank #${esc(it.rank)}</span><span class="chip">priority ${p3(it.priority)}</span><span class="band band-${esc(it.confidence_band)}">${esc(it.confidence_band)} · ${p2(it.confidence)}</span>${it.review_required ? '<span class="review">review required</span>' : ''}${it.frozen && it.frozen.is_frozen ? '<span class="frozen">frozen</span>' : ''}${cur !== 'baseline' && has(b) ? deltaChip(it) + `<span class="chip">baseline #${b}</span>` : ''}</div>`;
  h += `<div class="next"><b>${esc(it.next_step && it.next_step.label)}</b><p>${esc(it.next_step && it.next_step.why)}</p></div>`;
  h += sec('Pattern', `<p><b>${esc(it.pattern_label)}</b> <span class="muted mono">(${esc(it.pattern)})</span></p>` + (it.frozen && it.frozen.is_frozen ? `<p class="note">Frozen since ${esc(fmtTs(it.frozen.since))}: ${esc(it.frozen.reason)}</p>` : ''));
  h += sec('Priority composition', (it.factors || []).map(f => `<div class="factor"><div class="fl"><span><i class="k-${esc(f.key)}" style="display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:6px"></i>${esc(f.label)}</span><span>${p2(f.value)} × ${p2(f.weight)} = ${p3(f.contribution)}</span></div><div class="mbar"><i class="k-${esc(f.key)}" style="width:${clamp(f.value * 100, 0, 100)}%"></i></div><div class="why">${esc(f.why)}</div></div>`).join('') + `<p class="muted mono" style="font-size:11px">raw ${p3(it.priority_raw)} → priority ${p3(it.priority)} after confidence</p>`, stackBar(it));
  h += sec('Night flow · 60 generated days + organizer rows', `<div>${spark(st, id, 362, 78, { big: true, pad: 5 })}</div><div class="legend-mini"><span><span class="lg lg-gen"></span> generated</span><span><span class="lg lg-org"></span> organizer</span><span>○ scenario row</span></div>`);
  h += sec('Hypotheses', (it.hypotheses || []).map(x => `<div class="hyp"><span>${esc(x.label)}</span><span class="mbar f-${PATTERN_FAM[x.key] || 'brand'}"><i style="width:${clamp(x.weight * 100, 0, 100)}%"></i></span><b>${p3(x.weight)}</b></div>`).join(''));
  h += sec('Rules fired', (it.rules_fired || []).map(r => `<div class="rulebox f-${RULE_FAM[r.id] || 'brand'}"><div class="rh"><span class="rid">${esc(r.id)}</span>${esc(r.name)}</div><div class="re">${esc(r.effect)}</div><div class="rd">${esc(r.detail)}</div></div>`).join('') || '<p class="muted">No rule fired for this DMA.</p>');
  h += sec('What each role saw', ROLE_KEYS.map(k => { const r = (it.roles || {})[k]; if (!r) return ''; const full = st.roles[k] && st.roles[k].dmas && st.roles[k].dmas[id]; return `<div class="rolerow f-${ROLE_FAM[k]}"><div class="rh"><span class="ico" style="width:20px;height:20px">${icon(ROLE_ICON[k])}</span>${esc(st.roles[k] ? st.roles[k].title : k)}<span class="sc">${p2(r.score)}</span></div><div class="mbar"><i style="width:${clamp((r.score || 0) * 100, 0, 100)}%"></i></div><div class="conf">confidence ${p2(r.confidence)} · ${esc(lab(r.finding))} · ${esc(r.status)}</div><p>${esc(r.summary)}</p>${k === 'temporal' ? tempBlock(full) : ''}${full && full.evidence && full.evidence.length ? `<details class="ev"><summary>Evidence (${full.evidence.length})</summary>${evList(full.evidence)}${bul(full.caveats)}</details>` : ''}</div>`; }).join(''));
  h += sec('Disagreements', bul(it.disagreements)) + sec('Review reasons', bul(it.review_reasons)) + sec('Caveats', bul(it.caveats));
  const crewTxt = asg.length ? asg.map(a => linkrow('crew:' + a.crew_id, `${a.crew_name} · job ${a.job_no}`, `cost ${p3(a.cost)}`) + `<p class="muted" style="font-size:12px">${esc(a.reason)}</p>`).join('') : un ? `<p>${esc(un.reason)}</p>` : ex ? `<p>Excluded: ${esc(ex.reason)}</p>` : `<p class="muted">${NA}</p>`;
  h += sec('Crew suggestion', crewTxt + (it.crew_suggestion ? `<p>${esc(typeof it.crew_suggestion === 'string' ? it.crew_suggestion : JSON.stringify(it.crew_suggestion))}</p>` : ''));
  h += sec('Human decisions', bul(it.human_decisions));
  h += sec('Where', `<div class="dmap">${mapSVG(st, { w: 360, h: 210, highlight: id, big: true, fluid: true })}<div class="maplegend"><span><i></i>organizer polygon</span><span><i class="g"></i>generated square</span><span>dot ∝ priority</span>${A.mapGrown ? "<span>boundaries enlarged to stay visible</span>" : ""}</div></div>` + kv([['population', num(d.population_est)], ['pipe length', num(d.pipe_km_est, 1) + ' km'], ['boundary', d.boundary && d.boundary.generated ? 'generated (not mapped by organizers)' : 'organizer polygon'], ['critical sites', esc((d.critical_sites || []).map(c => `${c.name} (${c.site_type})`).join('; ') || 'none')]]));
  return h + connections(n.id);
}
function detailRole(n) {
  const r = n.ref, k = n.role;
  let h = head(n, { entity: 'intelligence role' });
  h += `<div class="d-chips"><span class="status-badge ${r.status === 'ok' ? '' : r.status === 'degraded' ? 'degraded' : 'down'}">${esc(r.status)}</span><span class="chip f-${n.fam}">v${esc(r.version)}</span><span class="chip f-${n.fam}"><span class="pulse f-${n.fam}" style="--pd:${pulseDur(r.latency_ms)}s"></span>latency ${ms(r.latency_ms)}</span></div>`;
  if (r.error) h += `<p class="note">${esc(r.error)}</p>`;
  h += sec('Techniques', `<div class="featchips">${(r.techniques || []).map(t => `<span class="chip f-${n.fam}">${esc(t)}</span>`).join('')}</div>`);
  const ds = Object.values(r.dmas || {}).sort((a, b) => (b.score || 0) - (a.score || 0));
  const tl = d => k === 'temporal' && tempLine(d) ? `<span class="muted mono" style="display:block;font-size:10px;margin-top:3px;overflow:hidden;text-overflow:ellipsis">${esc(tempLine(d))}</span>` : '';
  h += sec('Per-DMA score · confidence', ds.map(d => `<button type="button" class="linkrow f-${n.fam}" data-node="dma:${esc(d.dma_id)}"><span class="lt"><b class="mono">${esc(short(d.dma_id))}</b> ${esc(lab(d.finding))}<span class="mbar" style="margin-top:4px;display:block"><i style="width:${clamp((d.score || 0) * 100, 0, 100)}%"></i></span>${tl(d)}</span><span class="lm">${p2(d.score)} · c ${p2(d.confidence)}</span></button>`).join(''));
  h += sec('Findings', ds.filter(d => (d.score || 0) > 0 || d.status !== 'ok').map(d => `<div class="rolerow f-${n.fam}"><div class="rh">${esc(DMA_BY[d.dma_id] ? DMA_BY[d.dma_id].name : d.dma_id)}<span class="sc">${p2(d.score)}</span></div><p>${esc(d.summary)}</p>${k === 'temporal' ? tempBlock(d) : ''}${d.evidence && d.evidence.length ? `<details class="ev"><summary>Evidence (${d.evidence.length})</summary>${evList(d.evidence)}${bul(d.caveats)}</details>` : ''}</div>`).join('') || '<p class="muted">No DMA scored above zero.</p>');
  const x = r.extra || {};
  if (k === 'temporal') {
    h += sec('Models', (PAT ? linkrow('model:pattern', `${PAT.name} · ${(PAT.members || []).length}-model ${lab(PAT.combiner)} ensemble`, 'classifier') : '') + (ANOM ? linkrow('model:anomaly', `${ANOM.name} · ${anomChosen()} chosen`, 'anomaly') : ''));
    const rp = x.row_predictions || [];
    h += sec(`${esc((x.model && x.model.name) || 'Pattern model')} on organizer rows`, `<table class="tbl"><tr><th>DMA</th><th>day</th><th>finding</th><th>p</th><th>${esc(covLab())}set</th></tr>${rp.map(p => `<tr><td>${esc(short(p.dma_id))}</td><td>${esc(String(p.ts).slice(5, 10))}${p.obs_kind !== 'daily' ? ' ' + esc(p.obs_kind) : ''}</td><td>${esc(lab(p.finding))}</td><td>${p2(p.probs && p.probs[p.finding])}</td><td>${esc(setTxt(p.conformal_set))}</td></tr>`).join('')}</table>`, `${rp.length} rows`);
  }
  if (k === 'hydraulic' && x.formulas) h += sec('Formulas', kv(Object.entries(x.formulas).map(([a, b]) => [a, esc(b)])));
  if (k === 'impact' && x.weights) h += sec('Weights', kv(Object.entries(x.weights).map(([a, b]) => [a, esc(typeof b === 'object' ? Object.entries(b).map(([p, q]) => `${p} ${q}`).join(' · ') : b)])));
  if (k === 'reports') {
    h += sec('Clusters (virality guard)', `<table class="tbl"><tr><th>cluster</th><th>place</th><th>reports</th><th>eff.</th></tr>${(x.clusters || []).map(c => `<tr><td>${esc(c.cluster_id)}</td><td>${esc(c.place)} · ${esc(lab(c.category))}</td><td>${(c.report_ids || []).length}</td><td>${num(c.effective, 1)}</td></tr>`).join('')}</table>`);
    if (x.dedup_check) h += sec('Dedup check', kv([['explicit links', num(x.dedup_check.explicit_links)], ['inferred links', num(x.dedup_check.inferred_links)], ['recovered', num(x.dedup_check.recovered_by_inference)], ['precision', p3(x.dedup_check.precision)], ['recall', p3(x.dedup_check.recall)]]) + `<p class="note">${esc(x.dedup_check.note)}</p>`);
    h += sec('Needs review', (x.needs_review || []).length ? bul(x.needs_review.map(v => typeof v === 'string' ? v : JSON.stringify(v))) : '<p class="muted">Every report geocoded without ambiguity.</p>');
  }
  return h + connections(n.id);
}
// small "v1 → v2" pair: two bars on a 0–1 scale and both values
const pair = (label, a, b, fam = 'flow') => `<div class="cmp"><span>${esc(label)}</span><span class="cmpb"><span class="mbar" style="--c:var(--muted)"><i style="width:${clamp((a || 0) * 100, 0, 100)}%"></i></span><span class="mbar f-${fam}"><i style="width:${clamp((b || 0) * 100, 0, 100)}%"></i></span></span><b>${has(a) ? p3(a) + ' → ' : ''}${p3(b)}</b></div>`;
const recallOf = (m, c) => m && m.per_class_recall ? m.per_class_recall[c] : m && m.per_class && m.per_class[c] ? m.per_class[c].recall : null;
function detailModel(n) {
  const m = n.ref, M = m.metrics || {}, v1 = m.replaced || {}, splits = Object.keys(M), md = m.members_detail || {};
  const cal = m.calibration || {}, dis = m.disagreement || {}, cf = PAT_RT.conformal || {}, conf = m.conformal || {};
  let h = head(n, { entity: 'pattern classifier' });
  h += `<div class="d-chips"><span class="chip solid f-flow">${esc(m.version || m.name)}</span><span class="chip f-flow">${esc(lab(m.combiner))} · ${esc(m.final_config)}</span><span class="chip">temperature ${p3(m.temperature)}</span>${has(m.coverage_target) ? `<span class="chip">${pct(m.coverage_target)} conformal sets</span>` : ''}${has(m.size_mb) ? `<span class="chip">${num(m.size_mb, 2)} MB</span>` : ''}</div>`;
  if (v1.name) {
    const extra = [['false alarm', 'false_alarm', 'false_alarm_rate', v => pct(v, 2)], ['log loss', 'log_loss', 'log_loss', p3]]
      .flatMap(([lbl, k1, k2, f]) => splits.filter(s => has(v1[`${s}_${k1}`])).map(s => `<tr><td>${esc(lbl)}</td><td>${esc(lab(s))}</td><td>${f(v1[`${s}_${k1}`])}</td><td><b>${f(M[s] && M[s][k2])}</b></td></tr>`)).join('');
    h += sec(`${esc(v1.name)} → ${esc(m.name)} · macro-F1`, splits.map(s => pair(lab(s), v1[`${s}_macro_f1`], M[s].macro_f1)).join('') +
      `<div class="legend-mini"><span><span class="lg" style="border-top:3px solid var(--muted)"></span> ${esc(v1.name)} (replaced)</span><span><span class="lg" style="border-top:3px solid var(--flow)"></span> ${esc(m.name)} (live)</span></div>` +
      (extra ? `<table class="tbl nw" style="margin-top:6px"><tr><th>metric</th><th>split</th><th>${esc(v1.name)}</th><th>${esc(m.name)}</th></tr>${extra}</table>` : ''), 'improvement');
  }
  h += sec('Metrics per split', `<table class="tbl nw"><tr><th>split</th><th>rows</th><th>macro-F1</th><th>acc</th><th>false alarm</th><th>log loss</th></tr>${splits.map(s => `<tr><td>${esc(lab(s))}</td><td>${num(M[s].rows)}</td><td><b>${p3(M[s].macro_f1)}</b></td><td>${p3(M[s].accuracy)}</td><td>${pct(M[s].false_alarm_rate, 2)}</td><td>${p3(M[s].log_loss)}</td></tr>`).join('')}</table>${m.metrics_note ? `<p class="muted" style="font-size:12px">${esc(m.metrics_note)}</p>` : ''}`);
  h += sec('Recall per class', `<table class="tbl nw"><tr><th>class</th>${splits.map(s => `<th>${esc(lab(s))}</th>`).join('')}</tr>${(m.classes || []).map(c => `<tr><td>${esc(lab(c))}</td>${splits.map(s => `<td>${p3(recallOf(M[s], c))}</td>`).join('')}</tr>`).join('')}</table>`);
  h += sec('Ensemble members', (m.members || []).map(k => { const d = md[k] || {}; return `<div class="rolerow f-flow"><div class="rh"><span class="mono">${esc(k)}</span><span class="sc">view ${esc(d.view || (m.views || {})[k])}</span></div><p>${esc(d.family)} · ${num(d.n_features)} features · fit ${num(d.fit_seconds, 1)} s · ${num(d.inference_ms_per_1000_rows, 2)} ms / 1000 rows · ${num(d.size_mb, 2)} MB</p></div>`; }).join(''), `${(m.members || []).length} · ${esc(lab(m.combiner))}`);
  const cs = Object.keys(cal).filter(s => cal[s] && typeof cal[s] === 'object');
  if (cs.length) h += sec('Temperature calibration', `<table class="tbl nw"><tr><th>split</th><th>ECE before → after</th><th>log loss before → after</th></tr>${cs.map(s => `<tr><td>${esc(lab(s))}</td><td>${p3(cal[s].ece_before)} → <b>${p3(cal[s].ece_after)}</b></td><td>${p3(cal[s].log_loss_before)} → <b>${p3(cal[s].log_loss_after)}</b></td></tr>`).join('')}</table>`, `T ${p3(cal.temperature)}`);
  const ks = Object.keys(cf).filter(s => cf[s] && has(cf[s].coverage));
  if (ks.length || conf.method) h += sec('Split-conformal prediction sets', (conf.method ? `<p class="muted" style="font-size:12px">${esc(conf.method)}; runtime uses ${esc(lab(conf.runtime_uses))} thresholds.</p>` : '') + (ks.length ? `<div class="metricgrid">${ks.map(s => `<div class="metric f-flow"><div class="mk">${esc(lab(s))}</div><div class="mv">${p3(cf[s].coverage)}</div><div class="ms">set size ${p3(cf[s].mean_set_size)} · single ${pct(cf[s].singleton_share, 1)}</div></div>`).join('')}</div>` : ''), has(conf.coverage_target) ? `target ${pct(conf.coverage_target)}` : '');
  const dk = Object.keys(dis).filter(s => dis[s] && has(dis[s].error_rate));
  if (dk.length) h += sec('Member disagreement', `<p class="muted" style="font-size:12px">Spread across ${esc((dis.committee || []).join(', '))}. AUROC = how well the spread picks out wrong predictions.</p><table class="tbl nw"><tr><th>split</th><th>error rate</th><th>AUROC spread</th><th>spread right / wrong</th></tr>${dk.map(s => `<tr><td>${esc(lab(s))}</td><td>${pct(dis[s].error_rate, 2)}</td><td>${p3(dis[s].auroc_std)}</td><td>${p3(dis[s].mean_std_correct)} / ${p3(dis[s].mean_std_wrong)}</td></tr>`).join('')}</table>`);
  if (m.latency) h += sec('Latency', kv(Object.entries(m.latency).map(([k, v]) => [lab(k.replace(/_ms$/, '')), ms(v)])));
  h += sec('Classes', `<div class="featchips">${(m.classes || []).map(c => `<span class="chip f-flow">${esc(c)}</span>`).join('')}</div>`, `${(m.classes || []).length}`);
  if ((PAT_RT.features || []).length) h += sec('Base features', `<div class="featchips">${PAT_RT.features.map(c => `<span class="chip">${esc(c)}</span>`).join('')}</div>${PAT_RT.context_features ? `<p class="muted" style="font-size:12px">plus ${esc(PAT_RT.context_features)}</p>` : ''}`, `${PAT_RT.features.length}`);
  const ot = VALIDATION && VALIDATION.organizer_tags;
  if (ot) h += sec(`Organizer-tag check · ${num(ot.correct)}/${num(ot.scored)}${has(ot.in_set) ? ` · ${num(ot.in_set)}/${num(ot.scored)} in set` : ''}`, tagCheck(ot), 'small sample');
  if (ANOM) h += sec('Paired anomaly model', linkrow('model:anomaly', `${ANOM.name} · ${anomChosen()}`, `AUROC ${p3((((ANOM.metrics || {}).test || {}).ensemble_chosen || {}).auroc)}`));
  return h + connections(n.id);
}
function detailAnomaly(n) {
  const a = n.ref, M = a.metrics || {}, splits = Object.keys(M), mem = a.members || {}, T = (st.roles.temporal || {}).dmas || {};
  const C = s => (M[s] || {}).ensemble_chosen || {}, B = s => (M[s] || {}).baseline_iforest_v1 || {};
  let h = head(n, { entity: 'anomaly ensemble' });
  h += `<div class="d-chips"><span class="chip solid f-flow">${esc(a.name)}</span><span class="chip f-flow">chosen ${esc(anomChosen())}</span>${has(a.noise_range) ? `<span class="chip">noise range ×${num(a.noise_range, 1)}</span>` : ''}${has(a.inference_ms_per_1000_rows) ? `<span class="chip">${num(a.inference_ms_per_1000_rows, 2)} ms / 1000 rows</span>` : ''}</div>`;
  h += sec('What it answers', `<p>${esc(a.question)}</p><p class="muted" style="font-size:12px">${esc(a.family)}. Output: ${esc(a.output)}</p>`);
  const apOf = d => ((T[d.dma_id] || {}).details || {}).anomaly_percentile;
  h += sec('This state · percentile vs normal days', DMAS.slice().sort((p, q) => (apOf(q) || 0) - (apOf(p) || 0)).map(d => { const ap = apOf(d); return `<button type="button" class="linkrow f-flow" data-node="dma:${esc(d.dma_id)}"><span class="lt"><b class="mono">${esc(short(d.dma_id))}</b> ${esc(d.name)}<span class="mbar" style="margin-top:4px;display:block"><i style="width:${clamp((ap || 0) * 100, 0, 100)}%"></i></span></span><span class="lm">${p3(ap)}</span></button>`; }).join(''));
  h += sec('AUROC per split', splits.map(s => pair(lab(s), B(s).auroc, C(s).auroc)).join('') + `<div class="legend-mini"><span><span class="lg" style="border-top:3px solid var(--muted)"></span> baseline_iforest_v1</span><span><span class="lg" style="border-top:3px solid var(--flow)"></span> ${esc(a.name)} chosen</span></div>` +
    `<table class="tbl nw" style="margin-top:6px"><tr><th>split</th><th>AP</th><th>false alarm @p99</th><th>recall @p99</th><th>recall @p95</th></tr>${splits.map(s => `<tr><td>${esc(lab(s))}</td><td>${p3(C(s).ap)}</td><td>${pct(C(s).false_alarm_at_p99, 2)}</td><td>${pct(C(s).recall_at_p99, 1)}</td><td>${pct(C(s).recall_at_p95, 1)}</td></tr>`).join('')}</table>${a.metrics_note ? `<p class="muted" style="font-size:12px">${esc(a.metrics_note)}</p>` : ''}`);
  const bc = C('test').auroc_by_class || {};
  h += sec('AUROC by pattern (test)', Object.entries(bc).map(([k, v]) => `<div class="hyp"><span>${esc(lab(k))}</span><span class="mbar f-flow"><i style="width:${clamp(v * 100, 0, 100)}%"></i></span><b>${p3(v)}</b></div>`).join(''));
  h += sec('Members', Object.entries(mem).map(([k, x]) => `<div class="rolerow f-${x.weight > 0 ? 'flow' : 'brand'}${x.weight > 0 ? '' : ' off'}"><div class="rh">${esc(anomName(k))} <span class="muted mono" style="font-weight:400">${esc(k)}</span><span class="sc">weight ${p2(x.weight)}</span></div><div class="mbar"><i style="width:${clamp((x.weight || 0) * 100, 0, 100)}%"></i></div><p>${esc(Object.entries(x.hyperparameters || {}).map(([p, v]) => `${p} ${v}`).join(' · '))} · fit ${num(x.fit_seconds, 2)} s · ${(x.columns || []).length} column${(x.columns || []).length === 1 ? '' : 's'}</p></div>`).join(''), `${(a.chosen_members || []).length} of ${Object.keys(mem).length} chosen`);
  const amb = (C('test').ambiguous_rows || {}).mean_percentile_by_class || {};
  if (Object.keys(amb).length) h += sec('Ambiguous rows · mean percentile (test)', Object.entries(amb).map(([k, v]) => `<div class="hyp"><span>${esc(lab(k))}</span><span class="mbar f-flow"><i style="width:${clamp(v * 100, 0, 100)}%"></i></span><b>${p3(v)}</b></div>`).join(''), `${num((C('test').ambiguous_rows || {}).rows)} rows`);
  h += sec('Columns', `<div class="featchips">${(a.columns || []).map(c => `<span class="chip">${esc(c)}</span>`).join('')}</div>`, `${(a.columns || []).length}`);
  if (PAT) h += sec('Paired classifier', linkrow('model:pattern', `${PAT.name} · ${(PAT.members || []).length}-model ensemble`, `macro-F1 ${p3(((PAT.metrics || {}).test || {}).macro_f1)} test`));
  return h + connections(n.id);
}
function detailReport(n) {
  const r = n.ref, t = n.nlp || {}, g = t.geo || {};
  const cl = ((st.roles.reports && st.roles.reports.extra && st.roles.reports.extra.clusters) || []).find(c => c.cluster_id === t.cluster_id);
  let h = head(n, { entity: 'citizen report', title: r.report_id, sub: `${fmtTs(r.ts)} · ${lab(r.channel)} · ${r.source}` });
  h += `<p class="bigquote"${n.bn ? ' lang="bn"' : ''}>${esc(r.text)}</p>`;
  h += `<div class="d-chips"><span class="chip f-voice">${esc(lab(r.channel))}</span><span class="chip ${t.language_mismatch ? 'f-warn' : 'f-ok'}">language ${esc(r.language)} → ${esc(t.language_detected || NA)}</span><span class="chip">weight ${p2(t.weight)}</span>${r.source !== 'starter' ? `<span class="chip solid f-voice">${esc(r.source)}</span>` : ''}</div>`;
  h += sec('NLP trace', kv([['concepts', esc((t.concepts || []).join(' · ') || NA)], ['canonical', T(t.canonical)], ['category', T(lab(t.category))], ['unknown tokens', esc((t.unknown_tokens || []).join(', ') || 'none')]]));
  h += sec('Geocode', kv([['method', T(g.method)], ['status', T(g.status)], ['place', T(g.place)], ['landmark', T(g.landmark_id)], ['DMA', T(g.dma_id)], ['candidates', esc((g.candidates || []).join(', ') || NA)], ['coordinates', has(r.lat) ? `${num(r.lat, 4)}, ${num(r.lon, 4)}` : 'none supplied']]));
  h += sec('Duplicate handling', kv([['cluster', T(t.cluster_id)], ['duplicate of (source)', T(t.duplicate_of_explicit)], ['duplicate of (inferred)', T(t.duplicate_of_inferred)], ['counted weight', p2(t.weight)]]) + (cl ? `<p class="muted" style="font-size:12px">Cluster ${esc(cl.cluster_id)}: ${(cl.report_ids || []).length} reports at ${esc(cl.place)} count as ${num(cl.effective, 1)} effective independent reports (channels ${esc(Object.entries(cl.channels || {}).map(([a, b]) => `${a} ${b}`).join(', '))}).</p>` : ''));
  return h + connections(n.id);
}
function detailRejected(n) {
  const r = n.ref, inv = S.intercept_invalid || {};
  let h = head(n, { entity: 'rejected row' });
  h += `<div class="d-chips"><span class="chip solid f-crit">row ${esc(r.row_number)}</span><span class="chip">${esc(inv.filename)}</span><span class="chip">${esc(inv.entity)}</span></div>`;
  h += sec('Reasons', (r.reasons || []).map(x => `<div class="rulebox f-crit"><div class="rh"><span class="rid">${esc(x.code)}</span>${esc(x.field)}</div><div class="re">${esc(x.message)}</div></div>`).join(''));
  h += sec('Row preview', `<table class="tbl">${Object.entries(r.row_preview || {}).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${has(v) ? esc(v) : '<span class="muted">empty</span>'}</td></tr>`).join('')}</table>`);
  h += `<p class="note">The organizers' deliberately broken invalid_ingest.csv, replayed on a clean baseline: ${num(inv.accepted)} accepted, ${num(inv.rejected)} rejected. Nothing from it reaches a role.</p>`;
  return h + connections(n.id);
}
function detailGate(n) {
  const sm = st.summary, t = sm.totals || {}, inv = S.intercept_invalid || {};
  let h = head(n, { entity: 'ingest gate' });
  h += `<div class="metricgrid"><div class="metric f-ok"><div class="mk">accepted</div><div class="mv">${num(t.accepted)}</div><div class="ms">${num(t.batches)} batches</div></div><div class="metric f-crit"><div class="mk">rejected</div><div class="mv">${num(inv.rejected)}</div><div class="ms">${esc(inv.filename)}</div></div><div class="metric f-warn"><div class="mk">quarantined</div><div class="mv">${num(t.ground_truth_quarantined)}</div><div class="ms">ground_truth tags</div></div></div>`;
  h += `<div class="d-chips"><span class="chip ${st.global_ingest_status === 'ok' ? 'f-ok' : 'f-warn'}">global ingest ${esc(st.global_ingest_status)}</span><span class="chip">${num(t.source_types)} source types</span><span class="chip">rejected rows in this state ${num(t.rejected_rows)}</span></div>`;
  h += sec('Entities · JSON-Schema checked', `<table class="tbl"><tr><th>entity</th><th>rows</th><th>by source</th><th>rej</th></tr>${(sm.entities || []).map(e => `<tr><td>${esc(e.label)}</td><td>${num(e.rows)}</td><td>${esc(Object.entries(e.by_source || {}).map(([a, b]) => `${a} ${b}`).join(', '))}</td><td>${num(e.rejected)}</td></tr>`).join('')}</table>`);
  h += sec('Documented quirks coerced', Object.entries(sm.quirks || {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<div class="hyp" style="grid-template-columns:1fr 70px 38px"><span>${esc(k)}</span><span class="mbar f-brand"><i style="width:${(Math.log1p(v) / Math.log1p(Math.max(...Object.values(sm.quirks))) * 100).toFixed(0)}%"></i></span><b>${num(v)}</b></div>`).join(''), 'log scale');
  h += sec('Rejected rows', (inv.rejections || []).map(r => linkrow('rej:' + r.row_number, (r.reasons || []).map(x => x.code).join(' + '), `row ${r.row_number}`)).join(''));
  if (st.replay) h += sec('Replayed batches', (st.replay.results || []).flatMap(r => (r.batches || []).map(b => `<div class="rolerow"><div class="rh">${esc(b.filename)}<span class="sc">+${num(b.accepted)}</span></div><p>${esc(b.entity)} · ${num(b.rejected)} rejected · ${esc(Object.entries(b.quirks || {}).map(([a, c]) => `${a} (${c})`).join('; ') || 'no quirks')}</p></div>`)).join(''));
  return h + connections(n.id);
}
function detailWatch(n) {
  const d = st.queue.degraded || {};
  let h = head(n, { entity: 'feed watchdog' });
  h += `<div class="d-chips"><span class="chip ${st.global_ingest_status === 'ok' ? 'f-ok' : 'f-warn'}">global ingest ${esc(st.global_ingest_status)}</span><span class="chip">degraded ${d.active ? 'yes' : 'no'}</span></div>`;
  h += sec('Pressure feeds', (st.sensors || []).map(s => linkrow('sns:' + s.sensor_id, `${s.sensor_id} · ${s.feed_status}`, has(s.silent_minutes) && s.silent_minutes > 0 ? `silent ${num(s.silent_minutes)} min` : short(s.dma_id))).join(''));
  h += sec('Degraded notes', d.notes && d.notes.length ? bul(d.notes) : '<p class="muted">All feeds live; no confidence caps from feed state.</p>');
  return h + connections(n.id);
}
function detailQuirks(n) {
  const q = st.summary.quirks || {}, mx = Math.max(1, ...Object.values(q));
  return head(n, { entity: 'quirks' }) + sec('Coerced at ingest', Object.entries(q).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<div class="hyp" style="grid-template-columns:1fr 70px 38px"><span>${esc(k)}</span><span class="mbar f-brand"><i style="width:${(Math.log1p(v) / Math.log1p(mx) * 100).toFixed(0)}%"></i></span><b>${num(v)}</b></div>`).join(''), 'log scale') + connections(n.id);
}
function detailQuarantine(n) {
  const ot = VALIDATION && VALIDATION.organizer_tags, quirk = Object.keys(st.summary.quirks || {}).find(k => /ground_truth/.test(k));
  let h = head(n, { entity: 'validation-only store' });
  h += `<div class="metricgrid"><div class="metric f-warn"><div class="mk">tags held</div><div class="mv">${num(st.summary.totals.ground_truth_quarantined)}</div><div class="ms">this state</div></div>${ot ? `<div class="metric f-${ot.correct === ot.scored ? 'ok' : 'warn'}"><div class="mk">${esc(tagModel())}</div><div class="mv">${num(ot.correct)}/${num(ot.scored)}</div><div class="ms">top class right</div></div>${has(ot.in_set) ? `<div class="metric f-flow"><div class="mk">${esc(covLab())}set</div><div class="mv">${num(ot.in_set)}/${num(ot.scored)}</div><div class="ms">tag inside the set</div></div>` : ''}` : ''}</div>`;
  if (quirk) h += `<p class="note">Ingest quirk: “${esc(quirk)}” (${num(st.summary.quirks[quirk])}). Ranking never reads these tags.</p>`;
  if (ot) h += sec(`Organizer tags vs ${esc(tagModel())}`, tagCheck(ot), 'baseline validation');
  return h + connections(n.id);
}
function detailFusion(n) {
  const Q = st.queue; let h = head(n, { entity: 'policy' });
  h += `<div class="d-chips"><span class="chip solid f-brand">${esc(Q.policy_version)}</span><span class="chip">ranker ${esc(Q.ranker)}</span>${Q.degraded && Q.degraded.active ? '<span class="chip f-warn">degraded</span>' : ''}</div>`;
  h += sec('Weights', `<div style="display:flex;gap:14px;align-items:center">${donut(Q.weights || {}, 110)}<div>${FACTOR_KEYS.map(k => `<div class="hyp" style="grid-template-columns:110px 40px"><span><i class="k-${k}" style="display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:6px"></i>${k}</span><b>${p2(Q.weights[k])}</b></div>`).join('')}</div></div>`);
  h += sec('Model versions', kv(Object.entries(Q.model_versions || {}).map(([a, b]) => [a, esc(b)])));
  h += sec('Rules fired in this state', graph.nodes.filter(x => x.kind === 'rule').map(r => linkrow(r.id, `${r.ref.id} ${r.ref.name}`, r.ref.dmas.map(short).join(', '))).join('') || '<p class="muted">No rule fired.</p>');
  h += sec('Clock', kv([['platform time', esc(Q.clock && Q.clock.local)], ['basis', esc(Q.clock && Q.clock.basis)]]));
  return h + connections(n.id);
}
function detailRule(n) {
  const r = n.ref; let h = head(n, { entity: 'fusion rule' });
  h += `<div class="d-chips"><span class="chip solid f-${n.fam}">${esc(r.id)}</span><span class="chip">${esc(st.queue.policy_version)}</span></div>`;
  h += sec('Effect', `<p>${esc(r.effect)}</p>`);
  h += sec('Fired on', r.details.map(d => `${linkrow('dma:' + d.dma, DMA_BY[d.dma] ? DMA_BY[d.dma].name : d.dma, short(d.dma))}<p class="muted" style="font-size:12px;margin:-2px 0 8px">${esc(d.detail)}${d.effect !== r.effect ? ' · ' + esc(d.effect) : ''}</p>`).join(''), `${r.dmas.length} DMA${r.dmas.length > 1 ? 's' : ''}`);
  return h + connections(n.id);
}
function detailCrewplan(n) {
  const cp = st.queue.crew_plan || {}; let h = head(n, { entity: 'crew plan' });
  h += `<p class="note">${esc(cp.note)}</p>`;
  h += sec('Method', `<p>${esc(cp.method)}</p>`);
  h += sec('Assignments', (cp.assignments || []).map(a => linkrow('dma:' + a.dma_id, `${a.crew_id} → ${short(a.dma_id)} (job ${a.job_no})`, `cost ${p3(a.cost)}`) + `<p class="muted" style="font-size:12px;margin:-2px 0 8px">${esc(a.reason)}</p>`).join('') || '<p class="muted">No assignment in this state.</p>');
  if ((cp.unassigned || []).length) h += sec('Unassigned', cp.unassigned.map(u => linkrow('dma:' + u.dma_id, `#${u.rank} ${short(u.dma_id)} needs ${lab(u.needs)}`, '') + `<p class="muted" style="font-size:12px;margin:-2px 0 8px">${esc(u.reason)}</p>`).join(''));
  h += sec('Excluded', (cp.excluded || []).map(e => linkrow('dma:' + e.dma_id, `${short(e.dma_id)}: ${e.reason}`, '')).join(''));
  h += sec('Crews', (cp.crews || []).map(c => linkrow('crew:' + c.crew_id, `${c.crew_name}`, `${lab(c.status)} · ${c.assigned}/${c.capacity}`)).join(''));
  return h + connections(n.id);
}
function detailCrew(n) {
  const c = n.ref, rawc = ((st.raw && st.raw.crews) || []).find(x => x.crew_id === c.crew_id) || {};
  let h = head(n, { entity: 'crew' });
  h += `<div class="d-chips"><span class="chip ${c.on_shift ? 'f-ok' : 'f-crit'}">${c.on_shift ? 'on shift' : 'off shift'}</span><span class="chip f-ops">${esc(lab(c.status))}</span><span class="chip">${num(c.assigned)}/${num(c.capacity)} jobs</span></div>`;
  h += sec('Roster', kv([['type', esc(lab(c.crew_type))], ['shift', T(rawc.shift)], ['shift start', esc(fmtTs(c.shift_start))], ['shift end', esc(fmtTs(c.shift_end))], ['base zone', T(rawc.base_zone_code)], ['assignee role', T(rawc.assignee_role)]]));
  h += sec('Suggested assignments', (n.asg || []).map(a => linkrow('dma:' + a.dma_id, `${short(a.dma_id)} · job ${a.job_no}`, `cost ${p3(a.cost)}`) + `<p class="muted" style="font-size:12px;margin:-2px 0 8px">${esc(a.reason)}</p>`).join('') || '<p class="muted">None in this state.</p>');
  return h + connections(n.id);
}
function detailSimple(n) {
  const r = n.ref; let h = head(n, { entity: { wo: 'work order', pe: 'pressure event', sensor: 'pressure feed', site: 'critical site', landmark: 'gazetteer landmark' }[n.kind] || n.kind });
  if (n.kind === 'sensor') {
    const c = r.feed_status === 'live' ? 'ok' : r.feed_status === 'stale' ? 'warn' : 'crit';
    h += `<div class="d-chips"><span class="chip solid f-${c}">${esc(r.feed_status)}</span>${has(r.silent_minutes) ? `<span class="chip">silent ${num(r.silent_minutes)} min</span>` : ''}</div>`;
    const sf = ((st.queue.degraded || {}).stale_feeds || []).find(f => f.sensor_id === r.sensor_id);
    if (sf) h += `<p class="note">${esc(((st.queue.degraded || {}).notes || []).find(x => x.includes(r.sensor_id)) || '')}</p>`;
  }
  if (n.kind === 'landmark') h += sec('Aliases', `<div class="featchips">${String(r.aliases || '').split('|').map(a => `<span class="chip f-voice"${isBn(a) ? ' lang="bn" style="font-family:var(--f-bn);font-size:12px"' : ''}>${esc(a)}</span>`).join('')}</div>`);
  h += sec('Record', kv(Object.entries(r).filter(([k]) => !['batch_id'].includes(k)).map(([k, v]) => [k, has(v) ? esc(typeof v === 'number' ? v : String(v)) : `<span class="muted">${k === 'ts_end' ? 'ongoing' : 'empty'}</span>`])));
  if (n.kind === 'wo') { const au = (st.work_order_audit || []).filter(a => a.wo_id === r.wo_id); if (au.length) h += sec('Audit', au.map(a => `<div class="rolerow f-ok"><div class="rh">${esc(fmtTs(a.at))}<span class="sc">${esc(a.resolution_code)}</span></div><p>${esc(Object.entries(a.changes || {}).map(([k, v]) => `${k}: ${has(v.old) ? v.old : 'empty'} → ${has(v.new) ? v.new : 'empty'}`).join(' · '))}</p><p>${esc(a.notes)}</p></div>`).join('')); }
  return h + connections(n.id);
}
function detailFeed(n) {
  const d = n.ref, rows = metricRows(st, d.dma_id), g = rows.filter(r => r.gen), o = rows.filter(r => !r.gen);
  const tx = (st.roles.temporal && st.roles.temporal.extra) || {}, preds = (tx.row_predictions || []).filter(p => p.dma_id === d.dma_id);
  const tr = st.roles.temporal && st.roles.temporal.dmas && st.roles.temporal.dmas[d.dma_id];
  let h = head(n, { entity: 'DMA metric feed' });
  h += `<div class="d-chips"><span class="chip f-flow">${num(rows.length)} rows</span><span class="chip" style="--c:var(--gen)">${num(g.length)} generated</span><span class="chip" style="--c:var(--starter)">${num(o.length)} organizer</span></div>`;
  h += sec('Night flow (kL/h)', `${spark(st, d.dma_id, 362, 86, { big: true, pad: 5 })}<div class="legend-mini"><span><span class="lg lg-gen"></span> generated_v1</span><span><span class="lg lg-org"></span> organizer</span><span>○ scenario row</span></div>`);
  h += sec('Organizer and scenario rows', `<table class="tbl"><tr><th>ts</th><th>night</th><th>inflow</th><th>metered</th><th>flags</th></tr>${o.map(r => `<tr><td>${esc(String(r.ts).slice(5, 16).replace('T', ' '))}<br><span class="muted">${esc(r.source)}${r.kind !== 'daily' ? ' · ' + esc(r.kind) : ''}</span></td><td>${num(r.night, 1)}</td><td>${num(r.inflow)}</td><td>${num(r.metered)}</td><td>${esc(r.flags.join(', ') || 'none')}</td></tr>`).join('')}</table>`);
  if (preds.length) h += sec(`${esc((tx.model && tx.model.name) || 'Pattern model')} on these rows`, preds.map(p => `<div class="hyp"><span>${esc(String(p.ts).slice(5, 10))} ${esc(lab(p.finding))}${(p.conformal_set || []).length > 1 ? ` <span class="muted mono">set ${esc(setTxt(p.conformal_set))}</span>` : ''}</span><span class="mbar f-flow"><i style="width:${clamp(((p.probs || {})[p.finding] || 0) * 100, 0, 100)}%"></i></span><b>${p2((p.probs || {})[p.finding])}</b></div>`).join(''));
  if (tr) h += sec('Temporal role reading', `<p>${esc(tr.summary)}</p>${tempBlock(tr)}`);
  return h + connections(n.id);
}
/* flow-only group details (source cards) */
const GROUPS = {
  dma_metrics: { title: 'DMA metrics', fam: 'flow', icon: 'wave', kinds: ['feed'] },
  citizen_reports: { title: 'Citizen reports', fam: 'voice', icon: 'msg', kinds: ['report'] },
  work_orders: { title: 'Work orders', fam: 'ops', icon: 'wrench', kinds: ['wo'] },
  pressure_events: { title: 'Pressure events', fam: 'pressure', icon: 'gauge', kinds: ['pe'] },
  sensors: { title: 'Pressure feeds', fam: 'pressure', icon: 'radio', kinds: ['sensor'] },
  critical_sites: { title: 'Critical sites', fam: 'ops', icon: 'cross', kinds: ['site'] },
  landmark_gazetteer: { title: 'Landmark gazetteer', fam: 'voice', icon: 'pin', kinds: ['landmark'] },
  dma_master: { title: 'DMA master & boundaries', fam: 'flow', icon: 'map', kinds: ['feed'] },
  invalid: { title: 'invalid_ingest.csv', fam: 'crit', icon: 'filex', kinds: ['rejected'] },
};
A.GROUPS = GROUPS;
function detailGroup(key) {
  const g = GROUPS[key]; if (!g) return '';
  const ent = (st.summary.entities || []).find(e => e.entity === key);
  const members = graph.nodes.filter(n => g.kinds.includes(n.kind));
  const fake = { stage: key === 'invalid' ? 1 : 0, fam: g.fam, icon: g.icon, kind: 'source', title: g.title, sub: ent ? `${ent.schema} · ${num(ent.rows)} rows` : key === 'invalid' ? `${(S.intercept_invalid || {}).entity} · organizers' broken sample` : `${members.length} feeds` };
  let h = head(fake, { entity: 'source' });
  if (ent) h += `<div class="d-chips">${Object.entries(ent.by_source || {}).map(([a, b]) => `<span class="chip" style="--c:${a === 'generated_v1' ? 'var(--gen)' : a === 'starter' ? 'var(--starter)' : 'var(--accent2)'}">${esc(a)} ${num(b)}</span>`).join('')}<span class="chip f-crit">rejected ${num(ent.rejected)}</span></div>`;
  if (key === 'invalid') { const inv = S.intercept_invalid; h += `<div class="metricgrid"><div class="metric f-ok"><div class="mk">accepted</div><div class="mv">${num(inv.accepted)}</div></div><div class="metric f-crit"><div class="mk">rejected</div><div class="mv">${num(inv.rejected)}</div></div><div class="metric"><div class="mk">duration</div><div class="mv">${ms(inv.duration_ms)}</div></div></div><p class="note">Replayed on a clean baseline; quirks: ${esc(Object.entries(inv.quirks || {}).map(([a, b]) => `${a} (${b})`).join('; '))}.</p>`; }
  const bs = st.replay ? (st.replay.results || []).flatMap(r => r.batches || []).filter(b => b.entity === key || (key === 'sensors' && b.entity === 'pressure_feed_status')) : [];
  if (bs.length) h += sec('Replayed in this scenario', bs.map(b => `<div class="rolerow f-${g.fam}"><div class="rh">${esc(b.filename)}<span class="sc">+${num(b.accepted)}</span></div><p>${esc(Object.entries(b.quirks || {}).map(([a, c]) => `${a} (${c})`).join('; ') || 'no quirks')}</p></div>`).join(''));
  if (key === 'dma_master' || key === 'dma_metrics') {
    h += `<div class="dmap">${mapSVG(st, { w: 360, h: 210, big: true, fluid: true })}<div class="maplegend"><span><i></i>organizer polygon</span><span><i class="g"></i>generated square</span><span>dot ∝ priority</span>${A.mapGrown ? "<span>boundaries enlarged to stay visible</span>" : ""}</div></div>`;
    h += sec('DMAs', `<table class="tbl"><tr><th>DMA</th><th>people</th><th>pipe km</th><th>boundary</th></tr>${DMAS.map(d => `<tr><td>${esc(short(d.dma_id))} ${esc(d.name)}</td><td>${num(d.population_est)}</td><td>${num(d.pipe_km_est, 1)}</td><td>${d.boundary && d.boundary.generated ? 'generated' : 'organizer'}</td></tr>`).join('')}</table>`);
  }
  h += sec('Members', members.map(n => linkrow(n.id, n.kind === 'feed' && key === 'dma_metrics' ? `${n.title}` : n.title, esc(n.kind === 'feed' ? short(n.ref.dma_id) : n.sub))).join(''), `${members.length}`);
  return h;
}
function detailHTML(id) {
  if (id.startsWith('grp:')) return detailGroup(id.slice(4));
  const n = graph.by.get(id); if (!n) return '';
  switch (n.kind) {
    case 'dma': return detailDMA(n); case 'role': return detailRole(n); case 'model': return detailModel(n); case 'anomaly': return detailAnomaly(n);
    case 'report': return detailReport(n); case 'rejected': return detailRejected(n); case 'gate': return detailGate(n); case 'watch': return detailWatch(n);
    case 'quirks': return detailQuirks(n); case 'quarantine': return detailQuarantine(n); case 'fusion': return detailFusion(n); case 'rule': return detailRule(n);
    case 'crewplan': return detailCrewplan(n); case 'crew': return detailCrew(n); case 'feed': return detailFeed(n);
    default: return detailSimple(n);
  }
}
let opener = null;   // the control that opened the panel; focus returns there on close
function select(id, opts = {}) {
  if (id && !id.startsWith('grp:') && !graph.by.has(id)) id = null;
  selected = id;
  const panel = $('#detail'), ws = $('#workspace'), focusIn = panel.contains(document.activeElement);
  if (!id) {
    panel.hidden = true; panel.innerHTML = ''; ws.classList.remove('has-detail');
    if (focusIn && opener && opener.isConnected) opener.focus();
    opener = null;
  } else {
    if (panel.hidden) opener = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
    panel.innerHTML = detailHTML(id); panel.hidden = false; ws.classList.add('has-detail'); if (!opts.keepScroll) panel.scrollTop = 0;
    if (focusIn) $('#close-detail').focus();   // a link inside the panel was used: keep the keyboard in the panel
    $('#close-detail').onclick = () => select(null);
    $$('[data-node]', panel).forEach(b => b.addEventListener('click', e => { e.preventDefault(); select(b.dataset.node); }));
    const n = graph.by.get(id); announce(`${n ? n.title : id} details open.`);
  }
  if (flow) flow.setSelected(id);
  if (net) net.setSelected(id && graph.by.has(id) ? id : null);
  if (net && view === 'network' && id && graph.by.has(id) && !opts.fromNet) net.focus([id]);
  $$('#directory .dcard').forEach(c => { const on = c.dataset.node === id; c.classList.toggle('selected', on); c.setAttribute('aria-pressed', on); });
  updateRotateBtn();
}
A.select = select;

/* ── views ───────────────────────────────────────────────────────── */
let flow = null, net = null;
function setView(v) {
  view = v;
  $$('.view-tab').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === v)));
  $('#flow-view').hidden = v !== 'flow'; $('#graph').hidden = v !== 'network'; $('#directory').hidden = v !== 'directory'; $('#graph-bottom').hidden = v !== 'network';
  $('#workspace').classList.toggle('overlay-detail', v === 'flow');
  if (v !== 'flow') $('#pane').style.height = '';
  if (v === 'directory') renderDirectory();
  if (v === 'network') { net.resize(); net.dirty = true; }
  if (v === 'flow') flow.resize();
  updateRotateBtn();
}
function updateRotateBtn() {
  if (!net) return;
  const b = $('#rotate'), paused = net.userPaused;
  b.innerHTML = icon(paused ? 'play' : 'pause'); b.setAttribute('aria-label', paused ? 'Resume rotation' : 'Pause rotation'); b.title = paused ? 'Resume rotation' : 'Pause rotation'; b.setAttribute('aria-pressed', String(paused));
  net.setPaused(paused || view !== 'network');
}

/* ── scenario switch ─────────────────────────────────────────────── */
function setScenario(id) {
  if (!STATES[id]) return;
  const prev = st; cur = id; st = STATES[id]; graph = buildGraph(st);
  renderRail(); renderBrief(); renderPills(); fitExplorer();
  flow.setState(st, prev, true);
  net.setGraph(graph.nodes, graph.edges, st);
  if (selected) select(selected.startsWith('grp:') || graph.by.has(selected) ? selected : null, { keepScroll: true });
  applyFilter();
  SIM.replay = id !== 'baseline' ? id : null;
  if (!REDUCED) SIM.playing = true;
  setStage(0);
  announce(`${scnTitle(id)} replayed. ${st.queue.items[0] ? `#1 is ${st.queue.items[0].name}.` : ''}`);
}
function announce(t) { $('#announcer').textContent = t; }
function fitExplorer() {
  const ex = $('#explorer'); if (innerWidth <= 760) { ex.style.height = ''; return; }
  const top = ex.getBoundingClientRect().top + scrollY;
  ex.style.height = Math.max(innerHeight < 800 ? 540 : 580, innerHeight - top - 12) + 'px';
}

/* ── theme ───────────────────────────────────────────────────────── */
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('probaho-theme', t); } catch (e) { /* storage off */ }
  const b = $('#theme-toggle'); b.setAttribute('aria-label', t === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'); b.querySelector('.theme-label').textContent = t === 'dark' ? 'Light' : 'Dark';
  readColors(); if (flow) flow.dirty = true; if (net) net.dirty = true;
}

/* ── init ────────────────────────────────────────────────────────── */
function init() {
  readColors();
  setTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  renderRail(); renderBrief(); renderPills(); renderFilterOptions();
  flow = new window.FlowView($('#flow-view'), A);
  net = new window.NetGraph({ container: $('#graph'), A, reducedMotion: REDUCED, onSelect: id => select(id, { fromNet: true }), onStats: s => { $('#zoom-level').textContent = Math.round(s.zoom * 100) + '%'; } });
  flow.setState(st, null, false);
  net.setGraph(graph.nodes, graph.edges, st);
  A.flow = flow; A.net = net; net.userPaused = REDUCED;   // reduced motion: no auto-rotate until the user asks for it
  setStage(0); applyFilter(); fitExplorer(); setView('flow');
  addEventListener('resize', fitExplorer);

  $$('.view-tab').forEach(b => b.onclick = () => setView(b.dataset.view));
  $('#search').addEventListener('input', e => { query = e.target.value; applyFilter(); });
  $('#filter').addEventListener('change', e => { filter = e.target.value; applyFilter(); });
  $('#clear-filters').onclick = () => { query = ''; filter = ''; $('#search').value = ''; $('#filter').value = ''; applyFilter(); $('#search').focus(); };
  $('#theme-toggle').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  $('#sim-play').onclick = () => setPlaying(!SIM.playing);
  $('#sim-next').onclick = () => { SIM.playing = false; setStage(SIM.stage + 1); };
  $('#sim-prev').onclick = () => { SIM.playing = false; setStage(SIM.stage - 1); };
  $('#rotate').onclick = () => { net.userPaused = !net.userPaused; updateRotateBtn(); };
  $('#zoom-in').onclick = () => net.setZoom(0.12); $('#zoom-out').onclick = () => net.setZoom(-0.12); $('#reset-view').onclick = () => net.reset();
  $('#directory').addEventListener('click', e => { const b = e.target.closest('[data-node]'); if (b) select(b.dataset.node); });
  $('#flow-view').addEventListener('click', e => { const b = e.target.closest('[data-node]'); if (b) { e.stopPropagation(); select(b.dataset.node); } else if (e.target.closest('.flow-stage') || e.target === $('#flow-view')) select(null); });
  document.addEventListener('keydown', e => {
    const typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement && document.activeElement.tagName);
    if (e.key === '/' && !typing) { e.preventDefault(); $('#search').focus(); }
    else if (e.key === 'Escape') { if (selected) { const back = !$('#detail').contains(document.activeElement) && document.activeElement; select(null); if (back && back !== document.body && back.isConnected) back.focus(); } else if (typing) document.activeElement.blur(); }
  });
  let last = 0;
  const loop = ts => {
    const dt = last ? Math.min(0.05, (ts - last) / 1000) : 0; last = ts;
    if (!document.hidden) {
      simTick(dt); updateCounters();
      if (view === 'flow') flow.frame(dt, SIM); else if (view === 'network') net.frame(ts, SIM);
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
