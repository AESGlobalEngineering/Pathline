// Fitting the screen's head drawing to where the head really was, from the jobs this machine has
// run (data/runs: every reported position, with when it was asked for and when it came back).
//
// Each run is replayed through the screen's own code (ui/follow.js) as the screen sees it: the
// newest position and its age every 0.25 s (the queue asks for the head four times a second while a
// job runs; this replayed 0.7 s, the full refresh), frames every 33 ms. The error is how
// far the drawn head is from each reported position at that position's own time, before the
// screen has seen it. Three things are fitted, in turn:
//  1. when the laser read each position, between asking (sent) and the reply (rx): at = sent +
//     k·(rx − sent), per kind of reply. k is chosen where three reports in a row on a straight cut
//     at a steady speed line up best, so it needs no "truth" (the replies scattered ±80 ms)
//  2. a constant c added to that (how far behind the drawing runs), by the replay error
//  3. the route's timing: travel (a, j, v, and h, the wait before each) and cuts (arc, corner,
//     acc), by coordinate search within sensible limits, from the values in use
// A result is used only when it beats what's in use by at least 3 % on the same runs.
'use strict';

const fs = require('fs');
const path = require('path');
const F = require('../ui/follow');

// (travel h: the wait before each travel, ui/follow.js TROTEC)
const LIMITS = {
  travel: { a: [200, 5000], j: [2000, 200000], v: [300, 2000], h: [0.005, 0.2] },
  cut: { arc: [50, 5000], corner: [1, 100], acc: [100, 5000] }
};
const KINDS = ['ok', 'full'];

const q = (a, f) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(f * s.length))] : NaN; };

