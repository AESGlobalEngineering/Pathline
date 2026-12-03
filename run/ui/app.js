// Pathline Run HMI screen. Plain JS, no build step: renders the views from the
// design (hmi/project/HMI.dc.html) from /api/local/state, polled.
'use strict';

const $app = document.getElementById('app');
const API = (p) => '/api/v1' + p;
const LOCAL = (p) => '/api/local' + p;

const ICON = {
  menu: 'M4 7h16 M4 12h16 M4 17h16',
  sun: 'M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8z M12 2v2 M12 20v2 M4.9 4.9l1.4 1.4 M17.7 17.7l1.4 1.4 M2 12h2 M20 12h2 M4.9 19.1l1.4-1.4 M17.7 6.3l1.4-1.4',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z',
  queue: 'M4 5h16v5H4z M4 14h16v5H4z',
  jog: 'M12 3v18 M3 12h18 M12 3l-3 3 M12 3l3 3 M12 21l-3-3 M12 21l3-3 M3 12l3-3 M3 12l3 3 M21 12l-3-3 M21 12l-3 3',
  history: 'M12 7v5l3 2 M3.5 12a8.5 8.5 0 1 0 2.5-6 M3 4v4h4',
  gear: 'M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6z M12 2v3 M12 19v3 M4.9 4.9l2.1 2.1 M17 17l2.1 2.1 M2 12h3 M19 12h3 M4.9 19.1L7 17 M17 7l2.1-2.1',
  trash: 'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13',
  play: 'M7 4.5v15l12.5-7.5z', pause: 'M8 5v14 M16 5v14', stop: 'M6 6h12v12H6z',
  frame: 'M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5',
  up: 'M12 19V5 M6 11l6-6 6 6', down: 'M12 5v14 M6 13l6 6 6-6', left: 'M19 12H5 M11 6l-6 6 6 6', right: 'M5 12h14 M13 6l6 6-6 6',
  home: 'M4 11l8-7 8 7 M6 9.5V20h12V9.5', upload: 'M12 15V3 M7 8l5-5 5 5 M4 20h16', download: 'M12 3v12 M7 10l5 5 5-5 M4 20h16',
  file: 'M6 3h8l4 4v14H6z M14 3v4h4', chevUp: 'M6 15l6-6 6 6', chevDown: 'M6 9l6 6 6-6',
  anchor: 'M12 3v4 M12 17v4 M3 12h4 M17 12h4 M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8z'
};
const ACI = { 1: '#FF0000', 2: '#FFFF00', 3: '#00FF00', 4: '#00FFFF', 5: '#0000FF', 6: '#FF00FF', 7: null, 8: '#808080', 9: '#C0C0C0' };
const aciHex = (n) => (n in ACI ? ACI[n] : 'hsl(' + ((n * 47) % 360) + ' 70% 45%)');
const aciFg = (n) => ([2, 3, 4, 9].includes(n) ? '#15181E' : '#FFFFFF');

const ui = {
  view: 'queue', sel: null, dark: matchMedia('(prefers-color-scheme: dark)').matches, themeSet: false,
  step: '10', navOpen: false, dlg: null, toast: null, setTab: 'Machine', draft: null, ports: [], pkgs: {}, histFilter: 'All',
  trail: { job: null, pts: [] }, net: null, netDraft: null, zoom: { k: 1, cx: NaN, cy: NaN },
  multi: false, picked: [] // Queue → Select: the ticked jobs
};
try { const t = localStorage.getItem('plr-theme'); if (t) { ui.dark = t === 'dark'; ui.themeSet = true; } } catch (e) { /* private mode */ }
let S = null; // last /api/local/state

const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ic = (d, size) => '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"' + (size ? ' style="width:' + size + 'px;height:' + size + 'px"' : '') + '><path d="' + d + '"></path></svg>';
const hms = (sec) => { const v = Math.max(0, Math.round(sec || 0)); const p = (n) => String(n).padStart(2, '0'); return p(Math.floor(v / 3600)) + ':' + p(Math.floor((v % 3600) / 60)) + ':' + p(v % 60); };
const short = (sec) => { const v = Math.round(sec || 0); return Math.floor(v / 60) + ' min ' + String(v % 60).padStart(2, '0') + ' s'; };
const stamp = (iso) => { if (!iso) return ''; const d = new Date(iso); const p = (n) => String(n).padStart(2, '0'); return p(d.getDate()) + '/' + p(d.getMonth() + 1) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()); };

async function call(method, url, body) {
  const r = await fetch(url, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || r.status + ' ' + r.statusText), data.detail ? { detail: data.detail } : {});
  return data;
}
// opts: { action: button label, onAction: handler name in H, ms }
function toast(msg, opts = {}) {
  ui.toast = { msg, action: opts.action, onAction: opts.onAction };
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { ui.toast = null; render(); }, opts.ms || 4500);
  render();
}
const act = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message); } await refresh(); };

// ---------------------------------------------------------------- data
async function refresh() {
  try {
    const next = await call('GET', LOCAL('/state'));
    // a new version is running: load its screen
    if (S && next.app !== S.app) { location.reload(); return; }
    // first look and no machine yet: open Setup to add one
    if (!S && !next.config.configured) { ui.view = 'setup'; setTimeout(() => { loadPorts(); loadNetwork(); }, 0); }
    // settings changed underneath an untouched Setup page (e.g. filled in from the controller):
    // show the new ones rather than calling them unsaved changes
    if (S && ui.draft && JSON.stringify(ui.draft) === JSON.stringify(S.config) && JSON.stringify(next.config) !== JSON.stringify(S.config)) ui.draft = null;
    S = next;
    S.offline = false;
    // a test grid's camera check finished (since this screen opened): show its results once
    const gs = S.grid;
    if (ui.gridSeen === undefined) ui.gridSeen = gs ? gs.at : null;
    else if (gs && gs.at !== ui.gridSeen && (gs.state === 'done' || gs.state === 'failed')) {
      ui.gridSeen = gs.at;
      if (gs.state === 'failed') toast('Test grid check: ' + gs.error, { ms: 8000 });
      else if (!ui.dlg) call('GET', LOCAL('/grid')).then((g) => { if (g.result && !ui.dlg) { ui.dlg = { kind: 'grid', r: g.result }; render(); } }).catch(() => {});
    }
    // a job anchored (at Start) or put back (after its run): show it where it now sits
    for (const j of S.jobs) {
      const p = ui.pkgs[j.id];
      if (p && p !== 'loading' && JSON.stringify(j.anchor ? [j.anchor.x, j.anchor.y] : null) !== JSON.stringify(p.anchor ? [p.anchor.x, p.anchor.y] : null)) delete ui.pkgs[j.id];
    }
    followUpdate(S.update);
    // trace the head while a job runs (a new job starts a new trace)
    const st = S.status;
    // print and cut: once the marks are read the job is moved onto them; show and follow it there
    if (st.job) { const p = ui.pkgs[st.job]; if (p && p !== 'loading' && (p.placed || null) !== (st.placed || null)) { delete ui.pkgs[st.job]; follow.job = null; } }
    // and once that run is over, back where it sits for the next run: it stayed drawn where the
    // marks put it last time, with its green rings gone (they belong to that run)
    if (ui.lastJob && ui.lastJob !== st.job) { const p = ui.pkgs[ui.lastJob]; if (p && p !== 'loading' && p.placed) delete ui.pkgs[ui.lastJob]; }
    ui.lastJob = st.job || null;
    if (st.job !== ui.trail.job) ui.trail = { job: st.job, pts: [] }; // a new job, or none: start again
    if (st.job && Number.isFinite(st.pos.x)) {
      const last = ui.trail.pts[ui.trail.pts.length - 1];
      if (!last || Math.hypot(last[0] - st.pos.x, last[1] - st.pos.y) > 0.5) ui.trail.pts.push([st.pos.x, st.pos.y]);
      if (ui.trail.pts.length > 4000) ui.trail.pts.splice(0, 1000);
    }
    // and along the job's own paths (its package is needed for that, shown or not)
    if (st.job && !ui.pkgs[st.job]) { const id = st.job; ui.pkgs[id] = 'loading'; call('GET', LOCAL('/jobs/' + id + '/package')).then((p) => { ui.pkgs[id] = p; }).catch(() => { delete ui.pkgs[id]; }); }
    followHead(st, ui.pkgs[st.job]);
    // print and cut: a mark wasn't found. Open Jog with the camera picture on, once for each mark
    // (the user may go elsewhere and come back)
    const mw = st.markWait;
    const key = mw ? st.job + ':' + mw.mark : null;
    if (key && key !== ui.markShown) { ui.view = 'jog'; ui.live = true; ui.camErr = null; ui.navOpen = false; }
    ui.markShown = key;
  } catch (e) { if (S) S.offline = true; }
  const queue = visibleQueue();
  if (!queue.some((j) => j.id === ui.sel)) {
    const run = queue.find((j) => j.status === 'running');
    ui.sel = run ? run.id : queue[0] ? queue[0].id : null;
  }
  if (ui.sel && !ui.pkgs[ui.sel]) {
    ui.pkgs[ui.sel] = 'loading';
    call('GET', LOCAL('/jobs/' + ui.sel + '/package')).then((p) => { ui.pkgs[ui.sel] = p; render(); }).catch(() => { delete ui.pkgs[ui.sel]; });
  }
  render();
}
// the queue: queued and running jobs, and with "Remove completed job from queue" off, completed
// ones too (Start runs one again). The server already leaves out the ones it removed.
// (stopped jobs too, so a job stopped or cancelled stays to run again or Remove; they were left
// out, and a stopped job looked deleted)
const visibleQueue = () => (S ? S.jobs.filter((j) => !(j.status === 'done' && S.config.removeDone)) : []);
const cfg = () => S.config;
const running = () => S && (S.status.state === 'running' || S.status.state === 'paused');

// ---------------------------------------------------------------- the running job, followed along its paths
// The route, where each reported position goes on it and where the head is drawn: follow.js (shared
// with the server, which fits its timing to each finished job and sends it as motion.follow)
const PF = window.PathlineFollow;
const follow = PF.follower();
const followMotion = () => PF.motionFor(S.motion, cfg());
const routeOf = (pkg) => PF.routeOf(pkg, followMotion());
const routeAt = PF.routeAt;
const followHead = (st, pkg) => PF.place(follow, st, pkg, performance.now(), followMotion());
const predicted = () => PF.draw(follow, S.status.state === 'running', performance.now());

// following this package's run (its route fits the reported positions)?
const following = (pkg) => !!(follow.job && follow.route && follow.found && S && S.status.job === follow.job && pkg && pkg !== 'loading' && follow.miss < 6 && ui.pkgs[follow.job] === pkg);

// what's been run: the cut and engraved parts of the route up to segment k (and point p on it).
// Engraving lines are drawn one each (their pieces joined), and only one every ROW_GAP mm: an island
// has up to thousands of lines 0.024 mm apart, far finer than the screen shows
const ROW_GAP = 0.1;
function doneD(k0, k1, p) {
  let d = '';
  const segs = follow.route.segs;
  const f = (q) => q[0].toFixed(2) + ' ' + q[1].toFixed(2);
  // (a cut's segments joined where one starts at the last one's end: half the path's size)
  let a = null, b = null, lastY = null, pen = null;
  const flush = () => { if (a && (lastY === null || Math.abs(a[1] - lastY) >= ROW_GAP)) { d += 'M' + f(a) + 'L' + f(b); lastY = a[1]; } a = null; pen = null; };
  for (let k = k0; k <= k1 && k < segs.length; k++) {
    const g = segs[k];
    const end = k === k1 && p ? p : g.b;
    if (g.kind === 'row') {
      if (a && g.a[1] === a[1]) b = end;
      else { flush(); a = g.a; b = end; }
      continue;
    }
    if (a) flush();
    if (g.kind === 'travel' || g.kind === 'wait') { lastY = null; pen = null; continue; }
    if (g.kind === 'step') continue;
    d += (pen && pen[0] === g.a[0] && pen[1] === g.a[1] ? '' : 'M' + f(g.a)) + 'L' + f(end);
    pen = end;
  }
  flush();
  return d;
}

// The running job's time left, counting down a second a second: from the server's figure (the
// estimate × progress left) it moved in uneven steps with each refresh, and stood still while a
// long part was cut. The count runs on its own, kept within 2 s of the server's figure; it stops
// while the job is paused or its marks are read (no progress yet)
function remaining() {
  const st = S.status;
  const job = S.jobs.find((j) => j.id === st.job);
  if (!job) return 0;
  const server = (job.seconds || 0) * (1 - (Number(st.progress) || 0));
  const now = performance.now();
  const r = ui.remain;
  if (!r || r.job !== st.job || r.total !== job.seconds) { ui.remain = { job: st.job, total: job.seconds, v: server, at: now }; return server; }
  const moving = st.state === 'running' && st.progress > 0;
  let v = r.v - (moving ? (now - r.at) / 1000 : 0);
  v = Math.max(0, Math.min(server + 2, Math.max(server - 2, v)));
  Object.assign(r, { v, at: now });
  return v;
}
setInterval(() => {
  if (!S || !running() || ui.view !== 'queue') return;
  const el = document.getElementById('remain');
  if (el) { const t = hms(remaining()); if (el.textContent !== t) el.textContent = t; }
}, 250);

// between redraws: the head, its crosshair and the run so far move on (about 30 times a second)
let lastFrame = 0;
function followFrame(ts) {
  requestAnimationFrame(followFrame);
  if (ts - lastFrame < 33 || !S || ui.view !== 'queue') return;
  lastFrame = ts;
  const svg = document.getElementById('bedview');
  if (!svg || svg.dataset.follow !== follow.job || !following(ui.pkgs[follow.job])) return;
  const { k, p } = predicted();
  const step = follow.route.segs[k].step;
  let first = k;
  while (first > 0 && follow.route.segs[first - 1].step === step) first--;
  const set = (id, attrs) => { const el = document.getElementById(id); if (el) for (const a in attrs) el.setAttribute(a, attrs[a]); };
  if (follow.doneK !== first) { set('run-done', { d: doneD(0, first - 1) }); follow.doneK = first; }
  set('run-now', { d: doneD(first, k, p) });
  set('head-vx', { x1: p[0], x2: p[0] }); set('head-hy', { y1: p[1], y2: p[1] });
  set('head-ring', { cx: p[0], cy: p[1] }); set('head-dot', { cx: p[0], cy: p[1] });
}
requestAnimationFrame(followFrame);

// ---------------------------------------------------------------- drawing
// A job's artwork, drawn once. The screen is redrawn every 0.7 s; the X28 sheet's 1325 paths
// (34 000 points) made each redraw 2.3 MB of markup (bed view and its two thumbnails), 60–100 ms
// of script before any layout, and clicks landed on parts that had just been replaced. The
// artwork goes in as an empty <g data-art>, and render() moves the shapes already drawn across
// into it (artFill), so only what changes is rebuilt
const art = { ids: new WeakMap(), html: new Map(), n: 0 };
function artSlot(pkg, big) {
  let id = art.ids.get(pkg);
  if (!id) { id = 'a' + ++art.n; art.ids.set(pkg, id); }
  const [W] = cfg().bed;
  const key = id + (big ? 'b' : 's') + (ui.dark ? 'd' : 'l') + W;
  if (!art.html.has(key)) {
    let s = '';
    const sw = W / (big ? 500 : 260);
    for (const e of pkg.entities || []) {
      const col = aciHex(e.aci);
      for (const p of e.paths || []) {
        const d = 'M' + p.p.map((q) => q[0].toFixed(2) + ' ' + q[1].toFixed(2)).join('L') + (p.c ? 'Z' : '');
        s += '<path d="' + d + '" fill="none" ' + (col ? 'stroke="' + col + '"' : 'class="ink"') + ' stroke-width="' + sw + '" vector-effect="non-scaling-stroke" style="stroke-width:' + (big ? 1.5 : 1) + 'px"/>';
      }
    }
    // punch steps (plotters / routers): a ring at each strike point
    const rr = Math.max(0.8, W / 600);
    for (const t of pkg.toolpath || []) {
      if (t.type !== 'punch' || !Array.isArray(t.p)) continue;
      for (const q of t.p) if (Array.isArray(q) && Number.isFinite(q[0]) && Number.isFinite(q[1])) {
        s += '<circle cx="' + q[0].toFixed(2) + '" cy="' + q[1].toFixed(2) + '" r="' + rr.toFixed(2) + '" fill="none" class="ink" vector-effect="non-scaling-stroke" style="stroke-width:' + (big ? 1.5 : 1) + 'px"/>';
      }
    }
    art.html.set(key, s);
    // (the last few jobs' only)
    while (art.html.size > 24) art.html.delete(art.html.keys().next().value);
  }
  return '<g data-art="' + key + '"></g>';
}
// after the screen's markup is replaced: the artwork drawn last time into its places again (the
// same nodes, not parsed afresh), new artwork drawn once
function artFill(old) {
  for (const g of $app.querySelectorAll('g[data-art]')) {
    const k = g.dataset.art;
    const prev = old.get(k);
    if (prev && prev.length) g.replaceWith(prev.shift());
    else g.innerHTML = art.html.get(k) || '';
  }
}
// a job's thumbnail as a picture: drawn once, then cached by the browser. As live drawing, the
// two X8/X28 thumbnails alone (1325 paths each) were laid out again at every redraw
const thumbs = new Map();
function thumbImg(pkg) {
  const [W, H] = cfg().bed;
  const key = artSlot(pkg, false).match(/data-art="([^"]+)"/)[1];
  let url = thumbs.get(key);
  if (!url) {
    const cs = getComputedStyle($app);
    const v = (n, d) => (cs.getPropertyValue(n) || '').trim() || d;
    const sh = pkg.sheet;
    const sheet = sh ? '<rect x="' + sh.x + '" y="' + sh.y + '" width="' + sh.w + '" height="' + sh.h + '" fill="' + v('--sheet', '#FBFBFC') + '" stroke="' + v('--bed-line', '#CDD2D9') + '" stroke-width="' + W / 600 + '"/>' : '';
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet"><style>.ink{stroke:' + v('--text', '#111') + '}</style>' + sheet + art.html.get(key) + '</svg>';
    url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    thumbs.set(key, url);
    while (thumbs.size > 24) { const k = thumbs.keys().next().value; URL.revokeObjectURL(thumbs.get(k)); thumbs.delete(k); }
  }
  return '<img class="bedsvg" src="' + url + '" alt="" draggable="false" style="aspect-ratio:' + W + '/' + H + '">';
}
// Under the bed: the head Z axis's state and the height map's key
function zLine() {
  const z = S.zaxis;
  if (!z || !z.enabled) return '';
  const m = z.mesh;
  const what = z.following === 'following' ? 'following the sheet' : z.following === 'holding' ? 'holding high (not sure where the head is)' : z.following === 'up' ? 'up' : z.state === 'ready' ? 'ready' : z.state + (z.fault ? ': ' + z.fault : '');
  const key = m ? '<span style="display:inline-flex;align-items:center;gap:6px"><span style="width:28px;height:8px;border-radius:2px;background:linear-gradient(90deg,hsl(212 70% 50%),hsl(0 0% 92%),hsl(8 75% 50%))"></span>sheet ' + m.min.toFixed(1) + ' to +' + m.max.toFixed(1) + ' mm, steepest ' + (m.slope * 100).toFixed(1) + ' %</span>' : '<span>no height map: Scan height</span>';
  return '<span class="lbl" style="display:flex;flex-wrap:wrap;align-items:center;gap:12px"><span>Z axis ' + esc(what) + '</span>' + key + '</span>';
}

// The sheet's height map (Z axis → Scan): a cell per scanned point, blue where the sheet is low,
// red where it's high (against where focus was set), see-through. Cached by the map's time.
function meshSvg() {
  const m = S.zaxis && S.zaxis.mesh;
  if (!m || !m.h) return '';
  if (ui.meshSvg && ui.meshSvg.at === m.at) return ui.meshSvg.svg;
  const span = Math.max(0.2, Math.abs(m.min), Math.abs(m.max));
  let s = '<g aria-hidden="true" opacity="0.45">';
  for (let j = 0; j < m.ny; j++) for (let i = 0; i < m.nx; i++) {
    const v = m.h[j * m.nx + i] / span; // −1 … 1
    const col = v >= 0 ? 'hsl(8 75% ' + (92 - 42 * v).toFixed(0) + '%)' : 'hsl(212 70% ' + (92 + 42 * v).toFixed(0) + '%)';
    s += '<rect x="' + (m.x0 + (i - 0.5) * m.dx).toFixed(1) + '" y="' + (m.y0 + (j - 0.5) * m.dy).toFixed(1) + '" width="' + m.dx.toFixed(1) + '" height="' + m.dy.toFixed(1) + '" fill="' + col + '"/>';
  }
  s += '</g>';
  ui.meshSvg = { at: m.at, svg: s };
  return s;
}

