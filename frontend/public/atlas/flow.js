/* Probaho Signal Atlas — Flow view: a left-to-right pipeline drawn as DOM cards over a canvas of Sankey-like lanes.
   Lane width and particle count come from row counts; particle phases are index/hash based (no randomness). */
(() => {
'use strict';
const DW = 1400, DH = 630, TOP = 36;            // design space (h-mode); TOP = room for the pane overlays
const COLS = [214, 196, 236, 156, 236, 130];
const GAPS = [52, 62, 46, 42, 28];
const Y0 = 30, Y1 = 626;                          // content band inside the design space
const lw = rows => 2.5 + 3.2 * Math.log10(1 + Math.max(0, rows || 0));
const pn = rows => Math.max(3, Math.min(14, Math.round(2 + 4.4 * Math.log10(1 + Math.max(0, rows || 0)))));
const SIDE = { r: [1, 0], l: [-1, 0], t: [0, -1], b: [0, 1] };

class FlowView {
  constructor(root, A) {
    this.A = A; this.root = root;
    root.innerHTML = `<div class="flow-legend" aria-hidden="true"><span><span class="wbar"></span>width ∝ log rows</span><span><span class="dot solid"></span>organizer row</span><span><span class="dot hollow"></span>generated row</span><span><span class="dot red"></span>rejected</span><span><span class="dot amber"></span>quarantined</span></div><div class="flow-sizer"><div class="flow-stage"><canvas class="flow-canvas" aria-hidden="true"></canvas><div class="flow-cards"></div></div></div>`;
    this.sizer = root.querySelector('.flow-sizer'); this.stageEl = root.querySelector('.flow-stage');
    this.canvas = root.querySelector('canvas'); this.ctx = this.canvas.getContext('2d'); this.cardsEl = root.querySelector('.flow-cards');
    this.cards = new Map(); this.lanes = []; this.heads = [];
    this.mode = 'h'; this.s = 1; this.W = DW; this.H = DH; this.camX = 0; this.camT = 0;
    this.vis = null; this.selected = null; this.hover = null; this.dirty = true;
    Object.assign(this.sizer.style, { position: 'relative', marginTop: TOP + 'px' });
    root.addEventListener('pointerover', e => { const c = e.target.closest('.fcard'); this.hover = c ? c.dataset.card : null; this.dirty = true; });
    root.addEventListener('pointerleave', () => { this.hover = null; this.dirty = true; });
    new ResizeObserver(() => this.resize()).observe(root);
  }

  /* ── card specs for a state ─────────────────────────────────────── */
  specs(st) {
    const A = this.A, { esc, num, p2, short, tiny, lab, icon, spark, isBn, DMAS, S, VALIDATION, PAT, ANOM, ROLE_KEYS, ROLE_FAM, ROLE_ICON, RULE_FAM, PATTERN_FAM, ms, pulseDur, deltaChip, has, mapSVG } = A;
    const sm = st.summary, t = sm.totals || {}, ent = Object.fromEntries((sm.entities || []).map(e => [e.entity, e]));
    const raw = st.raw || {}, Q = st.queue, items = Q.items || [];
    const batches = st.replay ? (st.replay.results || []).flatMap(r => r.batches || []) : [];
    const newRows = key => batches.filter(b => b.entity === key || (key === 'sensors' && b.entity === 'pressure_feed_status')).reduce((a, b) => a + (b.accepted || 0), 0);
    const badge = key => { const n = newRows(key); return n ? `<span class="newbadge">+${num(n)} new</span>` : ''; };
    const H = (ic, title, n, extra = '') => `<div class="fh"><span class="ico">${icon(ic)}</span><span class="ft">${esc(title)}</span>${extra}${has(n) ? `<span class="fn">${esc(n)}</span>` : ''}</div>`;
    const out = [];
    const add = o => { out.push(o); return o; };
    const kindIds = kind => A.get().graph.nodes.filter(n => n.kind === kind).map(n => n.id);
    // ── 1 Signals
    const mrows = ent.dma_metrics || {}; const bs = mrows.by_source || {};
    const bnd = ent.dma_boundaries || {}, bb = bnd.by_source || {};
    add({ id: 'src:dma_metrics', col: 0, h: 134, fam: 'flow', stage: 0, node: 'grp:dma_metrics', members: kindIds('feed'), rows: mrows.rows, gen: (bs.generated_v1 || 0) / Math.max(1, mrows.rows || 1), newN: newRows('dma_metrics'),
      label: `DMA metrics: ${num(mrows.rows)} rows`,
      html: H('wave', 'DMA metrics', num(mrows.rows), badge('dma_metrics')) + `<div class="fsub">${num((ent.dma_master || {}).rows)} DMAs · ${num(bb.starter)} organizer polygons · <span style="color:var(--gen)">${num(bb.generated_v1)} generated</span></div><div class="minis">${DMAS.map(d => `<span class="mini">${esc(tiny(d.dma_id))}${spark(st, d.dma_id, 58, 14, { pad: 1.5 })}</span>`).join('')}</div><div class="legend-mini">${Object.entries(bs).map(([k, v]) => `<span style="color:${k === 'generated_v1' ? 'var(--gen)' : k === 'starter' ? 'var(--starter)' : 'var(--accent2)'}">${esc(k === 'generated_v1' ? 'generated' : k === 'starter' ? 'organizer' : k)} ${num(v)}</span>`).join('')}</div>` });
    const reps = (raw.citizen_reports || []).slice().sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
    const showRep = reps.find(r => isBn(r.text)) || reps[0];
    const chan = {}; reps.forEach(r => { chan[r.channel] = (chan[r.channel] || 0) + 1; });
    add({ id: 'src:citizen_reports', col: 0, h: 69, fam: 'voice', stage: 0, node: 'grp:citizen_reports', members: kindIds('report'), rows: (ent.citizen_reports || {}).rows, newN: newRows('citizen_reports'), label: `Citizen reports: ${num(reps.length)}`,
      html: H('msg', 'Citizen reports', num(reps.length), badge('citizen_reports')) + (showRep ? `<div class="quote"${isBn(showRep.text) ? ' lang="bn"' : ''}>“${esc(showRep.text)}”</div>` : '') + `<div class="fsub">${Object.entries(chan).map(([k, v]) => `${esc(lab(k))} ${v}`).join(' · ')}</div>` });
    const wos = raw.work_orders || [];
    add({ id: 'src:work_orders', col: 0, h: 74, fam: 'ops', stage: 0, node: 'grp:work_orders', members: kindIds('wo'), rows: wos.length, newN: newRows('work_orders'), label: `Work orders: ${wos.length}`,
      html: H('wrench', 'Work orders', num(wos.length), badge('work_orders')) + `<div class="wochips">${wos.map(w => `<span class="wochip${w.status === 'closed' ? ' closed' : ''}" title="${esc(w.wo_id)} · ${esc(w.type)} · ${esc(w.status)}">${esc(String(w.wo_id).replace(/^WO-/, ''))}<span style="color:var(--${w.status === 'closed' ? 'ok' : w.priority_hint === 'high' ? 'crit' : 'ops'})">${esc(w.status)}</span></span>`).join('')}</div>` });
    const pes = raw.pressure_events || [], kmax = Math.max(1, ...pes.map(e => e.pressure_kpa || 0));
    add({ id: 'src:pressure_events', col: 0, h: 60, fam: 'pressure', stage: 0, node: 'grp:pressure_events', members: kindIds('pe'), rows: pes.length, label: `Pressure events: ${pes.length}`,
      html: H('gauge', 'Pressure events', num(pes.length)) + `<div class="kpas">${pes.map(e => `<span class="kpa" style="--c:var(--${e.severity === 'high' ? 'crit' : e.severity === 'medium' ? 'warn' : 'pressure'})"><i style="width:${(e.pressure_kpa / kmax * 100).toFixed(0)}%"></i>${esc(e.event_id.replace('PE-', ''))} · ${num(e.pressure_kpa)}</span>`).join('')}</div>` });
    const sns = st.sensors || [];
    add({ id: 'src:sensors', col: 0, h: 50, fam: 'pressure', stage: 0, node: 'grp:sensors', members: kindIds('sensor'), rows: sns.length, newN: newRows('sensors'), label: `Pressure feeds: ${sns.length}`,
      html: H('radio', 'Pressure feeds', num(sns.length), badge('sensors')) + `<div class="lamps">${sns.map(s => { const c = s.feed_status === 'live' ? 'ok' : s.feed_status === 'stale' ? 'warn' : 'crit'; return `<span title="${esc(s.sensor_id)} ${esc(s.feed_status)}"><span class="lamp f-${c}${c !== 'ok' ? ' blink' : ''}"></span>${esc(s.sensor_id.replace('SNS-', ''))}</span>`; }).join('')}</div>` });
    const sites = raw.critical_sites || [], stype = {}; sites.forEach(s => { stype[s.site_type] = (stype[s.site_type] || 0) + 1; });
    add({ id: 'src:critical_sites', col: 0, h: 47, cls: 'compact', fam: 'ops', stage: 0, node: 'grp:critical_sites', members: kindIds('site'), rows: sites.length, label: `Critical sites: ${sites.length}`,
      html: H('cross', 'Critical sites', num(sites.length)) + `<div class="fsub">${Object.entries(stype).map(([k, v]) => `${v} ${esc(k)}`).join(' · ')}</div>` });
    const gz = raw.landmark_gazetteer || [];
    const bnAl = gz.map(l => String(l.aliases || '').split('|').find(isBn)).filter(Boolean).slice(0, 4);
    add({ id: 'src:landmark_gazetteer', col: 0, h: 47, cls: 'compact', fam: 'voice', stage: 0, node: 'grp:landmark_gazetteer', members: kindIds('landmark'), rows: gz.length, label: `Landmark gazetteer: ${gz.length}`,
      html: H('pin', 'Gazetteer', num(gz.length)) + `<div class="fsub" lang="bn" style="font-family:var(--f-bn);font-size:11px">${esc(bnAl.join(' · '))}</div>` });
    const inv = S.intercept_invalid || {};
    add({ id: 'src:invalid', col: 0, h: 47, cls: 'compact', fam: 'crit', stage: 1, node: 'grp:invalid', members: kindIds('rejected'), rows: inv.rejected, label: `${inv.filename}: ${num(inv.rejected)} broken rows`,
      html: H('filex', inv.filename, num((inv.rejections || []).length)) + `<div class="fsub">organizers' broken sample · ${esc(inv.entity)}</div>` });
    // ── 2 Intercept
    const ot = VALIDATION && VALIDATION.organizer_tags;
    add({ id: 'quarantine', col: 1, h: 158, fam: 'warn', stage: 1, node: 'quarantine', members: ['quarantine'], label: `Quarantine: ${num(t.ground_truth_quarantined)} ground-truth tags`,
      html: H('flask', 'Quarantine', num(t.ground_truth_quarantined)) + `<div class="fsub">ground_truth_tag → validation-only store</div>` + (ot ? `${A.qtags(ot)}<div class="fsub">${esc(A.tagModel())} ${num(ot.correct)}/${num(ot.scored)}${has(ot.in_set) ? ` · ${num(ot.in_set)}/${num(ot.scored)} in set` : ''}</div><div class="fsub">small sample · sanity check only</div>` : '') });
    const ents = (sm.entities || []), emax = Math.max(1, ...ents.map(e => e.rows || 0));
    const live = sns.filter(s => s.feed_status === 'live').length, qsum = Object.values(sm.quirks || {}).reduce((a, b) => a + b, 0);
    add({ id: 'gate', col: 1, h: 0, fam: 'crit', stage: 1, node: 'gate', members: ['gate', 'quirks', 'watch'], cls: 'gate', label: `Ingest gate: ${num(t.accepted)} accepted`,
      html: H('shield', 'Ingest gate', null, `<span class="status-badge ${st.global_ingest_status === 'ok' ? '' : 'degraded'}">${esc(st.global_ingest_status)}</span>`) + `
        <div class="bigrow"><span class="big" data-acc>${num(t.accepted)}</span><span class="unit">rows accepted · ${num(t.batches)} batches</span></div>
        <div class="gstats"><span class="f-crit"><b>${num(inv.rejected)}</b>rejected</span><span class="f-warn"><b>${num(t.ground_truth_quarantined)}</b>quarantined</span><span class="f-brand"><b>${num(qsum)}</b>quirks</span></div>
        <div style="display:grid;gap:1px">${ents.map(e => `<span class="ent"><span>${esc(e.label.replace('Landmark gazetteer', 'Gazetteer').replace('DMA boundaries', 'Boundaries'))}</span><span class="mbar" style="--c:${(e.by_source || {}).generated_v1 ? 'var(--gen)' : 'var(--accent)'}"><i data-k="e:${esc(e.entity)}" style="width:${(Math.log1p(e.rows) / Math.log1p(emax) * 100).toFixed(0)}%"></i></span><b>${num(e.rows)}</b></span>`).join('')}</div>
        <div class="statusline" style="--c2:var(--${st.global_ingest_status === 'ok' ? 'ok' : 'warn'})"><span class="lamp" style="--c:var(--${st.global_ingest_status === 'ok' ? 'ok' : 'warn'})"></span>watchdog · ${live}/${sns.length} feeds live</div>` });
    const rej = inv.rejections || [];
    add({ id: 'rejected', col: 1, h: 156, fam: 'crit', stage: 1, node: 'grp:invalid', members: kindIds('rejected'), label: `Rejected rows: ${num(inv.rejected)}`,
      html: H('xoct', 'Rejected', num(inv.rejected)) + `<div class="fsub">${esc(inv.filename)} · ${num(inv.accepted)} accepted</div><div class="codechips" style="display:grid;gap:2px">${rej.map((r, i) => `<span class="codechip" data-ci="${i}" title="${esc((r.reasons || []).map(x => x.message).join('; '))}">row ${esc(r.row_number)} · ${esc((r.reasons || []).map(x => x.code).join('+'))}<span style="float:right;opacity:.75">${esc((r.reasons || []).map(x => x.field).join('+').replace('metered_consumption_kl', 'metered').replace('data_quality_flags', 'flags'))}</span></span>`).join('')}</div>` });
    // ── 3 Discover
    const mh = name => `<div class="fh"><span class="ft mono" style="font:700 10px var(--f-mono);color:var(--c)">${esc(name)}</span></div>`;
    if (PAT) {
      const m = PAT.metrics || {}, v1 = PAT.replaced || {};
      add({ id: 'model:pattern', col: 2, sub: 0, h: 64, fam: 'flow', stage: 2, node: 'model:pattern', members: ['model:pattern'], cls: 'model', label: `${PAT.name}: ${(PAT.members || []).length}-model ensemble, macro-F1 ${p2(m.test && m.test.macro_f1)} on test`,
        html: mh(PAT.name) + `<div class="bigrow"><span class="big">${p2(m.test && m.test.macro_f1)}</span><span class="unit">F1 test</span></div>${has(v1.test_macro_f1) ? `<div class="fsub">was ${p2(v1.test_macro_f1)} in v1</div>` : ''}` });
    }
    if (ANOM) {
      const c = (((ANOM.metrics || {}).test || {}).ensemble_chosen) || {};
      add({ id: 'model:anomaly', col: 2, sub: 1, h: 64, fam: 'flow', stage: 2, node: 'model:anomaly', members: ['model:anomaly'], cls: 'model', label: `${ANOM.name}: ${A.anomChosen()} chosen, AUROC ${num(c.auroc, 3)} on test`,
        html: mh(ANOM.name) + `<div class="bigrow"><span class="big">${num(c.auroc, 3)}</span><span class="unit">AUROC</span></div><div class="fsub">${esc(A.anomChosen())}</div>` });
    }
    const R = st.roles || {};
    const maxLat = Math.max(1, ...ROLE_KEYS.map(k => (R[k] && R[k].latency_ms) || 1));
    ROLE_KEYS.forEach(k => {
      const r = R[k]; if (!r) return;
      const ds = Object.values(r.dmas || {}).sort((a, b) => (b.score || 0) - (a.score || 0)); const top = ds[0];
      const bars = DMAS.map(d => { const x = (r.dmas || {})[d.dma_id] || {}; const sc = has(x.score) ? x.score : 0; return `<span class="rbar" title="${esc(d.dma_id)} ${p2(x.score)}"><i data-k="b:${esc(d.dma_id)}" style="height:${Math.max(4, sc * 100).toFixed(0)}%;opacity:${(0.35 + 0.65 * (has(x.confidence) ? x.confidence : 0)).toFixed(2)}"></i><span>${esc(tiny(d.dma_id))}</span></span>`; }).join('');
      add({ id: 'role:' + k, col: 2, h: 0, fam: ROLE_FAM[k], stage: 2, node: 'role:' + k, members: ['role:' + k], cls: 'role', role: k,
        latFrac: 0.22 + 0.68 * Math.log10(Math.max(1, r.latency_ms || 1)) / Math.log10(Math.max(10, maxLat)), score: ds.reduce((a, d) => a + (d.score || 0), 0),
        label: `${r.title}: ${r.status}, latency ${ms(r.latency_ms)}`,
        html: `<div class="fh"><span class="ico">${icon(ROLE_ICON[k])}</span><span class="ft">${esc(r.title)}</span></div>
          <div class="frow"><span class="status-badge ${r.status === 'ok' ? '' : r.status === 'degraded' ? 'degraded' : 'down'}">${esc(r.status)}</span><span class="fsub">v${esc(r.version)} · ${(r.techniques || []).length} techniques</span><span class="lat"><span class="pulse" style="--pd:${pulseDur(r.latency_ms)}s"></span>${ms(r.latency_ms)}</span></div>
          <div class="rbars" style="height:30px">${bars}</div>
          <div class="rfind">${top && top.score > 0 ? `<b>${esc(tiny(top.dma_id))}</b> ${esc(lab(top.finding))} · ${p2(top.score)}` : 'no DMA above zero'}</div>
          <div class="prog"><i></i></div>` });
    });
    // ── 4 Detect
    add({ id: 'fusion', col: 3, h: 186, fam: 'brand', stage: 3, node: 'fusion', members: ['fusion'], cls: 'fusion', label: `Fusion policy ${Q.policy_version}`,
      html: `<div style="position:relative;width:92px;height:92px;margin-top:2px">${A.donut(Q.weights || {}, 92)}<span style="position:absolute;inset:0;display:grid;place-content:center;text-align:center;font:800 10.5px/1.15 var(--f-mono);color:var(--ink)">${String(Q.policy_version || '').split('-').map(esc).join('<br>')}</span></div><div class="ftitle">Fusion core</div><div class="fsub">ranker ${esc(Q.ranker)}</div><div class="wlegend">${A.FACTOR_KEYS.map(k => `<span><i class="k-${k}"></i>${esc(k.slice(0, 6))} ${p2(Q.weights[k])}</span>`).join('')}</div>` });
    const rules = A.get().graph.nodes.filter(n => n.kind === 'rule');
    rules.forEach((n, i) => add({ id: n.id, col: 3, h: 44, fam: n.fam, stage: 3, node: n.id, members: [n.id], cls: 'rule', ri: i, label: `Rule ${n.ref.id} ${n.ref.name} fired on ${n.ref.dmas.join(', ')}`,
      html: `<span class="rid">${esc(n.ref.id)}</span><span style="min-width:0"><span class="rname">${esc(n.ref.name)}</span><br><span class="rdmas">${esc(n.ref.dmas.map(tiny).join(' · '))}</span></span>` }));
    items.forEach(it => {
      const fam = PATTERN_FAM[it.pattern] || 'brand';
      add({ id: 'q:' + it.dma_id, col: 4, h: 63, fam, stage: 3, node: 'dma:' + it.dma_id, members: ['dma:' + it.dma_id], cls: 'qrow', rank: it.rank, priority: it.priority, dma: it.dma_id,
        label: `Rank ${it.rank}: ${it.name}, priority ${p2(it.priority)}, ${it.confidence_band} confidence${it.review_required ? ', review required' : ''}`,
        html: `<span class="rk">${esc(it.rank)}</span><span class="qb"><span class="qn"><span class="ft">${esc(it.name)}</span>${deltaChip(it)}</span><span class="pl"><span class="mono">${esc(short(it.dma_id))}</span>${(it.rules_fired || []).length ? ` <b class="mono" style="color:var(--c)">${esc(it.rules_fired.map(r => r.id).join(' '))}</b>` : ''} · ${esc(it.pattern_label)}</span><span class="pp"><span class="stack">${(it.factors || []).map(f => `<i class="k-${esc(f.key)}" data-k="f:${esc(f.key)}" style="width:${Math.max(0, Math.min(100, f.contribution * 100)).toFixed(1)}%"></i>`).join('')}</span><span class="pv">${p2(it.priority)}</span><span class="band band-${esc(it.confidence_band)}" title="confidence ${p2(it.confidence)}">${esc(it.confidence_band)}</span>${it.review_required ? '<span class="review" title="review required">rev</span>' : ''}${it.frozen && it.frozen.is_frozen ? '<span class="frozen">frz</span>' : ''}</span></span>` });
    });
    // ── 5 Act
    const cp = Q.crew_plan || {};
    add({ id: 'crewplan', col: 5, h: 86, fam: 'ops', stage: 4, node: 'crewplan', members: ['crewplan'], label: `Crew plan: ${(cp.assignments || []).length} suggestions`,
      html: H('route', 'Crew plan') + `<div class="bigrow"><span class="big sm">${(cp.assignments || []).length}</span><span class="unit">suggested · ${(cp.excluded || []).length} excl.</span></div><div class="fsub">${esc(String(cp.method || '').split(' (')[0])} · suggest only</div>` });
    (cp.crews || []).forEach(c => {
      const col = c.on_shift ? (c.status === 'busy' ? 'warn' : 'ok') : 'crit';
      add({ id: 'crew:' + c.crew_id, col: 5, h: 46, fam: 'ops', stage: 4, node: 'crew:' + c.crew_id, members: ['crew:' + c.crew_id], cls: 'crew' + (c.on_shift ? '' : ' off'), label: `${c.crew_name}: ${c.status}, ${c.assigned} of ${c.capacity} jobs`,
        html: `<div class="fh"><span class="lamp f-${col}"></span><span class="ft mono" style="font:700 11px var(--f-mono)">${esc(c.crew_id)}</span><span class="cap">${Array.from({ length: c.capacity || 0 }, (_, i) => `<i class="${i < c.assigned ? 'on' : ''}"></i>`).join('')}</span></div><div class="fsub">${esc(c.crew_name)} · ${esc(lab(c.status))}</div>` });
    });
    add({ id: 'map', col: 5, h: 0, fam: 'brand', stage: 4, node: null, members: A.get().graph.nodes.filter(n => n.kind === 'dma').map(n => n.id), cls: 'mapcard', tag: 'div',
      html: `<div class="fh"><span class="ft" style="font-size:11.5px">Dhaka DMAs</span></div>${mapSVG(st, { w: 118, h: 160, pad: 10, fluid: true })}<div class="legend-mini"><span><span class="lg lg-org" style="width:10px"></span>org</span><span><span class="lg lg-gen" style="width:10px"></span>gen</span></div>` });
    return out;
  }

  /* ── lanes for a state (depends on card ids) ───────────────────── */
  laneSpecs(st, specs) {
    const by = Object.fromEntries(specs.map(s => [s.id, s]));
    const L = [], ent = Object.fromEntries((st.summary.entities || []).map(e => [e.entity, e]));
    const lane = (a, as, b, bs, o) => { if (by[a] && by[b]) L.push({ id: `${a}>${b}`, a, as, b, bs, ...o }); };
    const srcRows = { 'src:dma_metrics': 'dma_metrics', 'src:citizen_reports': 'citizen_reports', 'src:work_orders': 'work_orders', 'src:pressure_events': 'pressure_events', 'src:critical_sites': 'critical_sites', 'src:landmark_gazetteer': 'landmark_gazetteer' };
    const rowsOf = id => srcRows[id] ? (ent[srcRows[id]] || {}).rows : by[id].rows;
    specs.filter(s => s.col === 0 && s.stage === 0).forEach(s => { const r = rowsOf(s.id); lane(s.id, 'r', 'gate', 'l', { stage: 0, fam: s.fam, w: lw(r), n: pn(r), gen: s.gen || 0, newN: s.newN || 0 }); });
    const inv = this.A.S.intercept_invalid || {};
    lane('src:invalid', 'r', 'gate', 'l', { stage: 1, fam: 'crit', w: lw(inv.rejected), n: (inv.rejections || []).length, kind: 'burst' });
    lane('gate', 'b', 'rejected', 't', { stage: 1, fam: 'crit', w: 4, n: (inv.rejections || []).length, delay: 0.42 });
    lane('gate', 't', 'quarantine', 'b', { stage: 1, fam: 'warn', w: lw(st.summary.totals.ground_truth_quarantined), n: st.summary.totals.ground_truth_quarantined || 0 });
    lane('quarantine', 'r', 'model:pattern', 'l', { stage: 1, fam: 'warn', w: 1.6, n: 0, kind: 'dashed' });
    const reads = [['src:dma_metrics', ['temporal', 'hydraulic', 'impact']], ['src:citizen_reports', ['reports']], ['src:landmark_gazetteer', ['reports']], ['src:work_orders', ['hydraulic', 'impact']], ['src:pressure_events', ['hydraulic', 'impact']], ['src:sensors', ['hydraulic']], ['src:critical_sites', ['impact']]];
    reads.forEach(([src, roles]) => roles.forEach(k => { const r = rowsOf(src); lane('gate', 'r', 'role:' + k, 'l', { id: `gate:${src}>${k}`, stage: 2, fam: by[src] ? by[src].fam : 'brand', w: lw(r) * 0.75, n: Math.max(2, Math.round(pn(r) * 0.6)), gen: by[src] ? by[src].gen || 0 : 0, from: src }); }));
    lane('model:pattern', 'b', 'role:temporal', 't', { stage: 2, fam: 'flow', w: 3, n: 3 });
    lane('model:anomaly', 'b', 'role:temporal', 't', { stage: 2, fam: 'flow', w: 3, n: 3 });
    specs.filter(s => s.role).forEach(s => lane(s.id, 'r', 'fusion', 'l', { stage: 3, fam: s.fam, w: 2.5 + 2.6 * s.score, n: 3 + Math.round(s.score * 2) }));
    specs.filter(s => s.cls === 'qrow').forEach(s => lane('fusion', 'r', s.id, 'l', { stage: 3, fam: 'brand', w: 1.4 + 10 * (s.priority || 0), n: 1 + Math.round((s.priority || 0) * 6), delay: 0.2 }));
    specs.filter(s => s.cls === 'rule').forEach(s => { const n = this.A.get().graph.by.get(s.id); (n ? n.ref.dmas : []).forEach(d => lane(s.id, 'r', 'q:' + d, 'l', { stage: 3, fam: s.fam, w: 2.2, n: 2, delay: 0.25 + s.ri * 0.1 })); });
    ((st.queue.crew_plan || {}).assignments || []).forEach(a => lane('q:' + a.dma_id, 'r', 'crew:' + a.crew_id, 'l', { id: `asg:${a.dma_id}>${a.crew_id}`, stage: 4, fam: 'ops', w: 3.4, n: 3 }));
    L.forEach(l => { l.ph = this.A.hash(l.id); });
    return L;
  }

  /* ── state sync ────────────────────────────────────────────────── */
  setState(st, prev, replay) {
    this.st = st;
    const specs = this.specs(st);
    const keep = new Set(specs.map(s => s.id));
    const prevRank = {}; if (prev) (prev.queue.items || []).forEach(i => { prevRank[i.dma_id] = i.rank; });
    for (const [id, c] of this.cards) if (!keep.has(id)) { c.el.style.opacity = '0'; c.dead = true; setTimeout(() => { c.el.remove(); }, 450); this.cards.delete(id); }
    specs.forEach(s => {
      let c = this.cards.get(s.id);
      if (!c) {
        const el = document.createElement(s.tag || 'button');
        if (!s.tag) el.type = 'button';
        el.dataset.card = s.id; this.cardsEl.appendChild(el);
        c = { id: s.id, el, x: null, y: 0, w: 0, h: 0, born: true }; this.cards.set(s.id, c);
      }
      Object.assign(c, { spec: s, fam: s.fam, stage: s.stage, members: s.members });
      c.el.className = `fcard f-${s.fam} ${s.cls || ''}`;
      if (s.node) { c.el.dataset.node = s.node; c.el.setAttribute('aria-label', `${this.A.STAGES[s.stage].name}: ${s.label || s.id}`); } else { c.el.removeAttribute('data-node'); c.el.setAttribute('role', 'img'); c.el.setAttribute('aria-label', 'Dhaka DMA mini-map: organizer polygons solid, generated squares dashed, dots sized by priority'); }
      if (c.html !== s.html) this.patch(c, s.html);
      if (s.cls === 'qrow' && prev && prevRank[s.dma] && prevRank[s.dma] !== s.rank) { c.el.classList.remove('moved'); void c.el.offsetWidth; c.el.classList.add('moved'); }
    });
    // map dots open DMA details
    const mapC = this.cards.get('map'); if (mapC) mapC.el.querySelectorAll('[data-node]').forEach(d => d.setAttribute('tabindex', '-1'));
    this.specList = specs;
    this.lanes = this.laneSpecs(st, specs);
    this.layout(!replay);
    this.onStage(this.A.SIM.stage);
    if (this.selected) this.setSelected(this.selected);
    if (this.vis) this.setFilter(this.vis);
    this.dirty = true;
  }
  patch(c, html) {
    const prev = {};
    c.el.querySelectorAll('[data-k]').forEach(x => { prev[x.dataset.k] = x.style.height || x.style.width; });
    c.el.innerHTML = html; c.html = html;
    const ks = [...c.el.querySelectorAll('[data-k]')].filter(x => prev[x.dataset.k] !== undefined);
    if (!ks.length || this.A.REDUCED) return;
    const tg = ks.map(x => { const prop = x.style.height ? 'height' : 'width'; const v = x.style[prop]; x.style[prop] = prev[x.dataset.k]; return [x, prop, v]; });
    void c.el.offsetWidth; tg.forEach(([x, p, v]) => { x.style[p] = v; });
  }

  /* ── layout ────────────────────────────────────────────────────── */
  resize() {
    const rw = this.root.clientWidth, rh = this.root.clientHeight; if (!rw) return;
    const mode = rw < 760 ? 'v' : 'h';
    if (mode !== this.mode) { this.mode = mode; this.cards.forEach(c => { c.x = null; }); }
    this.layout(true);
  }
  layout(snap) {
    const specs = this.specList || []; if (!specs.length) return;
    const rw = this.root.clientWidth || DW, rh = this.root.clientHeight || DH;
    const pos = {};
    this.heads = [];
    if (this.mode === 'h') {
      const s = Math.max(0.5, Math.min(1.12, rw / DW, Math.max((rh - TOP - 4) / DH, 0.62)));
      const extra = Math.max(0, Math.min(DW * 0.45, rw / s - DW - 56 / s)), share = [0.22, 0.26, 0.2, 0.2, 0.12];
      const COL_X = []; { let x = 10; COLS.forEach((w, i) => { COL_X.push(x); x += w + (GAPS[i] || 0) + extra * (share[i] || 0); }); }
      this.W = DW + extra; this.H = DH;
      const colCards = i => specs.filter(s => s.col === i);
      // 1 signals
      let y = Y0; const sig = colCards(0); const tot = sig.reduce((a, s) => a + s.h, 0); const g = Math.max(5, Math.min(12, (Y1 - Y0 - tot) / Math.max(1, sig.length - 1)));
      sig.forEach(s => { pos[s.id] = [COL_X[0], y, COLS[0], s.h]; y += s.h + g; });
      // 2 intercept
      const q = specs.find(s => s.id === 'quarantine'), rj = specs.find(s => s.id === 'rejected');
      pos.quarantine = [COL_X[1], Y0, COLS[1], q.h]; pos.rejected = [COL_X[1], Y1 - rj.h, COLS[1], rj.h];
      pos.gate = [COL_X[1], Y0 + q.h + 14, COLS[1], Y1 - rj.h - 14 - (Y0 + q.h + 14)];
      // 3 discover
      const mw = (COLS[2] - 8) / 2; let ry = Y0;
      specs.filter(s => s.col === 2 && s.cls === 'model').forEach(s => { pos[s.id] = [COL_X[2] + s.sub * (mw + 8), Y0, mw, s.h]; ry = Y0 + s.h + 12; });
      const roles = specs.filter(s => s.role), rh2 = (Y1 - ry - (roles.length - 1) * 9) / Math.max(1, roles.length);
      roles.forEach((s, i) => { pos[s.id] = [COL_X[2], ry + i * (rh2 + 9), COLS[2], rh2]; });
      // 4 detect: core + rule rack
      const rl = specs.filter(s => s.cls === 'rule'), blk = 186 + 16 + rl.length * 52, fy = Math.round(Math.max(Y0 + 10, Math.min(Y0 + 70, (Y0 + Y1 - blk) / 2)));
      pos.fusion = [COL_X[3], fy, COLS[3], 186];
      rl.forEach((s, i) => { pos[s.id] = [COL_X[3], fy + 186 + 16 + i * 52, COLS[3], 44]; });
      // queue
      const qs = specs.filter(s => s.cls === 'qrow');
      const qy = Y0 + 20, qh = Math.min(63, (Y1 - qy - (qs.length - 1) * 5) / Math.max(1, qs.length));
      qs.forEach(s => { pos[s.id] = [COL_X[4], qy + (s.rank - 1) * (qh + 5), COLS[4], qh]; });
      this.heads.push({ id: 'qhead', x: COL_X[4], y: Y0, w: COLS[4], html: `<span>RANKED QUEUE · ${this.A.esc(this.st.queue.policy_version)}</span><span>priority</span>` });
      // 5 act
      let ay = Y0; const cpS = specs.find(s => s.id === 'crewplan'); pos.crewplan = [COL_X[5], ay, COLS[5], cpS.h]; ay += cpS.h + 10;
      specs.filter(s => String(s.cls).startsWith('crew')).forEach(s => { pos[s.id] = [COL_X[5], ay, COLS[5], s.h]; ay += s.h + 6; });
      pos.map = [COL_X[5], ay + 4, COLS[5], Y1 - ay - 4];
      // column headings
      const hx = [COL_X[0], COL_X[1], COL_X[2], COL_X[3], COL_X[5]];
      this.A.STAGES.forEach((g2, i) => this.heads.push({ id: 'h' + i, stage: i, x: hx[i], y: 0, html: `<span class="n">${i + 1}</span><span class="t">${g2.name}</span><span class="s">${g2.sub}</span>` }));
      this.s = s;
      this.root.classList.toggle('scrolly', s * DH + TOP > rh + 2);
      this.root.parentElement.style.height = '';
    } else {
      // v-mode: sections stacked top→bottom, two-column grid inside a section
      const W = Math.max(320, rw - 2), pad = 10, gap = 8, cw = (W - pad * 2 - gap) / 2, full = W - pad * 2;
      let y = 4;
      const section = (stage, list, spanOf) => {
        this.heads.push({ id: 'h' + stage, stage, x: pad, y, html: `<span class="n">${stage + 1}</span><span class="t">${this.A.STAGES[stage].name}</span><span class="s">${this.A.STAGES[stage].sub}</span>` });
        y += 30; let col = 0, rowH = 0;
        list.forEach(s => {
          const span = spanOf(s); const h = s.vh || s.h || 120;
          if (span === 2 && col === 1) { y += rowH + gap; col = 0; rowH = 0; }
          pos[s.id] = [pad + col * (cw + gap), y, span === 2 ? full : cw, h];
          rowH = Math.max(rowH, h);
          if (span === 2 || col === 1) { y += rowH + gap; col = 0; rowH = 0; } else col = 1;
        });
        if (col === 1) y += rowH + gap;
        y += 10;
      };
      const by = id => specs.find(s => s.id === id);
      section(0, specs.filter(s => s.col === 0), s => s.id === 'src:dma_metrics' ? 2 : 1);
      by('gate').vh = 270; by('quarantine').vh = 112;
      section(1, ['quarantine', 'gate', 'rejected'].map(by), s => s.id === 'gate' ? 2 : 2);
      specs.filter(s => s.role).forEach(s => { s.vh = 118; });
      section(2, specs.filter(s => s.col === 2), s => s.cls === 'model' ? 1 : 2);
      specs.filter(s => s.cls === 'qrow').sort((a, b) => a.rank - b.rank);
      section(3, [by('fusion'), ...specs.filter(s => s.cls === 'rule'), ...specs.filter(s => s.cls === 'qrow').sort((a, b) => a.rank - b.rank)], s => s.cls === 'rule' ? 1 : 2);
      by('map').vh = 240;
      section(4, specs.filter(s => s.col === 5), s => s.id === 'crewplan' || s.id === 'map' ? 2 : 1);
      this.W = W; this.H = y; this.s = 1;
      this.root.classList.remove('scrolly');
      this.root.parentElement.style.height = (y + TOP + 8) + 'px';
    }
    this.pos = pos;
    specs.forEach(s => { const c = this.cards.get(s.id); const p = pos[s.id]; if (!c || !p) return; c.t = p; if (c.x === null || snap || c.born) { [c.x, c.y, c.w, c.h] = p; c.born = false; this.place(c); } });
    // headings
    const hk = this.heads.map(h => h.id).join(',');
    if (this._hk !== hk + this.mode) {
      this._hk = hk + this.mode;
      this.stageEl.querySelectorAll('.col-head,.qhead').forEach(e => e.remove());
      this.heads.forEach(h => { const e = document.createElement('div'); e.className = h.id === 'qhead' ? 'qhead' : `col-head st-${h.stage}`; e.dataset.h = h.id; this.stageEl.appendChild(e); });
    }
    this.heads.forEach(h => { const e = this.stageEl.querySelector(`[data-h="${h.id}"]`); if (!e) return; e.innerHTML = h.html; Object.assign(e.style, { left: h.x + 'px', top: h.y + 'px', width: h.w ? h.w + 'px' : '' }); });
    this.onStage(this.A.SIM.stage);
    // stage size + canvas
    const s = this.s, dpr = Math.min(window.devicePixelRatio || 1, 2);
    Object.assign(this.stageEl.style, { width: this.W + 'px', height: this.H + 'px' });
    Object.assign(this.sizer.style, { width: this.W * s + 'px', height: this.H * s + 'px', marginLeft: Math.max(0, (rw - this.W * s) / 2) + 'px' });
    this.canvas.width = Math.round(this.W * s * dpr); this.canvas.height = Math.round(this.H * s * dpr);
    Object.assign(this.canvas.style, { width: this.W + 'px', height: this.H + 'px' });
    this.dpr = dpr; this.applyCam(true); this.dirty = true;
  }
  place(c) { c.el.style.transform = `translate(${c.x.toFixed(1)}px,${c.y.toFixed(1)}px)`; c.el.style.width = c.w.toFixed(1) + 'px'; c.el.style.height = c.h.toFixed(1) + 'px'; }
  applyCam(force) {
    const t = `translate(${this.camX.toFixed(1)}px,0) scale(${this.s})`;
    if (force || this._cam !== t) { this.stageEl.style.transform = t; this._cam = t; }
  }

  /* ── stage / filter / selection ────────────────────────────────── */
  onStage(stg) {
    this.stage = stg;
    this.cards.forEach(c => c.el.classList.toggle('is-active', c.stage === stg));
    this.stageEl.querySelectorAll('.col-head').forEach(e => { const h = this.heads.find(x => x.id === e.dataset.h); e.classList.toggle('on', h && h.stage === stg); });
    this.cards.forEach(c => { if (c.spec.cls === 'rule') c.el.classList.toggle('lit', stg > 3 || (this.A.REDUCED && stg === 3)); });
    this.cards.forEach(c => c.el.querySelectorAll('.codechip').forEach(x => x.classList.toggle('lit', stg > 1 || (this.A.REDUCED && stg === 1))));
    this.cards.forEach(c => { const p = c.el.querySelector('.prog i'); if (p) p.style.width = stg > 2 || (this.A.REDUCED && stg === 2) ? '100%' : '0%'; });
    this.dirty = true;
  }
  setFilter(vis) {
    this.vis = vis;
    this.cards.forEach(c => { c.dim = !!vis && !(c.members || []).some(m => vis.has(m)); c.el.classList.toggle('is-dim', c.dim); c.el.tabIndex = c.dim ? -1 : 0; });
    this.dirty = true;
  }
  setSelected(id) {
    this.selected = id; let sel = null;
    this.cards.forEach(c => { const on = !!id && (c.spec.node === id || (!id.startsWith('grp:') && (c.members || []).includes(id) && c.id !== 'map')); c.el.classList.toggle('is-selected', on); if (c.spec.node) c.el.setAttribute('aria-pressed', String(on)); if (on && !sel) sel = c; });
    this.selCard = sel ? sel.id : null;
    this.dirty = true;
  }

  /* ── per-frame ─────────────────────────────────────────────────── */
  frame(dt, sim) {
    const k = 1 - Math.exp(-dt * 7);
    let moving = false;
    this.cards.forEach(c => {
      if (!c.t) return;
      const d = c.t.map((v, i) => v - [c.x, c.y, c.w, c.h][i]);
      if (d.some(v => Math.abs(v) > 0.3)) { c.x += d[0] * k; c.y += d[1] * k; c.w += d[2] * k; c.h += d[3] * k; this.place(c); moving = true; }
      else if (d.some(v => v !== 0)) { [c.x, c.y, c.w, c.h] = c.t; this.place(c); }
    });
    // camera: keep the selected card clear of the overlay drawer
    const ws = this.root.closest('.workspace'); let camT = 0;
    if (this.mode === 'h' && ws && ws.classList.contains('has-detail') && this.selCard) {
      const c = this.cards.get(this.selCard), rw = this.root.clientWidth, margin = parseFloat(this.sizer.style.marginLeft) || 0;
      const drawer = Math.min(400, rw * 0.45);
      if (c) { const right = margin + (c.x + c.w) * this.s + 16; const lim = rw - drawer; if (right > lim) camT = Math.max(-(margin + c.x * this.s - 12), lim - right); }
    }
    if (Math.abs(camT - this.camX) > 0.3) { this.camX += (camT - this.camX) * k; this.applyCam(); moving = true; } else if (this.camX !== camT) { this.camX = camT; this.applyCam(); }
    // stage-driven DOM micro-states
    const stg = sim.stage, e = sim.e;
    if (!this.A.REDUCED) {
      if (stg === 2) this.cards.forEach(c => { if (c.spec.role) { const p = c.el.querySelector('.prog i'); if (p) p.style.width = (Math.min(1, sim.t / c.spec.latFrac) * 100).toFixed(1) + '%'; } });
      if (stg === 3) this.cards.forEach(c => { if (c.spec.cls === 'rule') { const on = sim.t > 0.22 + c.spec.ri * 0.11; if (on !== c.el.classList.contains('lit')) c.el.classList.toggle('lit', on); } });
      if (stg === 1) { const rc = this.cards.get('rejected'); if (rc) rc.el.querySelectorAll('.codechip').forEach((x, i) => { const on = sim.t > 0.36 + i * 0.07; if (on !== x.classList.contains('lit')) x.classList.toggle('lit', on); }); }
    }
    if (this.A.REDUCED && !this.dirty && !moving) return;
    this.draw(sim, e);
    this.dirty = false;
  }

  /* ── canvas ────────────────────────────────────────────────────── */
  geom() {
    const v = this.mode === 'v', ends = new Map(), G = [];
    const rect = id => { const c = this.cards.get(id); return c ? [c.x, c.y, c.w, c.h] : null; };
    this.lanes.forEach(l => {
      const a = rect(l.a), b = rect(l.b); if (!a || !b) return;
      let as = l.as, bs = l.bs;
      if (v) { const ay = a[1] + a[3] / 2, by = b[1] + b[3] / 2; if (Math.abs(ay - by) < 20) { as = a[0] < b[0] ? 'r' : 'l'; bs = a[0] < b[0] ? 'l' : 'r'; } else if (by > ay) { as = 'b'; bs = 't'; } else { as = 't'; bs = 'b'; } }
      const g = { l, a, b, as, bs }; G.push(g);
      [[l.a, as, g, b], [l.b, bs, g, a]].forEach(([id, side, gg, other]) => { const key = id + side; if (!ends.has(key)) ends.set(key, []); ends.get(key).push({ g: gg, o: other, end: id === l.a && side === as && gg.a === a ? 'a' : 'b' }); });
    });
    ends.forEach((arr, key) => {
      const side = key.slice(-1), id = key.slice(0, -1), r = rect(id); const horiz = side === 'l' || side === 'r';
      arr.sort((p, q) => horiz ? (p.o[1] + p.o[3] / 2) - (q.o[1] + q.o[3] / 2) : (p.o[0] + p.o[2] / 2) - (q.o[0] + q.o[2] / 2));
      const gap = 1.5, tot = arr.reduce((s, p) => s + p.g.l.w, 0) + gap * (arr.length - 1);
      const span = horiz ? r[3] : r[2], base = horiz ? r[1] : r[0];
      let o = base + span / 2 - Math.min(tot, span - 8) / 2; const squeeze = tot > span - 8 ? (span - 8) / tot : 1;
      arr.forEach(p => {
        const w = p.g.l.w * squeeze, mid = o + w / 2; o += w + gap * squeeze;
        const pt = side === 'l' ? [r[0], mid] : side === 'r' ? [r[0] + r[2], mid] : side === 't' ? [mid, r[1]] : [mid, r[1] + r[3]];
        if (p.end === 'a') { p.g.p0 = pt; p.g.wa = w; } else { p.g.p3 = pt; p.g.wb = w; }
      });
    });
    G.forEach(g => {
      const [x0, y0] = g.p0, [x3, y3] = g.p3, d = Math.hypot(x3 - x0, y3 - y0), k = Math.max(22, Math.min(170, d * 0.48));
      const da = SIDE[g.as], db = SIDE[g.bs];
      g.p1 = [x0 + da[0] * k, y0 + da[1] * k]; g.p2 = [x3 + db[0] * k, y3 + db[1] * k];
      g.w = Math.min(g.wa, g.wb); g.len = d * 1.15 + 20;
    });
    return G;
  }
  draw(sim, elapsed) {
    const A = this.A, ctx = this.ctx, C = A.colors, s = this.s * this.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, this.canvas.width, this.canvas.height); ctx.setTransform(s, 0, 0, s, 0, 0);
    const G = this.geom(); const focus = this.hover || this.selCard; const dark = A.dark;
    const touches = g => focus && (g.l.a === focus || g.l.b === focus || (g.l.from && g.l.from === focus));
    const bez = (g, u) => { const m = 1 - u, a = m * m * m, b = 3 * m * m * u, c = 3 * m * u * u, d = u * u * u; return [a * g.p0[0] + b * g.p1[0] + c * g.p2[0] + d * g.p3[0], a * g.p0[1] + b * g.p1[1] + c * g.p2[1] + d * g.p3[1]]; };
    // lanes
    G.forEach(g => {
      const l = g.l, col = A.famColor(l.fam);
      const dimmed = (this.cards.get(l.a) || {}).dim || (this.cards.get(l.b) || {}).dim;
      let al = l.stage < sim.stage ? 0.3 : l.stage === sim.stage ? 0.5 : 0.13;
      if (dark) al *= 1.15;
      if (focus) al = touches(g) ? 0.62 : al * 0.45;
      if (dimmed) al = 0.04;
      ctx.beginPath(); ctx.moveTo(g.p0[0], g.p0[1]); ctx.bezierCurveTo(g.p1[0], g.p1[1], g.p2[0], g.p2[1], g.p3[0], g.p3[1]);
      if (l.kind === 'dashed') { ctx.setLineDash([5, 4]); ctx.lineWidth = 1.6; ctx.strokeStyle = A.rgba(col, Math.max(al, 0.5)); ctx.stroke(); ctx.setLineDash([]); }
      else {
        ctx.lineCap = 'butt'; ctx.lineWidth = g.w; ctx.strokeStyle = A.rgba(col, al); ctx.stroke();
        if (l.stage === sim.stage && !dimmed && A.REDUCED) { ctx.lineWidth = Math.max(1.4, g.w * 0.3); ctx.strokeStyle = A.rgba(col, 0.9); ctx.stroke(); }
      }
      if (l.label && !dimmed) { const [mx, my] = bez(g, 0.5); ctx.font = '600 9px "JetBrains Mono", monospace'; ctx.fillStyle = A.rgba(C.warn, 0.95); ctx.textAlign = 'center'; ctx.fillText(l.label, mx, my - 6); }
    });
    if (A.REDUCED) return;
    // particles (active stage only, deterministic phases)
    ctx.globalCompositeOperation = dark ? 'lighter' : 'source-over';
    G.forEach(g => {
      const l = g.l; if (l.stage !== sim.stage || !l.n) return;
      if ((this.cards.get(l.a) || {}).dim || (this.cards.get(l.b) || {}).dim) return;
      const col = A.famColor(l.fam), dur = 1.5 + g.len / 520, start = (l.delay || 0) * sim.dur[sim.stage];
      const r = Math.max(2.4, Math.min(4.4, g.w * 0.34));
      const total = l.n + (l.newN && sim.replay && l.stage === 0 ? Math.min(10, l.newN) : 0);
      for (let i = 0; i < total; i++) {
        const isNew = i >= l.n;
        const ph = isNew ? (i - l.n) / Math.max(1, total - l.n) * 0.5 + l.ph * 0.2 : (i / l.n + l.ph) % 1;
        // emission front: particle i leaves after ph*dur seconds of stage time
        const tl = elapsed - start - ph * dur * (isNew ? 1.4 : 1); if (tl < 0) continue;
        let u = (tl / dur) % 1; if (isNew && (tl / dur) % 4 > 1) continue;
        const burst = l.kind === 'burst';
        if (burst) { u = (tl / dur) % 1.7; if (u > 1) continue; } // burst, then a pause before the next pass
        const [x, y] = bez(g, burst ? Math.min(u, 0.86) / 0.86 : u);
        if (burst && u > 0.86) {
          const q = (u - 0.86) / 0.14;
          ctx.beginPath(); ctx.arc(x, y, 3 + q * 16, 0, Math.PI * 2); ctx.strokeStyle = A.rgba(C.crit, 0.85 * (1 - q)); ctx.lineWidth = 2.2; ctx.stroke();
          ctx.beginPath(); for (let k2 = 0; k2 < 6; k2++) { const a = k2 / 6 * Math.PI * 2 + l.ph * 6; ctx.moveTo(x + Math.cos(a) * (4 + q * 8), y + Math.sin(a) * (4 + q * 8)); ctx.lineTo(x + Math.cos(a) * (7 + q * 14), y + Math.sin(a) * (7 + q * 14)); } ctx.strokeStyle = A.rgba(C.crit, 0.7 * (1 - q)); ctx.lineWidth = 1.6; ctx.stroke();
          continue;
        }
        const gen = !isNew && l.gen && (i + 0.5) / l.n <= l.gen;
        if (isNew) {
          ctx.beginPath(); ctx.arc(x, y, r + 4, 0, Math.PI * 2); ctx.fillStyle = A.rgba(C.accent2, 0.22); ctx.fill();
          ctx.beginPath(); ctx.arc(x, y, r + 1.2, 0, Math.PI * 2); ctx.fillStyle = dark ? '#ffffff' : C.surface; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = C.accent2; ctx.stroke();
        } else if (gen) {
          ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = dark ? 'rgba(3,8,15,.85)' : 'rgba(255,255,255,.92)'; ctx.fill(); ctx.lineWidth = 1.8; ctx.strokeStyle = C.gen; ctx.stroke();
        } else {
          const pc = l.from === 'src:dma_metrics' || l.a === 'src:dma_metrics' ? C.starter : col;
          ctx.beginPath(); ctx.arc(x, y, r + 3.2, 0, Math.PI * 2); ctx.fillStyle = A.rgba(pc, 0.2); ctx.fill();
          ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = pc; ctx.fill(); ctx.lineWidth = 1; ctx.strokeStyle = dark ? 'rgba(255,255,255,.5)' : 'rgba(255,255,255,.9)'; ctx.stroke();
        }
      }
    });
    // checkpoint flash on the gate while rejected rows burst
    if (sim.stage === 1) { const gc = this.cards.get('gate'); if (gc) { const q = (Math.sin(sim.time * 6) + 1) / 2; ctx.fillStyle = A.rgba(C.crit, 0.06 + q * 0.08); ctx.fillRect(gc.x - 4, gc.y, 4, gc.h); } }
    ctx.globalCompositeOperation = 'source-over';
  }
}
window.FlowView = FlowView;
})();