// ---------------------------------------------------------------- the runs
// The most recent completed (or long stopped) Trotec runs with their packages: [{ run, pkg }]
function loadRuns(dataDir, opts = {}) {
  const dir = path.join(dataDir, 'runs');
  let files = [];
  try { files = fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort(); } catch (e) { return []; }
  // the latest runs, until there are enough positions (opts.reports, 12000) or opts.max runs (16):
  // the latest 8 alone were short test and calibration grids (3100 positions), and fitted the
  // drawing to them, not to the jobs
  const out = [];
  let reports = 0;
  for (const f of files.reverse()) {
    if (out.length >= (opts.max || 16) || reports >= (opts.reports || 12000)) break;
    let run, pkg;
    try { run = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { continue; }
    // (a continued job's run is only what was left: replayed as the whole job, it wouldn't fit)
    if (run.resume) continue;
    const busy = (run.timeline || []).filter((t) => t[4] === 'busy' && t[1] != null).length;
    // (60 reports: the 87 s calibration of fast cuts had ~170)
    if (busy < (opts.minReports || 60)) continue;
    // (nor a run stopped before the head went anywhere: J0118, J0121 and J0122, stopped within 5 s
    // with 130–180 reports at one place, were never placed on the route, and once the travel to
    // the first part was drawn they were "found" on it and went into the fit 74–350 mm off)
    const b = run.timeline.filter((t) => t[4] === 'busy' && t[1] != null);
    if (!b.some((t) => Math.hypot(t[1] - b[0][1], t[2] - b[0][2]) > 5)) continue;
    try { pkg = JSON.parse(fs.readFileSync(path.join(dataDir, 'jobs', run.id, 'package.json'), 'utf8')); } catch (e) { continue; }
    // something the route follows: cut paths, or engraving (drawn along its lines as sent)
    if (!(pkg.toolpath || []).some((s) => (Array.isArray(s.p) && s.p.length > 1) || s.type === 'engrave')) continue;
    // the bed map the run was sent through (Trotec), so it's replayed as the laser was sent it
    if (run.placement && run.placement.mapAt) { const m = require('./bedmaps').byAt(dataDir, run.placement.mapAt); if (m) run.bedMap = m.map; }
    out.push({ run, pkg, file: f });
    reports += busy;
  }
  return out.reverse();
}

// A position's time (ms in the run): fitted from sent/rx where the run has them
function timeOf(t, stamp) {
  const sent = t[6], kind = t[7], rx = t[9];
  const s = stamp && (stamp[kind] || stamp.all);
  if (s && Number.isFinite(sent) && Number.isFinite(rx)) return Math.min(rx, sent + s.k * (rx - sent) + (s.c || 0));
  return Number.isFinite(rx) ? rx : t[0];
}

// The run's timeline with each position at its fitted time (busy reports in time order)
function retimed(run, stamp) {
  // [time, x, y, marker, state, the reply's round trip (ms, when logged)]
  return run.timeline.filter((t) => t[1] != null).map((t) => [timeOf(t, stamp), t[1], t[2], t[3], t[4], Number.isFinite(t[6]) && Number.isFinite(t[9]) ? t[9] - t[6] : null]).sort((a, b) => a[0] - b[0]);
}

// ---------------------------------------------------------------- the job on the bed
// Where the job really was. A run saved since 11 Nov keeps it (run.placement: the anchor at the
// head, and for print and cut the marks expected and found), and the job is rebuilt as it was
// cut. Older runs: an affine fit of each step's start to where its marker first showed, refined
// on the reports (on the test grid that was a few mm out at its far end)
function savedPlacement(run, pkg0) {
  const pl = run.placement;
  if (!pl) return null;
  let pkg = require('./job/anchor').apply(pkg0, pl.anchor || null);
  if (pl.marks && pl.marks.expected && pl.marks.found) {
    const fit = require('./vision/fit');
    const f = fit.fit(pl.marks.expected, pl.marks.found, pl.marks.type || fit.typeFor(undefined, pl.marks.expected.length));
    pkg = fit.transformPkg({ ...pkg, toolpath: (pkg.toolpath || []).filter((s) => s.type !== 'inspect') }, f);
    if (pkg0.rows) pkg.rows = Object.fromEntries(Object.entries(pkg0.rows).map(([i, r]) => { const a = f([r.xs, r.y0]), b = f([r.xe, r.y1]); return [i, { ...r, xs: a[0], y0: a[1], xe: b[0], y1: b[1] }]; }));
  } else if (pkg0.rows && pl.anchor) {
    // the rows move with the anchor: by the shift of the first point that has one
    const s0 = (pkg0.toolpath || []).findIndex((s) => Array.isArray(s.p) && s.p.length);
    const dx = s0 >= 0 ? pkg.toolpath[s0].p[0][0] - pkg0.toolpath[s0].p[0][0] : 0, dy = s0 >= 0 ? pkg.toolpath[s0].p[0][1] - pkg0.toolpath[s0].p[0][1] : 0;
    pkg.rows = Object.fromEntries(Object.entries(pkg0.rows).map(([i, r]) => [i, { ...r, xs: r.xs + dx, xe: r.xe + dx, y0: r.y0 + dy, y1: r.y1 + dy }]));
  }
  // then through the bed map it was sent with: where the head was really told to go
  if (run.bedMap) {
    const fit = require('./vision/fit');
    const f = (q) => fit.correct(run.bedMap, q);
    const rows = pkg.rows;
    pkg = fit.transformPkg(pkg, f);
    if (rows) pkg.rows = Object.fromEntries(Object.entries(rows).map(([i, r]) => { const a = f([r.xs, r.y0]), b = f([r.xe, r.y1]); return [i, { ...r, xs: a[0], y0: a[1], xe: b[0], y1: b[1] }]; }));
  }
  return pkg;
}

function placement(run, pkg0, M) {
  const saved = savedPlacement(run, pkg0);
  if (saved) return saved;
  const tl = run.timeline.filter((t) => t[1] != null);
  const tp = pkg0.toolpath;
  const cutIdx = tp.map((s, i) => (s.type === 'inspect' ? -1 : i)).filter((i) => i >= 0);
  const renum = run.steps && run.steps.length && run.steps[0].i === 0 && cutIdx[0] > 0;
  const TP = (m) => (renum ? (m >= 0 && m < cutIdx.length ? cutIdx[m] : (m < 0 ? -1 : 1e9)) : m);
  const firstSeen = {};
  for (const t of tl) if (t[3] != null && t[4] === 'busy' && !(t[3] in firstSeen)) firstSeen[t[3]] = t;
  const pairs = [];
  for (const [m, t] of Object.entries(firstSeen)) { const s = tp[TP(+m)]; const a = s && Array.isArray(s.p) && s.p[0]; if (a) pairs.push([a, [t[1], t[2]]]); }
  if (pairs.length < 6) return null;
  const fit = (ps) => {
    const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], bx = [0, 0, 0], by = [0, 0, 0];
    for (const [p, r] of ps) { const v = [p[0], p[1], 1]; for (let i = 0; i < 3; i++) { for (let j = 0; j < 3; j++) A[i][j] += v[i] * v[j]; bx[i] += v[i] * r[0]; by[i] += v[i] * r[1]; } }
    const solve = (Mx, b) => { const m = Mx.map((r, i) => r.concat([b[i]])); for (let i = 0; i < 3; i++) { let p = i; for (let k = i + 1; k < 3; k++) if (Math.abs(m[k][i]) > Math.abs(m[p][i])) p = k; [m[i], m[p]] = [m[p], m[i]]; for (let k = 0; k < 3; k++) if (k !== i) { const r = m[k][i] / m[i][i]; for (let j = i; j < 4; j++) m[k][j] -= r * m[i][j]; } } return m.map((r, i) => r[3] / r[i]); };
    return [solve(A, bx), solve(A, by)];
  };
  const ap = (T, p) => [T[0][0] * p[0] + T[0][1] * p[1] + T[0][2], T[1][0] * p[0] + T[1][1] * p[1] + T[1][2]];
  const inv = (A) => { const [a, b, c] = A[0], [d, e, f] = A[1]; const det = a * e - b * d; return [[e / det, -b / det, (b * f - c * e) / det], [-d / det, a / det, (c * d - a * f) / det]]; };
  let T = fit(pairs);
  const res = pairs.map(([a, b]) => Math.hypot(ap(T, a)[0] - b[0], ap(T, a)[1] - b[1])).sort((x, y) => x - y);
  T = fit(pairs.filter(([a, b]) => Math.hypot(ap(T, a)[0] - b[0], ap(T, a)[1] - b[1]) <= res[Math.floor(res.length * 0.8)]));
  // (engraving rows, pkg0.rows, moved with it)
  const placed = () => {
    const out = { ...pkg0, toolpath: tp.map((s) => (Array.isArray(s.p) ? { ...s, p: s.p.map((p) => ap(T, p)) } : s)) };
    if (pkg0.rows) {
      out.rows = {};
      for (const [i, r] of Object.entries(pkg0.rows)) { const a = ap(T, [r.xs, r.y0]), b = ap(T, [r.xe, r.y1]); out.rows[i] = { ...r, xs: a[0], y0: a[1], xe: b[0], y1: b[1] }; }
    }
    return out;
  };
  for (let it = 0; it < 6; it++) {
    const route = F.routeOf(placed(), M);
    const stepK = {};
    route.segs.forEach((g, k) => { const r = stepK[g.step] || (stepK[g.step] = [k, k]); r[1] = k; });
    const Ti = inv(T), pr = [];
    for (let i = 0; i < tl.length; i += 3) {
      const t = tl[i];
      if (t[4] !== 'busy' || !t[3]) continue;
      const a = stepK[TP(t[3] - 1)] || stepK[TP(t[3])], b = stepK[TP(t[3] + 1)] || stepK[TP(t[3])];
      if (!a || !b) continue;
      let best = null;
      for (let k = a[0]; k <= b[1]; k++) {
        const g = route.segs[k], dx = g.b[0] - g.a[0], dy = g.b[1] - g.a[1], L2 = dx * dx + dy * dy;
        let u = L2 ? ((t[1] - g.a[0]) * dx + (t[2] - g.a[1]) * dy) / L2 : 0;
        u = Math.max(0, Math.min(1, u));
        const p = [g.a[0] + dx * u, g.a[1] + dy * u], d = Math.hypot(p[0] - t[1], p[1] - t[2]);
        if (!best || d < best.d) best = { d, p };
      }
      if (best && best.d < 12 - it * 1.5) pr.push([ap(Ti, best.p), [t[1], t[2]]]);
    }
    if (pr.length < 20) break;
    T = fit(pr);
  }
  return placed();
}