function bedSvg(pkg, opts = {}) {
  const [W, H] = cfg().bed;
  if (!opts.head && pkg && pkg !== 'loading') return thumbImg(pkg);
  let body = '';
  if (pkg && pkg !== 'loading') {
    if (pkg.sheet) body += '<rect x="' + pkg.sheet.x + '" y="' + pkg.sheet.y + '" width="' + pkg.sheet.w + '" height="' + pkg.sheet.h + '" fill="var(--sheet)" stroke="var(--bed-line)" stroke-width="' + W / 600 + '"/>';
  }
  // the head Z axis's height map of the sheet, under the artwork
  if (opts.big) body += meshSvg();
  if (pkg && pkg !== 'loading') body += artSlot(pkg, !!opts.big);
  // zoomed in, the head ring and markers keep their size on screen
  const r = Math.max(W, H) / 70 / (opts.head ? ui.zoom.k : 1);
  // where an anchored job's top-left corner was pinned (green, as in the design)
  // (pkg is 'loading' while it's fetched: a string, whose old .anchor() method is always there)
  if (opts.big && pkg && pkg !== 'loading' && pkg.anchor) {
    body += '<circle cx="' + pkg.anchor.x + '" cy="' + pkg.anchor.y + '" r="' + r * 0.6 + '" fill="var(--bed)" stroke="var(--ok-dot)" stroke-width="' + r / 4 + '"/>';
  }
  // print and cut: where the camera found the registration marks (green rings), each as it's
  // found; only on the running job's bed (opts.marks), not on another job picked meanwhile
  if (opts.head && opts.marks && Array.isArray(S.status.marks)) {
    for (const m of S.status.marks) body += '<circle cx="' + m[0] + '" cy="' + m[1] + '" r="' + r * 0.7 + '" fill="none" stroke="var(--ok-dot)" vector-effect="non-scaling-stroke" style="stroke-width:2px"/><circle cx="' + m[0] + '" cy="' + m[1] + '" r="' + r * 0.12 + '" fill="var(--ok-dot)"/>';
  }
  // what's been run of this job: along its own paths while the head can be followed on them,
  // else the trace of where the head has been
  const along = opts.head && following(pkg);
  let at = null;
  if (along) {
    const pr = predicted();
    at = pr.p;
    let first = pr.k;
    while (first > 0 && follow.route.segs[first - 1].step === follow.route.segs[pr.k].step) first--;
    follow.doneK = first;
    const line = (id, d) => '<path id="' + id + '" d="' + d + '" fill="none" stroke="var(--ink)" vector-effect="non-scaling-stroke" style="stroke-width:2.5px" stroke-linecap="round"/>';
    body += line('run-done', doneD(0, first - 1)) + line('run-now', doneD(first, pr.k, pr.p));
  } else if (opts.head && ui.trail.pts.length > 1) {
    body += '<polyline points="' + ui.trail.pts.map((p) => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ') + '" fill="none" stroke="var(--ink)" stroke-opacity="0.45" vector-effect="non-scaling-stroke" style="stroke-width:1.5px" stroke-linejoin="round"/>';
  }
  // the toolhead: crosshair across the bed and a ring at its position (only when it's known;
  // followed along the job, where it's predicted to be now)
  if (opts.head && Number.isFinite(S.status.pos.x) && S.status.link === 'online') {
    const [x, y] = at || [S.status.pos.x, S.status.pos.y];
    body += '<line id="head-vx" x1="' + x + '" y1="0" x2="' + x + '" y2="' + H + '" stroke="var(--ink)" stroke-opacity="0.35" vector-effect="non-scaling-stroke" stroke-dasharray="4 4" style="stroke-width:1px"/>' +
      '<line id="head-hy" x1="0" y1="' + y + '" x2="' + W + '" y2="' + y + '" stroke="var(--ink)" stroke-opacity="0.35" vector-effect="non-scaling-stroke" stroke-dasharray="4 4" style="stroke-width:1px"/>' +
      '<circle id="head-ring" cx="' + x + '" cy="' + y + '" r="' + r + '" fill="var(--accent-ring)" stroke="var(--ink)" stroke-width="' + r / 4 + '"/><circle id="head-dot" cx="' + x + '" cy="' + y + '" r="' + r / 4 + '" fill="var(--ink)"/>';
  }
  if (!opts.head) return '<svg class="bedsvg" viewBox="0 0 ' + W + ' ' + H + '" style="aspect-ratio:' + W + '/' + H + '" preserveAspectRatio="xMidYMid meet" aria-hidden="true">' + body + '</svg>';
  // with the head shown: the whole viewport, zoomed and panned (bedViewBox)
  return '<svg id="bedview"' + (along ? ' data-follow="' + esc(follow.job) + '"' : '') + ' viewBox="' + bedViewBox().join(' ') + '" style="display:block;width:100%;height:100%;touch-action:none;cursor:grab" preserveAspectRatio="xMidYMid meet" aria-hidden="true">' +
    '<rect x="0" y="0" width="' + W + '" height="' + H + '" rx="' + (W / 200).toFixed(2) + '" fill="var(--bed)" stroke="var(--bed-line)" vector-effect="non-scaling-stroke" style="stroke-width:1px"/>' + body + '</svg>';
}

// ---------------------------------------------------------------- bed view: zoom and pan
// ui.zoom: k (1 = whole bed) and the centre (bed mm) of what's shown. Wheel or pinch to
// zoom, drag to pan, the +/−/Fit buttons, or double-click to fit again.
function bedViewBox() {
  const [W, H] = cfg().bed;
  // at 1×, a margin round the bed so the whole head ring shows at the edges and corners
  const m = (Math.max(W, H) / 70) * 1.4;
  const z = ui.zoom;
  const w = (W + 2 * m) / z.k, h = (H + 2 * m) / z.k;
  const cx = z.k === 1 || !Number.isFinite(z.cx) ? W / 2 : z.cx, cy = z.k === 1 || !Number.isFinite(z.cy) ? H / 2 : z.cy;
  return [cx - w / 2, cy - h / 2, w, h].map((v) => +v.toFixed(2));
}
function zoomBed(f, at) {
  const [W, H] = cfg().bed;
  const z = ui.zoom;
  const k = Math.max(1, Math.min(40, z.k * f));
  const vb = bedViewBox();
  const c = [vb[0] + vb[2] / 2, vb[1] + vb[3] / 2];
  const p = at || c;
  const g = k / z.k;
  // the point under the pointer stays put
  z.cx = Math.max(0, Math.min(W, p[0] + (c[0] - p[0]) / g));
  z.cy = Math.max(0, Math.min(H, p[1] + (c[1] - p[1]) / g));
  z.k = k;
  applyBedView();
}
// moves the viewport without redrawing the page (smooth while dragging)
function applyBedView() {
  const svg = document.getElementById('bedview');
  if (!svg) return;
  svg.setAttribute('viewBox', bedViewBox().join(' '));
  const pct = document.getElementById('bedzoom');
  if (pct) pct.textContent = Math.round(ui.zoom.k * 100) + ' %';
  clearTimeout(applyBedView.t);
  applyBedView.t = setTimeout(render, 250); // then redraw, so the head ring keeps its size
}
// screen point → bed mm
function bedPoint(svg, e) {
  const m = svg.getScreenCTM();
  if (!m) return null;
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
  return [p.x, p.y];
}
function bedTools() {
  return '<div style="position:absolute;right:10px;bottom:10px;display:flex;align-items:center;gap:2px;padding:3px;border-radius:10px;background:var(--surface);box-shadow:var(--shadow-1)">' +
    '<button class="ib" data-a="zoomOut" aria-label="Zoom out" style="width:38px;height:38px;font-size:20px">−</button>' +
    '<span id="bedzoom" class="mono lbl" style="min-width:48px;text-align:center">' + Math.round(ui.zoom.k * 100) + ' %</span>' +
    '<button class="ib" data-a="zoomIn" aria-label="Zoom in" style="width:38px;height:38px;font-size:20px">+</button>' +
    '<button class="tb sm" data-a="zoomFit" style="height:38px">Fit</button></div>';
}

// A stopped job the laser had got part way through (src/machine.js continueJob: the Trotec)
const canContinue = (j) => !!(j && j.status === 'stopped' && j.reached && Number.isInteger(j.reached.i) && cfg().controller === 'trotec');
// where it got to, in words (as machine.js reachedText)
function reachedText(r) {
  if (!r) return 'the start';
  const part = r.k ? 'part ' + r.k + (r.of ? ' of ' + r.of : '') : 'step ' + (r.i + 1);
  if (!Number.isInteger(r.sub)) return part;
  return (r.op === 'engrave' ? 'line ' : 'cut ') + (r.sub + 1) + (r.n ? ' of ' + r.n : '') + ' in ' + part;
}

function jobBox(pkg) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const s of (pkg && pkg.toolpath) || []) {
    const pts = s.p || (s.box ? [[s.box[0], s.box[1]], [s.box[2], s.box[3]]] : []);
    for (const [x, y] of pts) { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); }
  }
  return Number.isFinite(b[0]) ? b : null;
}

// ---------------------------------------------------------------- header
// The machine's status, shown top right:
// orange = a warning or error that needs attention (flagged), red = not connected,
// blue = processing, green = connected and ready
const STATUS_COLOR = { warn: 'var(--warn-dot)', off: 'var(--err-dot)', busy: 'var(--accent)', ok: 'var(--ok-dot)' };
function machineStatus() {
  if (!S || S.offline) return { key: 'off', label: 'Pathline Run isn\'t responding', detail: 'The screen lost contact with Pathline Run.' };
  const st = S.status;
  if (!S.config.configured) return { key: 'off', label: 'No machine set up', detail: 'Add the machine Pathline Run controls: Setup → Add machine.', action: ['go', 'Set up a machine', 'setup'] };
  if (st.state === 'alarm') return { key: 'warn', flag: true, label: 'Error', detail: st.message, action: ['clearAlarm', 'Clear error'] };
  if (st.link === 'online' && st.interlock) return { key: 'warn', flag: true, label: 'Lid open', detail: 'Close the lid: the machine won\'t move or fire while it\'s open.' };
  if (st.link !== 'online') return { key: 'off', label: st.link === 'connecting' ? 'Connecting…' : 'Not connected', detail: st.message, action: ['reconnect', 'Reconnect'] };
  if (st.state === 'running' || st.state === 'paused' || st.state === 'framing') return { key: 'busy', label: st.state === 'paused' ? 'Processing · paused' : st.state === 'framing' ? 'Framing' : 'Processing', detail: st.message };
  return { key: 'ok', label: 'Connected', detail: S.info.model || '' };
}

function connText(c) {
  const m = c.connection;
  if (m.mode === 'sim') return 'Simulated';
  if (m.mode === 'udp') return 'Network · ' + (m.ip || 'no IP set');
  if (m.mode === 'tcp') return 'TCP · ' + (m.host || 'no host set') + ':' + m.tcpPort;
  if (!m.port || m.port === 'auto') return 'USB · automatic' + (S.info.port ? ' (' + S.info.port + ')' : '');
  return 'USB · ' + m.port;
}

// the panel under the machine name: status, connection details, what to do
function machinePanel() {
  const c = cfg();
  const st = S.status;
  const ms = machineStatus();
  const row = (l, v) => '<div style="display:grid;grid-template-columns:120px minmax(0,1fr);gap:10px;align-items:baseline;padding:6px 0;border-bottom:1px solid var(--line-soft)"><span class="lbl">' + l + '</span><span style="overflow-wrap:anywhere">' + v + '</span></div>';
  const addrs = ui.net && ui.net.adapters ? ui.net.adapters.filter((a) => a.addresses.length).map((a) => a.addresses.map((x) => esc(x.ip) + ':' + ui.net.port).join(', ') + ' <span class="lbl">(' + esc(a.label) + ')</span>').join('<br>') : '…';
  return '<div role="dialog" aria-label="Machine status" class="pop" style="position:absolute;right:0;top:56px;width:360px;padding:16px;gap:10px;border-radius:12px;z-index:60;cursor:default">' +
    '<div style="display:flex;align-items:center;gap:10px"><span style="width:12px;height:12px;border-radius:50%;background:' + STATUS_COLOR[ms.key] + ';flex:none"></span><span style="font-size:17px;font-weight:600">' + esc(ms.label) + '</span></div>' +
    (ms.key === 'warn' || ms.key === 'off' ? '<div style="padding:10px 12px;border-radius:10px;background:' + (ms.key === 'warn' ? 'var(--warn-soft)' : 'var(--err-soft)') + ';color:' + (ms.key === 'warn' ? 'var(--warn)' : 'var(--err)') + ';line-height:1.4">' + esc(ms.detail || '') + '</div>' : '') +
    '<div>' + (c.configured ? row('Machine', esc(c.name)) + row('Controller', c.controller === 'ruida' ? 'Ruida' : 'Trotec') + row('Connection', esc(connText(c))) : row('Machine', 'None yet')) +
    (S.info.model ? row('Model', esc(S.info.model)) : '') + (S.info.firmware ? row('Firmware', esc(S.info.firmware)) : '') +
    (st.link === 'online' && Number.isFinite(st.pos.x) ? row('Head', '<span class="mono">X ' + shownPos(st).x.toFixed(1) + '  Y ' + shownPos(st).y.toFixed(1) + ' mm</span>') : '') +
    row('Pathline connects to', '<span class="mono">' + addrs + '</span>') + '</div>' +
    '<div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap">' +
    (c.configured ? '<button class="tb sm" data-a="go" data-v="setup">Machine setup</button>' : '') +
    (ms.action ? '<button class="btn-primary" style="height:40px" data-a="' + ms.action[0] + '"' + (ms.action[2] ? ' data-v="' + ms.action[2] + '"' : '') + '>' + ms.action[1] + '</button>' : '') + '</div></div>';
}

function header() {
  const ms = machineStatus();
  const dot = STATUS_COLOR[ms.key];
  const views = [['queue', 'Queue', ICON.queue], ['jog', 'Jog', ICON.jog], ['history', 'History', ICON.history], ['setup', 'Setup', ICON.gear]];
  const nq = visibleQueue().length;
  const c = S ? cfg() : null;
  return '<header class="hmi-bar">' +
    '<div style="display:flex;align-items:center;gap:10px"><div style="position:relative">' +
    '<button class="ib" data-a="nav" aria-label="Menu" aria-expanded="' + ui.navOpen + '">' + ic(ICON.menu) + '</button>' +
    (ui.navOpen ? '<div role="menu" class="pop" style="position:absolute;left:0;top:52px;min-width:230px">' +
      '<button role="menuitem" class="opt" data-a="go" data-v="setup">' + (S && !S.config.configured ? 'Add machine' : 'Machine setup') + '</button>' +
      '<button role="menuitem" class="opt" data-a="log">Diagnostics log</button>' +
      (S && S.here ? '<button role="menuitem" class="opt" data-a="monitorQr">Pathline Monitor on a phone…</button>' : '') +
      (S && S.here && S.config.configured ? '<button role="menuitem" class="opt" data-a="removeMachine" style="color:var(--err)">Remove machine…</button>' : '') +
      '<div class="sep"></div>' +
      '<button role="menuitem" aria-label="Dark mode ' + (ui.dark ? 'on' : 'off') + '" class="opt" data-a="theme" style="justify-content:space-between">' +
      '<span style="display:inline-flex;align-items:center;gap:10px">' + ic(ui.dark ? ICON.moon : ICON.sun, 18) + 'Dark mode</span>' +
      '<span class="sw" aria-hidden="true" aria-checked="' + ui.dark + '" style="pointer-events:none"></span></button>' +
      '<div class="sep"></div>' + (S && S.here ? '<button role="menuitem" class="opt" data-a="checkUpdate">Check for updates…</button>' : '') +
      '<button role="menuitem" class="opt" data-a="whatsNew">What\'s new</button><button role="menuitem" class="opt" data-a="about">About</button></div>' : '') +
    '</div><div class="brand"><img class="brand-mark" src="icon.svg" width="34" height="34" alt=""><span class="word">Pathline <span style="font-weight:400">Run</span></span></div></div>' +
    '<nav aria-label="Views" class="tabs views" style="flex:1 1 280px">' + views.map(([k, l, d]) =>
      '<button data-a="go" data-v="' + k + '" aria-current="' + (ui.view === k ? 'page' : 'false') + '">' + ic(d) + '<span class="lab">' + l + '</span>' + (k === 'queue' ? '<span class="count">' + nq + '</span>' : '') + '</button>').join('') + '</nav>' +
    '<div style="display:flex;align-items:center;gap:8px">' + updateChip() +
    (c ? '<div style="position:relative"><button data-a="machMenu" aria-haspopup="dialog" aria-expanded="' + !!ui.machOpen + '" aria-label="' + esc((c.configured ? c.name : 'No machine') + ': ' + ms.label) + '" title="' + esc(ms.label) + '" style="display:flex;align-items:center;gap:10px;height:48px;padding:0 12px 0 8px;border:1px solid ' + (ms.flag ? STATUS_COLOR.warn : 'var(--line-strong)') + ';border-radius:var(--ctl-r);background:var(--surface);color:var(--text);cursor:pointer;text-align:left">' +
      (c.controller === 'ruida' && c.type === 'plotter' ? '<span class="badge" style="background:var(--badge-plotter)">PLOTTER</span>' : '<span class="badge">LASER</span>') + '<span style="display:flex;flex-direction:column;line-height:1.2"><span style="font-weight:600">' + esc(c.configured ? c.name : 'No machine') + '</span><span class="lbl">' + esc(ms.label) + '</span></span>' +
      (ms.flag ? '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" style="flex:none"><path d="M12 3L2 21h20z" fill="' + STATUS_COLOR.warn + '"/><path d="M12 10v5 M12 17.5v.5" stroke="#FFFFFF" stroke-width="2.2" stroke-linecap="round"/></svg>' : '') +
      '<span aria-hidden="true"' + (ms.key === 'busy' ? ' class="loop"' : '') + ' style="width:11px;height:11px;border-radius:50%;background:' + dot + (ms.key === 'busy' ? ';animation:plr-pulse 1.4s ease-in-out infinite' : '') + '"></span></button>' +
      (ui.machOpen ? machinePanel() : '') + '</div>' : '') +
    '</div></header>';
}

// ---------------------------------------------------------------- updates (as in Pathline)
// The installed app checks when it opens and every minute. A found update
// asks first (Later / Download and install), the download shows its progress,
// then Restart and install. Nothing downloads or installs without a tap. Only
// the machine's own screen sees this, not browsers elsewhere on the network.
let seenSeq = null;
function followUpdate(u) {
  if (!u || !S.here) return;
  const first = seenSeq === null;
  if (u.seq === seenSeq) return;
  seenSeq = u.seq;
  const open = ui.dlg && ui.dlg.kind === 'update';
  if (open) return; // the window follows the state on its own
  if (u.state === 'available' && !first) ui.dlg = { kind: 'update' };
  else if (u.state === 'downloading' && first) ui.dlg = { kind: 'update' };
  else if (u.state === 'ready') toast('Pathline Run ' + u.version + ' is ready to install', { action: 'Restart and install', onAction: 'install', ms: 20000 });
  else if (u.state === 'error') toast('The update didn\'t download: ' + (u.message || 'no connection'), { action: 'Try again', onAction: 'download', ms: 12000 });
}

// header: while an update downloads, and once it's ready
function updateChip() {
  const u = S && S.update;
  if (!u || !S.here) return '';
  if (u.state === 'ready') return '<button class="tb sm" data-a="showUpdate" style="border-color:var(--ok-dot);color:var(--ok)">Update ' + esc(u.version) + ' ready</button>';
  if (u.state === 'downloading') return '<button class="tb sm" data-a="showUpdate">Downloading ' + Math.round(u.percent || 0) + ' %</button>';
  return '';
}

const mb = (b) => (b / 1048576).toFixed(1) + ' MB';
function updateWindow() {
  const u = S.update;
  const v = esc(u.version || '');
  const btns = (list) => '<div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap">' + list.map(([l, a, primary, off]) => '<button class="' + (primary ? 'btn-primary' : 'tb') + '" data-a="' + a + '"' + (off ? ' disabled' : '') + '>' + l + '</button>').join('') + '</div>';
  let inner;
  if (u.state === 'available') {
    inner = '<span class="h-sec" style="font-size:18px">Update available</span><span style="color:var(--text-2);line-height:1.5">Pathline Run ' + v + ' is available. You have ' + esc(u.current) + '.</span>' +
      btns([['Later', 'close'], ['Download and install', 'download', true]]);
  } else if (u.state === 'downloading') {
    const pct = Math.max(1, Math.min(100, u.percent || 0));
    inner = '<span class="h-sec" style="font-size:18px">Downloading Pathline Run ' + v + '</span>' +
      '<div role="progressbar" aria-valuenow="' + Math.round(pct) + '" style="height:12px;border-radius:6px;background:var(--sunken);box-shadow:inset 0 0 0 1px var(--line);overflow:hidden"><div style="height:100%;width:' + pct + '%;background:var(--action);transition:width .3s ease-out"></div></div>' +
      '<span class="mono" style="color:var(--text-2)">' + Math.round(u.percent || 0) + ' %' + (u.total ? ' · ' + mb(u.transferred || 0) + ' of ' + mb(u.total) : '') + (u.bytesPerSecond ? ' · ' + mb(u.bytesPerSecond) + '/s' : '') + '</span>' +
      '<span class="lbl">The machine keeps working. You\'ll be told when it\'s ready.</span>' + btns([['Hide', 'close']]);
  } else if (u.state === 'ready') {
    const busy = running();
    inner = '<span class="h-sec" style="font-size:18px">Update ready to install</span><span style="color:var(--text-2);line-height:1.5">Pathline Run ' + v + ' has downloaded. Restarting installs it and opens Pathline Run again. Queued jobs and settings are kept.' +
      (busy ? '<br><b>A job is running: restart once it has finished.</b>' : '') + '</span>' + btns([['Later', 'close'], ['Restart and install', 'install', true, busy]]);
  } else if (u.state === 'error') {
    inner = '<span class="h-sec" style="font-size:18px">Update didn\'t download</span><div class="errbox">' + esc(u.message || 'The download failed.') + '</div>' + btns([['Close', 'close'], ['Try again', 'download', true]]);
  } else {
    ui.dlg = null;
    return '';
  }
  return '<div class="scrim"><div role="dialog" aria-label="Pathline Run update" class="dlg">' + inner + '</div></div>';
}

function changelogWindow(entries, title) {
  return '<div class="scrim"><div role="dialog" aria-label="What\'s new" class="dlg" style="max-width:560px"><span class="h-sec" style="font-size:18px">' + esc(title) + '</span>' +
    entries.map((c) => '<section style="display:flex;flex-direction:column;gap:6px;padding-top:8px;border-top:1px solid var(--line-soft)"><span style="font-weight:600">Pathline Run ' + esc(c.version) + '</span>' + (c.date ? '<span class="lbl">' + esc(c.date) + '</span>' : '') +
      [['New', c.added], ['Fixed', c.fixed]].filter(([, l]) => l && l.length).map(([label, l]) => '<span class="lbl" style="font-weight:600;text-transform:uppercase;letter-spacing:.04em">' + label + '</span><ul style="margin:0;padding-left:20px;line-height:1.5;color:var(--text-2)">' + l.map((t) => '<li>' + esc(t) + '</li>').join('') + '</ul>').join('') + '</section>').join('') +
    '<div style="display:flex;justify-content:flex-end"><button class="btn-primary" data-a="close">Got it</button></div></div></div>';
}

function messageWindow(title, msg) {
  return '<div class="scrim"><div role="dialog" aria-label="' + esc(title) + '" class="dlg"><span class="h-sec" style="font-size:18px">' + esc(title) + '</span><span style="color:var(--text-2);line-height:1.5">' + esc(msg) + '</span>' +
    '<div style="display:flex;justify-content:flex-end"><button class="btn-primary" data-a="close">Close</button></div></div></div>';
}

// ---------------------------------------------------------------- queue view
// the processes the job uses (a step of its toolpath names it): a material's others are left out
// The job's processes. editJob: the id of a queued job whose power and speed can be changed
// here before it runs (Edit on a row; Save sends it, POST /jobs/{id}/process)
function procRows(pkg, editJob) {
  const used = new Set((pkg.toolpath || []).map((s) => s.process).filter((i) => i !== undefined));
  const pe = ui.pe && ui.pe.job === editJob ? ui.pe : null;
  return (pkg.processes || []).filter((p) => !used.size || used.has(p.index)).map((p) => {
    const laser = p.power !== undefined;
    const pv = p.tool !== undefined && p.proc === undefined
      ? String(p.tool).split(' · ')[0] + ' · ' + p.speed + ' mm/s' + (p.passes > 1 ? '  ×' + p.passes : '') // plotter: tool and speed
      : p.proc === 'Engrave' ? 'P ' + p.power + ' %  V ' + p.speed + ' mm/s  ' + p.f + ' DPI' : 'P ' + p.power + ' %  V ' + p.speed + ' mm/s' + (p.passes > 1 ? '  ×' + p.passes : '');
    const chips = '<span style="display:flex;gap:3px">' + (p.aci || []).slice(0, 4).map((n) => '<span class="chip" title="ACI ' + n + '" style="background:' + (aciHex(n) || 'var(--text)') + ';color:' + (n === 7 ? 'var(--surface)' : aciFg(n)) + '">' + n + '</span>').join('') + '</span>';
    // being changed: the two fields, Save and Cancel
    if (pe && pe.index === p.index) {
      const field = (k, label, unit) => '<label style="display:flex;align-items:center;gap:6px"><span class="lbl">' + label + '</span><input class="mono" inputmode="decimal" data-pe="' + k + '" value="' + esc(pe[k]) + '" aria-label="' + label + '" style="width:76px;height:40px;padding:0 8px;border-radius:8px;border:1px solid var(--line-strong);background:var(--surface);color:var(--text);font-size:16px"><span class="lbl">' + unit + '</span></label>';
      return '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:8px 2px;border-bottom:1px solid var(--line-soft);background:var(--accent-soft);border-radius:8px">' + chips +
        '<span style="flex:1 1 120px;min-width:0;font-weight:500">' + esc(p.name) + '</span>' +
        (laser ? field('power', 'Power', '%') : '') + field('speed', 'Speed', 'mm/s') +
        '<button class="tb sm" data-a="procCancel">Cancel</button><button class="btn-primary" style="height:40px" data-a="procSave">Save</button></div>';
    }
    // changed here: the setting in the accent colour, what Pathline sent under it
    const was = p.was ? '<span class="lbl" title="As Pathline sent it" style="font-size:12px">was ' + (p.was.power !== undefined ? p.was.power + ' % · ' : '') + p.was.speed + ' mm/s</span>' : '';
    return '<div style="display:flex;align-items:center;gap:10px;min-height:34px;padding:2px;border-bottom:1px solid var(--line-soft)">' + chips +
      '<span style="flex:1;min-width:0">' + esc(p.name) + '</span>' +
      '<span style="display:flex;flex-direction:column;align-items:flex-end;gap:1px"><span class="mono" style="font-size:13px;white-space:nowrap;color:' + (p.was ? 'var(--accent)' : 'var(--text-2)') + ';font-weight:' + (p.was ? 600 : 400) + '">' + pv + '</span>' + was + '</span>' +
      (editJob && !pe ? '<button class="tb sm" data-a="procEdit" data-v="' + p.index + '" aria-label="Change power and speed of ' + esc(p.name) + '" title="Change power and speed">Edit</button>' : '') + '</div>';
  }).join('');
}

