/* Probaho Signal Atlas — Network view: a port of the MiniWeb 3D constellation engine
   (Fibonacci sphere, yaw/pitch rotation, perspective projection, render-when-dirty, drag/wheel/keys/pinch).
   Change from MiniWeb: sphere points are sorted by longitude and dealt out in pipeline order, so each stage
   owns a sector; hubs sit at their sector's centroid, pushed slightly out; the sphere is turned so that
   Intercept → Detect faces the viewer (on narrow portrait panes the layout is transposed so stages read top
   to bottom). Layout changes are timed tweens (fly-in / fly-out / re-rank); comet pulses run along the
   active stage's edges, and a rejected row stops at the gate in a red burst. All motion is deterministic. */
(() => {
'use strict';
const Q = (v, a, b) => Math.min(b, Math.max(a, v));
const ease = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);   // easeInOutCubic
const lerp = (a, b, t) => a + (b - a) * t;
const sc = (p, k) => ({ x: p.x * k, y: p.y * k, z: p.z * k });
const frac = v => v - Math.floor(v);
function rotate(p, yaw, pitch) { const a = Math.cos(yaw), i = Math.sin(yaw), n = Math.cos(pitch), r = Math.sin(pitch), o = p.x * a + p.z * i, l = p.z * a - p.x * i; return { x: o, y: p.y * n - l * r, z: p.y * r + l * n }; }
// base card sizes in CSS px: must match .gnode / .gnode.is-hub heights and widths in atlas.css
const COVER = 0.42, SETTLE = 0.1;   // share of the pane full cards may cover; how fast a card glides to its de-overlapped spot (per frame)
const CARD = { w: 140, h: 108 }, HUB = { w: 184, h: 136 }, TOPM = 40, BOTM = 60;   // pane overlays: count label, bottom bar
const clampIn = (v, a, b) => (a > b ? (a + b) / 2 : Q(v, a, b));
// MiniWeb ea(): the ellipsoid spans the pane (between the top label and the bottom bar)
function project(e, W, H, zoom) { const n = Q((e.z + 1) / 2, 0, 1), r = 2.9 / (2.9 - e.z * 0.6), o = Math.max(60, W / 2 - (W < 600 ? 46 : 76)), l = Math.max(50, (H - TOPM - BOTM) / 2 - 16); return { x: W / 2 + e.x * o * r * zoom, y: TOPM + (H - TOPM - BOTM) / 2 + e.y * l * r * zoom, depth: n }; }
function layout(nodes, portrait) {
  const rest = nodes.filter(n => !n.hub), N = rest.length, pts = [];
  for (let t = 0; t < N; t++) { const y = 1 - 2 * (t + 0.5) / Math.max(1, N), r = Math.sqrt(Math.max(0, 1 - y * y)), a = t * Math.PI * (3 - Math.sqrt(5)) + 0.8; pts.push({ x: Math.cos(a) * r, y, z: Math.sin(a) * r }); }
  pts.sort((p, q) => Math.atan2(p.x, p.z) - Math.atan2(q.x, q.z));
  const pos = new Map(); rest.slice().sort((a, b) => a.stage - b.stage).forEach((n, i) => pos.set(n.id, pts[i]));
  nodes.filter(n => n.hub).forEach(h => {
    const mates = rest.filter(n => n.stage === h.stage).map(n => pos.get(n.id));
    let x = 0, z = 0; mates.forEach(p => { x += p.x; z += p.z; });
    const a = mates.length ? Math.atan2(x, z) : 0;
    const lift = { gate: -0.12, 'role:temporal': -0.46, 'role:hydraulic': -0.15, 'role:reports': 0.15, 'role:impact': 0.46, fusion: -0.1, crewplan: 0.1 }[h.id] || 0;
    const da = { 'role:temporal': -0.2, 'role:hydraulic': 0.2, 'role:reports': -0.2, 'role:impact': 0.2 }[h.id] || 0;
    const r = 1.04, c = Math.sqrt(Math.max(0, 1 - lift * lift));
    pos.set(h.id, { x: Math.sin(a + da) * r * c, y: lift, z: Math.cos(a + da) * r * c });
  });
  // turn the sphere so the centroid of Intercept → Detect faces the viewer; portrait panes swap x and y
  const centroid = keep => { let x = 0, z = 0; rest.forEach(n => { if (keep(n.stage)) { const p = pos.get(n.id); x += p.x; z += p.z; } }); return Math.atan2(x, z); };
  const a = centroid(s => s >= 1 && s <= 3), sig = centroid(s => s === 0) - a;
  pos.forEach((p, id) => { const q = rotate(p, -a, 0); pos.set(id, portrait ? { x: q.y, y: q.x, z: q.z } : q); });
  pos.signalYaw = -Math.atan2(Math.sin(sig), Math.cos(sig));   // yaw that faces the Signals sector (intro spin start)
  return pos;
}

class NetGraph {
  constructor({ container, A, onSelect = () => {}, onStats = () => {}, reducedMotion = false }) {
    Object.assign(this, { container, A, onSelect, onStats, reducedMotion });
    this.yaw = 0; this.pitch = -0.12; this.zoom = 1; this.velocity = { x: 0, y: 0 };
    this.paused = reducedMotion; this.userPaused = false; this.pointers = new Map(); this.dragged = false; this.ignoreClickUntil = 0;
    this.lastInteraction = performance.now(); this.dirty = true; this.selectedId = null; this.hoveredId = null;
    this.items = []; this.gone = []; this.edges = []; this.filterFn = null; this.portrait = false; this.spin = null; this.pendingIntro = false;
    container.tabIndex = 0; container.style.touchAction = 'none';
    this.canvas = document.createElement('canvas'); this.canvas.className = 'graph-edges'; this.canvas.setAttribute('aria-hidden', 'true');
    Object.assign(this.canvas.style, { position: 'absolute', inset: '0', pointerEvents: 'none', width: '100%', height: '100%' });
    this.ctx = this.canvas.getContext('2d');
    this.layer = document.createElement('div'); this.layer.className = 'graph-nodes'; Object.assign(this.layer.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });
    container.append(this.canvas, this.layer);
    this.bind();
    new ResizeObserver(() => this.resize()).observe(container); this.resize();
  }
  isPortrait() { const r = this.container.getBoundingClientRect(); return r.width > 0 && r.width < 600 && r.height > r.width; }
  makeEl(n) {
    const el = document.createElement('button'); el.type = 'button';
    Object.assign(el.style, { position: 'absolute', left: '0', top: '0', pointerEvents: 'auto', transformOrigin: '50% 50%', willChange: 'transform' });
    el.addEventListener('click', e => { e.stopPropagation(); if (e.detail !== 0 && performance.now() < this.ignoreClickUntil) return; this.setSelected(n.id); this.onSelect(n.id); });
    el.addEventListener('pointerenter', () => { if (!this.pointers.size) this.setHover(n.id); });
    el.addEventListener('pointerleave', () => this.setHover(null));
    el.addEventListener('focus', () => { this.setHover(n.id); this.cancelSpin(); this.lastInteraction = performance.now(); });
    el.addEventListener('blur', () => this.setHover(null));
    el.addEventListener('dragstart', e => e.preventDefault());
    this.layer.appendChild(el);
    return el;
  }
  setGraph(nodes, edges, st) {
    this.st = st; this.nodes = nodes; const A = this.A, now = performance.now();
    if (this.container.hidden) { this.gone.forEach(it => it.el.remove()); this.gone = []; }
    const first = !this.items.length && !this.gone.length;
    this.portrait = this.isPortrait();
    const pos = layout(nodes, this.portrait);
    if (first) { this.signalYaw = pos.signalYaw; this.pendingIntro = !this.reducedMotion; }
    const old = new Map(this.items.map(it => [it.id, it]));
    const R = st.roles || {}, lats = A.ROLE_KEYS.map(k => (R[k] && R[k].latency_ms) || 1), maxLat = Math.max(10, ...lats);
    let ri = 0;
    this.items = nodes.map((n, i) => {
      let it = old.get(n.id); const to = pos.get(n.id);
      const html = A.cardInner(n, st);
      if (!it) {
        const el = this.makeEl(n), from = sc(to, first ? 2.4 : 2);
        it = { id: n.id, el, html, pos: from, from, to, aFrom: 0, aTo: 1, alpha: 0, dur: first ? 1500 : 1200, t0: null, pending: false };
        el.innerHTML = html;
        if (this.reducedMotion) { it.pos = to; it.alpha = 1; }
        else if (first) { it.pending = true; it.delay = n.stage * 140 + frac(i * 0.618034) * 260; }   // starts on first show of the view
        else it.t0 = now + n.stage * 90 + frac(i * 0.618034) * 220;
      } else {
        if (it.html !== html) { it.el.innerHTML = html; it.html = html; if (!this.reducedMotion) { it.el.classList.remove('is-updated'); void it.el.offsetWidth; it.el.classList.add('is-updated'); } }
        const moved = Math.abs(it.to.x - to.x) + Math.abs(it.to.y - to.y) + Math.abs(it.to.z - to.z) > 1e-3;
        if (it.pending) { it.to = to; it.from = it.pos = sc(to, 2.4); }
        else if (moved && !this.reducedMotion) { it.from = it.pos; it.to = to; it.t0 = now; it.dur = 1300; it.aFrom = it.alpha; it.aTo = 1; }
        else if (moved) { it.pos = it.to = to; }
      }
      it.node = n;
      it.latFrac = n.kind === 'role' ? 0.22 + 0.68 * Math.log10(Math.max(1, n.ref.latency_ms || 1)) / Math.log10(maxLat) : 0;
      it.ri = n.kind === 'rule' ? ri++ : 0;
      // is-chip is kept too: it.chip remembers the state, so dropping the class here left chips drawn as full cards after a scenario change
      const keep = ['is-chip', 'is-selected', 'is-connected', 'is-stage', 'is-lit', 'hit'].filter(c => it.el.classList.contains(c));
      it.el.className = [`gnode k-${n.kind} f-${n.fam} st-${n.stage}`, n.hub ? 'is-hub' : '', n.isNew ? 'is-newrow' : '', ...keep].filter(Boolean).join(' ');
      if (n.kind === 'dma') it.el.style.setProperty('--prio', A.clamp(n.ref.priority || 0, 0, 1).toFixed(3));
      it.el.dataset.node = n.id;
      it.el.setAttribute('aria-label', `${A.STAGES[n.stage].name}: ${A.typeName(n)}, ${n.title} (${n.sub})`);
      it.el.setAttribute('aria-pressed', String(this.selectedId === n.id));
      it.el.classList.toggle('is-selected', this.selectedId === n.id);
      it.el.removeAttribute('aria-hidden'); it.el.style.pointerEvents = 'auto';
      old.delete(n.id); return it;
    });
    // removed nodes fly out and fade
    old.forEach(it => {
      if (this.reducedMotion || this.container.hidden) { it.el.remove(); return; }
      Object.assign(it, { leaving: true, from: it.pos, to: sc(it.pos, 2.1), aFrom: it.alpha, aTo: 0, t0: now, dur: 650, pending: false });
      it.el.tabIndex = -1; it.el.setAttribute('aria-hidden', 'true'); it.el.style.pointerEvents = 'none';
      this.gone.push(it);
    });
    const idx = new Map(this.items.map((it, i) => [it.id, i]));
    this.edges = edges.map(e => ({ ...e, i: idx.get(e.a), j: idx.get(e.b), ph: A.hash(e.a + e.b), arr: [] })).filter(e => e.i !== undefined && e.j !== undefined);
    this.qn = Math.max(1, Math.min(8, ((st.summary || {}).totals || {}).ground_truth_quarantined || 1));
    if (this.selectedId && !idx.has(this.selectedId)) this.selectedId = null;
    this.setFilter(this.filterFn); this.dirty = true;
  }
  relayout() {   // portrait <-> landscape: same nodes, transposed positions
    if (!this.nodes) return;
    const pos = layout(this.nodes, this.portrait), now = performance.now();
    this.items.forEach(it => {
      const to = pos.get(it.id); if (!to) return;
      if (it.pending) { it.to = to; it.from = it.pos = sc(to, 2.4); }
      else if (this.reducedMotion) it.pos = it.to = to;
      else { it.from = it.pos; it.to = to; it.t0 = now; it.dur = 900; it.aFrom = it.alpha; it.aTo = 1; }
    });
    this.signalYaw = pos.signalYaw; this.reset();
  }
  bind() {
    const c = this.container;
    c.addEventListener('pointerdown', t => {
      if (t.button !== 0 && t.pointerType === 'mouse') return;
      this.pointers.set(t.pointerId, { x: t.clientX, y: t.clientY }); this.velocity = { x: 0, y: 0 }; this.cancelSpin(); this.lastInteraction = performance.now();
      if (this.pointers.size === 1) { this.dragged = false; this.dragOrigin = { x: t.clientX, y: t.clientY }; }
      if (this.pointers.size === 2) { const a = [...this.pointers.values()]; this.pinch = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y); this.dragged = true; }
      c.classList.add('is-dragging');
    });
    c.addEventListener('pointermove', t => {
      const a = this.pointers.get(t.pointerId); if (!a) return;
      this.pointers.set(t.pointerId, { x: t.clientX, y: t.clientY }); this.lastInteraction = performance.now();
      if (this.pointers.size >= 2) { const r = [...this.pointers.values()], o = Math.hypot(r[0].x - r[1].x, r[0].y - r[1].y); if (this.pinch > 0) this.setZoom((o / this.pinch - 1) * this.zoom); this.pinch = o; this.dragged = true; this.ignoreClickUntil = performance.now() + 400; return; }
      const dx = t.clientX - a.x, dy = t.clientY - a.y;
      if (Math.hypot(t.clientX - this.dragOrigin.x, t.clientY - this.dragOrigin.y) > 4 && !this.dragged) { this.dragged = true; try { c.setPointerCapture(t.pointerId); } catch (e) { /* ignore */ } }
      if (this.dragged) { this.setHover(null); this.yaw += dx * 0.0045; this.pitch = Q(this.pitch - dy * 0.0045, -1.2, 1.2); this.velocity = { x: dx * 0.002, y: -dy * 0.002 }; this.ignoreClickUntil = performance.now() + 400; this.dirty = true; }
    });
    const up = t => { if (!this.pointers.has(t.pointerId)) return; this.pointers.delete(t.pointerId); this.lastInteraction = performance.now(); if (this.dragged) this.ignoreClickUntil = performance.now() + 400; if (this.pointers.size === 1) this.dragOrigin = { ...this.pointers.values().next().value }; if (!this.pointers.size) { c.classList.remove('is-dragging'); if (this.reducedMotion) this.velocity = { x: 0, y: 0 }; } };
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(ev => c.addEventListener(ev, up));
    c.addEventListener('wheel', t => { t.preventDefault(); this.cancelSpin(); const a = t.deltaMode === 1 ? t.deltaY * 16 : t.deltaY; this.setZoom(-Q(a, -120, 120) * 0.0013); }, { passive: false });
    c.addEventListener('keydown', t => {
      const k = t.key, s = t.shiftKey ? 0.18 : 0.08;
      if (k === 'ArrowLeft') this.yaw -= s; else if (k === 'ArrowRight') this.yaw += s;
      else if (k === 'ArrowUp') this.pitch = Q(this.pitch + s, -1.2, 1.2); else if (k === 'ArrowDown') this.pitch = Q(this.pitch - s, -1.2, 1.2);
      else if (k === '+' || k === '=') this.setZoom(0.12); else if (k === '-' || k === '_') this.setZoom(-0.12);
      else if (k === 'Home') this.reset(); else return;
      t.preventDefault(); this.cancelSpin(); this.velocity = { x: 0, y: 0 }; this.lastInteraction = performance.now(); this.dirty = true;
    });
    c.addEventListener('click', t => { if (t.target.closest('.gnode') || performance.now() < this.ignoreClickUntil) return; if (this.selectedId) { this.setSelected(null); this.onSelect(null); } });
    document.addEventListener('visibilitychange', () => { this.prev = 0; this.dirty = true; });
  }
  resize() {
    const r = this.container.getBoundingClientRect(); if (!r.width) return;
    this.W = r.width; this.H = r.height; this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(this.W * this.dpr); this.canvas.height = Math.round(this.H * this.dpr); this.dirty = true;
    const p = this.isPortrait(); if (p !== this.portrait) { this.portrait = p; this.relayout(); }
  }
  cancelSpin() { if (this.spin) { this.spin = null; this.dirty = true; } }
  setHover(id) { if (this.hoveredId !== id) { this.hoveredId = id; this.dirty = true; } }
  setSelected(id) {
    this.selectedId = id; this.lastInteraction = performance.now();
    this.items.forEach(it => { const on = it.id === id; it.el.classList.toggle('is-selected', on); it.el.setAttribute('aria-pressed', String(on)); });
    this.dirty = true;
  }
  setFilter(fn) {
    this.filterFn = fn;
    this.items.forEach(it => { it.vis = !fn || fn(it.node); it.el.hidden = !it.vis; it.el.style.display = it.vis ? '' : 'none'; it.el.tabIndex = it.vis ? 0 : -1; });
    if (this.hoveredId && !this.items.some(it => it.id === this.hoveredId && it.vis)) this.setHover(null);
    this.dirty = true; this.emit();
  }
  setPaused(p) { this.paused = !!p; if (this.paused) this.velocity = { x: 0, y: 0 }; this.emit(); }
  setZoom(d) { this.zoom = Q(this.zoom + d, 0.55, 2.2); this.lastInteraction = performance.now(); this.dirty = true; this.emit(); }
  reset() { this.spin = null; this.yaw = 0; this.pitch = this.portrait ? 0 : -0.12; this.zoom = 1; this.velocity = { x: 0, y: 0 }; this.lastInteraction = performance.now(); this.dirty = true; this.emit(); }
  emit() { this.onStats({ zoom: this.zoom, paused: this.paused }); }
  // ease the sphere so the centroid of the given nodes faces the viewer: used for selections made outside the graph
  // (panel links, directory, search) so the target is never left on the far side
  focus(ids) {
    const set = new Set(ids); let x = 0, y = 0, z = 0;
    this.items.forEach(it => { if (set.has(it.id)) { x += it.to.x; y += it.to.y; z += it.to.z; } });
    if (Math.hypot(x, y, z) < 1e-6 || this.pendingIntro) return;
    const yaw = -Math.atan2(x, z), pitch = Q(Math.atan2(y, Math.hypot(x, z)), -1, 1);
    const to = this.yaw + Math.atan2(Math.sin(yaw - this.yaw), Math.cos(yaw - this.yaw));
    this.velocity = { x: 0, y: 0 }; this.lastInteraction = performance.now(); this.dirty = true;
    if (this.reducedMotion) { this.yaw = to; this.pitch = pitch; return; }
    this.spin = { from: this.yaw, to, pf: this.pitch, pt: pitch, t0: performance.now(), dur: 900 };
  }
  startIntro(ts) {
    this.pendingIntro = false;
    this.items.forEach(it => { if (it.pending) { it.pending = false; it.t0 = ts + (it.delay || 0); } });
    if (this.portrait) { this.spin = { from: -Math.PI, to: 0, t0: ts, dur: 3200 }; this.pitch = 0; }
    else this.spin = { from: this.signalYaw || 0, to: 0, t0: ts, dur: 3600 };
    this.yaw = this.spin.from;
  }
  frame(ts, sim) {
    if (this.pendingIntro && this.W) this.startIntro(ts);
    const dt = this.prev ? Math.min((ts - this.prev) / 16.667, 3) : 1; this.prev = ts;
    if (this.spin) {
      const t = Q((ts - this.spin.t0) / this.spin.dur, 0, 1);
      this.yaw = lerp(this.spin.from, this.spin.to, ease(t)); if (this.spin.pf !== undefined) this.pitch = lerp(this.spin.pf, this.spin.pt, ease(t)); this.dirty = true;
      if (t >= 1) { this.spin = null; this.lastInteraction = ts; }
    } else if (!this.pointers.size) {
      if (Math.abs(this.velocity.x) + Math.abs(this.velocity.y) > 1e-4) { this.yaw += this.velocity.x * dt; this.pitch = Q(this.pitch + this.velocity.y * dt, -1.2, 1.2); this.velocity.x *= Math.pow(0.93, dt); this.velocity.y *= Math.pow(0.93, dt); this.dirty = true; }
      else if (!this.paused && !this.hoveredId && !this.selectedId && ts - this.lastInteraction > 3000) { this.yaw += 0.0004 * dt; this.dirty = true; }
    }
    if (this.tweening) this.dirty = true;
    this.stageClasses(sim);
    const pulses = !this.reducedMotion;
    if (this.dirty) this.renderNodes(ts);
    if (this.dirty || pulses) this.renderEdges(sim, ts);
    this.dirty = false;
  }
  // stage micro-states: active stage glows; roles light after their latency share, rules light in turn, DMAs glow by priority
  stageClasses(sim) {
    const s = sim.stage, t = this.reducedMotion ? 1 : sim.t;
    this.items.forEach(it => {
      const n = it.node; let lit = false;
      if (s === 2 && n.kind === 'role') lit = t >= it.latFrac;
      else if (s === 3 && n.kind === 'rule') lit = t > 0.22 + it.ri * 0.11;
      else if (s === 3 && n.kind === 'dma') lit = t > 0.3;
      else if (s === 4 && n.kind === 'crew') lit = (n.asg || []).length > 0 && t > 0.3;
      it.el.classList.toggle('is-stage', n.stage === s);
      it.el.classList.toggle('is-lit', lit);
    });
    if (this.stageEls) this.stageEls.forEach((e, i) => { if ((i === s) !== e.classList.contains('on')) e.classList.toggle('on', i === s); });
  }
  renderNodes(now) {
    let tw = false;
    const step = it => {
      if (it.t0 == null) return;
      const t = Q((now - it.t0) / it.dur, 0, 1);
      if (now >= it.t0) { const e = ease(t); it.pos = { x: lerp(it.from.x, it.to.x, e), y: lerp(it.from.y, it.to.y, e), z: lerp(it.from.z, it.to.z, e) }; it.alpha = lerp(it.aFrom, it.aTo, e); }
      if (t >= 1) it.t0 = null; else tw = true;
    };
    this.items.forEach(step);
    this.gone = this.gone.filter(it => { step(it); if (it.t0 == null) { it.el.remove(); return false; } return true; });
    this.tweening = tw || this.pendingIntro;
    const focus = this.hoveredId || this.selectedId, fi = this.items.findIndex(it => it.id === focus);
    const si = this.selectedId ? this.items.findIndex(it => it.id === this.selectedId) : -1;
    const near = i => { const c = new Set(); if (i >= 0) this.edges.forEach(e => { if (e.i === i) c.add(e.j); if (e.j === i) c.add(e.i); }); return c; };
    const conn = near(fi), selConn = si === fi ? conn : near(si);
    this.conn = conn; this.fi = fi;
    const W = this.W, H = this.H, narrow = W < 600, zk = Math.sqrt(this.zoom), sizeK = Q(Math.min(H / 460, W / 800), 0.9, 1);
    const P = it => project(rotate(it.pos, this.yaw, this.pitch), W, H, this.zoom);
    // level of detail: hubs and the selection (with its neighbours) are full cards; otherwise the front half of the
    // sphere shows full cards with their mini-visualisation and the back half collapses to compact chips
    const pr = this.items.map(P);
    // how many plain full cards the pane can hold (COVER of its area, after the hubs), front-most first; the rest stay chips
    const hubsN = narrow ? 0 : this.items.filter(it => it.node.hub && it.vis).length, k2 = sizeK * sizeK;
    const budget = Math.max(4, Math.floor((W * Math.max(0, H - TOPM - BOTM) * COVER - hubsN * HUB.w * HUB.h * k2) / (CARD.w * CARD.h * k2)));
    const front = new Set(narrow || si >= 0 ? [] : this.items.map((it, g) => g)
      .filter(g => this.items[g].vis && !this.items[g].node.hub && pr[g].depth > (this.items[g].full ? 0.6 : 0.66))   // hysteresis at the rim
      .sort((a, b) => (pr[b].depth + (this.items[b].full ? 0.05 : 0)) - (pr[a].depth + (this.items[a].full ? 0.05 : 0))).slice(0, budget));
    pr.forEach((p, g) => {
      const it = this.items[g], n = it.node, d = p.depth;
      let full;
      if (g === si) full = true;
      else if (narrow) full = false;   // phones: every node is a chip until it is selected
      else if (n.hub) full = true;
      else if (si >= 0) full = selConn.has(g);
      else full = front.has(g);
      it.full = full;
      p.s = !full ? Q(zk, 0.85, 1.2) : narrow ? 0.88 : n.hub ? zk * sizeK : (0.92 + 0.16 * Q((d - 0.7) / 0.3, 0, 1)) * zk * sizeK;
      if (g === fi) p.s *= 1.06;
      const b = n.hub ? HUB : CARD;
      Object.assign(p, { full, hub: !!n.hub && full, fixed: g === si, w: full ? b.w * p.s : 0, h: full ? b.h * p.s : 0 });
    });
    // relax() solved from the bare projection each frame lets a pair flip its push axis and throw a card across the
    // pane. So it starts from last frame's offsets (slightly decayed, so a card drifts home once it has room), and
    // each card glides towards the new offset instead of jumping to it.
    pr.forEach((p, g) => { const it = this.items[g]; p.rx = p.x; p.ry = p.y; if (p.full && it.ox !== undefined) { p.x += it.ox * 0.94; p.y += it.oy * 0.94; } });
    this.relax(pr);
    const k = this.reducedMotion ? 1 : SETTLE;
    pr.forEach((p, g) => {
      const it = this.items[g], tx = p.x - p.rx, ty = p.y - p.ry;
      if (it.ox === undefined || !it.vis) { it.ox = tx; it.oy = ty; }
      else { it.ox += (tx - it.ox) * k; it.oy += (ty - it.oy) * k; if (Math.abs(tx - it.ox) + Math.abs(ty - it.oy) > 0.5) this.tweening = true; }
      const w = p.full ? p.w : 60, h = p.full ? p.h : 24;
      p.x = clampIn(p.rx + it.ox, w / 2 + 4, W - w / 2 - 4); p.y = clampIn(p.ry + it.oy, TOPM + h / 2, H - BOTM - h / 2);
    });
    this.proj = pr;
    const place = (it, p, g) => {
      if (it.chip !== !p.full) { it.chip = !p.full; it.el.classList.toggle('is-chip', it.chip); }
      it.el.style.transform = `translate3d(${p.x.toFixed(1)}px,${p.y.toFixed(1)}px,0) translate(-50%,-50%) scale(${p.s.toFixed(3)})`;
      it.el.style.zIndex = String(g === fi ? 5000 : (p.hub ? 3000 : p.full ? 2000 : 0) + Math.round(p.depth * 900));
      // full cards stay opaque (depth reads through scale and shadow); only chips fade with depth
      const op = it.alpha * (p.full ? 1 : 0.62 + 0.38 * Q(p.depth / 0.5, 0, 1));
      it.el.style.opacity = op.toFixed(3); it.el.style.visibility = op < 0.01 ? 'hidden' : '';
    };
    this.items.forEach((it, g) => {
      if (!it.vis) return;
      const linked = conn.has(g);
      place(it, pr[g], g);
      if (linked !== it.el.classList.contains('is-connected')) it.el.classList.toggle('is-connected', linked);
    });
    this.gone.forEach(it => { const p = P(it); Object.assign(p, { full: !it.chip, s: it.chip ? 1 : 0.9 * zk }); place(it, p, -2); });
    this.placeStageLabels();
  }
  /* screen-space relaxation of full cards: a few passes of axis-separating pushes (6 px gap), the selection fixed,
     hubs yield less than plain cards, each card moves at most 140 px from its projected spot, all clamped to the pane.
     ponytail: O(n^2) pair scan, fine for ~40 full cards; a grid bucket would be the upgrade if the graph grows. */
  relax(pr) {
    const W = this.W, H = this.H, GAP = 6, CAP = 140;
    const F = pr.filter((p, g) => p.full && this.items[g].vis && this.items[g].alpha > 0.05);
    F.forEach(p => { p.x0 = p.rx; p.y0 = p.ry; });   // the 140 px cap is measured from the projected spot
    for (let pass = 0; pass < 12; pass++) {
      for (let i = 0; i < F.length; i++) for (let j = i + 1; j < F.length; j++) {
        const a = F[i], b = F[j]; if (a.fixed && b.fixed) continue;
        const ox = (a.w + b.w) / 2 + GAP - Math.abs(a.x - b.x); if (ox <= 0) continue;
        const oy = (a.h + b.h) / 2 + GAP - Math.abs(a.y - b.y); if (oy <= 0) continue;
        const wa = a.fixed ? 0 : b.fixed ? 1 : a.hub === b.hub ? 0.5 : a.hub ? 0.15 : 0.85;   // share of the push that a takes
        if (ox < oy) { const sg = a.x < b.x ? -1 : 1; a.x += sg * ox * wa; b.x -= sg * ox * (1 - wa); }
        else { const sg = a.y < b.y ? -1 : 1; a.y += sg * oy * wa; b.y -= sg * oy * (1 - wa); }
      }
      F.forEach(p => { const dx = p.x - p.x0, dy = p.y - p.y0, m = Math.hypot(dx, dy); if (m > CAP) { p.x = p.x0 + dx * CAP / m; p.y = p.y0 + dy * CAP / m; } });
    }
    pr.forEach(p => { const w = p.full ? p.w : 60, h = p.full ? p.h : 24; p.x = clampIn(p.x, w / 2 + 4, W - w / 2 - 4); p.y = clampIn(p.y, TOPM + h / 2, H - BOTM - h / 2); });
  }
  /* stage ruler: the five stage names ride along the top of the pane, each above the longitude its sector faces, so
     the rotating cloud still reads Signals -> Intercept -> Discover -> Detect -> Act; back-facing stages fade */
  placeStageLabels() {
    const A = this.A;
    if (!this.stageEls) {
      this.stageEls = A.STAGES.map((g, i) => { const e = document.createElement('span'); e.className = `net-stage st-${i}`; e.setAttribute('aria-hidden', 'true'); e.innerHTML = `<span class="n">${i + 1}</span>${g.name}`; this.container.appendChild(e); return e; });
    }
    if (!this.stageW || this.stageW.W !== this.W) {
      const cl = this.container.parentElement.querySelector('.stage-label');
      this.stageW = { W: this.W, w: this.stageEls.map(e => e.offsetWidth || 90), left: cl ? cl.getBoundingClientRect().right - this.container.getBoundingClientRect().left + 12 : 12 };
    }
    const L = [];
    this.stageEls.forEach((el, s) => {
      let x = 0, z = 0, k = 0;
      this.items.forEach(it => { if (it.vis && it.node.stage === s) { const q = rotate(it.pos, this.yaw, this.pitch); x += q.x; z += q.z; k++; } });
      const m = Math.hypot(x, z);
      if (!k || m < 1e-6) { el.style.display = 'none'; return; }
      const p = project({ x: x / m, y: 0, z: z / m }, this.W, this.H, this.zoom);
      L.push({ el, x: p.x, d: p.depth, w: this.stageW.w[s] });
    });
    // keep the labels apart and inside the row (left of it is the node count)
    L.sort((a, b) => a.x - b.x);
    const lo = this.stageW.left, hi = this.W - 12;
    L.forEach((l, i) => { const min = i ? L[i - 1].x + (L[i - 1].w + l.w) / 2 + 8 : lo + l.w / 2; if (l.x < min) l.x = min; });
    for (let i = L.length - 1; i >= 0; i--) { const max = i < L.length - 1 ? L[i + 1].x - (L[i + 1].w + L[i].w) / 2 - 8 : hi - L[i].w / 2; if (L[i].x > max) L[i].x = max; }
    L.forEach(l => {
      l.el.style.display = '';
      l.el.style.transform = `translate3d(${l.x.toFixed(1)}px,22px,0) translate(-50%,-50%)`;
      l.el.style.opacity = (0.5 + 0.5 * Q((l.d - 0.2) / 0.6, 0, 1)).toFixed(2);
    });
  }
  hit(it, ts) {   // a pulse arrived: ring flash on the target card (throttled per card)
    if (!it || !it.vis || ts - (it.lastHit || 0) < 520) return;
    it.lastHit = ts; it.el.classList.remove('hit'); void it.el.offsetWidth; it.el.classList.add('hit');
  }
  renderEdges(sim, ts) {
    const n = this.ctx, A = this.A, C = A.colors, P = this.proj; if (!P) return;
    n.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); n.clearRect(0, 0, this.W, this.H);
    const fi = this.fi, vis = i => this.items[i] && this.items[i].vis, al = i => this.items[i].alpha;
    const kindCol = e => e.kind === 'reject' ? C.crit : e.kind === 'quarantine' || e.kind === 'validate' || e.kind === 'stale' ? C.warn : null;
    const R = this.reducedMotion;
    n.lineCap = 'round';
    this.edges.forEach(e => {
      if (!vis(e.i) || !vis(e.j)) return;
      const f = P[e.i], g = P[e.j], w = (f.depth + g.depth) / 2, hl = fi >= 0 && (e.i === fi || e.j === fi);
      const act = e.stage === sim.stage, kc = kindCol(e), fade = Math.min(al(e.i), al(e.j));
      if (fade < 0.01) return;
      n.beginPath(); n.moveTo(f.x, f.y); n.lineTo(g.x, g.y);
      n.setLineDash(e.kind === 'validate' || e.kind === 'stale' ? [4, 4] : []);
      n.strokeStyle = hl ? C.accent : kc || (act ? A.famColor(this.items[e.i].node.fam) : C.ink);
      n.globalAlpha = fade * (hl ? 0.5 + w * 0.35 : act ? (R ? 0.45 + w * 0.4 : 0.22 + w * 0.3) : (0.07 + w * 0.12) * (fi >= 0 ? 0.55 : 1));
      n.lineWidth = hl ? 1.7 : act ? (R ? 2.4 : 1.2) : 0.65; n.stroke();
    });
    n.setLineDash([]); n.globalAlpha = 1;
    if (R) return;
    this.drawPulses(sim, ts);
  }
  /* comet pulses along the active stage's edges. Timing is stage-elapsed time plus a hash phase per edge, so a
     reload looks identical. 'reject' stops at the gate (red burst + X); 'stale' stops halfway (amber); quarantine
     edges carry one pulse per quarantined tag. */
  drawPulses(sim, ts) {
    const n = this.ctx, A = this.A, C = A.colors, P = this.proj, T = sim.e;
    n.save(); if (A.dark) n.globalCompositeOperation = 'lighter';
    n.lineCap = 'round';
    this.edges.forEach(e => {
      if (e.stage !== sim.stage || !this.items[e.i].vis || !this.items[e.j].vis) return;
      const a = P[e.i], b = P[e.j], fade = Math.min(this.items[e.i].alpha, this.items[e.j].alpha); if (fade < 0.2) return;
      const stopMode = e.kind === 'reject' || e.kind === 'stale', stopAt = e.kind === 'reject' ? 0.86 : e.kind === 'stale' ? 0.5 : 1;
      const col = e.kind === 'reject' ? C.crit : e.kind === 'stale' || e.kind === 'quarantine' ? C.warn : A.famColor(this.items[e.i].node.fam);
      const reps = e.kind === 'quarantine' ? this.qn : 1;
      const dur = 1.25 + e.ph * 0.5, period = dur * (stopMode ? 1.75 : 1.5), end = stopAt + 0.45;
      for (let r = 0; r < reps; r++) {
        const tl = T - 0.12 - e.ph * 2.1 - r * 0.26; if (tl < 0) continue;
        const cyc = Math.floor(tl / period), t = (tl - cyc * period) / dur;
        if (t >= end) continue;
        const head = Math.min(t, stopAt), at = u => ({ x: lerp(a.x, b.x, u), y: lerp(a.y, b.y, u), d: lerp(a.depth, b.depth, u) });
        const h = at(head), size = 2.6 + h.d * 3.2;
        if (t < stopAt) {
          const tl2 = at(Math.max(0, head - 0.16));
          const g = n.createLinearGradient(tl2.x, tl2.y, h.x, h.y); g.addColorStop(0, A.rgba(col, 0)); g.addColorStop(1, A.rgba(col, 0.95));
          n.globalAlpha = 0.9 * fade; n.strokeStyle = g; n.lineWidth = size * 0.9;
          n.beginPath(); n.moveTo(tl2.x, tl2.y); n.lineTo(h.x, h.y); n.stroke();
          const rg = n.createRadialGradient(h.x, h.y, 0, h.x, h.y, size * 3.4);
          rg.addColorStop(0, A.rgba(col, 0.9)); rg.addColorStop(0.35, A.rgba(col, 0.45)); rg.addColorStop(1, A.rgba(col, 0));
          n.globalAlpha = 0.6 * fade; n.fillStyle = rg; n.beginPath(); n.arc(h.x, h.y, size * 3.4, 0, Math.PI * 2); n.fill();
          n.globalAlpha = fade; n.fillStyle = col; n.beginPath(); n.arc(h.x, h.y, size * 0.72, 0, Math.PI * 2); n.fill();
        } else {
          if (e.arr[r] !== cyc) { e.arr[r] = cyc; if (!stopMode) this.hit(this.items[e.j], ts); }
          const k = (t - stopAt) / (end - stopAt);
          n.globalAlpha = Math.max(0, 1 - k) * fade; n.strokeStyle = col; n.lineWidth = 1.7;
          n.beginPath(); n.arc(h.x, h.y, size + k * 16, 0, Math.PI * 2); n.stroke();
          if (stopMode) { const q = 3.5 + size; n.lineWidth = 2.3; n.beginPath(); n.moveTo(h.x - q, h.y - q); n.lineTo(h.x + q, h.y + q); n.moveTo(h.x + q, h.y - q); n.lineTo(h.x - q, h.y + q); n.stroke(); }
        }
      }
    });
    n.restore();
  }
}
window.NetGraph = NetGraph;
})();