// ---------------------------------------------------------------- the replay
// How far the drawn head is from each reported position (mm), replaying `run` (its positions at
// their fitted times) through follow.js with motion M. pkg: the job where it was on the bed
function replay(run, pkg, M, stamp, opts = {}) {
  const tl = retimed(run, stamp);
  if (tl.length < 20) return [];
  const steps = run.steps || [], total = run.estimate || 1;
  const markerSec = {};
  { let acc = 0; for (const s of steps) { acc += s.seconds; markerSec[s.marker] = acc; } }
  const stepSec = {};
  for (const s of steps) stepSec[s.marker] = s.seconds;
  const follow = F.follower();
  let active = 0, lastT = tl[0][0], mark = null, prog = 0, ti = 0, seen = -1, ri = 0;
  // the previous job's last marker, still showing as this one starts (machine.js): ignored until
  // another shows (runs saved before Pathline Run did that themselves)
  const firstM = (tl.find((t) => t[3] != null) || [])[3];
  let stale = firstM !== undefined && steps.length && firstM !== steps[0].marker ? firstM : undefined;
  const errs = [];
  const poll = opts.poll || 250, bias = opts.bias || 0;
  let nextPoll = tl[0][0] + (opts.phase || poll / 2);
  const endMs = tl[tl.length - 1][0];
  for (let clock = tl[0][0]; clock <= endMs; clock += 33) {
    // the server's progress, as machine.js works it out
    while (ti < tl.length && tl[ti][0] <= clock) {
      const p = tl[ti];
      if (p[4] === 'busy') active += (p[0] - lastT) / 1000;
      lastT = p[0];
      if (stale !== undefined && p[3] != null && p[3] !== stale) stale = undefined;
      if (p[3] && p[3] !== stale && markerSec[p[3]] !== undefined && (!mark || mark.m !== p[3])) mark = { m: p[3], at: active };
      const est = mark ? markerSec[mark.m] + Math.min(active - mark.at, stepSec[mark.m + 1] || 0) : Math.min(active, steps.length ? steps[0].seconds : active);
      prog = Math.max(prog, Math.min(0.999, est / total));
      ti++;
    }
    if (clock >= nextPoll) {
      nextPoll += poll;
      // (opts.feed: which reports the screen is given; every report is still measured against)
      let j = ti - 1;
      if (opts.feed) while (j >= 0 && !opts.feed(tl[j])) j--;
      if (j >= 0) {
        const r = tl[j];
        F.place(follow, { job: run.id, pos: { x: r[1], y: r[2] }, posAge: clock - r[0] + bias, progress: prog, marker: mark ? mark.m : undefined }, pkg, clock, M);
        seen = j;
      }
    }
    if (!follow.found || !follow.route) { while (ri < tl.length && tl[ri][0] <= clock) ri++; continue; }
    const going = tl[Math.max(0, ti - 1)][4] !== 'paused';
    const d0 = F.draw(follow, going, clock);
    while (ri < tl.length && tl[ri][0] <= clock) {
      const r = tl[ri];
      if (ri > seen && r[4] === 'busy' && clock - r[0] < 33) {
        // the drawing as it was at the report's own time, up to a frame (33 ms) before this one:
        // compared a frame late, a drawing running a little behind looked closer (up to 16 mm at
        // the engraving speed), and the fit preferred a slower route and a later stamp. (Not with
        // the head drawn standing still; and the route starts before 0 with the travel to the
        // first part)
        const d = going && !follow.still ? { ...d0, ...F.routeAt(follow.route, Math.max(follow.route.segs[0].t0, follow.shown.t - ((clock - r[0]) / 1000) * (follow.rate || 1))) } : d0;
        const e = Math.hypot(d.p[0] - r[1], d.p[1] - r[2]);
        // opts.detail: what the drawing was on (cut, row, travel …) with each error
        errs.push(opts.detail ? { e, dx: d.p[0] - r[1], dy: d.p[1] - r[2], kind: follow.route.segs[d.k].kind, speed: (pkg.processes || []).find((q) => q.index === ((pkg.toolpath || [])[follow.route.segs[d.k].step] || {}).process) } : e);
      }
      ri++;
    }
  }
  return errs;
}