// X/Y as the machine's own panel shows them (Ruida: from the controller's origin, e.g. top
// right on a YC-1610); the bed view still draws in Pathline's top-left frame
const shownPos = (st) => st.mpos || st.pos;

// top of the preview: where the toolhead is now (live while a job runs)
function headReadout(st, isRun) {
  const ok = Number.isFinite(st.pos.x) && st.link === 'online';
  const label = isRun ? (st.state === 'paused' ? 'Toolhead · paused' : 'Toolhead · processing') : 'Toolhead';
  return '<div style="position:absolute;left:12px;top:12px;display:flex;align-items:center;gap:10px;padding:6px 12px;border-radius:8px;background:var(--surface);box-shadow:var(--shadow-1);font-size:13px">' +
    '<span aria-hidden="true" class="loop" style="width:10px;height:10px;border-radius:50%;background:var(--ink);box-shadow:0 0 0 3px var(--accent-ring)' + (isRun && st.state === 'running' ? ';animation:plr-pulse 1.2s ease-in-out infinite' : '') + '"></span>' +
    '<span style="color:var(--text-2)">' + label + '</span>' +
    (ok ? '<span class="mono" style="font-weight:500">X ' + shownPos(st).x.toFixed(1) + '</span><span class="mono" style="font-weight:500">Y ' + shownPos(st).y.toFixed(1) + '</span><span class="lbl">mm</span>' : '<span class="lbl">position unknown</span>') + '</div>';
}

function queueView() {
  const st = S.status;
  const q = visibleQueue();
  const job = q.find((j) => j.id === ui.sel) || null;
  const pkg = job ? ui.pkgs[job.id] : null;
  const isRun = running();
  const runJob = isRun ? S.jobs.find((j) => j.id === st.job) : null;
  const shown = runJob || job;

  const total = shown ? shown.seconds : 0;
  const frac = isRun ? st.progress : 0;
  ui.picked = ui.picked.filter((id) => q.some((j) => j.id === id && j.status === 'queued'));
  // Select (several jobs back to back) is for plotters / routers only
  const canMulti = cfg().type === 'plotter';
  if (!canMulti && ui.multi) { ui.multi = false; ui.picked = []; }
  const cantStart = (ui.multi ? !ui.picked.length : !job) || st.link !== 'online' || st.interlock || st.state === 'alarm' || st.state === 'framing';

  const list = q.map((j, i) => {
    const p = ui.pkgs[j.id];
    const ticked = ui.picked.includes(j.id);
    // Select mode: a tap ticks the job (and shows it); otherwise a tap shows it
    const tick = ui.multi && j.status === 'queued'
      ? '<span aria-hidden="true" style="position:absolute;left:16px;top:16px;width:24px;height:24px;border-radius:6px;display:flex;align-items:center;justify-content:center;box-shadow:var(--shadow-1);' +
        (ticked ? 'background:var(--accent);color:var(--on-accent)">' + ic('M5 12l5 5L19 7', 16) : 'background:var(--surface);border:2px solid var(--line-strong)">') + '</span>'
      : '';
    return '<div class="jobcard' + (j.id === ui.sel ? ' on' : '') + '">' +
      '<button class="pick" data-a="' + (ui.multi && j.status === 'queued' ? 'pick' : 'sel') + '" data-v="' + j.id + '" aria-pressed="' + (ui.multi ? ticked : j.id === ui.sel) + '">' + bedSvg(p) +
      '<span style="display:flex;flex-direction:column;gap:1px;line-height:1.3"><span style="font-weight:600">' + (i + 1) + '. ' + esc(j.name) + '</span>' +
      '<span class="lbl">' + esc(j.material || '—') + '</span><span class="lbl mono">' + stamp(j.receivedAt) + ' · ' + short(j.seconds) + '</span>' +
      // sent from outside the workshop network: from which Pathline Prepare, through Pathline Monitor
      (j.from ? '<span class="lbl" title="Sent from Pathline Prepare on ' + esc(j.from) + ' through Pathline Monitor">From ' + esc(j.from) + ' via Pathline Monitor</span>' : '') + '</span></button>' + tick +
      (j.status === 'running' ? '<span class="pill accent" style="position:absolute;top:16px;right:16px;box-shadow:var(--shadow-1)">Running</span>'
        : j.status === 'done' ? '<span class="pill ok" style="position:absolute;top:16px;right:16px;box-shadow:var(--shadow-1)">Done' + (j.runs > 1 ? ' ×' + j.runs : '') + '</span>'
        : j.status === 'stopped' ? '<span class="pill warn" style="position:absolute;top:16px;right:16px;box-shadow:var(--shadow-1)">Stopped</span>'
        : '<div class="ord"><button class="ib" data-a="up" data-v="' + j.id + '" aria-label="Move up"' + (i === 0 ? ' disabled' : '') + '>' + ic(ICON.chevUp, 18) + '</button><button class="ib" data-a="down" data-v="' + j.id + '" aria-label="Move down"' + (i === q.length - 1 ? ' disabled' : '') + '>' + ic(ICON.chevDown, 18) + '</button></div>') +
      '</div>';
  }).join('');
  // thumbnails need packages too
  for (const j of q) if (!ui.pkgs[j.id]) { ui.pkgs[j.id] = 'loading'; call('GET', LOCAL('/jobs/' + j.id + '/package')).then((p) => { ui.pkgs[j.id] = p; render(); }).catch(() => { delete ui.pkgs[j.id]; }); }

  const shownPkg = shown ? ui.pkgs[shown.id] : null;
  const warn = shown && shown.warnings && shown.warnings.length ? '<div class="warnbox">' + shown.warnings.map(esc).join('<br>') + '</div>' : '';
  const ctrlName = cfg().controller === 'ruida' ? 'Ruida' : 'Trotec';

  return '<div class="view fit qview">' +
    '<aside aria-label="Job queue" class="card qlist">' +
    '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:14px 14px 10px"><span class="h-sec">Queue</span><span class="lbl">' + q.length + (q.length === 1 ? ' job' : ' jobs') + '</span><span style="flex:1"></span>' +
    // Select: tick several jobs; Start runs them one after another (plotters / routers)
    (canMulti ? '<label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer" title="Tick several jobs, then Start runs them one after another"><span class="lbl" style="font-size:13px;color:var(--text-2)">' + (ui.multi ? ui.picked.length + ' ticked' : 'Select') + '</span><button role="switch" class="sw" aria-checked="' + !!ui.multi + '" data-a="multi" aria-label="Select several jobs"></button></label>' : '') +
    '<button class="tb sm" data-a="import">' + ic(ICON.upload, 16) + 'Import</button></div>' +
    '<div data-keep="qlist" style="flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:8px;padding:0 12px 12px">' + (list || '<div style="padding:28px 8px;text-align:center;color:var(--text-3)">No jobs yet. Send one from Pathline, or Import a file.</div>') + '</div>' +
    '<div style="display:flex;gap:8px;padding:12px;border-top:1px solid var(--line)"><button class="tb" data-a="remove"' + (!job || job.status === 'running' ? ' disabled' : '') + '>' + ic(ICON.trash, 18) + 'Remove</button></div></aside>' +

    '<main class="card qmain">' +
    '<div class="qtop">' +
    '<div class="qinfo" data-keep="qinfo">' +
    '<div style="display:flex;flex-direction:column;gap:4px"><h1 style="margin:0;font-size:24px;font-weight:600;line-height:1.2">' + esc(shown ? shown.name : 'No job selected') + '</h1>' +
    '<span style="color:var(--text-2)">' + esc(shown ? (shown.material || 'No material') + (cfg().configured ? ' · ' + cfg().name + ' · ' + ctrlName : '') : '') + '</span>' +
    (canContinue(job) && !isRun ? '<span class="lbl" style="color:var(--text-2)">Stopped after ' + esc(reachedText(job.reached)) + '. Continue runs the rest; Start runs it all again.</span>' : '') + '</div>' +
    // the two switches first, always in the same place (the material's processes below can be long)
    '<div style="display:flex;flex-direction:column;gap:2px;padding-bottom:8px;border-bottom:1px solid var(--line-soft)">' +
    // pin the job's top-left corner to the head: where the head is when Start is pressed, for that
    // run only (off puts the job back where Pathline placed it)
    (() => {
      const on = !!(job && (job.anchorAtStart || job.anchor));
      const off = !job || isRun;
      const here = Number.isFinite(st.pos.x) ? ' (now X ' + shownPos(st).x.toFixed(1) + ', Y ' + shownPos(st).y.toFixed(1) + ' mm)' : '';
      // print and cut: the top-left corner is the top-left registration mark, under the laser
      // (J0064: the camera was put over it, 42 mm out)
      const marks = !!(shownPkg && shownPkg !== 'loading' && (shownPkg.toolpath || []).some((s) => s.type === 'inspect'));
      const note = !on ? ''
        : job.anchor ? 'Top-left corner at X ' + job.anchor.x.toFixed(1) + ', Y ' + job.anchor.y.toFixed(1) + ' mm'
          : marks ? 'Put the laser (not the camera) over the top-left dot, then press Start' + here
            : 'Top-left corner goes to the head when you press Start' + here;
      return '<div style="display:flex;align-items:center;gap:12px;min-height:44px"><button role="switch" class="sw" aria-checked="' + on + '" data-a="anchor"' + (on ? ' data-v="clear"' : '') + ' aria-label="Anchor to toolhead"' + (off ? ' disabled' : '') + '></button>' +
        '<span style="display:flex;flex-direction:column;gap:2px;line-height:1.3"><span style="font-size:16px">Anchor to toolhead</span>' +
        (note ? '<span class="lbl">' + note + '</span>' : '') + '</span></div>';
    })() +
    '<div style="display:flex;align-items:center;gap:12px;min-height:44px"><button role="switch" class="sw" aria-checked="' + !!cfg().removeDone + '" data-a="removeDone" aria-label="Remove completed job from queue"></button><span style="font-size:16px">Remove completed job from queue</span></div>' +
    '</div>' +
    (shownPkg && shownPkg !== 'loading' ? '<div style="display:flex;flex-direction:column;gap:6px">' + procRows(shownPkg, !runJob && job && job.status === 'queued' ? job.id : null) + '</div>' : '') + warn +
    '</div>' +
    '<div class="qbed"><div class="viewport" style="position:relative;flex:1;min-height:0;border:1px solid var(--line);border-radius:10px;overflow:hidden">' +
    '<div style="position:absolute;inset:50px 8px 8px">' + bedSvg(shownPkg, { big: true, head: true, marks: !!(shown && shown.id === st.job) }) + '</div>' +
    headReadout(st, isRun) + bedTools() + '</div>' +
    (shown && shownPkg && shownPkg !== 'loading' && shownPkg.anchor ? '<span class="lbl" style="display:flex;align-items:center;gap:8px"><span style="width:10px;height:10px;border-radius:50%;border:2px solid var(--ok-dot);background:var(--bed);flex:none"></span>Anchored at X ' + shownPkg.anchor.x.toFixed(1) + ', Y ' + shownPkg.anchor.y.toFixed(1) + ' mm</span>' : '') +
    zLine() +
    '</div></div>' +

    '<div class="qrun">' +
    '<button class="run-btn" data-a="startPause" aria-label="' + (st.state === 'running' ? 'Pause' : st.state === 'paused' ? 'Resume' : 'Start') + '"' + (!isRun && cantStart ? ' disabled' : '') + ' style="background:' + (st.state === 'running' ? 'var(--pause)' : 'var(--go)') + ';cursor:pointer">' + ic(st.state === 'running' ? ICON.pause : ICON.play, 28) + '</button>' +
    '<button class="run-btn stop" data-a="stop" aria-label="Stop" style="color:var(--err)">' + ic(ICON.stop, 24) + '</button>' +
    // a stopped job (a power cut, the laser switched off): run what's left of it
    (canContinue(job) ? '<button class="tb" data-a="continueJob" style="height:64px;padding:0 18px"' + (isRun || cantStart ? ' disabled' : '') + ' title="Run what\'s left: the parts the laser said were done are left out">' + ic(ICON.play) + 'Continue</button>' : '') +
    '<button class="tb" data-a="frame" style="height:64px;padding:0 18px"' + (!shown || isRun ? ' disabled' : '') + '>' + ic(ICON.frame) + 'Frame</button>' +
    // Ruida: Start runs the job now; Send to machine stores it on the controller, to run from its panel
    (cfg().controller === 'ruida' ? '<button class="tb" data-a="sendJob" style="height:64px;padding:0 18px"' + (!job || job.status !== 'queued' || isRun ? ' disabled' : '') + ' title="Store the job in the controller\'s memory, to run later from the machine\'s panel">' + ic('M12 4v11 M7 10l5 5 5-5 M5 20h14') + 'Send to machine</button>' : '') +
    // the head Z axis: scan the sheet's height under the chosen job
    (S.zaxis && S.zaxis.enabled ? '<button class="tb" data-a="zScan" style="height:64px;padding:0 18px"' + (!shown || isRun || S.zaxis.state !== 'ready' ? ' disabled' : '') + ' title="The ultrasonic sensor measures the sheet under this job, so the nozzle follows it">' + ic('M4 17c3-4 5-4 8 0s5 4 8 0 M4 11c3-4 5-4 8 0s5 4 8 0') + 'Scan height</button>' : '') +
    '<div style="flex:1 1 280px;min-width:0;display:flex;flex-direction:column;gap:8px">' +
    // the bar, with the percentage complete at its end
    '<div style="display:flex;align-items:center;gap:12px"><div role="progressbar" aria-label="Job progress" aria-valuenow="' + Math.round(frac * 100) + '" aria-valuemin="0" aria-valuemax="100" style="flex:1;height:14px;border-radius:7px;background:var(--sunken);box-shadow:inset 0 0 0 1px var(--line);overflow:hidden"><div style="height:100%;width:' + (frac * 100).toFixed(1) + '%;background:var(--accent)"></div></div>' +
    '<span class="mono" style="min-width:52px;text-align:right;font-size:18px;font-weight:500;color:' + (isRun ? 'var(--text)' : 'var(--text-3)') + '">' + Math.floor(frac * 100) + ' %</span></div>' +
    '<div style="display:flex;justify-content:space-between;gap:8px"><span style="color:var(--text-2)">' + esc(isRun ? (st.state === 'paused' ? 'Paused' : 'Running') + ' · ' + st.message : /^(Finished|Stopped)/.test(st.message) ? st.message : 'Not started') + '</span><span class="mono' + (isRun ? '' : ' qest-idle') + '" style="color:var(--text-2)">' + (isRun ? hms(frac * total) + ' / ' + hms(total) : 'Estimated ' + hms(total)) + '</span></div></div>' +
    '<div class="qremain" style="display:flex;flex-direction:column;align-items:flex-end"><span class="lbl">' + (isRun ? 'Remaining' : 'Estimated time') + '</span><span class="mono" id="remain" style="font-size:44px;font-weight:500;line-height:1">' + hms(isRun ? remaining() : total) + '</span></div>' +
    '</div></main></div>';
}

// ---------------------------------------------------------------- jog view
function jogView() {
  const st = S.status;
  const c = cfg();
  const pill = (l, v, ok) => '<div style="display:flex;align-items:center;justify-content:space-between;min-height:48px;border-bottom:1px solid var(--line-soft)"><span>' + l + '</span><span class="pill ' + (ok ? 'ok' : 'err') + '">' + esc(v) + '</span></div>';
  const tog = (l, k) => '<div style="display:flex;align-items:center;justify-content:space-between;min-height:48px;border-bottom:1px solid var(--line-soft)"><span>' + l + '</span><button role="switch" class="sw" aria-checked="' + !!st.io[k] + '" data-a="io" data-v="' + k + '" aria-label="' + l + '"></button></div>';
  const sim = c.connection.mode === 'sim';
  const btn = (a, d, label) => '<button class="tb" data-a="' + a + '" aria-label="' + label + '" style="height:88px;padding:0;flex-direction:column;gap:2px">' + ic(d, 28) + '<span style="font-size:13px;font-weight:600">' + label + '</span></button>';
  // jog arrows: tap moves one step, press and hold keeps moving (handled by pointer events below).
  // Each says which way the head goes on the machine (back, front, left, right: as the bed is
  // drawn, the back at the top) and along which axis (X+, Y−…)
  const arrow = (v, d, side) => {
    const on = ui.hold && ui.hold.held && ui.hold.axis + (ui.hold.dir < 0 ? '-' : '+') === v;
    const axis = v[0].toUpperCase() + (v[1] === '-' ? '−' : '+');
    return '<button class="tb" data-hold="' + v + '" aria-label="Jog ' + side + ', ' + axis + '" style="height:88px;padding:0;flex-direction:column;gap:2px;touch-action:none;user-select:none;-webkit-user-select:none' + (on ? ';border-color:var(--accent);background:var(--accent-soft);color:var(--accent-fg)' : '') + '">' +
      ic(d, 28) + '<span style="font-size:13px;font-weight:600;line-height:1.1">' + side + '</span><span class="mono" style="font-size:12px;line-height:1.1;color:' + (on ? 'inherit' : 'var(--text-3)') + '">' + axis + '</span></button>';
  };
  // the head outside the bed set in Setup: usually the bed is set smaller than the machine
  const [bw, bh] = c.bed;
  const outside = st.link === 'online' && Number.isFinite(st.pos.x) && (st.pos.x < -0.5 || st.pos.y < -0.5 || st.pos.x > bw + 0.5 || st.pos.y > bh + 0.5);
  const mw = st.markWait;
  // print and cut waiting for a mark: what to do, Accept and Stop
  const markBox = mw ? '<div role="alert" class="warnbox" style="display:flex;flex-wrap:wrap;align-items:center;gap:12px 16px">' +
    '<div style="flex:1 1 260px;min-width:0;display:flex;flex-direction:column;gap:4px"><strong>' + (mw.kind === 'corner' && mw.part ? 'Part corner ' : mw.kind === 'corner' ? 'Plate corner ' : mw.kind === 'hole' ? 'Registration hole ' : 'Registration mark ') + mw.mark + ' of ' + mw.of + (mw.again ? ' still not found' : ' not found') + '</strong>' +
    '<span>' + (mw.again ? 'There was no ' + (mw.kind === 'corner' ? 'corner' : mw.kind === 'hole' ? 'hole' : 'mark') + ' under the crosshair. ' : 'It wasn\'t near X ' + mw.near[0].toFixed(1) + ', Y ' + mw.near[1].toFixed(1) + ' mm. ') +
    (mw.why ? 'The camera ' + (/^the camera /.test(mw.why) ? mw.why.slice(11) : 'found ' + mw.why) + '. ' : '') +
    (mw.kind === 'corner' && mw.part
      ? 'Jog the camera over the printed corner of the part at the ' + esc(mw.where || 'top left') + (mw.r > 0 ? ' (rounded, radius ' + mw.r + ' mm): put the red circle where its two straight edges would meet if they carried on' : ': put its corner in the red circle') + ', with the edge of the print sharp and plain card or material showing past it, then press Accept: the camera finds the corner from the print\'s straight edges.'
      : mw.kind === 'corner' && mw.r > 0
      ? 'This plate\'s corners are rounded (radius ' + mw.r + ' mm). Jog the camera until the red circle is where its two straight edges would meet if they carried on, with white background showing past both edges, then press Accept: the camera looks a little way inside the plate and finds the corner from the straight edges.'
      : mw.kind === 'corner'
      ? 'Jog the camera until the plate\'s corner is in the red circle, with white background showing past both edges, then press Accept: the camera finds the corner from its edges.'
      : 'Jog the camera until the ' + (mw.kind === 'hole' ? 'hole' : 'mark') + ' is in the red circle, then press Accept: the camera finds its centre from there.') + '</span></div>' +
    '<button class="tb" data-a="markAccept" style="height:56px;padding:0 28px;background:var(--go);border-color:var(--go);color:#fff;font-weight:600">Accept</button>' +
    '<button class="tb" data-a="stop" style="height:56px;padding:0 20px;color:var(--err)">Stop job</button></div>' : '';
  const coords = '<div style="display:flex;flex-wrap:wrap;gap:36px">' + [['X', shownPos(st).x], ['Y', shownPos(st).y]].map(([l, v]) => '<div style="display:flex;flex-direction:column;gap:2px"><span class="lbl">' + l + ' <span class="mono">mm</span></span><span class="mono" style="font-size:' + (mw ? 24 : 36) + 'px;font-weight:500">' + (Number.isFinite(v) ? v.toFixed(1) : '—') + '</span></div>').join('') + '</div>';
  // the arrows (home in the middle, not while a job waits for a mark) and the step / speed
  const pad = '<div style="display:grid;grid-template-columns:repeat(3,88px);grid-template-rows:repeat(3,88px);gap:10px">' +
    '<span></span>' + arrow('y-', ICON.up, 'Back') + '<span></span>' +
    arrow('x-', ICON.left, 'Left') + (mw ? '<span></span>' : btn('home', ICON.home, 'Home')) + arrow('x+', ICON.right, 'Right') +
    '<span></span>' + arrow('y+', ICON.down, 'Front') + '<span></span></div>';
  const steps = '<div style="display:flex;flex-direction:column;gap:6px"><span class="lbl">Tap: step in mm · Hold: speed in mm/s</span><div role="radiogroup" aria-label="Step size, or speed while held" class="seg">' +
    ['0.1', '1', '10', '100'].map((v) => '<button role="radio" class="mono" style="min-width:56px" aria-checked="' + (ui.step === v) + '" data-a="step" data-v="' + v + '">' + v + '</button>').join('') + '</div>' +
    '<span class="lbl" style="min-height:18px">' + (ui.hold && ui.hold.held ? 'Moving ' + ui.hold.axis.toUpperCase() + (ui.hold.dir < 0 ? '−' : '+') + ' at ' + ui.step + ' mm/s' : '') + '</span></div>';
  // a mark to find by hand: the camera picture beside the arrows, both in sight at once
  const body = mw
    ? '<div style="display:flex;flex-wrap:wrap;gap:20px;align-items:flex-start">' + camPicture(c) +
      '<div style="display:flex;flex-direction:column;gap:14px">' + coords + pad + steps + '</div></div>'
    : '<h2 class="h-sec">Position</h2>' +
      (outside ? '<div class="warnbox">The head is outside the ' + bw + ' × ' + bh + ' mm bed. If the machine is bigger, set its size in Setup → Machine.</div>' : '') +
      coords + '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:28px">' + pad + steps + '</div>' + camCard(c, st);
  return '<div class="view fit jview">' +
    '<section aria-label="Jog" data-keep="jogpos" class="card" style="flex:1 1 auto;min-width:0;min-height:0;overflow-y:auto;padding:20px;display:flex;flex-direction:column;gap:16px">' + markBox + body + '</section>' +
    '<section aria-label="Machine" data-keep="jogmach" class="card" style="flex:0 1 360px;min-width:260px;min-height:0;overflow-y:auto;padding:20px;display:flex;flex-direction:column;gap:12px"><h2 class="h-sec">Machine</h2>' +
    '<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px">' +
    '<button class="tb" style="height:52px" data-a="home">Home</button><button class="tb" style="height:52px" data-a="frame">Frame job</button>' +
    (c.controller === 'ruida' && c.type === 'plotter' && c.f.conveyor ? '<button class="tb" style="height:52px" data-a="feed" title="Advances the material ' + esc(c.feedLen) + ' mm">Conveyor</button>' : '') +
    '<button class="tb" style="height:52px" data-a="stop">Stop</button></div>' +
    // a plotter's vacuum table, switched by hand: only once the controller can do it
    (c.controller === 'ruida' && c.type === 'plotter' && c.f.vacuum && S.info.vacuum ? tog('Vacuum', 'vacuum') : '') +
    '<div class="hr" style="margin:4px 0"></div><h2 class="h-sec">Status</h2><div style="display:flex;flex-direction:column;gap:4px">' +
    pill('Controller', st.link === 'online' ? (S.info.model || 'Connected') : st.link === 'connecting' ? 'Connecting…' : 'Not connected', st.link === 'online') +
    (sim ? '<div style="display:flex;align-items:center;justify-content:space-between;min-height:48px;border-bottom:1px solid var(--line-soft)"><span>Lid closed (simulated)</span><button role="switch" class="sw" aria-checked="' + !st.interlock + '" data-a="simLid" aria-label="Lid closed"></button></div>'
      : pill('Lid', st.interlock ? 'Open' : c.f.interlock ? 'Closed' : 'Not monitored', !st.interlock)) +
    (c.f.air && c.controller === 'trotec' ? tog('Air assist', 'air') : '') +
    pill('State', st.state.charAt(0).toUpperCase() + st.state.slice(1), st.state !== 'alarm') + '</div></section></div>';
}