// One number to compare fits by (lower is better): the median and the 9-in-10 error together
const score = (errs) => (errs.length ? q(errs, 0.5) + 0.5 * q(errs, 0.9) : Infinity);
const summary = (errs) => ({ n: errs.length, median: +q(errs, 0.5).toFixed(2), p90: +q(errs, 0.9).toFixed(2), over10: +(errs.filter((e) => e > 10).length / Math.max(1, errs.length)).toFixed(3) });

// ---------------------------------------------------------------- 1. when each position was read
// Three reports in a row on one straight line at a cutting speed: how far the middle one's time is
// from where a steady speed puts it. Spread (p90 − p10, ms) for times at = sent + k·(rx − sent)
function tripleSpread(runs, kind, k) {
  const res = [];
  for (const { run } of runs) {
    const tl = run.timeline.filter((t) => t[4] === 'busy' && t[1] != null && Number.isFinite(t[6]) && Number.isFinite(t[9]));
    const T = (t) => t[6] + k * (t[9] - t[6]);
    for (let i = 2; i < tl.length; i++) {
      const a = tl[i - 2], b = tl[i - 1], c = tl[i];
      if (b[7] !== kind) continue;
      const ab = [b[1] - a[1], b[2] - a[2]], bc = [c[1] - b[1], c[2] - b[2]];
      const lab = Math.hypot(ab[0], ab[1]), lbc = Math.hypot(bc[0], bc[1]);
      if (lab < 3 || lbc < 3) continue;
      if ((ab[0] * bc[0] + ab[1] * bc[1]) / (lab * lbc) < 0.9999) continue;
      const ta = T(a), tb = T(b), tc = T(c);
      if (!(tc > ta)) continue;
      const v = (lab + lbc) / ((tc - ta) / 1000);
      if (v < 5 || v > 80) continue;
      res.push(tb - (ta + (lab / (lab + lbc)) * (tc - ta)));
    }
  }
  // (300 at least: 115 from calibration grids gave 455 ms of scatter, and a different answer)
  return res.length >= 300 ? { n: res.length, spread: q(res, 0.9) - q(res, 0.1) } : null;
}