// Jog → Camera (Trotec with the head camera on): the live picture, and camera ↔ laser moves
// the live picture itself, with its centre crosshair (drawCam)
function camPicture(c) {
  if (c.controller !== 'trotec' || !c.vision || !c.vision.enabled) return '<div class="errbox">The head camera is off (Setup → Camera)</div>';
  const busy = S.camera.busy;
  return '<div style="position:relative;width:min(320px,100%);aspect-ratio:1;border-radius:10px;overflow:hidden;background:var(--sunken);box-shadow:inset 0 0 0 1px var(--line)">' +
    (ui.live && ui.cam ? '<canvas id="camview" style="display:block;width:100%;height:100%"></canvas>'
      : '<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:16px;text-align:center" class="lbl">' + esc(busy ? busy : ui.camErr ? ui.camErr : ui.live ? 'Opening the camera…' : 'Camera picture off') + '</div>') + '</div>';
}

function camCard(c, st) {
  if (c.controller !== 'trotec' || !c.vision || !c.vision.enabled) return '';
  const busy = S.camera.busy;
  return '<div class="hr"></div><div style="display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start">' + camPicture(c) +
    '<div style="display:flex;flex-direction:column;gap:8px;min-width:200px">' +
    '<h2 class="h-sec">Camera</h2>' +
    '<div style="display:flex;align-items:center;gap:10px"><button role="switch" class="sw" aria-checked="' + !!ui.live + '" data-a="camLive" aria-label="Camera picture"></button><span>Live picture</span></div>' +
    '<button class="tb" data-a="camGoto" data-v="camera"' + (busy ? ' disabled' : '') + ' title="Moves the head so the camera looks where the laser is now">Camera to the laser\'s spot</button>' +
    '<button class="tb" data-a="camGoto" data-v="laser"' + (busy ? ' disabled' : '') + ' title="Moves the head so the laser is where the camera\'s crosshair is">Laser to the crosshair</button>' +
    '<span class="lbl">' + esc(S.camera.info ? S.camera.info.model + (S.camera.info.serial ? ' · ' + S.camera.info.serial : '') : 'Allied Vision head camera') + '</span></div></div>';
}

// ---------------------------------------------------------------- history view
function historyView() {
  const hf = ui.histFilter;
  const rows = S.history.filter((h) => hf === 'All' || h.result === hf);
  const cols = 'grid-template-columns:minmax(200px,2fr) minmax(140px,1.2fr) 140px 100px minmax(170px,1.4fr) 130px';
  return '<div class="view" style="padding:12px;display:flex"><section aria-label="History" class="card" style="flex:1;min-width:0;display:flex;flex-direction:column">' +
    '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:12px;padding:14px 18px;border-bottom:1px solid var(--line)"><h2 class="h-sec">History</h2><div role="radiogroup" aria-label="Filter" class="seg">' +
    ['All', 'Completed', 'Stopped'].map((l) => '<button role="radio" aria-checked="' + (hf === l) + '" data-a="hist" data-v="' + l + '">' + l + '</button>').join('') +
    '</div><span style="flex:1"></span><span class="lbl">' + rows.length + ' jobs</span></div><div data-keep="histlist" style="overflow:auto;flex:1 1 auto;min-height:0;-webkit-overflow-scrolling:touch;overscroll-behavior:contain"><div role="table" aria-label="Job history" style="min-width:920px">' +
    '<div role="row" style="display:grid;' + cols + ';gap:12px;align-items:center;padding:10px 18px;border-bottom:1px solid var(--line)">' +
    ['Job', 'Material', 'Started', 'Duration', 'Result', ''].map((h) => '<span role="columnheader" class="lbl" style="font-weight:500">' + h + '</span>').join('') + '</div>' +
    (rows.length ? rows.map((h) => '<div role="row" style="display:grid;' + cols + ';gap:12px;align-items:center;padding:10px 18px;border-bottom:1px solid var(--line-soft)">' +
      '<span role="cell" style="font-weight:500">' + esc(h.name) + '</span><span role="cell" style="color:var(--text-2)">' + esc(h.material || '—') + '</span>' +
      '<span role="cell" class="mono" style="font-size:13px">' + stamp(h.startedAt) + '</span><span role="cell" class="mono" style="font-size:13px">' + hms(h.seconds) + '</span>' +
      '<span role="cell" style="display:flex;flex-direction:column;align-items:flex-start;gap:4px;min-width:0"><span class="pill ' + (h.result === 'Completed' ? 'ok' : 'warn') + '">' + h.result + '</span>' +
      (h.reason ? '<span class="lbl" style="line-height:1.3;white-space:normal" title="' + esc(h.reason) + '">' + esc(h.reason.length > 90 ? h.reason.slice(0, 88) + '…' : h.reason) + '</span>' : '') + '</span>' +
      '<span role="cell">' + (h.gone ? '<span class="lbl" title="Its files are kept 30 days">Files removed</span>' : '<button class="tb sm" data-a="rerun" data-v="' + h.id + '">Run again</button>') + '</span></div>').join('')
      : '<div style="padding:28px;text-align:center;color:var(--text-3)">No jobs have run yet</div>') +
    '</div></div></section></div>';
}

// ---------------------------------------------------------------- setup view
const get = (obj, path) => path.split('.').reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), obj);
function set(obj, path, v) {
  const ks = path.split('.');
  let o = obj;
  ks.slice(0, -1).forEach((k) => { o[k] = Array.isArray(o[k]) ? o[k].slice() : { ...o[k] }; o = o[k]; });
  o[ks[ks.length - 1]] = v;
}

// Setup → Network: this computer's addresses (what Pathline connects to), and
// DHCP or a static IP for one adapter. Applied to the computer straight away,
// not saved with the machine setup.
function networkCard(card) {
  const n = ui.net;
  if (!n) return card('This computer\'s IP address', '<span class="lbl">Reading the network adapters…</span>');
  if (n.error) return card('This computer\'s IP address', '<div class="errbox">' + esc(n.error) + '</div>');
  const port = n.port;
  const live = n.adapters.filter((a) => a.addresses.length);
  const connect = live.length
    ? live.map((a) => '<div class="row"><span>' + esc(a.label) + (a.mode ? '<span class="hint">' + (a.mode === 'dhcp' ? 'DHCP' : 'Static') + (a.gateway ? ' · gateway ' + esc(a.gateway) : '') + '</span>' : '') + '</span><span class="mono" style="font-size:16px;font-weight:500">' + a.addresses.map((x) => esc(x.ip) + ':' + port).join('<br>') + '</span></div>').join('')
    : '<span class="lbl">No network connection. Plug in the network cable.</span>';
  if (!ui.netDraft) {
    const a = live[0] || n.adapters[0] || { name: '', addresses: [], mode: 'dhcp', gateway: '' };
    ui.netDraft = { adapter: a.name, connection: a.connection, mode: a.mode || 'dhcp', ip: (a.addresses[0] || {}).ip || '', mask: (a.addresses[0] || {}).mask || '255.255.255.0', gateway: a.gateway || '' };
  }
  const d = ui.netDraft;
  const canSet = n.canSet && S.here;
  const field = (l, k, hint) => '<label class="row"><span>' + l + (hint ? '<span class="hint">' + hint + '</span>' : '') + '</span><span class="fld"><input class="mono" data-n="' + k + '" value="' + esc(d[k]) + '"' + (canSet ? '' : ' disabled') + '></span></label>';
  const form = !canSet
    ? '<span class="lbl">' + (S.here ? 'This system can\'t be set from Pathline Run.' : 'The IP address can only be changed on the machine\'s own screen.') + '</span>'
    : '<div class="row"><span>Adapter</span><select class="cell" data-n="adapter">' + n.adapters.map((a) => '<option value="' + esc(a.name) + '"' + (a.name === d.adapter ? ' selected' : '') + '>' + esc(a.label) + (a.up ? '' : ' (not connected)') + '</option>').join('') + '</select></div>' +
      '<div class="row"><span>IP address</span><div role="radiogroup" aria-label="IP address mode" class="seg" style="justify-self:start">' +
      [['dhcp', 'Automatic (DHCP)'], ['static', 'Static']].map(([v, t]) => '<button role="radio" aria-checked="' + (d.mode === v) + '" data-a="netMode" data-v="' + v + '">' + t + '</button>').join('') + '</div></div>' +
      (d.mode === 'static' ? field('IP address', 'ip', 'e.g. 192.168.1.40') + field('Subnet mask', 'mask') + field('Gateway', 'gateway', 'Optional') : '') +
      '<div style="display:flex;align-items:center;justify-content:flex-end;gap:12px;padding-top:6px;border-top:1px solid var(--line-soft)">' +
      '<span class="lbl" style="flex:1">' + (process_platform() === 'win' ? 'Windows asks for administrator permission.' : 'The connection restarts with the new address.') + '</span>' +
      '<button class="btn-primary" data-a="netApply"' + (n.busy ? ' disabled' : '') + '>' + (n.busy ? 'Applying…' : 'Apply') + '</button></div>';
  return card('This computer\'s IP address', '<span class="h-sec" style="font-size:14px">Pathline connects to</span>' + connect + '<div class="hr" style="margin:6px 0"></div><span class="h-sec" style="font-size:14px">Set the IP address</span>' + form,
    'In Pathline: Setup → Machines → the machine → Ethernet, this IP address and port ' + port + '. Changing the address disconnects Pathline until it uses the new one.');
}
const process_platform = () => (/Windows/i.test(navigator.userAgent) ? 'win' : 'other');
async function loadNetwork() {
  try { ui.net = await call('GET', LOCAL('/network')); } catch (e) { ui.net = { error: e.message }; }
  render();
}

function setupView() {
  // the setup as saved, with the Z axis's defaults filled in (so they show, and aren't "changes")
  const savedCfg = () => { const c = JSON.parse(JSON.stringify(cfg())); if (S.zaxis && S.zaxis.settings) c.zaxis = { ...S.zaxis.settings, ...(c.zaxis || {}) }; return c; };
  if (!ui.draft) ui.draft = savedCfg();
  const d = ui.draft;
  const dirty = JSON.stringify(d) !== JSON.stringify(savedCfg());
  const text = (l, path, unit, hint) => '<label class="row"><span>' + l + (hint ? '<span class="hint">' + hint + '</span>' : '') + '</span><span class="fld"><input class="mono" data-f="' + path + '" value="' + esc(get(d, path)) + '"><span class="lbl mono">' + (unit || '') + '</span></span></label>';
  const num = (l, path, unit, hint) => text(l, path, unit, hint).replace('data-f=', 'data-num="1" data-f=');
  // a setting the controller reports: shows its value, and Reset puts it back after typing over it
  const fc = S.fromController || {};
  const ctl = (l, path, unit, hint) => {
    const v = fc[path];
    if (v === undefined) return num(l, path, unit, hint);
    const own = Number(get(d, path)) === v;
    const note = own ? 'From the controller' : 'Typed over · controller: ' + v + ' ' + unit;
    return num(l, path, unit, (hint ? hint + ' · ' : '') + note).replace('</span></span></label>', '</span></span>' + (own ? '' : '<button class="tb sm" style="grid-column:2;justify-self:end;height:32px" data-a="resetCtl" data-v="' + path + '">Reset to ' + v + ' ' + unit + '</button>') + '</label>');
  };
  const seg = (l, path, opts) => '<div class="row"><span>' + l + '</span><div role="radiogroup" aria-label="' + l + '" class="seg" style="justify-self:start">' + opts.map(([v, t]) => '<button role="radio" aria-checked="' + (get(d, path) === v) + '" data-a="setv" data-f="' + path + '" data-v="' + esc(JSON.stringify(v)) + '">' + t + '</button>').join('') + '</div></div>';
  const tog = (l, path) => '<div class="row"><span>' + l + '</span><button role="switch" class="sw" style="justify-self:start" aria-checked="' + !!get(d, path) + '" data-a="setv" data-f="' + path + '" data-v="' + !get(d, path) + '"></button></div>';
  const card = (title, inner, note) => '<section class="card" style="padding:18px;display:flex;flex-direction:column;gap:10px"><h2 class="h-sec">' + title + '</h2>' + (note ? '<span class="lbl">' + note + '</span>' : '') + inner + '</section>';
  const trotec = d.controller === 'trotec';
  const modes = trotec ? [['serial', 'USB'], ['tcp', 'TCP'], ['sim', 'Simulated']] : [['udp', 'Network'], ['sim', 'Simulated']];
  // serial port: Automatic finds the Trotec by its USB id; the ports found are listed too
  const curPort = d.connection.port || 'auto';
  const portOpts = [['auto', 'Automatic (finds the Trotec)']].concat(ui.ports.map((p) => [p.path, p.path + (p.label ? ' · ' + p.label : '')]));
  if (!portOpts.some(([v]) => v === curPort)) portOpts.push([curPort, curPort + ' · not found now']);
  const portSelect = '<label class="row"><span>Serial port<span class="hint">' + (ui.ports.some((p) => p.trotec) ? 'Trotec found on ' + esc(ui.ports.find((p) => p.trotec).path) : 'No Trotec found on USB right now') + '</span></span><select class="cell" data-f="connection.port">' + portOpts.map(([v, l]) => '<option value="' + esc(v) + '"' + (v === curPort ? ' selected' : '') + '>' + esc(l) + '</option>').join('') + '</select></label>';

  // in the order they're set up and used: the machine (with its bed), what jobs do, the
  // materials, the camera's calibrations in turn, the Z axis, then this computer's network and
  // the controller's factory values. A tab with nothing in it for this machine isn't shown.
  const tabs = { Machine: [], Jobs: [], Materials: [], Camera: [], 'Z axis': [], Network: [], 'Pathline Monitor': [], Controller: [] };
  tabs.Network.push(networkCard(card), card('Pathline connection', num('HTTP port', 'httpPort', '', 'Takes effect after a restart') +
    '<div class="row"><span>This screen is showing</span><span class="mono">' + esc(location.host) + '</span></div>',
  'Use the same port in Pathline\'s machine setup.'));
  // Pathline Monitor's app sends people here: "open Pathline Run's Setup, then Pathline Monitor"
  tabs['Pathline Monitor'].push(monitorReportCard(card));
  // Ruida: which controller model (sets laser or plotter, and the swizzle magic)
  const models = S.ruidaModels || [];
  const model = models.find((m) => m.id === d.ruida.model) || models.find((m) => m.id === 'OTHER') || { kind: 'laser', note: '' };
  const isPlotter = !trotec && model.kind === 'plotter';
  const group = (kind, title) => '<optgroup label="' + title + '">' + models.filter((m) => m.kind === kind && m.id !== 'OTHER').map((m) => '<option value="' + m.id + '"' + (m.id === model.id ? ' selected' : '') + '>' + esc(m.label) + '</option>').join('') + '</optgroup>';
  const modelSelect = trotec ? '' : '<label class="row"><span>Controller model<span class="hint">' + esc(model.note || '') + '</span></span><select class="cell" data-f="ruida.model">' +
    group('laser', 'Laser controllers') + group('plotter', 'Plotters and cutters') +
    '<option value="OTHER"' + (model.id === 'OTHER' ? ' selected' : '') + '>Other / not sure</option></select></label>';
  // plotter tools: which controller output (1–4) lowers each tool
  const heads = d.heads || [];
  const toolRows = heads.map((h, i) => '<div class="row" style="grid-template-columns:52px minmax(0,1fr) 150px 44px"><span class="mono" style="font-weight:600;color:var(--text)">' + esc(h.slot) + '</span>' +
    '<span class="fld"><input class="sans" data-f="heads.' + i + '.tool" value="' + esc(h.tool) + '" aria-label="' + esc(h.slot) + ' tool"></span>' +
    '<select class="cell" data-num="1" data-f="heads.' + i + '.output" aria-label="' + esc(h.slot) + ' output">' + [1, 2, 3, 4].map((o) => '<option value="' + o + '"' + (Number(h.output) === o ? ' selected' : '') + '>Output ' + o + '</option>').join('') + '</select>' +
    '<button class="ib" data-a="toolRemove" data-v="' + i + '" aria-label="Remove ' + esc(h.slot) + '" title="Remove ' + esc(h.slot) + '"' + (heads.length <= 1 ? ' disabled' : '') + '>' + ic('M6 6l12 12 M18 6L6 18', 18) + '</button></div>').join('') +
    '<div style="display:flex;align-items:center;gap:12px"><button class="tb sm" data-a="toolAdd"' + (heads.length >= 4 ? ' disabled' : '') + '>+ Add tool</button><span class="lbl">' + heads.length + ' of up to 4 tools (one per output)</span></div>';

  tabs.Machine.push(card('Machine', text('Name', 'name') +
    seg('Controller', 'controller', [['trotec', 'Trotec'], ['ruida', 'Ruida']]) +
    modelSelect +
    seg('Connection', 'connection.mode', modes) +
    (d.connection.mode === 'serial' ? portSelect : '') +
    (d.connection.mode === 'tcp' ? text('Host', 'connection.host') + num('TCP port', 'connection.tcpPort') : '') +
    (d.connection.mode === 'udp' ? text('Controller IP address', 'connection.ip', '', 'UDP 50200') +
      '<div style="display:flex;justify-content:flex-end"><button class="tb" data-a="findRuida"' + (ui.finding ? ' disabled' : '') + '>' + (ui.finding ? 'Searching…' : 'Find on network') + '</button></div>' : '') +
    (d.connection.mode === 'sim' ? num('Simulation speed', 'sim.speedup', '×', 'Jobs run this many times faster') : ''),
  trotec ? 'Close Ruby / JobDispatcher first: only one program can use the port.' : 'Close LightBurn or RDWorks while Pathline Run is connected.'));
  if (isPlotter) {
    tabs.Machine.push(card('Tools', '<div class="row" style="grid-template-columns:52px minmax(0,1fr) 150px 44px"><span class="lbl">Slot</span><span class="lbl">Tool</span><span class="lbl">Lowered by</span><span></span></div>' + toolRows +
      num('Tool down time', 'timing.toolDown', 's') + num('Tool up time', 'timing.toolUp', 's'),
    'Each tool is lowered by one controller output (a Ruida\'s laser tube outputs 1–4). Pathline\'s processes name the slot, e.g. "T2 · V-cut 45°".'));
  } else {
    tabs.Machine.push(card('Laser source', text('Type', 'source') + num('Rated power', 'power', 'W') + text('Lens', 'lens') + num('Minimum power', 'minPower', '%') +
      tog('Air assist', 'f.air') + tog('Lid interlock', 'f.interlock')));
  }
  tabs.Machine.push(card('Bed and motion', ctl('Width', 'bed.0', 'mm') + ctl('Height', 'bed.1', 'mm') + ctl('Max speed', 'speed', 'mm/s', 'Used by Pathline\'s time estimate') + ctl('Acceleration', 'acc', 'mm/s²')));
  if (isPlotter) {
    tabs.Machine.push(card('Conveyor and vacuum', tog('Conveyor', 'f.conveyor') + (d.f.conveyor ? num('Feed length', 'feedLen', 'mm', 'Material advanced per bed (U axis)') + num('Feed time', 'timing.feedSettle', 's', 'For Pathline\'s estimate') : '') + tog('Vacuum', 'f.vacuum'),
      'Fed between the beds of a job that uses several.'));
  }
  if (trotec) {
    tabs.Controller.push(card('Trotec', num('Position unit', 'trotec.unit', 'mm') + num('Mechanical offset X', 'trotec.offset.0', 'mm') + num('Mechanical offset Y', 'trotec.offset.1', 'mm') +
      num('Travel speed', 'trotec.travelSpeed', 'mm/s') + num('Speed limit', 'trotec.maxSpeed', 'mm/s') + num('Engrave overscan', 'trotec.overscan', 'mm') +
      num('Power correction, cut', 'trotec.cutPowerCorrection', '%', 'Unless the process sets one') + num('Power correction, engrave', 'trotec.engravePowerCorrection', '%') +
      num('Laser source code', 'trotec.laserSource', '', '5 = CO2 (Q500 DC)') + num('Air assist output', 'trotec.airOutput'),
    'Factory calibration. Change only if your machine differs.'));
    tabs.Controller.push(card('Travel between cuts', seg('Travel', 'trotec.travel', [['standard', 'Standard'], ['faster', 'Faster'], ['fastest', 'Fastest']]),
      'How sharply the head starts and stops between cuts. Standard is what Ruby sends; Faster takes about 4 % off a job of many small parts, Fastest about 10 %. ' +
      'After changing it, check that print and cut still lines up.'));
  } else {
    tabs.Controller.push(card('Ruida', seg('Machine origin', 'ruida.origin', [['tl', 'Top left'], ['tr', 'Top right'], ['bl', 'Bottom left'], ['br', 'Bottom right']]) +
      num('Swizzle magic', 'ruida.magic', '', 'Set by the model (136 = 0x88 for most). Pathline Run also detects it from the controller\'s first reply.') +
      (S.info && S.info.cardId ? '<div class="row"><span>Connected controller</span><span class="mono">card 0x' + S.info.cardId.toString(16).toUpperCase() + ' · magic 0x' + S.info.magic.toString(16) + '</span></div>' : ''),
    'The corner the head homes to.'));
  }
  tabs.Jobs.push(card('Job defaults', (isPlotter ? '' : seg('Registration marks without the camera', 'regMarks', [['refuse', 'Don\'t run'], ['ignore', 'Skip']])) + tog('Remove completed job from queue', 'removeDone') + (isPlotter ? '' : tog('Return head to start after a job', 'returnHead')) + text('File name prefix', 'prefix'),
    isPlotter ? '' : 'With the head camera on, registration marks are read and the job is lined up to them.'));
  let gridCard = '';
  if (trotec) {
    const v = d.vision || {};
    const saved = !dirty && !!(cfg().vision || {}).enabled;
    const busy = S.camera.busy;
    const need = !saved ? ' disabled title="Turn the camera on and save first"' : busy ? ' disabled' : '';
    const [ma, mb, mc, md] = v.matrix || [0, 0.02, 0.02, 0];
    const pixel = Math.sqrt(Math.abs(ma * md - mb * mc));
    const turned = (Math.atan2(mc, ma) * 180) / Math.PI;
    const ro = (l, val) => '<div class="row"><span>' + l + '</span><span class="mono">' + val + '</span></div>';
    tabs.Camera.push(card('Head camera', tog('Camera on', 'vision.enabled') + seg('Camera', 'vision.source', [['vimba', 'Allied Vision (Vimba X)'], ['sim', 'Simulated']]) +
      seg('Exposure', 'vision.exposure', [['auto', 'Auto'], [Number(v.exposure) > 0 ? Number(v.exposure) : 100000, 'Fixed']]) +
      (v.exposure === 'auto' ? ro('Exposure now', S.camera.exposure ? (S.camera.exposure / 1000).toFixed(1) + ' ms' : '—') : num('Exposure time', 'vision.exposure', 'µs')) +
      tog('Camera light (laser parameter 186)', 'vision.light') + num('Re-centre a mark further than', 'vision.tolerance', 'mm', 'From the middle of the picture') +
      ro('Camera', S.camera.info ? esc(S.camera.info.model + ' · ' + S.camera.info.serial) : 'not opened yet'),
    'Plugs into this computer by USB, not the laser. Needs Allied Vision\'s Vimba X, with Ruby / JobDispatcher closed.'));
    const when = (t) => (t ? new Date(t).toLocaleString() : 'not yet');
    tabs.Camera.push(card('1 · Camera calibration', num('Checkerboard squares', 'vision.camBoard.square', 'mm', 'The small board, under the camera') +
      ro('Pixel size', (pixel * 1000).toFixed(2) + ' µm') + ro('Picture turned', turned.toFixed(2) + '°' + (ma * md - mb * mc < 0 ? ' (mirrored)' : '')) +
      ro('Lens bends lines', v.cameraLens !== undefined ? (v.cameraLens * 1000).toFixed(0) + ' µm at most' : '—') + ro('Calibrated', when(v.cameraAt)) +
      '<div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end"><button class="btn-primary" data-a="camCalibrate"' + need + '>Calibrate camera</button></div>',
    'Lay the ' + (get(d, 'vision.camBoard.square') || 10) + ' mm checkerboard flat, at any angle, focus the table on the board\'s surface as you would on material (the camera measures right only at that height), and jog the head until the board fills the camera view. The head moves a few mm, then goes back.'));
    const stage2 = !v.cameraAt ? ' disabled title="Calibrate the camera (stage 1) first"' : need;
    tabs.Camera.push(card('2 · Offset calibration (cut check)', num('Camera offset X', 'vision.offset.0', 'mm', 'Laser − camera') + num('Camera offset Y', 'vision.offset.1', 'mm') +
      num('Cut power', 'vision.mark.power', '%', 'For the check mark') + num('Cut speed', 'vision.mark.speed', 'mm/s') +
      ro('Last cut check', v.offsetCheck !== undefined && v.offsetCheck !== null ? (v.offsetCheck * 1000).toFixed(0) + ' µm off · ' + when(v.offsetAt) : 'not yet') +
      '<div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end"><button class="btn-primary" data-a="camOffsetAsk"' + stage2 + '>Cut check: calibrate offset</button></div>',
    'Jog the laser head over scrap card or board. The laser cuts a 3 mm mark there, and the camera finds it to set the offset and check it.'));
    const b = ui.board;
    const map = v.map;
    gridCard = card('Power and speed from a test grid',
      '<span style="line-height:1.5">Run a power × speed test grid from Pathline Prepare (Materials → Test grid) on the material. Once it\'s cut, the head camera looks at every square, works out which cut through, and picks the fastest speed that did, one power step above the lowest that did. Save puts it into the material\'s cut setting, and Pathline Prepare takes it on its next sync.</span>' +
      (S.grid ? '<div class="row"><span>Last check</span><span>' + esc(S.grid.name || '') + ' · ' + (S.grid.state === 'done' ? (S.grid.best ? S.grid.best.power + ' % at ' + S.grid.best.speed + ' mm/s' : 'no setting found') : esc(S.grid.state)) + '</span></div>' : '') +
      '<div style="display:flex;justify-content:flex-end"><button class="tb" data-a="gridShow"' + (S.grid ? '' : ' disabled') + '>Show results</button></div>',
    'Needs the camera calibrated (Camera, steps 1 and 2). The check runs by itself after a test grid completes.');
    tabs.Camera.push(card('3 · Bed accuracy (checkerboard)', num('Square size', 'vision.board.square', 'mm') + num('Corners across', 'vision.board.across', '', 'Inner corners (squares − 1)') + num('Corners down', 'vision.board.down') +
      num('Measure every', 'vision.board.every', '', '1 = every corner; 2, 3… for a quicker check') +
      seg('Correction', 'vision.board.model', [['linear', 'Scale and squareness'], ['smooth', 'Smooth'], ['full', 'Every corner']]) +
      tog('Correct jobs with the bed map', 'vision.mapOn') +
      ro('Bed map', map ? map.nx + ' × ' + map.ny + ' points every ' + map.step + ' mm' + (v.mapAt ? ' · ' + new Date(v.mapAt).toLocaleString() : '') : 'none yet') +
      '<div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end"><button class="tb" data-a="camBoard" data-v="check"' + need + '>Check bed</button><button class="btn-primary" data-a="camBoard" data-v="calibrate"' + need + '>Calibrate bed</button></div>' +
      (busy ? '<div class="warnbox">' + esc(S.status.message || busy) + '</div>' : '') +
      (b && b.points ? boardResult(b) : ''),
    'After steps 1 and 2. Lay the checkerboard flat on the bed at any angle and jog the laser head over its top-left inner corner (corners the camera can\'t reach are left out). Check measures with the bed map on; Calibrate saves a new map. Use Every corner only with a board that is perfectly flat.'));
    tabs.Camera.push(card('4 · Check with a cut rectangle', accuracyCard(), 'The machine measured with a rule, not a printed board: settles whether a new bed map is the machine or the board.'));
  }

  // the head Z axis (an ESP32 moving the whole nozzle, an ultrasonic sensor beside it)
  if (!isPlotter && cfg().configured) {
    const z = d.zaxis || {};
    const savedOn = !dirty && !!(cfg().zaxis || {}).enabled;
    const zs = ui.zst || {};
    const ready = savedOn && S.zaxis && S.zaxis.state === 'ready';
    const needZ = !ready ? ' disabled title="Switch the Z axis on, save, and wait for it to be ready"' : running() ? ' disabled title="A job is running"' : '';
    const ro = (l, val) => '<div class="row"><span>' + l + '</span><span class="mono">' + val + '</span></div>';
    const zPorts = [['', 'Choose…']].concat(ui.ports.filter((p) => !p.trotec).map((p) => [p.path, p.path + (p.label ? ' · ' + p.label : '')]));
    if (z.port && !zPorts.some(([v]) => v === z.port)) zPorts.push([z.port, z.port + ' · not found now']);
    tabs['Z axis'].push(card('Z axis', tog('Z axis on', 'zaxis.enabled') + tog('Simulated', 'zaxis.sim') +
      (z.sim ? '' : '<label class="row"><span>USB port<span class="hint">The ESP32</span></span><select class="cell" data-f="zaxis.port">' + zPorts.map(([v, l]) => '<option value="' + esc(v) + '"' + (v === (z.port || '') ? ' selected' : '') + '>' + esc(l) + '</option>').join('') + '</select></label>') +
      tog('Dry run (work it out and log it, the nozzle doesn\'t move)', 'zaxis.dry') +
      ro('State', esc((S.zaxis && S.zaxis.state) || 'off') + (S.zaxis && S.zaxis.fault ? ' · ' + esc(S.zaxis.fault) : '') + (zs.info ? ' · ' + esc(zs.info) : '')) +
      ro('Nozzle', Number.isFinite(zs.pos) ? zs.pos.toFixed(2) + ' mm down from the top' + (Number.isFinite(z.ref) ? ' (focus at ' + Number(z.ref).toFixed(2) + ')' : '') : '—') +
      '<div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end">' +
      '<button class="tb" data-a="z" data-v="jog:-1"' + needZ + ' title="Up 1 mm">▲ 1</button><button class="tb" data-a="z" data-v="jog:-0.1"' + needZ + ' title="Up 0.1 mm">▲ 0.1</button>' +
      '<button class="tb" data-a="z" data-v="jog:0.1"' + needZ + ' title="Down 0.1 mm">▼ 0.1</button><button class="tb" data-a="z" data-v="jog:1"' + needZ + ' title="Down 1 mm">▼ 1</button>' +
      '<button class="tb" data-a="z" data-v="up"' + needZ + '>Up</button><button class="tb" data-a="z" data-v="home"' + (savedOn ? '' : ' disabled') + '>Home</button><button class="tb" data-a="z" data-v="read"' + needZ + '>Read height</button></div>',
    'Moves the whole nozzle. It homes upwards to its end stop when it connects, and goes up whenever a job pauses, stops or Pathline Run isn\'t sure where the head is.'));
    tabs['Z axis'].push(card('Focus', ro('Focus', Number.isFinite(z.ref) && Number.isFinite(z.dRef) ? 'nozzle at ' + Number(z.ref).toFixed(2) + ' mm, sensor read ' + Number(z.dRef).toFixed(2) + ' mm' : 'not set') +
      num('Nozzle gap at focus', 'zaxis.gap', 'mm', 'Nozzle tip to sheet') + num('Smallest gap allowed', 'zaxis.gapMin', 'mm') + num('Deepest the nozzle may go', 'zaxis.bottom', 'mm', 'Down from the top') +
      '<div style="display:flex;justify-content:flex-end"><button class="btn-primary" data-a="z" data-v="focus"' + needZ + '>Set focus here</button></div>',
    'Jog the laser over the sheet (middle, away from edges), focus the nozzle with the focus gauge using ▲ ▼, then Set focus here. The sensor is brought over the same point to read the height there. A new focus clears the height map.'));
    const m = S.zaxis && S.zaxis.mesh;
    tabs['Z axis'].push(card('Height map', ro('Map', m ? m.nx + ' × ' + m.ny + ' points · ' + m.min.toFixed(2) + ' to ' + m.max.toFixed(2) + ' mm · steepest ' + (m.slope * 100).toFixed(1) + ' %' + (m.dropped ? ' · ' + m.dropped + ' dropped' : '') + ' · ' + new Date(m.at).toLocaleString() : 'none: Queue → Scan height') +
      num('Scan every', 'zaxis.grid', 'mm') + num('Scan past the job by', 'zaxis.margin', 'mm') + num('Drop a reading off from its neighbours by', 'zaxis.tol', 'mm', 'Edges, holes, parts cut') +
      '<div style="display:flex;justify-content:flex-end"><button class="tb" data-a="z" data-v="clear"' + (m ? '' : ' disabled') + '>Clear map</button></div>',
    'Queue → Scan height measures the sheet under the chosen job, with the nozzle up. Scan again for each new sheet.'));
    tabs['Z axis'].push(card('Sensor and axis', num('Sensor offset X', 'zaxis.sensorOffset.0', 'mm', 'Sensor − laser') + num('Sensor offset Y', 'zaxis.sensorOffset.1', 'mm') + tog('Sensor moves with the nozzle', 'zaxis.sensorOnZ') +
      num('Lift between cuts', 'zaxis.lift', 'mm', 'On longer moves') + num('Axis speed', 'zaxis.vmax', 'mm/s') + num('Axis acceleration', 'zaxis.amax', 'mm/s²') + num('Planned speed', 'zaxis.planVmax', 'mm/s', 'Below the axis speed, so it can catch up'),
    'PONO 18GM40-150 (40–150 mm) through 4–20 mA into an ADS1115; NEMA 11 lead screw on a TMC2209.'));
    // the axis's own state while the tab is open
    if (ui.setTab === 'Z axis' && savedOn && !ui.zPoll) ui.zPoll = setInterval(() => { if (ui.view !== 'setup' || ui.setTab !== 'Z axis') { clearInterval(ui.zPoll); ui.zPoll = null; return; } call('GET', LOCAL('/zaxis')).then((s) => { ui.zst = s; render(); }).catch(() => {}); }, 1000);
  }

  // the material settings Pathline Prepare keeps on this machine (GET /materials), read only:
  // they're made and changed in Prepare
  if (cfg().configured) {
    if (ui.mats === undefined) {
      ui.mats = 'loading';
      call('GET', API('/materials')).then((m) => { ui.mats = m; render(); }).catch((e) => { ui.mats = { error: e.message }; render(); });
    }
    const m = ui.mats;
    const list = m && m !== 'loading' && Array.isArray(m.materials) ? m.materials : [];
    tabs.Materials = m === 'loading' ? [card('Materials', '<span class="sr-only">Loading</span>' + [0, 1, 2].map(() => '<div class="row">' + sk('40%', '12px') + sk('70%', '12px') + '</div>').join(''))]
      : m && m.error ? [card('Materials', '<div class="warnbox">' + esc(m.error) + '</div>')]
        : !list.length ? [card('Materials', '<span class="lbl">None yet. Pathline Prepare sends them when it connects.</span>')]
          : list.map((x) => card('<span style="display:inline-flex;align-items:center;gap:10px"><span aria-hidden="true" style="width:14px;height:14px;border-radius:4px;flex:none;box-shadow:inset 0 0 0 1px var(--line-strong);background:' + esc(x.sw || 'var(--sunken)') + '"></span>' + esc(x.name || 'Unnamed') + '</span>',
            '<div class="row"><span>Thickness</span><span class="mono">' + (x.t !== undefined && x.t !== '' ? esc(x.t) + ' mm' : '—') + '</span></div>' +
            '<div class="row"><span>Group</span><span>' + esc(x.g || '—') + '</span></div>' +
            '<div style="display:flex;flex-direction:column;gap:6px">' + procRows({ processes: x.processes || [] }) + '</div>',
            x.updatedAt ? 'Changed ' + new Date(x.updatedAt).toLocaleString() : ''));
    if (list.length) tabs.Materials.unshift(card('Materials', '<span class="lbl">Made in Pathline Prepare. Change them there.</span>'));
    // the test grid sets a material's cut: it belongs with the materials
    if (gridCard) tabs.Materials.unshift(gridCard);
  }
  for (const k of Object.keys(tabs)) if (!tabs[k].length) delete tabs[k];

  const tab = tabs[ui.setTab] ? ui.setTab : 'Machine';
  // no machine yet: this page adds one (name, controller and connection on the Machine tab)
  const adding = !cfg().configured;
  // Ruida: fill in the work area, speeds and conveyor from what the controller reports
  const readBtn = trotec ? '' : '<button class="tb" data-a="readCtrl"' + (ui.reading ? ' disabled' : '') + '>' + (ui.reading ? 'Reading…' : 'Read from controller') + '</button>';
  return '<div class="view" style="padding:12px;display:flex;flex-direction:column;gap:12px">' +
    '<section class="card" style="padding:16px 18px;display:flex;flex-wrap:wrap;align-items:center;gap:14px"><span class="badge" style="height:28px;padding:0 9px;border-radius:6px' + (isPlotter ? ';background:var(--badge-plotter)' : '') + '">' + (isPlotter ? 'PLOTTER' : 'LASER') + '</span>' +
    (adding
      ? '<div style="flex:1 1 280px;min-width:0;display:flex;flex-direction:column;gap:4px"><span style="font-size:17px;font-weight:600">Add a machine</span><span class="lbl">Name it, choose the controller and connection, check the bed size, then Add machine.</span></div>' +
        readBtn + '<button class="btn-primary" data-a="save">Add machine</button></section>'
      : '<div style="flex:1 1 280px;min-width:0;display:flex;flex-direction:column;gap:4px"><span style="font-size:17px;font-weight:600">' + esc(d.name) + '</span><span class="lbl">' + (d.controller === 'ruida' ? 'Ruida' : 'Trotec') + ' · ' + esc(S.info.model || 'not connected') + (S.info.firmware ? ' · ' + esc(S.info.firmware) : '') + '</span></div>' +
        (dirty ? '<span class="tag warn">Unsaved changes</span><button class="tb" data-a="discard">Discard</button>' : '') +
        readBtn + '<button class="btn-primary" data-a="save"' + (dirty ? '' : ' disabled') + '>Save to machine</button></section>') +
    '<div role="tablist" aria-label="Setup sections" class="tabs">' + Object.keys(tabs).map((t) => '<button role="tab" aria-selected="' + (t === tab) + '" data-a="setTab" data-v="' + t + '">' + t + '</button>').join('') + '</div>' +
    '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(380px,1fr));gap:12px;align-items:start">' + tabs[tab].join('') + '</div></div>';
}

// Setup → Pathline Monitor: report this machine to the workshop's Pathline Monitor server, so
// phones see it from anywhere. Address and code come from the app's Settings → Add a machine.
function monitorReportCard(card) {
  const r = S.monitorReport || {};
  const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const about = '<span style="line-height:1.5">Pathline Monitor shows every machine\'s progress, queue and alerts on phones, from anywhere. Pathline Run sends it this machine\'s status. Nothing through it can start a job or move the machine.</span>';
  if (r.connected) {
    const how = r.failingSince
      ? '<div class="warnbox" style="line-height:1.5">Can\'t reach it since ' + clock(r.failingSince).slice(0, 5) + '. Still trying.' + (r.failure ? '<br><span class="lbl">' + esc(r.failure) + '</span>' : '') + '</div>'
      : r.lastSent ? '<div class="row"><span>Last sent</span><span class="mono">' + clock(r.lastSent) + '</span></div>'
        : '<div class="row"><span>Last sent</span><span class="lbl">Sending…</span></div>';
    // pulls: Pathline Monitor may ask for a day's log, a job's drawings or its camera pictures
    const pl = r.pulls || {};
    const pullNote = !r.pull ? 'Off: nothing is sent but the status.' : pl.last ? 'Last asked ' + clock(pl.last.at).slice(0, 5) + ' (' + esc(pl.last.what) + (pl.last.ok ? ', sent' : ', not sent') + ').' : pl.listening ? 'Listening. Nothing asked yet.' : 'Not listening yet (Pathline Monitor 0.6 or newer listens).';
    const pull = '<label class="row" style="align-items:flex-start"><span>Let Pathline Monitor ask for logs, drawings and camera pictures<span class="hint" style="line-height:1.45">They\'re only read and sent: an ask can\'t change a setting or touch the machine or a job. Each one is in the diagnostics log. ' + pullNote + '</span></span>' +
      '<button role="switch" class="sw" aria-checked="' + !!r.pull + '" data-a="mrPull" aria-label="Let Pathline Monitor ask for logs, drawings and camera pictures"' + (S.here ? '' : ' disabled title="Only on the machine\'s own screen"') + '></button></label>';
    // Pathline Prepare through Pathline Monitor: queue jobs from anywhere (never start them)
    const pp = pl.prepare || {};
    const prepNote = r.prepare === false ? 'Off: Pathline Prepare reaches this machine only on the workshop network.' : pp.last ? 'Last: ' + esc(pp.last.from) + ' at ' + clock(pp.last.at).slice(0, 5) + '.' : pp.listening ? 'Listening.' : 'Not listening yet (Pathline Monitor 0.7 or newer).';
    const prep = '<label class="row" style="align-items:flex-start"><span>Let Pathline Prepare send jobs through Pathline Monitor<span class="hint" style="line-height:1.45">From a computer signed in with the workshop password and an authenticator app code. It can queue, reorder and remove jobs and read settings and materials. It can\'t start a job, move the head or switch outputs: jobs wait here for Start. ' + prepNote + '</span></span>' +
      '<button role="switch" class="sw" aria-checked="' + (r.prepare !== false) + '" data-a="mrPrepare" aria-label="Let Pathline Prepare send jobs through Pathline Monitor"' + (S.here ? '' : ' disabled title="Only on the machine\'s own screen"') + '></button></label>';
    return card('Pathline Monitor', about +
      '<div class="row"><span>Reporting to</span><span class="mono" style="word-break:break-all">' + esc(r.address) + '</span></div>' + how + pull + prep +
      '<div style="display:flex;align-items:center;justify-content:flex-end;gap:12px;padding-top:6px;border-top:1px solid var(--line-soft)"><span class="lbl" style="flex:1">Disconnect stops reporting. Remove the machine in the app too, or it shows there as not reporting.</span>' +
      '<button class="tb" data-a="mrDisconnect">Disconnect</button></div>');
  }
  if (!ui.mr) ui.mr = { address: r.address || '', code: '' };
  const fld = (l, k, ph, hint) => '<label class="row"><span>' + l + (hint ? '<span class="hint">' + hint + '</span>' : '') + '</span><span class="fld"><input class="mono" data-mr="' + k + '" value="' + esc(ui.mr[k] || '') + '" placeholder="' + ph + '" autocomplete="off" autocapitalize="off" spellcheck="false"></span></label>';
  return card('Pathline Monitor', (r.removed ? '<div class="warnbox" style="line-height:1.5"><strong>Removed in Pathline Monitor.</strong> This machine no longer reports. To add it again, get a new code in the app.</div>' : '') + about +
    '<span style="line-height:1.5">In the Pathline Monitor app: <strong>Settings</strong>, then <strong>Add a machine</strong>. Type the address and the code it shows.</span>' +
    fld('Address', 'address', 'monitor.example.com', 'The Pathline Monitor server') + fld('Code', 'code', 'K7M-2QX', '6 letters and digits, lasts 10 minutes') +
    '<div style="display:flex;justify-content:flex-end"><button class="btn-primary" data-a="mrConnect"' + (ui.mrBusy ? ' disabled' : '') + '>' + (ui.mrBusy ? 'Connecting…' : 'Connect') + '</button></div>');
}