function fitStampK(runs) {
  const out = {};
  for (const kind of KINDS) {
    let best = null;
    for (let k = 0; k <= 1.0001; k += 0.1) {
      const r = tripleSpread(runs, kind, +k.toFixed(1));
      if (r && (!best || r.spread < best.spread - 0.5)) best = { k: +k.toFixed(1), ...r };
    }
    const atRx = tripleSpread(runs, kind, 1);
    // only when it's clearly better than the reply's arrival
    if (best && atRx && best.k !== 1 && best.spread < 0.9 * atRx.spread) out[kind] = { k: best.k, c: 0, spread: Math.round(best.spread), was: Math.round(atRx.spread), n: best.n };
  }
  return Object.keys(out).length ? out : null;
}

// ---------------------------------------------------------------- the whole fit
// current: { stamp, travel, cut } in use (or nothing: the defaults). Returns what was found and
// whether it's better: { use, stamp, travel, cut, before, after, runs, why }
function fit(dataDir, current = {}, opts = {}) {
  const log = opts.log || (() => {});
  const runs = loadRuns(dataDir, opts);
  if (runs.length < (opts.minRuns || 2)) return { use: false, why: 'not enough jobs run yet (' + runs.length + ')' };
  const cfg = opts.cfg || {};
  const motion = opts.motion || {};
  const prof0 = { travel: { ...F.TROTEC.travel, ...(current.travel || {}) }, cut: { ...F.TROTEC.cut, ...(current.cut || {}) } };
  // engraving as it was sent (the screen draws it so): its lines and their time
  if (cfg.controller === 'trotec' || !cfg.controller) {
    const { engraveRows } = require('./ctrl/trotec/compile');
    for (const r of runs) { try { if ((r.pkg.toolpath || []).some((s) => s.type === 'engrave')) r.pkg.rows = engraveRows(r.pkg, { ...require('./config').defaults('trotec'), ...cfg }); } catch (e) { /* drawn as before */ } }
  }
  const M = (prof) => F.motionFor({ ...motion, cut: motion.cut || prof.cut, follow: prof }, cfg);
  // where each job was, found once with the profile in use: the placement found, or the job as
  // sent if that fits the reports better (a placement can go wrong on a regular grid of parts)
  // a placed job's engraving lines, worked out from the job as placed, as it was sent: moving the
  // job's rows keyed by step number broke on print and cut, whose mark steps are left out of the
  // placed job (J0093 was drawn on the wrong islands, 76 mm from the reports; 9 mm placed right),
  // and lines can't be turned with a sheet laid at an angle (J0094: −46°)
  const rowsFor = (p) => {
    if (cfg.controller !== 'trotec' && cfg.controller) return p;
    if (!(p.toolpath || []).some((s) => s.type === 'engrave')) return p;
    try { return { ...p, rows: require('./ctrl/trotec/compile').engraveRows(p, { ...require('./config').defaults('trotec'), ...cfg }) }; } catch (e) { return p; }
  };
  const jobs = runs.map((r) => {
    const found0 = placement(r.run, r.pkg, M(prof0));
    const found = found0 && r.run.placement ? rowsFor(found0) : found0;
    const sent = score(replay(r.run, r.pkg, M(prof0), current.stamp || null));
    return { ...r, placed: found && score(replay(r.run, found, M(prof0), current.stamp || null)) <= sent ? found : r.pkg };
  });
  if (jobs.length < (opts.minRuns || 2)) return { use: false, why: 'the jobs couldn\'t be placed on the bed' };
  const evaluate = (prof, stamp, bias) => {
    const all = [];
    for (const j of jobs) all.push(...replay(j.run, j.placed, M(prof), stamp, { bias }));
    return all;
  };
  const stamp0 = current.stamp || null;
  const base = evaluate(prof0, stamp0, 0);
  const before = summary(base);
  log('follow fit: ' + jobs.length + ' jobs (' + jobs.map((j) => j.run.id).join(', ') + '), drawn head ' + before.median + ' mm from the reported head (9 in 10 within ' + before.p90 + ' mm) with what\'s in use');

  // 1–2: the stamp (only runs that kept sent/rx times can say)
  let stamp = stamp0;
  const ks = fitStampK(jobs);
  if (ks) {
    stamp = { ...(stamp0 || {}) };
    for (const [kind, s] of Object.entries(ks)) { stamp[kind] = { k: s.k, c: 0 }; log('follow fit: ' + kind + ' replies read ' + Math.round(s.k * 100) + ' % of the way from asking to the reply: scatter ' + s.spread + ' ms, was ' + s.was + ' ms (' + s.n + ' straight-cut triples)'); }
    // a kind of reply with too few triples of its own: timed as the best measured one, not at the
    // reply (k 1 was the worst of all: 211 ms of scatter against 127 at 0.3, every run to 30 Nov).
    // Left at the reply, 3 in 10 positions ran up to 0.14 s late in the self-test's runs, and the
    // route's timing was then fitted to make up for them
    const most = Object.entries(ks).sort((x, y) => y[1].n - x[1].n)[0];
    stamp.all = { k: most[1].k, c: 0 };
    // the constant: by the replay
    let bestC = { c: 0, s: score(evaluate(prof0, stamp, 0)) };
    for (const c of [-150, -100, -50, 50, 100]) {
      const st = Object.fromEntries(Object.entries(stamp).map(([k, v]) => [k, { ...v, c }]));
      const s = score(evaluate(prof0, st, 0));
      if (s < bestC.s) bestC = { c, s };
    }
    for (const k of Object.keys(stamp)) stamp[k] = { ...stamp[k], c: bestC.c };
  }

  // 3: the route's timing, a parameter at a time, ×/÷ steps getting finer
  let prof = JSON.parse(JSON.stringify(prof0));
  let cur = score(evaluate(prof, stamp, 0));
  const inUse = cur;
  for (const step of opts.steps || [1.6, 1.25, 1.1]) {
    let moved = true, rounds = 0;
    while (moved && rounds++ < 3) {
      moved = false;
      for (const [grp, keys] of Object.entries(LIMITS)) {
        for (const [key, [lo, hi]] of Object.entries(keys)) {
          for (const f of [step, 1 / step]) {
            const v = Math.max(lo, Math.min(hi, prof[grp][key] * f));
            if (v === prof[grp][key]) continue;
            const trial = JSON.parse(JSON.stringify(prof));
            trial[grp][key] = +v.toPrecision(3);
            const s = score(evaluate(trial, stamp, 0));
            if (s < cur - 1e-3) { prof = trial; cur = s; moved = true; break; }
          }
        }
      }
    }
  }
  const afterErrs = evaluate(prof, stamp, 0);
  const after = summary(afterErrs);
  // better by 3 % and by 0.2 mm (in median + half the 9-in-10 error): below that it's noise. Both
  // with the stamp just fitted: what the stamp alone wins isn't the route's (with the stamp moved
  // from c 50 to 0 a route already right "won" 0.16 → 0 mm, and was taken)
  const better = score(afterErrs) < 0.97 * inUse && inUse - score(afterErrs) >= 0.2;
  log('follow fit: ' + (better ? 'using' : 'not using (not clearly better)') + ' travel a ' + prof.travel.a + ' j ' + prof.travel.j + ' v ' + prof.travel.v + ' h ' + prof.travel.h + ', cut arc ' + prof.cut.arc + ' corner ' + prof.cut.corner + ' acc ' + prof.cut.acc + ': ' + after.median + ' mm (9 in 10 within ' + after.p90 + ' mm), was ' + before.median + ' and ' + before.p90 + ' mm');
  // the stamp stands on its own measure (the straight-cut scatter, no truth needed); the route's
  // timing only when it beats what's in use
  return { use: better, stampUse: !!ks, stamp, travel: prof.travel, cut: prof.cut, before, after, runs: jobs.map((j) => j.run.id), at: new Date().toISOString() };
}

module.exports = { fit, loadRuns, placement, savedPlacement, replay, retimed, timeOf, tripleSpread, fitStampK, summary, score, LIMITS };