// Setup → Camera → 4 · Check with a cut rectangle: cut it, measure it with a rule, see how far out
// the machine is with the bed map as it is, and correct the map by it
function accuracyCard() {
  const c = cfg();
  const [BW, BH] = c.bed;
  if (!ui.acc) ui.acc = { w: Math.min(1000, Math.floor((BW - 40) / 50) * 50), h: Math.min(800, Math.floor((BH - 40) / 50) * 50), power: 30, speed: 50 };
  const a = ui.acc;
  const fld = (l, k, unit, hint) => '<label class="row"><span>' + l + (hint ? '<span class="hint">' + hint + '</span>' : '') + '</span><span class="fld"><input class="mono" inputmode="decimal" data-acc="' + k + '" value="' + esc(a[k] === undefined ? '' : a[k]) + '" autocomplete="off"><span class="lbl mono">' + (unit || '') + '</span></span></label>';
  const r = c.accuracyCheck;
  const sg = (x, d) => (x > 0 ? '+' : '') + Number(x).toFixed(d);
  const result = r ? '<div class="' + (r.ok ? 'okbox' : 'warnbox') + '" style="line-height:1.5;padding:10px 12px;border-radius:8px' + (r.ok ? ';background:var(--ok-soft,var(--surface-2))' : '') + '">' +
      '<strong>' + (r.ok ? 'Within what a rule can tell' : 'Out by more than a rule\'s reading') + '</strong> (' + r.w + ' × ' + r.h + ' mm, ' + new Date(r.at).toLocaleString() + ', ' + (r.mapOn ? 'bed map on' : 'no bed map') + ')<br>' +
      'X ' + sg(r.scaleX, 2) + ' ‰ (' + sg((r.scaleX * r.w) / 1000, 2) + ' mm), Y ' + sg(r.scaleY, 2) + ' ‰ (' + sg((r.scaleY * r.h) / 1000, 2) + ' mm)' +
      (r.lean !== null && r.lean !== undefined ? ', out of square ' + sg(r.lean, 3) + '° (' + sg(Math.tan((r.lean * Math.PI) / 180) * r.h, 2) + ' mm over its height)' : ', squareness not measured (both diagonals needed)') +
      (r.misfit > 1 ? '<br>The diagonals don\'t agree with the sides by ' + r.misfit + ' mm: measure again from corner to corner.' : '') +
      (r.applied ? '<br>The bed map was corrected by it ' + new Date(r.applied).toLocaleString() + '. Cut another rectangle to check.' : '') + '</div>' +
      (!r.ok && !r.applied && c.controller === 'trotec' ? '<div style="display:flex;justify-content:flex-end"><button class="btn-primary" data-a="accApply">Correct the bed map by this</button></div>' : '')
    : '';
  return '<span style="line-height:1.5">1. Lay card or thin board on the bed, focus on it, and cut the rectangle with its diagonals (it goes in the middle of the bed).</span>' +
    fld('Width', 'w', 'mm') + fld('Height', 'h', 'mm') + fld('Power', 'power', '%', 'A score that measures cleanly') + fld('Speed', 'speed', 'mm/s') +
    '<div style="display:flex;justify-content:flex-end"><button class="tb" data-a="accJob">Queue the rectangle</button></div>' +
    '<span style="line-height:1.5">2. Measure it with a steel rule or tape, corner to corner along the cut lines, to a quarter of a mm if you can.</span>' +
    fld('Top', 'top', 'mm') + fld('Bottom', 'bottom', 'mm') + fld('Left', 'left', 'mm') + fld('Right', 'right', 'mm') +
    fld('Diagonal top left → bottom right', 'd1', 'mm') + fld('Diagonal top right → bottom left', 'd2', 'mm') +
    '<div style="display:flex;justify-content:flex-end"><button class="btn-primary" data-a="accMeasure">Work it out</button></div>' + result;
}

// the last checkerboard result: numbers, and each corner's error as an arrow over the bed
// (drawn 200× life size: a 0.5 mm error is a 100 mm arrow)
function boardResult(b) {
  const [W, H] = cfg().bed;
  const k = 200;
  const col = (e) => (e < 0.1 ? 'var(--ok-dot)' : e < 0.3 ? 'var(--warn-dot)' : 'var(--err-dot)');
  const arrows = b.points.map((p) => {
    const e = Math.hypot(p.res[0], p.res[1]);
    // corners a bump in the board moved: hollow and grey (left out of the map)
    if (p.out) return '<circle cx="' + p.at[0] + '" cy="' + p.at[1] + '" r="' + W / 150 + '" fill="none" stroke="var(--text-3)" vector-effect="non-scaling-stroke" style="stroke-width:1.5px"/>';
    return '<circle cx="' + p.at[0] + '" cy="' + p.at[1] + '" r="' + W / 150 + '" fill="' + col(e) + '"/><line x1="' + p.at[0] + '" y1="' + p.at[1] + '" x2="' + (p.at[0] + p.res[0] * k) + '" y2="' + (p.at[1] + p.res[1] * k) + '" stroke="' + col(e) + '" vector-effect="non-scaling-stroke" style="stroke-width:2px"/>';
  }).join('');
  const n = (x, d) => Number(x).toFixed(d);
  const sgn = (x, d) => (x > 0 ? '+' : '') + n(x, d);
  return '<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;font-size:13px">' +
    [['Worst', n(b.worst, 3) + ' mm'], ['RMS', n(b.rms, 3) + ' mm'], ['Corners', b.points.length + (b.missed ? ' (' + b.missed + ' missed)' : '')],
      ['X travel', sgn(b.scaleX, 2) + ' mm/m'], ['Y travel', sgn(b.scaleY, 2) + ' mm/m'], ['Y leans', sgn(b.squareness, 3) + '°'],
      ['Board bumps', (b.bumps || 0) + ' corner' + (b.bumps === 1 ? '' : 's') + ' left out'], ['Board misfit', b.noise !== undefined ? n(b.noise, 3) + ' mm' : '—'], ['Correction', { linear: 'Scale and squareness', smooth: 'Smooth', full: 'Every corner' }[b.model] || '—']]
      .map(([l, val]) => '<div style="display:flex;flex-direction:column;gap:2px;padding:8px;border-radius:8px;background:var(--surface-2)"><span class="lbl">' + l + '</span><span class="mono">' + val + '</span></div>').join('') + '</div>' +
    '<span class="lbl">' + (b.raw ? 'Machine as it is' : 'With the bed map on') + ' · board laid at ' + n(b.boardAngle, 2) + '° · ' + new Date(b.at).toLocaleString() + '</span>' +
    // a new map against the one before: a machine drifts far less than a board laid bent or damp
    (b.since ? '<div class="' + (b.since.big ? 'warnbox' : 'lbl') + '" style="line-height:1.5">Against the map of ' + new Date(b.since.from).toLocaleString() + ': X scale ' + sgn(b.since.scaleX, 2) + ' ‰, Y scale ' + sgn(b.since.scaleY, 2) + ' ‰, squareness ' + sgn(b.since.lean, 3) + '°' +
      (b.since.big ? '. That\'s more than a machine changes on its own (without a crash or a belt jumping a tooth). Check the board is flat and dry and laid the same way, or cut a large rectangle with its diagonals and measure them: if they match, the board moved, not the machine.' : '') + '</div>' : '') +
    '<svg viewBox="' + [-20, -20, W + 40, H + 40].join(' ') + '" style="width:100%;aspect-ratio:' + (W + 40) + '/' + (H + 40) + ';background:var(--sunken);border-radius:8px" aria-label="Error at each corner, 200 times life size"><rect x="0" y="0" width="' + W + '" height="' + H + '" fill="var(--bed)" stroke="var(--bed-line)" vector-effect="non-scaling-stroke"/>' + arrows + '</svg>';
}

// A test grid's camera check (vision/grid.js): every square's picture, in a power × speed table,
// ticked where it cut through, the setting picked ringed, and Save to put it into the material
function gridImg(t) {
  ui.gridImgs = ui.gridImgs || new Map();
  if (ui.gridImgs.has(t.data)) return ui.gridImgs.get(t.data);
  const bin = atob(t.data), cv = document.createElement('canvas');
  cv.width = t.w; cv.height = t.h;
  const cx = cv.getContext('2d'), im = cx.createImageData(t.w, t.h);
  for (let i = 0; i < bin.length; i++) { const v = bin.charCodeAt(i); im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = v; im.data[i * 4 + 3] = 255; }
  cx.putImageData(im, 0, 0);
  const url = cv.toDataURL('image/png');
  if (ui.gridImgs.size > 200) ui.gridImgs.clear();
  ui.gridImgs.set(t.data, url);
  return url;
}
function gridWindow(r) {
  if (!r) return '';
  const best = r.best;
  const cell = (p, v) => {
    const s = r.squares.find((x) => x.power === p && x.speed === v);
    if (!s) return '<td></td>';
    const isBest = best && best.power === p && best.speed === v;
    const col = s.through === true ? 'var(--ok-dot)' : s.through === false ? 'var(--line-strong)' : 'var(--warn-dot)';
    return '<td style="padding:3px;text-align:center"><div style="position:relative;display:inline-block;border-radius:6px;box-shadow:0 0 0 ' + (isBest ? '4px var(--accent)' : '2px ' + col) + '">' +
      (s.thumb ? '<img src="' + gridImg(s.thumb) + '" width="64" height="64" alt="' + p + ' % at ' + v + ' mm/s" style="display:block;border-radius:6px">' : '<div style="width:64px;height:64px"></div>') +
      '<span style="position:absolute;right:2px;bottom:2px;font-size:13px;font-weight:700;padding:0 4px;border-radius:4px;background:var(--surface);color:' + col + '">' + (s.through === true ? '✓' : s.through === false ? '✗' : '?') + '</span></div></td>';
  };
  const table = '<div style="overflow:auto;max-height:52vh"><table style="border-collapse:collapse;font-size:13px"><thead><tr><th class="lbl" style="text-align:left;padding:4px">mm/s ↓ · power →</th>' + r.powers.map((p) => '<th class="mono" style="padding:4px">' + p + ' %</th>').join('') + '</tr></thead><tbody>' +
    r.speeds.map((v) => '<tr><th class="mono" style="padding:4px;text-align:right">' + v + '</th>' + r.powers.map((p) => cell(p, v)).join('') + '</tr>').join('') + '</tbody></table></div>';
  const mat = (r.material && r.material.name ? r.material.name + (r.material.thickness ? ' ' + r.material.thickness + ' mm' : '') : 'the material');
  const n = r.squares.filter((s) => s.through).length;
  return '<div class="scrim"><div role="dialog" aria-label="Test grid results" class="dlg wide">' +
    '<span class="h-sec" style="font-size:18px">Test grid: ' + esc(mat) + '</span>' +
    (best ? '<div style="display:flex;align-items:center;gap:14px;padding:12px 16px;border-radius:12px;background:var(--accent-soft)"><span style="font-size:24px;font-weight:600">' + best.power + ' % · ' + best.speed + ' mm/s</span><span class="lbl">' + n + ' of ' + r.squares.length + ' squares cut through</span></div>' : '') +
    '<span style="line-height:1.5">' + esc(r.why || '') + '</span>' +
    (r.confident ? '' : '<div class="warnbox">The camera isn\'t sure about this grid (the squares don\'t separate cleanly). Check the pictures before saving.</div>') +
    table +
    (r.saved ? '<span class="lbl">Saved to ' + esc(r.saved.material) + ', ' + esc(r.saved.process) + ' (was ' + r.saved.before.power + ' % at ' + r.saved.before.speed + ' mm/s), ' + new Date(r.saved.at).toLocaleString() + '. Pathline Prepare takes it on its next sync.</span>' : '') +
    '<span class="lbl">' + esc(r.job ? r.job.name : '') + ' · checked ' + new Date(r.at).toLocaleString() + ' · by ' + esc(r.measure || '—') + '</span>' +
    '<div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap"><button class="tb" data-a="gridCheck"' + (running() ? ' disabled' : '') + '>Check again</button><button class="tb" data-a="close">Close</button>' +
    (best ? '<button class="btn-primary" data-a="gridSave">' + (r.saved ? 'Saved' : 'Save ' + best.power + ' % · ' + best.speed + ' mm/s to ' + esc(mat)) + '</button>' : '') + '</div></div></div>';
}

// ---------------------------------------------------------------- dialogs
// a QR code for text (vendor/qrcode.js), black on white whatever the theme: phone cameras need it
function qrSvg(text, px) {
  if (typeof qrcode !== 'function' || !text) return '';
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount(), m = 3;
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += 'M' + (c + m) + ' ' + (r + m) + 'h1v1h-1z';
  return '<svg viewBox="0 0 ' + (n + 2 * m) + ' ' + (n + 2 * m) + '" width="' + px + '" height="' + px + '" shape-rendering="crispEdges" role="img" aria-label="QR code for ' + esc(text) + '" style="display:block"><rect width="100%" height="100%" fill="#fff"/><path d="' + d + '" fill="#000"/></svg>';
}

function dialog() {
  // print and cut: the sheet lies 5–10° turned from the job. The job waits for Continue or Stop
  // (over every other dialog and page: nothing moves until it's answered)
  const aw = S && S.status && S.status.angleWait;
  if (aw) {
    return '<div class="scrim"><div role="alertdialog" aria-label="Sheet turned" class="dlg"><span class="h-sec" style="font-size:18px">The sheet is turned ' + Math.abs(aw.angle).toFixed(1) + '°</span>' +
      '<div class="warnbox" style="line-height:1.5">' + esc(aw.text) + '</div>' +
      '<span style="color:var(--text-2);line-height:1.5">Continue runs it as it lies. Stop leaves it uncut, to straighten the sheet and start again.</span>' +
      '<div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap"><button class="tb" data-a="stop" style="height:52px;padding:0 20px;color:var(--err)">Stop job</button>' +
      '<button class="btn-primary" data-a="angleOk" style="height:52px;padding:0 24px">Continue</button></div></div></div>';
  }
  if (!ui.dlg) return '';
  if (ui.dlg.kind === 'import') {
    return '<div class="scrim"><div role="dialog" aria-label="Import file" class="dlg"><span class="h-sec" style="font-size:18px">Import job</span>' +
      '<div style="display:flex;align-items:center;gap:12px;padding:14px;border:1.5px dashed var(--line-hover);border-radius:10px;background:var(--surface-2)">' + ic(ICON.file, 26) +
      '<span style="flex:1;min-width:0;display:flex;flex-direction:column;line-height:1.3"><span style="font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(ui.dlg.name || 'No file chosen') + '</span><span class="lbl">Pathline job (.cjob) or job package (.json)</span></span>' +
      '<label class="tb" style="position:relative;cursor:pointer">Choose file<input type="file" accept=".cjob,.json" data-a="file" aria-label="Choose file" style="position:absolute;inset:0;opacity:0;cursor:pointer"></label></div>' +
      '<span class="lbl">DXF, SVG and PDF: prepare them in Pathline first.</span>' +
      '<div style="display:flex;justify-content:flex-end;gap:8px"><button class="tb" data-a="close">Cancel</button><button class="btn-primary" data-a="importGo"' + (ui.dlg.data ? '' : ' disabled') + '>Add to queue</button></div></div></div>';
  }
  if (ui.dlg.kind === 'log') {
    // today's (since Pathline Run started), or an earlier day's from data/logs
    const days = ui.dlg.days || [];
    const dayBtns = days.length ? '<div role="radiogroup" aria-label="Day" class="seg" style="flex-wrap:wrap;max-width:100%">' +
      '<button role="radio" aria-checked="' + !ui.dlg.day + '" data-a="logDay" data-v="">Now</button>' +
      days.slice(0, 8).map((d) => '<button role="radio" aria-checked="' + (ui.dlg.day === d) + '" data-a="logDay" data-v="' + d + '">' + new Date(d + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) + '</button>').join('') + '</div>' : '';
    return '<div class="scrim"><div role="dialog" aria-label="Diagnostics log" class="dlg wide"><span class="h-sec" style="font-size:18px">Diagnostics log</span>' + dayBtns +
      '<span class="lbl">' + (ui.dlg.day ? 'Kept on this computer: ' + esc(ui.dlg.day) : 'Since Pathline Run started. Each day is also kept on this computer for ' + 30 + ' days.') + '</span><pre class="log">' + esc((ui.dlg.lines || []).join('\n')) + '</pre>' +
      '<div style="display:flex;justify-content:flex-end"><button class="tb" data-a="close">Close</button></div></div></div>';
  }
  // ☰ → Pathline Monitor on a phone: the hub's setup page as a QR code for a phone's camera
  if (ui.dlg.kind === 'monitorQr' && ui.dlg.r && ui.dlg.r.server) {
    // the Monitor server this machine reports to (Setup → Pathline Monitor): phones open it anywhere
    const r = ui.dlg.r;
    return '<div class="scrim"><div role="dialog" aria-label="Pathline Monitor on a phone" class="dlg"><span class="h-sec" style="font-size:18px">Pathline Monitor on a phone</span>' +
      '<div style="display:flex;flex-wrap:wrap;gap:18px;align-items:center"><div style="flex:none;padding:10px;border-radius:12px;background:#fff;box-shadow:inset 0 0 0 1px var(--line)">' + qrSvg(r.setup, 220) + '</div>' +
      '<div style="flex:1 1 220px;min-width:0;display:flex;flex-direction:column;gap:10px;line-height:1.5"><span style="font-size:16px">Scan this with a phone\'s camera. It opens Pathline Monitor: sign in with the workshop password, then add it to the Home Screen for alerts.</span>' +
      '<span class="lbl">Address</span><span class="mono" style="font-size:14px;word-break:break-all">' + esc(r.setup) + '</span>' +
      '<span class="lbl">This machine reports to it (Setup → Pathline Monitor)</span></div></div>' +
      '<div style="display:flex;justify-content:flex-end;gap:8px"><button class="btn-primary" data-a="close">Close</button></div></div></div>';
  }
  if (ui.dlg.kind === 'monitorQr') {
    const r = ui.dlg.r || {};
    const field = '<label style="display:flex;flex-direction:column;gap:6px"><span class="lbl">Hub address (the PC or Pi running Pathline Monitor)</span>' +
      '<div style="display:flex;gap:8px"><input class="cell" data-mh="1" placeholder="192.168.1.20 or 192.168.1.20:8480" value="' + esc(ui.dlg.typed !== undefined ? ui.dlg.typed : r.typed || '') + '" style="flex:1" autocomplete="off" spellcheck="false">' +
      '<button class="tb" data-a="monitorHubSave">Look again</button></div></label>';
    const body = r.found
      ? '<div style="display:flex;flex-wrap:wrap;gap:18px;align-items:center"><div style="flex:none;padding:10px;border-radius:12px;background:#fff;box-shadow:inset 0 0 0 1px var(--line)">' + qrSvg(r.setup, 220) + '</div>' +
        '<div style="flex:1 1 220px;min-width:0;display:flex;flex-direction:column;gap:10px;line-height:1.5"><span style="font-size:16px">Scan this with a phone\'s camera, on the workshop Wi-Fi. It opens <strong>Set up this phone</strong>, which walks through installing the app and turning on notifications.</span>' +
        '<span class="lbl">Setup page</span><span class="mono" style="font-size:14px;word-break:break-all">' + esc(r.setup) + '</span>' +
        (r.app ? '<span class="lbl">The app, once set up</span><span class="mono" style="font-size:14px;word-break:break-all">' + esc(r.app) + '</span>' : '') +
        '<span class="lbl">Found ' + (r.typed ? 'at the address typed in' : 'watching this machine') + ' (' + esc(r.host) + ')</span></div></div>'
      : '<div class="warnbox" style="line-height:1.5">This machine isn\'t connected to Pathline Monitor yet.</div>' +
        '<span style="color:var(--text-2);line-height:1.5">Connect it in <strong>Setup → Pathline Monitor</strong> with the address and code from the app (Settings, Add a machine). The QR code then shows here.<br>An older Pathline Monitor hub on the workshop network (before 0.5) is found by itself, or type its address below.</span>' +
        '<div style="display:flex;justify-content:flex-start"><button class="tb" data-a="mrOpen">Open Setup → Pathline Monitor</button></div>';
    return '<div class="scrim"><div role="dialog" aria-label="Pathline Monitor on a phone" class="dlg"><span class="h-sec" style="font-size:18px">Pathline Monitor on a phone</span>' + body + field +
      '<div style="display:flex;justify-content:flex-end;gap:8px"><button class="btn-primary" data-a="close">Close</button></div></div></div>';
  }
  if (ui.dlg.kind === 'about') {
    return '<div class="scrim"><div role="dialog" aria-label="About" class="dlg"><div style="display:flex;gap:14px;align-items:center"><img src="icon.svg" width="48" height="48" alt=""><div><div class="h-sec" style="font-size:18px">Pathline Run ' + esc(S.app) + '</div><span class="lbl">The machine side of Pathline</span></div></div>' +
      '<span style="color:var(--text-2);line-height:1.5">Receives jobs from Pathline over Ethernet (port ' + esc(cfg().httpPort) + '), converts them for Trotec or Ruida controllers, and runs them.</span>' +
      '<div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap">' + (S.here ? '<button class="tb" data-a="checkUpdate">Check for updates…</button>' : '') + '<button class="tb" data-a="whatsNew">What\'s new</button><button class="btn-primary" data-a="close">Close</button></div></div></div>';
  }
  if (ui.dlg.kind === 'remove1' || ui.dlg.kind === 'remove2') {
    const name = esc(cfg().name);
    const busy = running();
    const first = ui.dlg.kind === 'remove1';
    return '<div class="scrim"><div role="dialog" aria-label="Remove machine" class="dlg">' +
      (first
        ? '<span class="h-sec" style="font-size:18px">Remove ' + name + '?</span><span style="color:var(--text-2);line-height:1.5">Pathline Run forgets this machine: its controller, connection, bed size and calibration values. Pathline can\'t send jobs here until a machine is added again.<br>Queued jobs and history stay.</span>'
        : '<span class="h-sec" style="font-size:18px">Are you sure?</span><span style="color:var(--text-2);line-height:1.5">' + name + '\'s setup will be deleted and can\'t be brought back. You\'d have to set it up again from the start.</span>') +
      (busy ? '<div class="errbox">A job is running. Stop it before removing the machine.</div>' : '') +
      '<div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap"><button class="tb" data-a="close">' + (first ? 'Cancel' : 'Keep ' + name) + '</button>' +
      '<button class="btn-primary" data-a="' + (first ? 'removeAsk2' : 'removeGo') + '"' + (busy ? ' disabled' : '') + '>' + (first ? 'Remove machine' : 'Yes, remove it') + '</button></div></div></div>';
  }
  // the router, on Start: the gasket must lie tape side up
  if (ui.dlg.kind === 'gasket') {
    return '<div class="scrim"><div role="alertdialog" aria-label="Gasket orientation" class="dlg">' +
      '<span class="h-sec" style="font-size:18px">Is the gasket the right way up?</span>' +
      '<div style="padding:14px 16px;border-radius:12px;background:var(--warn-soft);color:var(--warn);font-size:22px;font-weight:600;line-height:1.3">Tape facing up</div>' +
      '<span style="color:var(--text-2);line-height:1.5">Check before the router starts cutting.</span>' +
      '<div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap"><button class="tb" data-a="gasketNo">No</button><button class="btn-primary" data-a="gasketYes">Yes, start</button></div></div></div>';
  }
  // Start refused: registration marks the camera can't reach. Stays up until closed (a passing
  // message was missed), with which way to move the sheet in large type
  if (ui.dlg.kind === 'reach') {
    const d = ui.dlg.d;
    const AR = { right: ICON.right, left: ICON.left, front: ICON.down, back: ICON.up };
    const big = d.wide
      ? '<div class="errbox" style="font-size:20px;font-weight:600">' + esc(d.title || 'The marks are too far apart for the camera') + '</div>'
      : (d.moves || []).map((m) => '<div style="display:flex;align-items:center;gap:14px;padding:14px 16px;border-radius:12px;background:var(--warn-soft);color:var(--warn)">' + ic(AR[m.dir], 44) +
        '<span style="font-size:26px;font-weight:600;line-height:1.2">Move the sheet ' + m.mm + ' mm to the ' + esc(m.dir) + '</span></div>').join('');
    return '<div class="scrim"><div role="alertdialog" aria-label="Registration marks out of the camera\'s reach" class="dlg">' +
      '<span class="h-sec" style="font-size:18px">' + esc(d.title || 'The camera can\'t reach the registration marks') + '</span>' + big +
      '<span style="color:var(--text-2);line-height:1.5">' + (d.why || []).map(esc).join('<br>') + '</span>' +
      '<span style="line-height:1.5">' + esc(d.wide || d.then) + '</span>' +
      '<span class="lbl">' + esc(d.job || '') + '</span>' +
      '<div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap"><button class="tb" data-a="reachJog">Open Jog</button><button class="btn-primary" data-a="close">OK</button></div></div></div>';
  }
  if (ui.dlg.kind === 'readback') {
    const r = ui.dlg.r;
    const s = r.suggest || {};
    const uses = [s.bed && 'work area', s.speed && 'max speed', s.acc && 'acceleration', s.feedSpeed && 'conveyor speed'].filter(Boolean);
    return '<div class="scrim"><div role="dialog" aria-label="Read from controller" class="dlg" style="max-width:600px"><span class="h-sec" style="font-size:18px">Read from the controller</span>' +
      '<div>' + r.rows.map((x) => '<div style="display:grid;grid-template-columns:200px minmax(0,1fr);gap:10px;padding:7px 0;border-bottom:1px solid var(--line-soft)"><span class="lbl">' + esc(x.label) + '</span><span><span class="mono">' + esc(x.value) + '</span> <span class="lbl">' + esc(x.unit) + (x.note ? ' · ' + esc(x.note) : '') + '</span></span></div>').join('') + '</div>' +
      '<span class="lbl">' + (uses.length ? 'Use these values fills in the ' + uses.join(', ') + '. Nothing is saved until you save the setup.' : 'Nothing here can be filled in automatically.') + '</span>' +
      '<div style="display:flex;justify-content:flex-end;gap:8px"><button class="tb" data-a="close">Close</button>' + (uses.length ? '<button class="btn-primary" data-a="useRead">Use these values</button>' : '') + '</div></div></div>';
  }
  // Setup → Camera → Calibrate offset: the laser fires, so say where and how hard first
  if (ui.dlg.kind === 'camOffset') {
    const v = cfg().vision, p = S.status.pos;
    return '<div class="scrim"><div role="dialog" aria-label="Cut check: calibrate the camera offset" class="dlg"><span class="h-sec" style="font-size:18px">Cut check: fire the laser?</span>' +
      '<span style="color:var(--text-2);line-height:1.5">The laser cuts a small 3 mm mark where the head is now (X ' + p.x.toFixed(1) + ', Y ' + p.y.toFixed(1) + ' mm) at <b>' + v.mark.power + ' %</b> and <b>' + v.mark.speed + ' mm/s</b>. The camera finds it, sets the offset, and checks it. Put scrap card or board under the head, focus, and close the lid.</span>' +
      '<div style="display:flex;justify-content:flex-end;gap:8px"><button class="tb" data-a="close">Cancel</button><button class="btn-primary" data-a="camOffset">Cut and calibrate</button></div></div></div>';
  }
  if (ui.dlg.kind === 'found') {
    const l = ui.dlg.list;
    return '<div class="scrim"><div role="dialog" aria-label="Ruida controllers found" class="dlg" style="max-width:600px"><span class="h-sec" style="font-size:18px">Ruida controllers on the network</span>' +
      (l.length
        ? '<div>' + l.map((f, i) => '<div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid var(--line-soft)"><span style="flex:1;min-width:0"><span class="mono">' + esc(f.ip) + '</span> <span class="lbl">' + (f.card ? 'card ' + esc(f.card) + ' · ' : '') + 'magic 0x' + f.magic.toString(16).toUpperCase() + (f.via ? ' · via ' + esc(f.via) : '') + '</span></span><button class="tb sm" data-a="useFound" data-v="' + i + '">Use</button></div>').join('') + '</div>'
        : '<span class="lbl">No Ruida controller answered. Check it is switched on and cabled to this computer, that this computer\'s Ethernet has an address on the same network as the controller (Setup → Network), and that LightBurn, RDWorks and RDCutting are closed.</span>') +
      '<div style="display:flex;justify-content:flex-end;gap:8px"><button class="tb" data-a="close">Close</button></div></div></div>';
  }
  if (ui.dlg.kind === 'grid') return gridWindow(ui.dlg.r);
  if (ui.dlg.kind === 'update') return updateWindow();
  if (ui.dlg.kind === 'changelog') return changelogWindow(ui.dlg.entries, ui.dlg.title);
  if (ui.dlg.kind === 'message') return messageWindow(ui.dlg.title, ui.dlg.msg);
  return '';
}

// ---------------------------------------------------------------- render + events
// the screen before the first answer from the server: the queue's own panels, greyed
const sk = (w, h, cls) => '<span class="skel' + (cls ? ' ' + cls : '') + '" style="width:' + w + (h ? ';height:' + h : '') + '"></span>';
function loadingView() {
  const col = (gap, inner, extra) => '<div style="display:flex;flex-direction:column;gap:' + gap + 'px' + (extra || '') + '">' + inner + '</div>';
  const swRow = (w) => '<div style="display:flex;align-items:center;gap:12px;min-height:44px">' + sk('48px', '28px', 'ctl') + sk(w, '14px') + '</div>';
  const procRow = (w) => '<div style="display:flex;align-items:center;gap:10px;min-height:34px;border-bottom:1px solid var(--line-soft)">' + sk('20px', '20px') + sk(w, '12px') + '<span style="flex:1"></span>' + sk('150px', '11px') + '</div>';
  return '<div class="view fit qview" role="status" aria-live="polite"><span class="sr-only">Connecting to Pathline Run…</span>' +
    '<aside class="card qlist" aria-hidden="true"><div style="display:flex;align-items:center;gap:8px;padding:14px 14px 10px">' + sk('64px', '16px') + '<span style="flex:1"></span>' + sk('92px', '40px', 'ctl') + '</div>' +
    col(8, ['70%', '56%', '64%'].map((w) => '<div class="jobcard" style="flex-direction:column;gap:8px">' + sk('100%', '110px') + sk(w, '14px') + sk('46%', '10px') + '</div>').join(''), ';padding:0 12px 12px') + '</aside>' +
    '<main class="card qmain" aria-hidden="true"><div class="qtop"><div class="qinfo">' + col(8, sk('62%', '26px') + sk('44%', '12px')) +
    col(2, swRow('150px') + swRow('230px'), ';padding-bottom:8px;border-bottom:1px solid var(--line-soft)') + col(6, procRow('96px') + procRow('110px') + procRow('84px')) + '</div>' +
    '<div class="qbed"><div class="viewport" style="flex:1;min-height:0;border:1px solid var(--line);border-radius:10px"></div></div></div>' +
    '<div class="qrun">' + sk('64px', '64px', 'ctl') + sk('64px', '64px', 'ctl') + sk('110px', '64px', 'ctl') + col(8, sk('100%', '14px') + sk('36%', '12px'), ';flex:1 1 280px;min-width:0') + '</div></main></div>';
}

// dialogs, menus and toasts animate in on the render that opens them only (the screen is
// redrawn every 0.7 s, and would replay it each time)
function markOpened(headerOnly) {
  const was = ui.opened || {};
  const now = { nav: !!ui.navOpen, mach: !!ui.machOpen, dlg: headerOnly ? was.dlg : ui.dlg ? ui.dlg.kind : '', toast: headerOnly ? was.toast : ui.toast ? ui.toast.msg : '' };
  const add = (sel) => { const el = $app.querySelector(sel); if (el) el.classList.add('in'); };
  if (now.nav && !was.nav) add('[role="menu"].pop');
  if (now.mach && !was.mach) add('[aria-label="Machine status"].pop');
  if (now.dlg && now.dlg !== was.dlg) add('.scrim');
  if (now.toast && now.toast !== was.toast) add('.toast');
  ui.opened = now;
}

function render() {
  $app.dataset.theme = ui.dark ? 'dark' : 'light';
  // looping animations (the busy dots) keep their phase across redraws: each starts as if at page load
  $app.style.setProperty('--clock', -Math.round(performance.now()) + 'ms');
  if (!S) {
    const first = !ui.loadShown;
    ui.loadShown = true;
    $app.innerHTML = header() + loadingView();
    // shown only if loading takes a moment, so a quick start doesn't flash it
    if (first) { const v = $app.querySelector('.qview'); if (v) v.style.animation = 'plr-fade .24s ease-out .12s both'; }
    return;
  }
  // don't redraw the setup form under the operator's fingers while a field has focus
  // (only fields you type in or pick from: a switch or a choice button that keeps focus must still redraw)
  const ae = document.activeElement;
  const focused = ae && /^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName) && ae.dataset && (ae.dataset.f || ae.dataset.n);
  if (ui.view === 'setup' && focused) { const h = $app.querySelector('header'); if (h) h.outerHTML = header(); markOpened(true); return; }
  // nor a job's power and speed while one is being typed (Queue → Edit)
  if (ae && ae.tagName === 'INPUT' && ae.dataset && (ae.dataset.pe || ae.dataset.mh || ae.dataset.acc || ae.dataset.mr)) { const h = $app.querySelector('header'); if (h) h.outerHTML = header(); markOpened(true); return; }
  // nor anything while a finger drags a list, or it glides on after: redrawing under the finger
  // ends the scroll (a touch screen); the next redraw catches up
  if (ui.drawn === ui.view && (ui.dragging || Date.now() < (ui.glideUntil || 0))) {
    const h = $app.querySelector('header'); if (h) h.outerHTML = header(); markOpened(true);
    clearTimeout(ui.catchUp); ui.catchUp = setTimeout(render, 700);
    return;
  }
  // every part that scrolls keeps its place: the screen is redrawn every 0.7 s, and the job's
  // process list (a test grid has dozens) went back to the top each time, so it couldn't be scrolled
  // (any box with its own overflow counts: History's list scrolls inside its card, not the page,
  // and went back to the top on every redraw; across as well as down)
  const scrollers = '.view, [data-keep], .dlg, pre.log, [style*="overflow"]';
  const keyOf = (el, i) => el.dataset.keep || el.className + '#' + i;
  const scroll = {};
  if (ui.drawn === ui.view) [...$app.querySelectorAll(scrollers)].forEach((el, i) => { if (el.scrollTop || el.scrollLeft) scroll[keyOf(el, i)] = [el.scrollTop, el.scrollLeft]; });
  ui.drawn = ui.view;
  const v = ui.view === 'jog' ? jogView() : ui.view === 'history' ? historyView() : ui.view === 'setup' ? setupView() : queueView();
  const t = ui.toast;
  // the artwork already drawn (artFill puts it back)
  const old = new Map();
  for (const g of $app.querySelectorAll('g[data-art]')) { if (!old.has(g.dataset.art)) old.set(g.dataset.art, []); old.get(g.dataset.art).push(g); }
  $app.innerHTML = header() + v + dialog() + (t ? '<div class="toast" role="status" style="display:flex;align-items:center;gap:14px">' + esc(t.msg) +
    (t.action ? '<button class="tb sm" data-a="toastAction">' + esc(t.action) + '</button>' : '') + '</div>' : '');
  artFill(old);
  [...$app.querySelectorAll(scrollers)].forEach((el, i) => { const s = scroll[keyOf(el, i)]; if (s) { el.scrollTop = s[0]; el.scrollLeft = s[1]; } });
  markOpened(false);
  drawCam();
}

// ---------------------------------------------------------------- head camera picture
// Jog → Camera: the latest frame (grey bytes from /camera/frame), redrawn after every render,
// fetched again about twice a second while it's showing
function drawCam() {
  const cv = document.getElementById('camview');
  if (!cv || !ui.cam) return;
  const { w, h, data } = ui.cam;
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d');
  const im = ctx.createImageData(w, h);
  for (let i = 0; i < w * h; i++) { im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = data[i]; im.data[i * 4 + 3] = 255; }
  ctx.putImageData(im, 0, 0);
  // the centre crosshair: what the camera reads marks against
  ctx.strokeStyle = 'rgba(214,40,40,0.9)'; ctx.lineWidth = Math.max(1, w / 240);
  ctx.beginPath(); ctx.moveTo(w / 2, 0); ctx.lineTo(w / 2, h); ctx.moveTo(0, h / 2); ctx.lineTo(w, h / 2); ctx.stroke();
  ctx.beginPath(); ctx.arc(w / 2, h / 2, w / 12, 0, Math.PI * 2); ctx.stroke();
}
async function camLoop() {
  const on = S && S.config.controller === 'trotec' && S.config.vision && S.config.vision.enabled && ui.view === 'jog' && ui.live && !S.camera.busy && (S.status.state !== 'running' || !!S.status.markWait);
  if (on) {
    try {
      const r = await fetch(LOCAL('/camera/frame') + '?size=480', { cache: 'no-store' });
      if (r.ok) { const b = new Uint8Array(await r.arrayBuffer()); ui.cam = { w: (b[0] << 8) | b[1], h: (b[2] << 8) | b[3], data: b.subarray(4) }; ui.camErr = null; drawCam(); }
      else { ui.camErr = ((await r.json().catch(() => ({}))).error) || 'No picture'; ui.live = false; render(); }
    } catch (e) { ui.camErr = e.message; }
  }
  setTimeout(camLoop, on ? 400 : 800);
}
setTimeout(camLoop, 1000);

const H = {
  nav: () => { ui.navOpen = !ui.navOpen; ui.machOpen = false; render(); },
  // the machine name, top right: status and connection details
  machMenu: () => { ui.machOpen = !ui.machOpen; ui.navOpen = false; if (ui.machOpen && !ui.net) loadNetwork(); render(); },
  go: (v) => { ui.view = v; ui.navOpen = false; if (v === 'setup') { ui.draft = null; ui.netDraft = null; loadPorts(); loadNetwork(); } render(); },
  theme: () => { ui.dark = !ui.dark; ui.themeSet = true; try { localStorage.setItem('plr-theme', ui.dark ? 'dark' : 'light'); } catch (e) { /* ignore */ } render(); },
  sel: (id) => { ui.sel = id; refresh(); },
  up: act(async (id) => move(id, -1)),
  down: act(async (id) => move(id, 1)),
  remove: act(async () => { if (ui.sel) await call('DELETE', API('/jobs/' + encodeURIComponent(ui.sel))); }),
  startPause: act(async () => {
    // the router: ask first whether the gasket lies tape side up (not for Pause or Resume)
    const s = S.status.state;
    if (s !== 'running' && s !== 'paused' && cfg().controller === 'ruida' && cfg().type === 'plotter') { ui.dlg = { kind: 'gasket' }; return; }
    await H.startChecked();
  }),
  gasketYes: act(async () => { ui.dlg = null; await H.startChecked(); }),
  gasketNo: () => { ui.dlg = null; render(); toast('Not started. Turn the gasket over so the tape faces up, then press Start again.', { ms: 8000 }); },
  // (Start once asked; not a button of its own)
  startChecked: async () => {
    try { await H.startRun(); } catch (e) {
      // marks out of the camera's reach: a dialog that stays, not a passing message
      if (e.detail && e.detail.kind === 'reach') { ui.dlg = { kind: 'reach', d: e.detail }; render(); return; }
      throw e;
    }
  },
  // (startPause's work; not a button of its own)
  startRun: async () => {
    const s = S.status.state;
    if (s === 'running') return call('POST', API('/pause'), {});
    if (s === 'paused') return call('POST', API('/resume'), {});
    // Select mode: the ticked jobs, one after another, in queue order
    if (ui.multi) {
      const ids = visibleQueue().filter((j) => j.status === 'queued' && ui.picked.includes(j.id)).map((j) => j.id);
      const r = await call('POST', API('/start'), { ids });
      if (r.message) toast(r.message); else if (ids.length > 1) toast('Running ' + ids.length + ' jobs, one after another');
      ui.multi = false; ui.picked = [];
      return;
    }
    // a completed or stopped job kept in the queue: queue it again first
    const sel = S.jobs.find((j) => j.id === ui.sel);
    // (keeping Anchor to toolhead if it was switched on for this run)
    if (sel && (sel.status === 'done' || sel.status === 'stopped')) { await call('POST', LOCAL('/jobs/' + encodeURIComponent(sel.id) + '/requeue'), { keepAnchor: true }); await refresh(); }
    // Start runs the next queued job: put the selected one first
    const ids = visibleQueue().filter((j) => j.status === 'queued').map((j) => j.id);
    if (ui.sel && ids[0] !== ui.sel) await call('POST', API('/jobs/order'), { ids: [ui.sel].concat(ids.filter((i) => i !== ui.sel)) });
    const r = await call('POST', API('/start'), {});
    if (r.message) toast(r.message);
  },
  stop: act(async () => call('POST', API('/stop'), {})),
  // a stopped job, from where the laser had got to
  continueJob: act(async () => {
    const r = await call('POST', API('/continue'), { id: ui.sel });
    if (r.message) toast(r.message);
  }),
  sendJob: act(async () => {
    if (!ui.sel) throw new Error('Select a job to send');
    toast('Sending to the machine…');
    const r = await call('POST', API('/send'), { id: ui.sel });
    if (r.message) toast(r.message);
  }),
  frame: act(async () => {
    const id = running() ? S.status.job : ui.sel;
    let b = jobBox(ui.pkgs[id]);
    if (!b) throw new Error('Select a job to frame');
    // anchored to the head, not started yet: where it will go if Start is pressed now (its
    // top-left corner at the head, registration marks included; print and cut: its top-left mark,
    // as src/job/anchor.js)
    const j = S.jobs.find((x) => x.id === id);
    if (j && j.anchorAtStart && !j.anchor && Number.isFinite(S.status.pos.x)) {
      let x0 = b[0], y0 = b[1], mark = null;
      for (const s of ui.pkgs[id].toolpath || []) if (s.at) { x0 = Math.min(x0, s.at[0]); y0 = Math.min(y0, s.at[1]); }
      for (const s of ui.pkgs[id].toolpath || []) if (s.type === 'inspect' && s.at && (!mark || s.at[0] + s.at[1] < mark[0] + mark[1])) mark = s.at;
      if (mark) { x0 = mark[0]; y0 = mark[1]; }
      const dx = S.status.pos.x - x0, dy = S.status.pos.y - y0;
      b = [b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy];
    }
    await call('POST', API('/frame'), { box: b });
  }),
  removeDone: act(async () => call('PUT', LOCAL('/config'), { removeDone: !cfg().removeDone })),
  multi: () => { ui.multi = !ui.multi; ui.picked = []; render(); },
  // head camera
  camLive: () => { ui.live = !ui.live; ui.camErr = null; if (!ui.live) ui.cam = null; render(); },
  camGoto: act(async (v) => call('POST', LOCAL('/camera/goto'), { to: v })),
  // print and cut: the waiting mark is under the crosshair; back to the queue to watch the job
  markAccept: act(async () => { await call('POST', API('/marks/accept'), {}); ui.view = 'queue'; }),
  // print and cut: run with the sheet as it lies, turned 5–10°
  angleOk: act(async () => { await call('POST', API('/marks/angle-ok'), {}); }),
  // the head Z axis: Setup → Z axis buttons (v: jog:±mm, up, home, read, focus, clear)
  z: act(async (v) => {
    const [what, arg] = String(v).split(':');
    if (what === 'jog') ui.zst = await call('POST', LOCAL('/zaxis/jog'), { delta: Number(arg) });
    else if (what === 'up' || what === 'home') ui.zst = await call('POST', LOCAL('/zaxis/' + what), {});
    else if (what === 'read') { const r = await call('POST', LOCAL('/zaxis/read'), {}); toast('Sensor: ' + r.mm.toFixed(2) + ' mm (' + r.n + ' readings, spread ' + r.spread.toFixed(2) + ' mm)'); }
    else if (what === 'focus') { const r = await call('POST', LOCAL('/zaxis/focus'), {}); toast('Focus set: nozzle at ' + r.ref.toFixed(2) + ' mm, sensor ' + r.dRef.toFixed(2) + ' mm. Scan the sheet next (Queue → Scan height).', { ms: 8000 }); ui.draft = null; }
    else if (what === 'clear') { await call('DELETE', LOCAL('/zaxis/mesh')); toast('Height map cleared'); }
  }),
  zScan: act(async () => {
    const id = ui.sel;
    if (!id) throw new Error('Choose a job to scan under');
    toast('Scanning the sheet\'s height under the job: the head moves over it with the nozzle up…', { ms: 6000 });
    const m = await call('POST', LOCAL('/zaxis/scan'), { id });
    toast('Sheet scanned: ' + m.nx + ' × ' + m.ny + ' points, ' + m.min.toFixed(1) + ' to +' + m.max.toFixed(1) + ' mm, steepest ' + (m.slope * 100).toFixed(1) + ' %' + (m.dropped ? ' (' + m.dropped + ' readings dropped)' : ''), { ms: 8000 });
  }),
  // a queued job's power and speed (procRows): Edit opens the fields, Save sends them
  procEdit: (v) => {
    const id = ui.sel, pkg = ui.pkgs[id];
    const p = pkg && pkg !== 'loading' ? (pkg.processes || []).find((x) => x.index === Number(v)) : null;
    if (!p) return;
    ui.pe = { job: id, index: p.index, power: p.power === undefined ? '' : String(p.power), speed: String(p.speed) };
    render();
    const f = $app.querySelector('[data-pe="' + (p.power === undefined ? 'speed' : 'power') + '"]');
    if (f) { f.focus(); f.select(); }
  },
  // (the field typed in lets go first: while it has focus the screen isn't redrawn)
  procCancel: () => { ui.pe = null; if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); render(); },
  procSave: act(async () => {
    const pe = ui.pe;
    if (!pe) return;
    const num = (s) => (s === '' ? undefined : Number(String(s).replace(',', '.')));
    const r = await call('POST', LOCAL('/jobs/' + encodeURIComponent(pe.job) + '/process'), { index: pe.index, power: num(pe.power), speed: num(pe.speed) });
    ui.pe = null;
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    delete ui.pkgs[pe.job]; // shown again as it now is
    toast((r.process.name || 'Process') + ': ' + (r.process.power !== undefined ? r.process.power + ' % at ' : '') + r.process.speed + ' mm/s' + (r.seconds ? ' · now ' + hms(r.seconds) : ''));
  }),
  // a test grid's results (vision/grid.js)
  gridShow: act(async () => { const g = await call('GET', LOCAL('/grid')); if (!g.result) throw new Error('No test grid has been checked yet'); ui.dlg = { kind: 'grid', r: g.result }; }),
  gridCheck: act(async () => {
    const id = ui.dlg && ui.dlg.r && ui.dlg.r.job ? ui.dlg.r.job.id : null;
    toast('Checking the test grid with the head camera…', { ms: 6000 });
    const r = await call('POST', LOCAL('/grid/check'), { id });
    ui.dlg = { kind: 'grid', r };
  }),
  gridSave: act(async () => {
    const r = ui.dlg && ui.dlg.r;
    if (!r || !r.best || r.saved) return;
    const s = await call('POST', LOCAL('/grid/save'), { id: r.job.id });
    toast('Saved ' + r.best.power + ' % at ' + r.best.speed + ' mm/s to ' + s.material + ' (' + s.process + '). Pathline Prepare takes it on its next sync.', { ms: 8000 });
    ui.dlg = { kind: 'grid', r: (await call('GET', LOCAL('/grid'))).result || { ...r, saved: s } };
  }),
  camCalibrate: act(async () => {
    const r = await call('POST', LOCAL('/camera/calibrate'), {});
    toast('Camera calibrated on ' + r.corners + ' corners: pixel size ' + (r.pixel * 1000).toFixed(2) + ' µm, picture turned ' + r.rotation.toFixed(2) + '°' + (r.mirrored ? ' (mirrored)' : '') + ': saved', { ms: 8000 });
    ui.draft = null;
  }),
  camOffsetAsk: () => { ui.dlg = { kind: 'camOffset' }; render(); },
  camOffset: act(async () => {
    ui.dlg = null; render();
    const r = await call('POST', LOCAL('/camera/offset'), { power: cfg().vision.mark.power, speed: cfg().vision.mark.speed });
    toast('Camera offset X ' + r.offset[0].toFixed(3) + ', Y ' + r.offset[1].toFixed(3) + ' mm: saved' + (r.check !== null ? '. Cut check: ' + (r.check * 1000).toFixed(0) + ' µm off' : ''), { ms: 10000 });
    ui.draft = null;
  }),
  camBoard: act(async (v) => {
    ui.board = await call('POST', LOCAL('/camera/board'), { mode: v });
    const b = ui.board;
    toast((v === 'calibrate' ? 'Bed map saved. ' : '') + b.points.length + ' corners: worst ' + b.worst.toFixed(3) + ' mm, X ' + b.scaleX.toFixed(2) + ' / Y ' + b.scaleY.toFixed(2) + ' mm/m', { ms: 10000 });
    ui.draft = null;
  }),
  pick: (id) => { ui.picked = ui.picked.includes(id) ? ui.picked.filter((x) => x !== id) : ui.picked.concat(id); ui.sel = id; refresh(); },
  // Setup: put a setting back to the controller's own value
  resetCtl: (p) => { set(ui.draft, p, S.fromController[p]); render(); },
  // pin the selected job's top-left corner to where the head is now (or put it back)
  anchor: act(async (v) => {
    if (!ui.sel) return;
    const r = await call('POST', LOCAL('/jobs/' + ui.sel + '/anchor'), v === 'clear' ? { clear: true } : {});
    delete ui.pkgs[ui.sel]; // reload the preview where it now sits
    toast(r.atStart ? 'Anchored: the job starts where the head is when you press Start' : 'Anchor cleared: the job runs where Pathline placed it');
  }),
  jog: act(async (v) => call('POST', API('/jog'), { axis: v[0], distance: (v[1] === '-' ? -1 : 1) * Number(ui.step) })),
  step: (v) => { ui.step = v; render(); },
  zoomIn: () => zoomBed(1.5),
  zoomOut: () => zoomBed(1 / 1.5),
  zoomFit: () => { ui.zoom = { k: 1, cx: NaN, cy: NaN }; render(); },
  home: act(async () => call('POST', API('/home'), {})),
  feed: act(async () => { const r = await call('POST', API('/feed'), {}); toast('Conveyor fed ' + r.fed + ' mm'); }),
  io: act(async (k) => call('POST', API('/io'), { [k]: !S.status.io[k] })),
  simLid: act(async () => call('POST', LOCAL('/sim/lid'), { open: !S.status.interlock })),
  hist: (v) => { ui.histFilter = v; render(); },
  rerun: act(async (id) => { const j = await call('POST', LOCAL('/jobs/' + id + '/requeue'), {}); ui.sel = j.id; ui.view = 'queue'; }),
  setTab: (v) => { ui.setTab = v; if (v === 'Network') { ui.netDraft = null; loadNetwork(); } if (v === 'Materials') ui.mats = undefined; render(); },
  netMode: (v) => { ui.netDraft.mode = v; render(); },
  netApply: async () => {
    const d = ui.netDraft;
    const what = d.mode === 'dhcp' ? 'automatic (DHCP)' : d.ip + ' / ' + d.mask + (d.gateway ? ', gateway ' + d.gateway : '');
    if (!window.confirm('Set "' + d.adapter + '" to ' + what + '?\n\nPathline loses the connection until it uses the new address.')) return;
    ui.net = { ...ui.net, busy: true };
    render();
    try {
      ui.net = await call('POST', LOCAL('/network'), d);
      ui.netDraft = null;
      toast('IP address set');
    } catch (e) { ui.net = { ...ui.net, busy: false }; toast(e.message); }
    render();
  },
  setv: (v, el) => {
    let val = JSON.parse(v);
    const f = el.dataset.f;
    if (f === 'controller' && val !== ui.draft.controller) {
      // switching controller: start from that controller's preset, keep the name
      const keep = { name: ui.draft.name, httpPort: ui.draft.httpPort };
      return call('GET', LOCAL('/presets')).then((p) => { ui.draft = { ...p[val], ...keep }; render(); });
    }
    set(ui.draft, f, val);
    render();
  },
  discard: () => { ui.draft = null; render(); },
  save: act(async () => {
    const adding = !cfg().configured;
    const r = await call('PUT', LOCAL('/config'), { ...ui.draft, configured: true });
    S.config = r.config; // so the form shows what was saved, not the settings from before
    ui.draft = null;
    toast(adding ? 'Machine added. Connecting to the controller…' : 'Saved. Reconnecting to the controller…');
  }),
  // Setup → Tools: as many tools as the plotter has (1–4). A new tool takes the next free
  // slot (T1…T4) and output; removing one leaves the other slots' names as they are.
  toolAdd: () => {
    const heads = (ui.draft.heads || []).slice();
    if (heads.length >= 4) return;
    const slot = ['T1', 'T2', 'T3', 'T4'].find((s) => !heads.some((h) => h.slot === s));
    const output = [1, 2, 3, 4].find((o) => !heads.some((h) => Number(h.output) === o)) || 1;
    heads.push({ slot, tool: 'Tool ' + slot.slice(1), output });
    heads.sort((a, b) => a.slot.localeCompare(b.slot));
    ui.draft.heads = heads;
    render();
  },
  toolRemove: (v) => {
    const heads = (ui.draft.heads || []).slice();
    if (heads.length <= 1) return;
    heads.splice(Number(v), 1);
    ui.draft.heads = heads;
    render();
  },
  // Setup → Read from controller: show what it reports, then copy it into the form
  readCtrl: async () => {
    ui.reading = true; render();
    try { ui.dlg = { kind: 'readback', r: await call('POST', LOCAL('/machine/read'), ui.draft) }; } catch (e) { toast('Couldn\'t read the controller: ' + e.message, { ms: 8000 }); }
    ui.reading = false; render();
  },
  // Setup → Find on network: Ruida controllers that answer; pick one to fill in its IP
  findRuida: async () => {
    ui.finding = true; render();
    try { ui.dlg = { kind: 'found', list: (await call('POST', LOCAL('/ruida/find'))).found }; } catch (e) { toast('Couldn\'t search: ' + e.message, { ms: 8000 }); }
    ui.finding = false; render();
  },
  useFound: (v) => {
    const f = ui.dlg.list[Number(v)];
    set(ui.draft, 'connection.ip', f.ip);
    set(ui.draft, 'ruida.magic', f.magic);
    ui.dlg = null;
    toast('Controller ' + f.ip + ' filled in. ' + (cfg().configured ? 'Save to machine' : 'Add machine') + ' to connect.', { ms: 6000 });
  },
  useRead: () => {
    const s = (ui.dlg && ui.dlg.r && ui.dlg.r.suggest) || {};
    if (s.bed) set(ui.draft, 'bed', s.bed);
    if (s.speed) set(ui.draft, 'speed', s.speed);
    if (s.acc) set(ui.draft, 'acc', s.acc);
    if (s.feedSpeed) set(ui.draft, 'timing.feedSpeed', s.feedSpeed);
    ui.dlg = null;
    toast('Filled in from the controller. Check them, then ' + (cfg().configured ? 'Save to machine.' : 'Add machine.'), { ms: 6000 });
  },
  // ☰ → Remove machine: two confirmations, then the setup is forgotten
  removeMachine: () => { ui.navOpen = false; ui.dlg = { kind: 'remove1' }; render(); },
  removeAsk2: () => { ui.dlg = { kind: 'remove2' }; render(); },
  removeGo: act(async () => {
    const name = cfg().name;
    const r = await call('POST', LOCAL('/machine/remove'), {});
    S.config = r.config;
    ui.dlg = null; ui.draft = null;
    ui.view = 'setup';
    toast(name + ' was removed. Add a machine to use Pathline Run again.', { ms: 8000 });
  }),
  clearAlarm: act(async () => call('POST', LOCAL('/alarm/clear'), {})),
  reconnect: act(async () => call('POST', LOCAL('/reconnect'), {})),
  import: () => { ui.dlg = { kind: 'import' }; render(); },
  importGo: act(async () => { const r = await call('POST', LOCAL('/import'), ui.dlg.data); ui.dlg = null; ui.sel = r.id; ui.view = 'queue'; }),
  log: act(async () => { ui.navOpen = false; ui.dlg = { kind: 'log', lines: await call('GET', LOCAL('/log')), days: await call('GET', LOCAL('/logs')).catch(() => []) }; }),
  logDay: act(async (v) => {
    if (!ui.dlg || ui.dlg.kind !== 'log') return;
    const lines = v ? await call('GET', LOCAL('/logs/day?d=' + encodeURIComponent(v))) : await call('GET', LOCAL('/log'));
    ui.dlg = { ...ui.dlg, day: v || null, lines };
  }),
  about: () => { ui.navOpen = false; ui.dlg = { kind: 'about' }; render(); },
  // Setup → Camera → Check with a cut rectangle
  accJob: act(async () => {
    const a = ui.acc || {};
    const r = await call('POST', LOCAL('/accuracy/job'), { w: Number(a.w), h: Number(a.h), power: Number(a.power), speed: Number(a.speed) });
    ui.acc = { ...a, w: r.rect.w, h: r.rect.h };
    toast(r.name + ' is in the queue (' + r.id + ')', { ms: 6000 });
  }),
  accMeasure: act(async () => {
    const el = document.activeElement; if (el && el.dataset && el.dataset.acc) el.blur();
    const a = ui.acc || {};
    await call('POST', LOCAL('/accuracy/measure'), a);
  }),
  accApply: act(async () => {
    const r = await call('POST', LOCAL('/accuracy/apply'), {});
    ui.draft = null;
    toast('Bed map corrected' + (r.since ? ' (X ' + r.since.scaleX + ' ‰, Y ' + r.since.scaleY + ' ‰, ' + r.since.lean + '° against the one before)' : '') + '. Cut another rectangle to check it.', { ms: 9000 });
  }),
  // Setup → Pathline Monitor
  mrConnect: async () => {
    if (ui.mrBusy) return;
    const el = document.activeElement; if (el && el.dataset && el.dataset.mr) el.blur();
    ui.mrBusy = true; render();
    try {
      S.monitorReport = await call('POST', LOCAL('/monitor-report/connect'), { address: (ui.mr || {}).address, code: (ui.mr || {}).code });
      ui.mr = null;
      toast('Connected to Pathline Monitor. This machine shows in the app once its first report arrives.', { ms: 7000 });
    } catch (e) { toast(e.message, { ms: 9000, err: true }); } finally { ui.mrBusy = false; render(); }
  },
  mrOpen: () => { ui.dlg = null; ui.view = 'setup'; ui.setTab = 'Pathline Monitor'; render(); },
  mrDisconnect: act(async () => { S.monitorReport = await call('POST', LOCAL('/monitor-report/disconnect'), {}); ui.mr = null; }),
  mrPull: act(async () => { S.monitorReport = await call('POST', LOCAL('/monitor-report/pull'), { on: !(S.monitorReport || {}).pull }); }),
  mrPrepare: act(async () => { S.monitorReport = await call('POST', LOCAL('/monitor-report/prepare'), { on: (S.monitorReport || {}).prepare === false }); }),
  // ☰ → Pathline Monitor on a phone: the Monitor server this machine reports to, or else a hub
  // on the workshop network (Pathline Monitor before 0.5)
  monitorQr: act(async () => {
    ui.navOpen = false;
    const m = S.monitorReport || {};
    ui.dlg = { kind: 'monitorQr', r: m.connected ? { found: true, server: true, host: m.address, setup: /^https?:\/\//.test(m.address) ? m.address + '/' : 'https://' + m.address + '/' } : await call('GET', LOCAL('/monitor-hub')) };
  }),
  monitorHubSave: act(async () => {
    const el = document.querySelector('[data-mh]');
    const v = el ? el.value.trim() : '';
    if (el) el.blur();
    await call('PUT', LOCAL('/config'), { monitorHub: v });
    ui.dlg = { kind: 'monitorQr', r: await call('GET', LOCAL('/monitor-hub')) };
  }),
  // ☰ → Check for updates: an update opens the update window; otherwise says what it found
  checkUpdate: act(async () => {
    ui.navOpen = false;
    const s = await call('POST', LOCAL('/update/check'), {});
    if (['available', 'downloading', 'ready'].includes(s.state)) { await refresh(); seenSeq = S.update.seq; ui.dlg = { kind: 'update' }; return; }
    const msg = {
      current: 'Pathline Run ' + s.version + ' is up to date.',
      none: 'No update information was found where this copy looks (' + (s.message || 'unknown address') + '). You have version ' + s.version + '. If the downloads have moved, install the latest version once from the download page.',
      off: 'Update checks aren\'t set up in this copy of Pathline Run (version ' + s.version + '). Copies run from the source folder update with git pull.',
      portable: 'This is the portable copy (version ' + s.version + '). It can\'t update itself: download the latest version from the releases page.',
      error: 'Couldn\'t check for updates: ' + (s.message || 'no connection') + '.'
    }[s.state];
    ui.dlg = { kind: 'message', title: 'Check for updates', msg };
  }),
  showUpdate: () => { ui.dlg = { kind: 'update' }; render(); },
  download: act(async () => { await call('POST', LOCAL('/update/download'), {}); ui.dlg = { kind: 'update' }; ui.toast = null; }),
  install: act(async () => { await call('POST', LOCAL('/update/install'), {}); ui.dlg = null; ui.toast = null; toast('Pathline Run is closing to install the update…', { ms: 20000 }); }),
  toastAction: (v, el) => { const a = ui.toast && ui.toast.onAction; ui.toast = null; if (a && H[a]) H[a](); else render(); },
  whatsNew: act(async () => { ui.navOpen = false; ui.dlg = { kind: 'changelog', title: 'What\'s new in Pathline Run', entries: await call('GET', LOCAL('/changelog')) }; }),
  close: () => { ui.dlg = null; render(); },
  reachJog: () => { ui.dlg = null; H.go('jog'); }
};

async function move(id, dir) {
  const ids = visibleQueue().filter((j) => j.status === 'queued').map((j) => j.id);
  const i = ids.indexOf(id);
  const k = i + dir;
  if (i < 0 || k < 0 || k >= ids.length) return;
  [ids[i], ids[k]] = [ids[k], ids[i]];
  await call('POST', API('/jobs/order'), { ids });
}

async function loadPorts() {
  try { ui.ports = await call('GET', LOCAL('/ports')); } catch (e) { ui.ports = []; }
  render();
}

// ---------------------------------------------------------------- jog arrows: tap or hold
// Shorter than 350 ms: one step of the chosen size. Longer: keep moving at that many mm/s,
// telling the machine every 200 ms; it stops on release (or by itself if we go quiet).
const HOLD_MS = 350;
function endHold(tap) {
  const h = ui.hold;
  if (!h) return;
  clearTimeout(h.timer);
  clearInterval(h.every);
  ui.hold = null;
  if (h.held) call('POST', LOCAL('/jog/release'), {}).catch(() => {});
  else if (tap) H.jog(h.axis + (h.dir < 0 ? '-' : '+'));
  render();
}
$app.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('[data-hold]');
  if (!el || el.disabled || e.button > 0) return;
  e.preventDefault();
  endHold(false);
  const v = el.dataset.hold;
  const h = { axis: v[0], dir: v[1] === '-' ? -1 : 1, held: false };
  const send = () => call('POST', LOCAL('/jog/hold'), { axis: h.axis, dir: h.dir, speed: Number(ui.step) }).catch((err) => { toast(err.message); endHold(false); });
  h.timer = setTimeout(() => { h.held = true; send(); h.every = setInterval(send, 200); render(); }, HOLD_MS);
  ui.hold = h;
});
document.addEventListener('pointerup', () => endHold(true));
document.addEventListener('pointercancel', () => endHold(false));
window.addEventListener('blur', () => endHold(false));
$app.addEventListener('contextmenu', (e) => { if (e.target.closest('[data-hold]')) e.preventDefault(); }); // long press on a touch screen

// a finger dragging a list (not a tap, not the jog arrows or the bed view, which handle their
// own): render() holds the redraw until it lets go and the list has glided to a stop
let touch0 = null;
$app.addEventListener('touchstart', (e) => {
  touch0 = e.target.closest('[data-hold], #bedview') ? null : [e.touches[0].clientX, e.touches[0].clientY];
}, { passive: true });
$app.addEventListener('touchmove', (e) => {
  if (!touch0 || ui.dragging) return;
  if (Math.hypot(e.touches[0].clientX - touch0[0], e.touches[0].clientY - touch0[1]) > 8) ui.dragging = true;
}, { passive: true });
const touchEnd = () => { if (ui.dragging) ui.glideUntil = Date.now() + 1200; ui.dragging = false; touch0 = null; };
$app.addEventListener('touchend', touchEnd, { passive: true });
$app.addEventListener('touchcancel', touchEnd, { passive: true });

// bed view: one finger or the mouse drags, two fingers pinch, the wheel zooms at the pointer
const pan = { pts: new Map(), start: null };
$app.addEventListener('pointerdown', (e) => {
  const svg = e.target.closest('#bedview');
  if (!svg || e.button > 0) return;
  e.preventDefault();
  pan.pts.set(e.pointerId, [e.clientX, e.clientY]);
  pan.start = null; // restarts with the new set of fingers on the next move
});
document.addEventListener('pointermove', (e) => {
  if (!pan.pts.has(e.pointerId)) return;
  const svg = document.getElementById('bedview');
  if (!svg) { pan.pts.clear(); return; }
  pan.pts.set(e.pointerId, [e.clientX, e.clientY]);
  const pts = [...pan.pts.values()];
  const mid = pts.length > 1 ? [(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2] : pts[0];
  const dist = pts.length > 1 ? Math.hypot(pts[0][0] - pts[1][0], pts[0][1] - pts[1][1]) : 0;
  if (!pan.start || pan.start.n !== pts.length) {
    const vb = bedViewBox();
    pan.start = { n: pts.length, mid, dist, k: ui.zoom.k, c: [vb[0] + vb[2] / 2, vb[1] + vb[3] / 2], scale: svg.getScreenCTM().a };
    return;
  }
  const s = pan.start;
  if (pts.length > 1 && s.dist > 0) {
    const f = (dist / s.dist) * s.k / ui.zoom.k;
    if (Math.abs(f - 1) > 0.01) zoomBed(f, bedPoint(svg, { clientX: mid[0], clientY: mid[1] }));
    const vb = bedViewBox();
    pan.start = { ...s, mid, dist, k: ui.zoom.k, c: [vb[0] + vb[2] / 2, vb[1] + vb[3] / 2], scale: svg.getScreenCTM().a };
    return;
  }
  if (ui.zoom.k === 1) return; // the whole bed is showing: nothing to pan to
  const [W, H] = cfg().bed;
  ui.zoom.cx = Math.max(0, Math.min(W, s.c[0] - (mid[0] - s.mid[0]) / s.scale));
  ui.zoom.cy = Math.max(0, Math.min(H, s.c[1] - (mid[1] - s.mid[1]) / s.scale));
  applyBedView();
});
const panEnd = (e) => { if (pan.pts.delete(e.pointerId)) pan.start = null; };
document.addEventListener('pointerup', panEnd);
document.addEventListener('pointercancel', panEnd);
$app.addEventListener('wheel', (e) => {
  const svg = e.target.closest('#bedview');
  if (!svg) return;
  e.preventDefault();
  zoomBed(Math.exp(-e.deltaY / 400), bedPoint(svg, e));
}, { passive: false });
$app.addEventListener('dblclick', (e) => { if (e.target.closest('#bedview')) H.zoomFit(); });

$app.addEventListener('click', (e) => {
  // keyboard (Enter/Space) on a jog arrow: one step
  const arrowEl = e.target.closest('[data-hold]');
  if (arrowEl) { if (e.detail === 0 && !arrowEl.disabled) H.jog(arrowEl.dataset.hold); return; }
  const el = e.target.closest('[data-a]');
  // the machine panel closes on a tap outside it, or on one of its buttons
  if (ui.machOpen && !(el && el.dataset.a === 'machMenu') && (!e.target.closest('[aria-label="Machine status"]') || el)) { ui.machOpen = false; if (!el) render(); }
  if (!el || el.tagName === 'INPUT' || el.disabled) return;
  const fn = H[el.dataset.a];
  if (fn) { e.preventDefault(); fn(el.dataset.v, el); }
  if (ui.navOpen && el.dataset.a !== 'nav' && el.dataset.a !== 'theme') { ui.navOpen = false; render(); }
});
$app.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.a === 'file') {
    const f = el.files && el.files[0];
    if (!f) return;
    f.text().then((t) => {
      try { ui.dlg = { kind: 'import', name: f.name, data: JSON.parse(t) }; } catch (err) { ui.dlg = { kind: 'import' }; toast('That file isn\'t a Pathline job'); }
      render();
    });
    return;
  }
  if (el.dataset.n && ui.netDraft) {
    ui.netDraft[el.dataset.n] = el.value.trim();
    if (el.dataset.n === 'adapter') {
      // a different adapter: start from what it has now
      const a = (ui.net.adapters || []).find((x) => x.name === el.value) || {};
      Object.assign(ui.netDraft, { connection: a.connection, mode: a.mode || 'dhcp', ip: (a.addresses && a.addresses[0] || {}).ip || '', mask: (a.addresses && a.addresses[0] || {}).mask || '255.255.255.0', gateway: a.gateway || '' });
    }
    el.blur();
    render();
    return;
  }
  if (el.dataset.f && ui.draft) {
    let v = el.value.trim();
    if (el.dataset.num) { v = Number(v.replace(',', '.')); if (!Number.isFinite(v)) { toast('Enter a number'); render(); return; } }
    set(ui.draft, el.dataset.f, v);
    // a Ruida model brings its machine type (laser or plotter) and swizzle magic
    if (el.dataset.f === 'ruida.model') {
      const m = (S.ruidaModels || []).find((x) => x.id === v);
      if (m) { ui.draft.type = m.kind; set(ui.draft, 'ruida.magic', m.magic); }
    }
    el.blur();
    render();
  }
});
$app.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.dataset && (e.target.dataset.f || e.target.dataset.n)) e.target.blur(); });
// a job's power and speed being typed (Queue → Edit): kept as typed, Enter saves, Escape cancels
$app.addEventListener('input', (e) => { const k = e.target.dataset && e.target.dataset.pe; if (k && ui.pe) ui.pe[k] = e.target.value; if (e.target.dataset && e.target.dataset.mh && ui.dlg) ui.dlg.typed = e.target.value; if (e.target.dataset && e.target.dataset.acc) ui.acc = { ...(ui.acc || {}), [e.target.dataset.acc]: e.target.value.trim() }; if (e.target.dataset && e.target.dataset.mr) ui.mr = { ...(ui.mr || {}), [e.target.dataset.mr]: e.target.value }; });
$app.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.dataset && e.target.dataset.mh) H.monitorHubSave(); if (e.key === 'Enter' && e.target.dataset && e.target.dataset.mr) H.mrConnect(); });
$app.addEventListener('keydown', (e) => {
  if (!(e.target.dataset && e.target.dataset.pe)) return;
  if (e.key === 'Enter') { e.preventDefault(); H.procSave(); }
  if (e.key === 'Escape') { e.preventDefault(); H.procCancel(); }
});
$app.addEventListener('focusout', (e) => { if (e.target.dataset && (e.target.dataset.f || e.target.dataset.n)) setTimeout(render, 0); });

matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => { if (!ui.themeSet) { ui.dark = e.matches; render(); } });
render();
refresh().then(() => {
  // the first screen after an update shows what changed since the last version that ran
  if (S && S.here) {
    call('GET', LOCAL('/whatsnew')).then((list) => {
      if (list && list.length && !ui.dlg) { ui.dlg = { kind: 'changelog', title: 'Pathline Run has been updated to ' + list[0].version, entries: list }; render(); }
    }).catch(() => {});
  }
});
setInterval(refresh, 700);
// while a job runs and the queue is shown: the head's position alone, four times a second, in
// between (the whole state every 0.7 s left the head up to 1.5 s behind; the drawing moves on its own)
let statusBusy = false;
setInterval(async () => {
  if (statusBusy || !S || S.offline || !running() || ui.view !== 'queue') return;
  statusBusy = true;
  try {
    const st = await call('GET', API('/status'));
    if (S && st.job && st.job === S.status.job) { S.status = { ...S.status, ...st }; followHead(S.status, ui.pkgs[st.job]); }
  } catch (e) { /* the full refresh reports problems */ } finally { statusBusy = false; }
}, 250);
