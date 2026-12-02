#!/usr/bin/env node
// Pathline Run: the HMI that runs next to the machine.
//   /api/v1/…     the protocol Pathline talks (PROTOCOL.md)
//   /api/local/…  extra calls for this HMI's own screen
//   /             the touchscreen UI (ui/)
//
// The installed app (electron/main.js) starts this inside its main process and
// shows the UI in its window. It also runs on its own, without a window:
//   node src/server.js [--port 8470] [--data <folder>] [--sim] [--controller trotec|ruida] [--open]
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const Store = require('./store');
const materials = require('./materials');
const Machine = require('./machine');
const validate = require('./job/validate');
const plan = require('./job/plan');
const changelog = require('./changelog');
const network = require('./network');
const ruidaModels = require('./ctrl/ruida/models');
const anchor = require('./job/anchor');
const fitting = require('./vision/fit');
const bedmaps = require('./bedmaps');
const accuracy = require('./accuracy');
const { DEFAULTS: VisionDefaults } = require('./vision/vision');
const { controller, CONTROLLERS } = require('./ctrl');
const pkgJson = require('../package.json');
const safefile = require('./safefile');

const UI = path.join(__dirname, '..', 'ui');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
const err = (code, msg) => Object.assign(new Error(msg), { code });

const newer = (a, b) => {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};

// Updates are handled by the installed app (electron/updates.js). Without it, they're off.
const NO_UPDATES = {
  status: () => ({ state: 'off', current: pkgJson.version }),
  check: async () => ({ state: 'off', version: pkgJson.version }),
  download: () => ({ state: 'off', current: pkgJson.version }),
  install: () => { throw err(409, 'This copy runs from the source folder: update it with git pull'); }
};

// opts: { dataDir, port, sim, controller, updates, log }
// Resolves with { port, close } once listening.
function start(opts = {}) {
  const DATA = opts.dataDir || config.dataDir();
  fs.mkdirSync(DATA, { recursive: true });
  let cfg = config.load(DATA, opts.controller ? { controller: opts.controller } : undefined);
  // the head camera's settings, every one present (Setup → Camera shows them all)
  cfg.vision = { ...VisionDefaults, ...(cfg.vision || {}), mark: { ...VisionDefaults.mark, ...((cfg.vision || {}).mark || {}) }, board: { ...VisionDefaults.board, ...((cfg.vision || {}).board || {}) }, camBoard: { ...VisionDefaults.camBoard, ...((cfg.vision || {}).camBoard || {}) } };
  if (opts.sim) {
    cfg.connection = { ...cfg.connection, mode: 'sim' };
    if (!cfg.configured) Object.assign(cfg, { configured: true, name: cfg.name || 'Simulated laser' });
  }
  // the bed map in use goes into the maps' history (data/bedmaps.json) if it isn't there yet
  try { bedmaps.ensure(DATA, cfg.vision.map, cfg.vision.mapAt); } catch (e) { /* history only */ }
  const PORT = Number(opts.port || cfg.httpPort || 8470);
  const updates = opts.updates || NO_UPDATES;
  const isLocalReq = (req) => /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(req.socket.remoteAddress || '');

  // The diagnostics log: on screen (☰ → Diagnostics log) and kept on disk, a file a day in
  // data/logs (run-2026-11-13.log), the last 30 days. It was only in memory, so a restart lost
  // it: why J0064 stopped and the 14:43 bed calibration's numbers were gone by the evening.
  const logLines = [];
  const LOGS = path.join(DATA, 'logs');
  const LOG_DAYS = 30;
  const dayOf = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  let logFail = false;
  function pruneLogs() {
    try {
      const keep = dayOf(new Date(Date.now() - LOG_DAYS * 864e5));
      for (const f of fs.readdirSync(LOGS)) { const m = f.match(/^run-(\d{4}-\d{2}-\d{2})\.log$/); if (m && m[1] < keep) fs.unlinkSync(path.join(LOGS, f)); }
    } catch (e) { /* nothing to prune */ }
  }
  try { fs.mkdirSync(LOGS, { recursive: true }); } catch (e) { logFail = true; }
  pruneLogs();
  setInterval(pruneLogs, 6 * 3600 * 1000).unref();
  function log(msg) {
    const now = new Date();
    const line = now.toLocaleTimeString() + '  ' + msg;
    console.log(line);
    logLines.push(line);
    if (logLines.length > 1000) logLines.shift();
    if (!logFail) { try { fs.appendFileSync(path.join(LOGS, 'run-' + dayOf(now) + '.log'), line + '\n'); } catch (e) { logFail = true; console.log('log file: ' + e.message); } }
    if (opts.log) opts.log(msg);
  }
  // an earlier day's log (the last lines), and the days kept
  const logDays = () => { try { return fs.readdirSync(LOGS).map((f) => (f.match(/^run-(\d{4}-\d{2}-\d{2})\.log$/) || [])[1]).filter(Boolean).sort().reverse(); } catch (e) { return []; } };
  const logOf = (day) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day))) throw err(400, 'A day is YYYY-MM-DD');
    try { return fs.readFileSync(path.join(LOGS, 'run-' + day + '.log'), 'utf8').split('\n').filter(Boolean).slice(-5000); } catch (e) { throw err(404, 'No log for ' + day); }
  };

  const store = new Store(DATA);
  // old jobs' folders: kept while queued, learnt from, or in the last 30 days of History
  try { const c = store.cleanup(); if (c.removed) log('storage: ' + c.removed + ' old job folder' + (c.removed === 1 ? '' : 's') + ' removed (' + (c.bytes / 1048576).toFixed(1) + ' MB)'); } catch (e) { log('storage: ' + e.message); }
  // jobs queued before the Trotec timed its own travel: its estimate for them too
  if (cfg.configured && cfg.controller === 'trotec') {
    for (const j of store.jobs.filter((x) => !x.hidden && x.status !== 'running')) {
      try { const p = controller('trotec').compile(plan.build(store.runPkg(j.id)), cfg); if (p.estimated) j.seconds = Math.round(p.seconds); } catch (e) { /* keeps Pathline's */ }
    }
  }
  // --sim: the head camera is simulated too, over a made-up bed: a 50 mm checkerboard laid at
  // 1.5° with a bump in it, and the example job's three registration marks printed on a sheet
  // that's shifted and turned a little, all lit unevenly (25 … 100 % across the picture); the
  // machine itself is 1.5 mm/m long in X and 0.03° out of square
  const sheet = (p) => { const a = (0.3 * Math.PI) / 180; return [0.8 + p[0] * Math.cos(a) - p[1] * Math.sin(a), -0.5 + p[0] * Math.sin(a) + p[1] * Math.cos(a)]; };
  // and a steel plate on white: drawn 200 × 190 mm from (430, 60) with 8 mm holes at (450, 80),
  // (610, 80) and (450, 230); laid turned 0.6° about its corner and moved 1.2, −0.7 mm
  const plateAt = (p) => { const a = (0.6 * Math.PI) / 180, dx = p[0] - 430, dy = p[1] - 60; return [431.2 + dx * Math.cos(a) - dy * Math.sin(a), 59.3 + dx * Math.sin(a) + dy * Math.cos(a)]; };
  // and one with rounded corners (8 mm), drawn 120 × 250 mm from (1120, 350), laid turned 2° about
  // that corner (where its straight edges meet) and moved 0.9, −0.6 mm
  const roundAt = (p) => { const a = (2 * Math.PI) / 180, dx = p[0] - 1120, dy = p[1] - 350; return [1120.9 + dx * Math.cos(a) - dy * Math.sin(a), 349.4 + dx * Math.sin(a) + dy * Math.cos(a)]; };
  const roundRect = (x0, y0, x1, y1, r) => {
    const pts = [], arc = (cx, cy, a0) => { for (let k = 0; k <= 24; k++) { const a = ((a0 + (k / 24) * 90) * Math.PI) / 180; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); } };
    arc(x1 - r, y0 + r, -90); arc(x1 - r, y1 - r, 0); arc(x0 + r, y1 - r, 90); arc(x0 + r, y0 + r, 180);
    return pts;
  };
  const simVision = opts.sim ? {
    forceSim: true,
    sim: {
      truth: { offset: [41.2, 12.9], pixel: 0.08, rotation: 90, error: (p) => [p[0] * 1.0015 + p[1] * 0.0005236, p[1]] },
      scene: {
        dots: [[40, 25], [340, 25], [40, 215]].map((p) => { const q = sheet(p); return { x: q[0], y: q[1], d: 5 }; }),
        plates: [{ pts: [[430, 60], [630, 60], [630, 250], [430, 250]].map(plateAt), v: 100, holes: [[450, 80], [610, 80], [450, 230]].map((p) => { const q = plateAt(p); return { x: q[0], y: q[1], d: 8 }; }) },
          { pts: roundRect(1120, 350, 1240, 600, 8).map(roundAt), v: 100 }],
        // the bed board's first corner covered (as one out of the camera's reach): the scan has
        // to carry on without it
        // (bigger than the picture, so no edge of it shows round the corner)
        rects: [{ x0: 60, y0: 260, x1: 140, y1: 340 }],
        board: {
          x: 100, y: 300, angle: 1.5, square: 50, nx: 20, ny: 10,
          // a bump round board point (450, 150): the pattern pushed outward up to 0.3 mm
          bump: (u, v) => { const dx = u - 450, dy = v - 150, r = Math.hypot(dx, dy); if (r < 1) return [0, 0]; const k = 0.3 * Math.exp(-(r * r) / 4050); return [(k * dx) / r, (k * dy) / r]; }
        },
        // the small one for camera calibration: 10 mm squares, turned 7°, printed 1.2 % large
        // across and 0.65 % down (as Ruby's measured)
        boards: [{ x: 700, y: 100, angle: 7, square: 10, nx: 10, ny: 10, print: [1.012, 1.0065] }]
      },
      light: (ix, iy) => 0.25 + 0.75 * Math.exp(-((ix - 14) ** 2 + (iy + 8) ** 2) / 648)
    }
  } : {};
  const machine = new Machine(cfg, store, log, { vision: simVision });

  // The screen's head drawing, fitted to the jobs this machine has run (follow-fit.js, in a
  // worker after each Trotec run): when each reported position was true, and the route's timing.
  // Kept in data/follow.json: { learnt: what's in use, last: the latest fit, used or not }
  const FOLLOW_FILE = path.join(DATA, 'follow.json');
  let followState = {};
  try { followState = JSON.parse(fs.readFileSync(FOLLOW_FILE, 'utf8')) || {}; } catch (e) { /* none yet */ }
  machine.learnt = followState.learnt || null;
  let fitting = null;
  const trotecMotion = () => ({ ...require('./ctrl/trotec/motion').travelLimits(cfg, require('./ctrl/trotec/compile').PLANNER.Standard, (cfg.trotec && cfg.trotec.travelSpeed) || 700), cut: require('./ctrl/trotec/compile').cutProfile(require('./ctrl/trotec/compile').PLANNER.Standard) });
  function fitFollow(why) {
    // (not on the simulator, except for the self-test: PATHLINE_RUN_FIT_IN_SIM)
    if (fitting || cfg.controller !== 'trotec' || (opts.sim && !process.env.PATHLINE_RUN_FIT_IN_SIM)) return fitting;
    const { Worker } = require('worker_threads');
    const L = followState.learnt || {};
    fitting = new Promise((resolve) => {
      let w;
      try {
        w = new Worker(path.join(__dirname, 'follow-worker.js'), { workerData: { dataDir: DATA, current: { stamp: L.stamp, travel: L.travel, cut: L.cut }, cfg, motion: trotecMotion() } });
      } catch (e) { log('follow fit: not started (' + e.message + ')'); fitting = null; return resolve(null); }
      log('follow fit: started (' + why + ')');
      w.on('message', (m) => { try { onFit(m); } catch (e) { log('follow fit: ' + (e && e.message)); } });
      const onFit = (m) => {
        if (m.log) log(m.log);
        if (m.error) log('follow fit: ' + m.error);
        // the estimate's cutting, travel and engraving scaled by what the runs took (timefit.js)
        if (m.times) {
          const t = m.times;
          const s = t.scale ? 'cutting ×' + t.scale.cut + ', travel ×' + t.scale.travel + ', engraving ×' + t.scale.engrave : '';
          if (t.use) learnt({ timeScale: { ...t.scale, runs: t.runs, at: t.at } }, 'estimate fitted to ' + t.runs + ' runs: ' + s + '; the runs\' totals ' + t.before.rms + ' % → ' + t.after.rms + ' % off (rms), worst ' + t.after.worst + ' %').then(() => { try { store.jobs.filter((j) => j.status === 'queued').forEach((j) => { const p = controller(cfg.controller).compile(plan.build(store.runPkg(j.id)), cfg); if (p && p.estimated) j.seconds = Math.round(p.seconds); }); store.flush(); } catch (e) { /* the old estimates stay */ } }).catch(() => {});
          else log('estimate fit: not used (' + (t.why || 'no better') + ')' + (s ? ': ' + s + (t.before ? ', ' + t.before.rms + ' % → ' + t.after.rms + ' % off' : '') : ''));
        }
        if (!m.result) return;
        const r = m.result;
        // (not called learnt: that hid learnt(), the setting saver, all through this handler, and
        // the estimate fit above threw "Cannot access 'learnt' before initialization")
        const kept = { ...(followState.learnt || {}) };
        if (r.stampUse) kept.stamp = r.stamp;
        if (r.use) Object.assign(kept, { travel: r.travel, cut: r.cut, score: r.after, runs: r.runs });
        if (r.stampUse || r.use) {
          kept.at = r.at;
          machine.learnt = kept;
          if (machine.link) machine.link.stamp = kept.stamp || null;
        }
        followState = { learnt: r.stampUse || r.use ? kept : followState.learnt || null, last: r };
        try { safefile.write(FOLLOW_FILE, JSON.stringify(followState, null, 2)); } catch (e) { log('follow fit: not saved (' + e.message + ')'); }
      };
      const done = () => { fitting = null; resolve(followState); };
      w.on('error', (e) => { log('follow fit: ' + e.message); done(); });
      w.on('exit', done);
    });
    return fitting;
  }
  machine.onRunSaved = (job, result, info = {}) => {
    setTimeout(() => fitFollow('after ' + job.name), 5000);
    // the time a registration mark takes, learnt (the estimate's 4 s was 7–9 s on Ruby): halfway
    // to each new run's, kept between 3 and 30 s. (Top level, not under trotec: a change there
    // reconnects the laser)
    if (cfg.controller === 'trotec' && Number.isFinite(info.markSec) && info.markSec > 1 && info.markSec < 60) {
      const was = Number(cfg.markSec) || 8;
      const now = +Math.max(3, Math.min(30, was + 0.5 * (info.markSec - was))).toFixed(1);
      if (now !== was) learnt({ markSec: now }, 'estimate: a registration mark takes ' + now + ' s (this job ' + info.markSec.toFixed(1) + ' s a mark)').catch(() => {});
    }
    // a test grid cut: the head camera checks it as soon as the machine is free (vision/grid.js)
    // (not a beam-off timing run's: nothing was cut. J0157's 100 squares were looked at for 5 min)
    if (result === 'Completed' && cfg.vision && cfg.vision.enabled) {
      let grid = null;
      try { if (!store.pkg(job.id).beamOff) grid = gridOf(job.id); } catch (e) { /* not one */ }
      if (grid) whenFree(() => checkGrid(job.id).catch((e) => log('test grid: ' + e.message)));
    }
  };

  // ---- Automatic power and speed calibration: Pathline Prepare's test grid, checked by the head
  // camera once it's cut; the pick saved into the material's cut setting on the operator's word
  const GRIDS = path.join(DATA, 'grids');
  let gridState = null; // { job, name, state: 'checking' | 'done' | 'failed', at, best, confident, error }
  const gridOf = (id) => require('./vision/grid').detect(store.runPkg(id));
  const gridResult = (id) => { try { return JSON.parse(fs.readFileSync(path.join(GRIDS, id + '.json'), 'utf8')); } catch (e) { return null; } };
  function whenFree(fn) {
    let n = 0;
    const t = setInterval(() => { if (!machine.run && !machine.busy() && machine.st.state === 'idle') { clearInterval(t); fn(); } else if (++n > 240) clearInterval(t); }, 500);
  }
  async function checkGrid(id) {
    const job = store.get(id) || store.history.find((h) => h.id === id);
    if (!job) throw err(404, 'No such job');
    const grid = gridOf(id);
    if (!grid) throw err(409, '"' + job.name + '" isn\'t a power and speed test grid');
    if (!cfg.vision || !cfg.vision.enabled) throw err(409, 'Turn the head camera on to check a test grid (Setup → Camera)');
    gridState = { job: id, name: job.name, state: 'checking', at: new Date().toISOString() };
    log('test grid: checking ' + job.name + ' (' + grid.squares.length + ' squares) with the head camera');
    try {
      // simulated: the cuts as a material takes them (through from sim.cutThreshold W·s/mm-ish: power ÷ speed)
      if (opts.sim) {
        const cam = await machine.vision.cam();
        if (cam.laserCut && !(cam.gridCut || (cam.gridCut = new Set())).has(id)) {
          cam.gridCut.add(id);
          cam.scene.sheet = 150;
          const th = Number((cfg.sim || {}).cutThreshold) || 1;
          for (const s of grid.squares) cam.laserCut(s.p, s.power / s.speed >= th);
        }
      }
      const r = await machine.cameraTask('Checking the test grid', (ctl, say) => require('./vision/grid').inspect(machine.vision, grid, ctl, say));
      r.job = { id, name: job.name };
      fs.mkdirSync(GRIDS, { recursive: true });
      safefile.write(path.join(GRIDS, id + '.json'), JSON.stringify(r));
      gridState = { job: id, name: job.name, state: 'done', at: r.at, best: r.best, confident: r.confident };
      const n = r.squares.filter((s) => s.through).length;
      log('test grid: ' + job.name + ': ' + n + ' of ' + r.squares.length + ' cut through (by ' + r.measure + ', separation ' + r.separation + (r.confident ? '' : ', not sure') + ')' + (r.best ? '; best ' + r.best.power + ' % at ' + r.best.speed + ' mm/s' : '') + ': ' + r.why);
      return r;
    } catch (e) {
      gridState = { job: id, name: job.name, state: 'failed', at: new Date().toISOString(), error: e.message };
      throw e;
    }
  }
  // the pick into the material's cut process (materials.js: the list Prepare keeps on the machine;
  // a newer updatedAt is what Prepare takes back)
  function saveGrid(id, b) {
    const r = gridResult(id);
    if (!r || !r.best) throw err(409, 'There\'s no setting to save from that test grid');
    const doc = materials.parse(DATA);
    const mat = (doc.materials || []).find((x) => (r.material.id && x.id === r.material.id) || (!r.material.id && x.name === r.material.name));
    if (!mat) throw err(409, 'This machine has no "' + r.material.name + '" in its materials yet: Pathline Prepare sends them when it connects. Set ' + r.best.power + ' % at ' + r.best.speed + ' mm/s in Prepare by hand this time.');
    const procs = Array.isArray(mat.processes) ? mat.processes : [];
    const cuts = procs.map((p, k) => [p, k]).filter(([p]) => p.proc === 'Cut');
    const k = Number.isInteger(b && b.process) ? b.process : cuts.length ? cuts[0][1] : -1;
    if (k < 0 || !procs[k]) throw err(409, '"' + mat.name + '" has no cut process to put the setting in');
    const before = { power: procs[k].power, speed: procs[k].speed };
    procs[k] = { ...procs[k], power: r.best.power, speed: r.best.speed };
    mat.processes = procs;
    mat.updatedAt = new Date().toISOString();
    materials.write(DATA, JSON.stringify(doc));
    log('test grid: ' + mat.name + ', ' + (procs[k].name || 'cut') + ': ' + before.power + ' % at ' + before.speed + ' mm/s → ' + r.best.power + ' % at ' + r.best.speed + ' mm/s (Pathline Prepare takes it on its next sync)');
    r.saved = { at: mat.updatedAt, material: mat.name, process: procs[k].name || 'Cut', before };
    safefile.write(path.join(GRIDS, id + '.json'), JSON.stringify(r));
    return r.saved;
  }

  // The head Z axis (zaxis/): the nozzle kept focused on the sheet as it lies, from a height map
  // the ultrasonic sensor scans. Followed along the route the screen draws (motion as fitted).
  const { ZAxis, DEFAULTS: ZDefaults } = require('./zaxis');
  const followMotionNow = () => (cfg.controller === 'trotec' ? { ...trotecMotion(), follow: machine.learnt && machine.learnt.travel ? { travel: machine.learnt.travel, cut: machine.learnt.cut } : undefined } : null);
  machine.zaxis = new ZAxis(machine, { dataDir: DATA, log, sim: !!opts.sim, motion: followMotionNow });
  const zKey = (c) => JSON.stringify([c.zaxis && c.zaxis.enabled, c.zaxis && c.zaxis.sim, c.zaxis && c.zaxis.port, c.zaxis && c.zaxis.bottom, c.zaxis && c.zaxis.vmax, c.zaxis && c.zaxis.amax]);
  // the box a job covers on the bed (its cuts and engraving), for the scan
  const jobBox = (id) => {
    const job = store.jobs.find((j) => j.id === id);
    if (!job) throw err(404, 'No such job');
    // anchored at the head when Start is pressed: where it will be from where the head is now
    const pos = machine.st.pos;
    const p = job.anchorAtStart && pos && Number.isFinite(pos.x) ? require('./job/anchor').apply(store.pkg(id), { x: pos.x, y: pos.y }) : store.runPkg(id);
    let b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const s of p.toolpath || []) {
      const pts = Array.isArray(s.p) ? s.p : Array.isArray(s.box) ? [[s.box[0], s.box[1]], [s.box[2], s.box[3]]] : [];
      for (const q of pts) { b = [Math.min(b[0], q[0]), Math.min(b[1], q[1]), Math.max(b[2], q[0]), Math.max(b[3], q[1])]; }
    }
    if (!Number.isFinite(b[0])) throw err(409, 'That job has nothing to cut');
    return b;
  };

  // settings the machine finds out for itself: saved like Setup's, without a restart
  async function learnt(patch, why) {
    const next = config.merge(cfg, patch);
    if (JSON.stringify(next) === JSON.stringify(cfg)) return;
    try { await machine.reconfigure(next); cfg = next; config.save(DATA, cfg); log(why); } catch (e) { log('not saved (' + why + '): ' + e.message); }
  }
  machine.onHome = (h) => learnt({ knifeHome: { x: +h.x.toFixed(3), y: +h.y.toFixed(3) } }, 'home kept: X ' + h.x.toFixed(3) + ', Y ' + h.y.toFixed(3) + ' mm (controller)');
  // the controller's own settings fill in Setup, except where they've been typed over
  machine.onController = (vals) => {
    const manual = cfg.manual || [];
    const use = (p) => vals[p] !== undefined && !manual.includes(p);
    const patch = {};
    if (use('bed.0') || use('bed.1')) patch.bed = [use('bed.0') ? vals['bed.0'] : cfg.bed[0], use('bed.1') ? vals['bed.1'] : cfg.bed[1]];
    if (use('speed')) patch.speed = vals.speed;
    if (use('acc')) patch.acc = vals.acc;
    if (use('timing.feedSpeed')) patch.timing = { feedSpeed: vals['timing.feedSpeed'] };
    return learnt(patch, 'setup filled in from the controller: ' + Object.entries(vals).filter(([p]) => use(p)).map(([p, v]) => p + ' ' + v).join(', '));
  };
  // which of the controller's settings a Setup save types over
  const valueAt = (c, p) => p.split('.').reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), c);
  const manualOf = (next) => (machine.ctrl ? Object.keys(machine.ctrl).filter((p) => Number(valueAt(next, p)) !== machine.ctrl[p]) : next.manual || []);

  // after an update: the changes since the version that last ran (shown once by the screen)
  // and this machine's id for Pathline Prepare (GET /info, the network announcement): made once,
  // at random, and never changed (not by a rename, a new IP address, an update or another
  // controller). It's kept with the app's own state, so Setup and Remove machine can't lose it.
  let whatsNew = [];
  let deviceId;
  {
    const f = path.join(DATA, 'app.json');
    let s = {};
    try { s = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { /* first run */ }
    const prev = s.lastRunVersion;
    if (prev && newer(pkgJson.version, prev)) whatsNew = changelog.filter((c) => newer(c.version, prev) && !newer(c.version, pkgJson.version));
    deviceId = /^run-[0-9a-f]{8}$/.test(s.deviceId || '') ? s.deviceId : 'run-' + require('crypto').randomBytes(4).toString('hex');
    if (prev !== pkgJson.version || deviceId !== s.deviceId) safefile.write(f, JSON.stringify({ ...s, lastRunVersion: pkgJson.version, deviceId }, null, 2));
  }

  // the request body as text (what: what's too large, for the message)
  function rawBody(req, limit, what = 'The job') {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let n = 0;
      req.on('data', (c) => {
        n += c.length;
        if (n > limit) { reject(err(413, what + ' is too large (over ' + Math.round(limit / 1048576) + ' MB)')); req.destroy(); } else chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  async function body(req, limit) {
    const s = await rawBody(req, limit);
    try { return s ? JSON.parse(s) : {}; } catch (e) { throw err(400, 'Body is not JSON'); }
  }

  function send(res, code, data) {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(data));
  }

  const jobsView = () => store.jobs.map((j) => ({
    id: j.id, name: j.name, status: j.status, progress: j.id === machine.st.job ? machine.st.progress : j.status === 'done' ? 1 : j.progress || 0,
    seconds: j.seconds, receivedAt: j.receivedAt, finishedAt: j.finishedAt
  }));

  // who this machine is: GET /info and the network announcement say the same
  const infoView = () => ({
    name: cfg.name, type: config.machineType(cfg), ctrl: CONTROLLERS[cfg.controller].label, model: machine.info.model || cfg.name,
    protocol: 1, app: 'Pathline Run ' + pkgJson.version,
    // the computer Run is on: Prepare shows it for a machine it reaches without an IP address
    host: require('os').hostname()
  });
  // announced on the network (once listening): Prepare finds the machine without an IP address
  let discovery = null;
  // what watchers read (GET /api/v1/monitor, /api/v1/events)
  const monitor = require('./monitor').createMonitor({ machine, store, dataDir: DATA, info: () => ({ id: deviceId, ...infoView() }) });
  // Setup → Pathline Monitor: the same answer, reported out to the Monitor server (one way:
  // report.js reads back only the key at enrolment and each report's status code)
  const reporter = require('./report').createReporter({
    dataDir: DATA, view: () => monitor.view(), onChange: monitor.onChange, running: () => !!machine.run,
    info: () => ({ id: deviceId, name: cfg.name }), log, scale: Number(process.env.PATHLINE_RUN_REPORT_SCALE) || 1
  });
  // pulls (pull.js): Pathline Monitor asks for one thing from a fixed list (a day's log, a job's
  // drawings, its mark pictures, health …) over the same outgoing connection; Run reads it and
  // sends it, and does nothing else for an ask
  const puller = require('./pull').createPuller({
    dataDir: DATA, connection: reporter.connection, enabled: reporter.pullOn, log, version: pkgJson.version,
    info: () => ({ id: deviceId, name: cfg.name }), jobs: () => store.jobs.concat(store.history), machine: () => machine.status(),
    scale: Number(process.env.PATHLINE_RUN_REPORT_SCALE) || 1,
    // Pathline Prepare through Pathline Monitor (relayCall below): its own switch
    callsOn: reporter.prepareOn, call: (c, b, m) => relayCall(c, b, m)
  });
  const monitorStatus = () => ({ ...reporter.status(), pulls: puller.status() });
  // who has been watching (ip → when): the Pathline Monitor hub asks every 2 s or keeps a stream
  const watchers = new Map();
  // streams still open (ip → how many): a hub holding /api/v1/events open is watching now, however
  // long ago it connected (it was noted only when it connected, so it dropped out after 10 minutes)
  const streaming = new Map();
  // how long one that asks now and then counts as watching (shorter only in the self-tests)
  const WATCH_MS = Number(process.env.PATHLINE_RUN_WATCH_MS) || 10 * 60 * 1000;
  const watcherIp = (req) => { const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, ''); return ip === '::1' ? '127.0.0.1' : ip; };
  const noteWatcher = (req) => {
    const ip = watcherIp(req);
    if (!ip) return;
    watchers.set(ip, Date.now());
    if (new URL(req.url, 'http://x').pathname !== '/api/v1/events') return;
    streaming.set(ip, (streaming.get(ip) || 0) + 1);
    let gone = false;
    const end = () => {
      if (gone) return;
      gone = true;
      watchers.set(ip, Date.now());
      const n = (streaming.get(ip) || 1) - 1;
      if (n > 0) streaming.set(ip, n); else streaming.delete(ip);
    };
    req.on('close', end);
    req.socket.on('close', end);
  };
  // a Pathline Monitor hub at host:port answers GET /api/phone with the addresses phones open
  const askHub = (host, port) => new Promise((resolve) => {
    const r = http.get({ host, port, path: '/api/phone', timeout: 1500, headers: { accept: 'application/json' } }, (res) => {
      let s = '';
      res.on('data', (c) => { s += c; if (s.length > 256 * 1024) r.destroy(); });
      res.on('end', () => { try { const j = JSON.parse(s); resolve(res.statusCode === 200 && Array.isArray(j.urls) ? j : null); } catch (e) { resolve(null); } });
    });
    r.on('timeout', () => r.destroy());
    r.on('error', () => resolve(null));
  });
  async function findMonitorHub() {
    const typed = String(cfg.monitorHub || '').trim();
    const cands = [];
    if (typed) { const m = typed.replace(/^https?:\/\//, '').replace(/\/.*$/, '').match(/^([^:]+)(?::(\d+))?$/); if (m) cands.push({ host: m[1], port: Number(m[2] || 8480), typed: true }); }
    const recent = [...watchers].filter(([ip, t]) => streaming.has(ip) || Date.now() - t < WATCH_MS)
      .sort((a, b) => (streaming.has(b[0]) - streaming.has(a[0])) || b[1] - a[1]).map(([ip]) => ip);
    for (const ip of recent) if (!cands.some((c) => c.host === ip)) cands.push({ host: ip, port: 8480 });
    for (const c of cands) {
      const j = await askHub(c.host, c.port);
      if (!j) continue;
      // the address this machine reaches the hub at is one phones on this network reach too
      // (not when the hub runs on this computer: then the hub's own first address)
      const local = /^(127\.|localhost$)/.test(c.host);
      const port = (() => { try { return Number(new URL(j.urls[0]).port) || c.port; } catch (e) { return c.port; } })();
      const web = local ? j.urls[0] : 'http://' + c.host + ':' + port + '/';
      const app = (j.app || []).find((u) => u.includes('//' + c.host + ':')) || (j.app || [])[0] || null;
      return { found: true, host: c.host, typed: c.typed ? typed : null, web, setup: web ? web.replace(/\/?$/, '/') + 'setup' : null, app, urls: j.urls };
    }
    return { found: false, typed: typed || null, watchers: recent };
  }

  // what Pathline is told while no machine has been added
  const needMachine =() => { if (!cfg.configured) throw err(409, 'No machine is set up in Pathline Run yet. Add one on its screen: Setup → Add machine.'); };

  // from: the Pathline Prepare computer's name, for a job sent through Pathline Monitor
  function queueJob(pkg, source, from) {
    needMachine();
    const warnings = validate.check(pkg, cfg);
    // convert now, so a job the controller can't take is refused at send time
    let program;
    try { program = controller(cfg.controller).compile(plan.build(pkg), cfg); } catch (e) { throw err(400, 'Can\'t convert this job for ' + CONTROLLERS[cfg.controller].label + ': ' + e.message); }
    // the Trotec times its own travel (as the machine really moves): its estimate replaces Pathline's
    const seconds = program && program.estimated ? Math.round(program.seconds) : null;
    const job = store.add(pkg, warnings, source, seconds);
    if (from) { job.from = from; store.flush(); }
    log('received ' + job.name + (from ? ' from Pathline Prepare on ' + from + ' via Pathline Monitor' : '') + ' · ' + (pkg.processes || []).length + ' processes · ' + ((pkg.estimate && pkg.estimate.total) || '?') + (seconds !== null ? ' (here ' + Math.floor(seconds / 60) + ' min ' + String(seconds % 60).padStart(2, '0') + ' s)' : '') + (warnings.length ? ' · ' + warnings.join('; ') : ''));
    return job;
  }

  // Pathline Prepare through Pathline Monitor (pull.js checks the call first): what Prepare does
  // with a machine on the network, minus anything that moves it. A job waits for Start here.
  async function relayCall(call, raw, { from }) {
    const json = () => { const s = raw.toString('utf8'); try { return s ? JSON.parse(s) : {}; } catch (e) { throw err(400, 'Body is not JSON'); } };
    const ok = (v) => ({ status: 200, body: v || {} });
    let m;
    if (['GET /info', 'GET /machine', 'GET /status', 'GET /jobs'].includes(call)) return ok(await api[call]({}, null));
    if (call === 'GET /materials') return { status: 200, type: 'application/json; charset=utf-8', body: Buffer.from(materials.read(DATA)) };
    if (call === 'PUT /materials') {
      if (raw.length > 20 * 1048576) throw err(413, 'The materials list is too large (over 20 MB)');
      const n = materials.write(DATA, raw.toString('utf8'));
      log('materials: ' + n + ' kept for Pathline Prepare (from ' + from + ' via Pathline Monitor)');
      return ok({ ok: true, count: n });
    }
    if (call === 'POST /jobs') { const j = queueJob(json(), 'monitor', from); return ok({ id: j.id, status: 'queued' }); }
    if (call === 'POST /jobs/order') { const b = json(); store.order(Array.isArray(b.ids) ? b.ids : []); return ok({ ok: true }); }
    if ((m = call.match(/^DELETE \/jobs\/(J\d{1,8})$/))) {
      const j = store.get(m[1]);
      if (!j) throw err(404, 'No job ' + m[1]);
      if (j.status === 'running') throw err(409, 'Job is running — stop it first');
      store.remove(m[1]);
      log('removed ' + m[1] + ' (from Pathline Prepare on ' + from + ' via Pathline Monitor)');
      return ok({ ok: true });
    }
    throw err(403, 'Not through Pathline Monitor');
  }

  // ---------------------------------------------------------------- Pathline protocol
  const api = {
    'GET /info': () => (needMachine(), { id: deviceId, ...infoView(), firmware: machine.info.firmware || '', bed: cfg.bed }),
    // for watchers (Pathline Monitor): state and when it began, waits, the job, queue and today's
    // finished jobs, read only (monitor.js). Answers with no machine set up too (state idle, link offline)
    'GET /monitor': () => monitor.view(),
    'GET /machine': () => (needMachine(), config.machineView(cfg)),
    'GET /status': () => machine.status(),
    'GET /jobs': () => jobsView(),
    'POST /jobs/order': (b) => { store.order(Array.isArray(b.ids) ? b.ids : []); return { ok: true }; },
    'POST /jobs': (b) => { const j = queueJob(b, 'pathline'); return { id: j.id, status: 'queued' }; },
    'POST /start': (b) => machine.start(b || {}),
    // Ruida: put a queued job into the controller's memory, to run later from its panel
    'POST /send': (b) => machine.sendToMachine(b && b.id),
    // a stopped job from where the laser last said it had got to (a power cut, say)
    'POST /continue': (b) => machine.continueJob(b && b.id),
    'POST /pause': () => machine.pause(),
    'POST /resume': () => machine.resume(),
    // (who stopped it goes into History: this screen, or Pathline on another computer)
    'POST /stop': (b, req) => machine.stop(isLocalReq(req) ? 'Stop pressed on this screen' : 'Stopped from Pathline on another computer'),
    'POST /jog': (b) => machine.jog(b),
    // print and cut: the mark the job is waiting for is under the camera's crosshair
    'POST /marks/accept': () => machine.markAccept(),
    // print and cut: run with the sheet turned 5–10° from the job (the screen asked)
    'POST /marks/angle-ok': () => machine.angleAccept(),
    'POST /home': () => machine.home(),
    'POST /frame': (b) => machine.frame(b.box, { path: b.path, speed: b.speed }),
    'POST /io': (b) => machine.io(b),
    'POST /autofocus': () => { throw err(409, 'This machine has no auto-focus'); },
    'POST /testfire': () => { throw err(409, 'Test fire isn\'t supported by Pathline Run yet'); },
    'POST /feed': (b) => machine.feed(b.length),
    // tools are chosen by each job's processes (each tool has its own output)
    'POST /toolchange': () => { throw err(409, 'Tools are chosen by the job: each tool has its own output on the controller'); }
  };

  // ---------------------------------------------------------------- a queued job's power and speed
  // The operator can change a process's power and speed on the machine before the job runs
  // (Queue → the job's processes → Edit). The package Pathline sent is changed in place; each
  // process keeps what it was sent with (`was`), so the screen shows what changed. Not while it runs.
  function editProcess(id, b) {
    const job = store.get(id);
    if (!job) throw err(404, 'No such job');
    if ((machine.run && machine.run.job.id === id) || job.status === 'running') throw err(409, 'The job is running: change it before you start it');
    if (job.status !== 'queued') throw err(409, 'Only a queued job can be changed (this one is ' + job.status + ')');
    const pkg = store.pkg(id);
    const k = (pkg.processes || []).findIndex((x) => x.index === Number(b.index));
    if (k < 0) throw err(404, 'That job has no such process');
    const p = pkg.processes[k], next = { ...p };
    const laser = p.power !== undefined;
    if (b.power !== undefined && b.power !== null && b.power !== '') {
      if (!laser) throw err(400, 'This process has no power to set');
      const v = Number(b.power);
      if (!(v >= 0 && v <= 100)) throw err(400, 'Power must be 0 to 100 %');
      next.power = Math.round(v * 10) / 10;
    }
    if (b.speed !== undefined && b.speed !== null && b.speed !== '') {
      const v = Number(b.speed), max = Number((cfg.trotec && cfg.controller === 'trotec' && cfg.trotec.maxSpeed) || cfg.speed) || 2000;
      if (!(v > 0 && v <= max)) throw err(400, 'Speed must be above 0 and at most ' + max + ' mm/s');
      next.speed = Math.round(v * 10) / 10;
    }
    // what Pathline sent, kept once; dropped again when it's set back
    const was = p.was || (laser ? { power: p.power, speed: p.speed } : { speed: p.speed });
    if (was.speed === next.speed && (!laser || was.power === next.power)) delete next.was; else next.was = was;
    if (typeof next.summary === 'string' && laser) next.summary = next.summary.replace(/\d+(?:\.\d+)? %/, next.power + ' %').replace(/\d+(?:\.\d+)? mm\/s/, next.speed + ' mm/s');
    pkg.processes[k] = next;
    // still converts for this controller; the estimate as it now is
    let program;
    try { program = controller(cfg.controller).compile(plan.build(require('./job/anchor').apply(pkg, job.anchor)), cfg); } catch (e) { throw err(400, 'Can\'t convert the job with that setting: ' + e.message); }
    safefile.write(path.join(store.jobDir(id), 'package.json'), JSON.stringify(pkg));
    if (program && program.estimated) job.seconds = Math.round(program.seconds);
    job.edited = pkg.processes.some((x) => x.was);
    store.flush();
    rowsCache.clear();
    log('changed ' + job.name + ', ' + (p.name || 'process ' + p.index) + ': ' + (laser ? p.power + ' % at ' : '') + p.speed + ' mm/s → ' + (laser ? next.power + ' % at ' : '') + next.speed + ' mm/s' + (program && program.estimated ? ' (now ' + Math.floor(job.seconds / 60) + ' min ' + String(job.seconds % 60).padStart(2, '0') + ' s)' : ''));
    return { id, process: next, seconds: job.seconds };
  }

  // ---------------------------------------------------------------- HMI screen
  // A Trotec job's engraving as it's sent (lines, overscan, time), for the screen to draw the head
  // along at the real pace (ui/follow.js). Kept per job and placement: working out the lines of a
  // large engraving takes a moment
  const rowsCache = new Map();
  // The job as the laser is sent it: through the Trotec's bed map when it's on (machine.compile
  // does the same). The head's reports are where it was sent, so the screen follows this, not the
  // job as Pathline placed it: on J0085 that put the reports 0.006 mm (median) off the drawn route,
  // not 0.49 mm (1.36 mm p90), and the drawn head 1.5 mm from the real one, not 2.0 (4.5 not 8.2 p90).
  function withRows(id, pkg) {
    const v = cfg.vision;
    const map = cfg.controller === 'trotec' && v && v.enabled && v.mapOn !== false && v.map ? v.map : null;
    const engraves = cfg.controller === 'trotec' && (pkg.toolpath || []).some((s) => s.type === 'engrave');
    if (!map && !engraves) return pkg;
    const job = store.get(id);
    const key = id + ':' + (pkg.placed || '') + ':' + JSON.stringify((job && job.anchor) || null) + ':' + (map ? v.mapAt || 'map' : '');
    if (!rowsCache.has(key)) {
      let out = pkg;
      if (map) { try { out = { ...fitting.transformPkg(pkg, (q) => fitting.correct(map, q)), mapped: v.mapAt || true }; } catch (e) { out = pkg; } }
      if (engraves) { try { const rows = require('./ctrl/trotec/compile').engraveRows(out, cfg); if (rows) out = { ...out, rows }; } catch (e) { /* drawn without rows */ } }
      rowsCache.set(key, out);
      if (rowsCache.size > 20) rowsCache.delete(rowsCache.keys().next().value);
    }
    return rowsCache.get(key);
  }

  // A job being continued, as what's left: the toolpath steps done become { type: 'done' } (kept, so
  // each step keeps its place and marker), and an engraving step begun loses the lines done (r0:
  // how many, so each line left still goes the way it's sent). A cut begun is drawn whole.
  function resumeView(pkg, R) {
    const sub = Number.isInteger(R.sub) ? R.sub : null;
    const toolpath = (pkg.toolpath || []).map((s, i) => (s.type !== 'inspect' && (i < R.i || (i === R.i && sub === null)) ? { type: 'done' } : s));
    let rows = pkg.rows;
    const r = rows && rows[R.i];
    if (r && sub !== null && Array.isArray(r.runs)) {
      let skip = sub + 1;
      const runs = [];
      for (const [y, c] of r.runs) {
        if (skip >= c) { skip -= c; continue; }
        runs.push([+(y + skip * (r.dy || 0)).toFixed(4), c - skip]);
        skip = 0;
      }
      const n = runs.reduce((a, q) => a + q[1], 0);
      rows = { ...rows, [R.i]: n ? { ...r, runs, n, y0: runs[0][0], r0: sub + 1, sec: +((r.sec * n) / r.n).toFixed(3) } : undefined };
      if (!n) delete rows[R.i];
    }
    return { ...pkg, toolpath, ...(rows ? { rows } : {}) };
  }

  function exportJob(id, format, ctrlName) {
    const pkg = store.get(id) ? store.runPkg(id) : store.pkg(id);
    const c = controller(ctrlName || cfg.controller);
    const out = c.exportFiles(plan.build(pkg), { ...cfg, controller: ctrlName || cfg.controller });
    const job = store.get(id) || store.history.find((h) => h.id === id) || { name: id };
    const base = ((cfg.prefix || '') + job.name).replace(/[\\/:*?"<>|]+/g, '-').trim() || id;
    return format === 'txt' ? { name: base + out.ext + '.txt', type: 'text/plain; charset=utf-8', data: Buffer.from(out.txt, 'utf8') } : { name: base + out.ext, type: 'application/octet-stream', data: out.bin };
  }

  // A Ruida only answers to UDP port 40200, so only one link can talk to it at a time. Use the
  // machine's own link when it's connected to this controller; otherwise borrow the port: close
  // the machine's link, use a link for `draft`, then reconnect the machine.
  async function withRuidaPort(draft, fn) {
    const RuidaLink = require('./ctrl/ruida/link');
    const live = machine.link instanceof RuidaLink && machine.st.link === 'online' && cfg.connection.ip === draft.connection.ip;
    if (live) return fn(machine.link);
    const hadLink = machine.link instanceof RuidaLink;
    if (hadLink) {
      // pause the machine's link (no polling, no reconnect attempts) while we borrow the port
      clearTimeout(machine.retry);
      machine.st.link = 'connecting';
      await machine.link.close().catch(() => {});
    }
    const link = new RuidaLink(draft, log);
    try {
      await link.connect();
      return await fn(link);
    } finally {
      await link.close();
      if (hadLink) machine.connect();
    }
  }

  // updates are only for the machine's own screen, not for browsers elsewhere on the network
  const onlyHere = (req) => { if (!isLocalReq(req)) throw err(403, 'Updates can only be installed on the machine\'s own screen'); };

  const local = {
    // Setup → Camera → Check with a cut rectangle (accuracy.js): the rectangle and its diagonals
    // queued as a job; then what was measured with a rule, worked out; then, if it's out, the bed
    // map corrected by it
    'POST /accuracy/job': (b) => {
      const pkg = accuracy.rectJob(b || {}, cfg.bed);
      const job = queueJob(pkg, 'bed check');
      return { id: job.id, name: job.name, rect: pkg.bedCheck };
    },
    'POST /accuracy/measure': async (b) => {
      const r = accuracy.measure(b || {});
      const v = cfg.vision || {};
      r.mapOn = cfg.controller === 'trotec' && !!(v.enabled && v.mapOn !== false && v.map);
      r.mapAt = r.mapOn ? v.mapAt || null : null;
      r.at = new Date().toISOString();
      r.applied = null;
      await learnt({ accuracyCheck: r }, 'bed check (cut rectangle ' + r.w + ' × ' + r.h + ' mm' + (r.mapOn ? ', bed map on' : ', no bed map') + '): X scale ' + r.scaleX + ' ‰, Y scale ' + r.scaleY + ' ‰' + (r.lean !== null ? ', out of square ' + r.lean + '°' : '') + (r.ok ? ': within what a rule can tell' : ''));
      return r;
    },
    'POST /accuracy/apply': async () => {
      const c = cfg.accuracyCheck;
      if (cfg.controller !== 'trotec') throw err(409, 'Only the Trotec has a bed map');
      if (!c) throw err(409, 'Measure the cut rectangle first');
      if (c.applied) throw err(409, 'This check has already corrected the bed map: cut and measure a new rectangle to check it');
      const v = cfg.vision || {};
      const mapNow = v.enabled && v.mapOn !== false && v.map ? v.mapAt || null : null;
      if ((c.mapOn ? c.mapAt : null) !== mapNow) throw err(409, 'The bed map has changed since the rectangle was cut: cut and measure a new one');
      const base = c.mapOn ? v.map : accuracy.flatMap(cfg.bed);
      const map = accuracy.correctMap(base, c);
      const at = new Date().toISOString();
      try { bedmaps.ensure(DATA, v.map, v.mapAt); } catch (e) { /* history only */ }
      let since = null;
      try { since = bedmaps.add(DATA, map, at, { from: 'rectangle', check: { scaleX: c.scaleX, scaleY: c.scaleY, lean: c.lean, w: c.w, h: c.h } }).since; } catch (e) { log('bed map history: ' + e.message); }
      await learnt({ vision: { ...v, map, mapOn: true, mapAt: at }, accuracyCheck: { ...c, applied: at } }, 'camera: bed map corrected by the cut rectangle (X ' + c.scaleX + ' ‰, Y ' + c.scaleY + ' ‰' + (c.lean !== null ? ', ' + c.lean + '°' : '') + ')');
      rowsCache.clear();
      return { mapAt: at, since };
    },
    // ☰ → Pathline Monitor: the hub's phone setup page, for a QR code on this screen. The hub
    // isn't announced; it's whoever has been watching this machine (GET /api/v1/monitor or
    // /events) lately, or the address typed in (monitorHub: "host" or "host:port")
    'GET /monitor-hub': () => findMonitorHub(),
    // Setup → Pathline Monitor: { address, code } from the app's Settings → Add a machine
    'GET /monitor-report': () => monitorStatus(),
    'POST /monitor-report/connect': async (b) => { await reporter.connect(b || {}); return monitorStatus(); },
    'POST /monitor-report/disconnect': () => { reporter.disconnect(); return monitorStatus(); },
    // the switch for pulls: on this screen only, so nobody elsewhere can turn it back on
    'POST /monitor-report/pull': (b, req) => {
      if (!isLocalReq(req)) throw err(403, 'Only on the machine\'s own screen');
      reporter.setPull(!!(b && b.on));
      return monitorStatus();
    },
    // and for Pathline Prepare sending jobs through Pathline Monitor
    'POST /monitor-report/prepare': (b, req) => {
      if (!isLocalReq(req)) throw err(403, 'Only on the machine\'s own screen');
      reporter.setPrepare(!!(b && b.on));
      return monitorStatus();
    },
    'GET /state': (b, req) => ({
      monitorReport: monitorStatus(),
      app: pkgJson.version, update: updates.status(), here: isLocalReq(req), config: cfg, status: machine.status(), info: machine.info, ruidaModels: ruidaModels.MODELS,
      fromController: machine.ctrl || null,
      // a test grid's camera check: the screen opens its results when one is done
      grid: gridState,
      // the head Z axis: on, its state, and the sheet's height map (drawn on the bed)
      zaxis: { enabled: machine.zaxis.enabled(), state: machine.zaxis.state, fault: machine.zaxis.fault || null, following: machine.zaxis.run ? machine.zaxis.run.zf.state : null, mesh: machine.zaxis.meshView(), settings: { ...ZDefaults, ...(cfg.zaxis || {}) } },
      camera: { open: !!machine.vision.camera, info: machine.vision.camera ? machine.vision.camera.info || null : null, busy: machine.camBusy || null, exposure: machine.vision.exposureNow(), defaults: VisionDefaults },
      jobs: store.jobs.filter((j) => !j.hidden), history: store.history.slice(0, 100), controllers: Object.keys(CONTROLLERS),
      // how the Trotec travels between cuts (the screen times the running job's route with it)
      // and along the cuts (slower round curves and corners), as its estimate times them; follow:
      // the route's timing for drawing the head, as fitted to the jobs run (follow-fit.js)
      motion: cfg.controller === 'trotec' ? { ...trotecMotion(), follow: machine.learnt && machine.learnt.travel ? { travel: machine.learnt.travel, cut: machine.learnt.cut } : undefined } : null
    }),
    // ---- test grids (vision/grid.js): the latest check, a check by hand, the pick saved
    'GET /grid': () => ({ state: gridState, result: gridState ? gridResult(gridState.job) : null }),
    'POST /grid/check': async (b) => checkGrid(b && b.id),
    'POST /grid/save': (b) => saveGrid(b && b.id, b || {}),
    // ---- the head Z axis (zaxis/): the screen's Z axis card, Jog's Z buttons, Queue → Scan
    'GET /zaxis': async () => ({ ...(await machine.zaxis.status()), settings: { ...ZDefaults, ...(cfg.zaxis || {}) }, mesh: machine.zaxis.meshView() }),
    'POST /zaxis/connect': async () => { await machine.zaxis.connect(); return machine.zaxis.status(); },
    'POST /zaxis/home': () => machine.zaxis.home(),
    'POST /zaxis/up': () => machine.zaxis.up(),
    'POST /zaxis/jog': (b) => machine.zaxis.jog(b || {}),
    'POST /zaxis/read': () => machine.zaxis.read(16),
    // focus set by hand at the head: ref and dRef kept in Setup
    'POST /zaxis/focus': async () => {
      const f = await machine.zaxis.setFocus();
      await learnt({ zaxis: { ...(cfg.zaxis || {}), ...f } }, 'z axis: focus kept (pos ' + f.ref + ' mm, sensor ' + f.dRef + ' mm)');
      return { ...f, mesh: null };
    },
    // the sheet's height under a job (b.id) or a box (b.box: [x0, y0, x1, y1])
    'POST /zaxis/scan': async (b) => machine.zaxis.scan(b && Array.isArray(b.box) ? b.box : jobBox(b && b.id)),
    'DELETE /zaxis/mesh': () => { machine.zaxis.clearMesh(); return { mesh: null }; },
    // how the head drawing is fitted: what's in use, and the latest fit
    'GET /follow': () => ({ ...followState, fitting: !!fitting }),
    'POST /follow/fit': async (b, req) => {
      if (!isLocalReq(req)) throw err(403, 'Only on the machine\'s own screen');
      if (cfg.controller !== 'trotec') throw err(409, 'Fitted for Trotec lasers only');
      return (await fitFollow('asked for')) || followState;
    },
    'GET /log': () => logLines,
    // earlier days (data/logs): the days kept, and one day's lines
    'GET /logs': () => logDays(),
    'GET /logs/day': (b, req) => logOf(new URL(req.url, 'http://x').searchParams.get('d')),
    'GET /ports': async () => {
      try {
        const ports = await require('./ctrl/trotec/link').listPorts();
        return ports.map((p) => ({ path: p.path, trotec: p.trotec, label: p.trotec ? 'Trotec laser' : (p.friendlyName || p.manufacturer || '').replace(/\s*\(COM\d+\)$/, '') }));
      } catch (e) { return []; }
    },
    'PUT /config': async (b) => {
      const zBefore = zKey(cfg);
      const next = config.merge(cfg, b);
      if (!CONTROLLERS[next.controller]) throw err(400, 'Unknown controller');
      // the model decides laser or plotter (a Trotec is always a laser)
      next.type = next.controller === 'ruida' ? ruidaModels.byId(next.ruida.model).kind : 'laser';
      if (!Array.isArray(next.bed) || next.bed.length !== 2 || !next.bed.every((v) => Number.isFinite(v) && v > 0)) throw err(400, 'Bed size must be two numbers above 0');
      if (next.configured) {
        // adding or changing a machine: it needs a name and somewhere to connect
        const c = next.connection;
        if (!String(next.name || '').trim()) throw err(400, 'Give the machine a name');
        if (c.mode === 'tcp' && !String(c.host || '').trim()) throw err(400, 'Enter the laser\'s host or IP address');
        if (c.mode === 'udp' && !/^\d{1,3}(\.\d{1,3}){3}$/.test(String(c.ip || '').trim())) throw err(400, 'Enter the Ruida controller\'s IP address, for example 192.168.1.100');
      }
      if (next.configured && !cfg.configured) log('machine added: ' + next.name + ' (' + next.controller + ', ' + next.connection.mode + ')');
      next.manual = manualOf(next);
      // camera turned off, or another source: let go of it (it opens again when next needed)
      const camChanged = JSON.stringify([next.vision && next.vision.enabled, next.vision && next.vision.source]) !== JSON.stringify([cfg.vision && cfg.vision.enabled, cfg.vision && cfg.vision.source]);
      await machine.reconfigure(next);
      if (camChanged) await machine.vision.close();
      cfg = next;
      config.save(DATA, cfg);
      log('setup saved (' + cfg.controller + ', ' + cfg.connection.mode + ')');
      // a new name (or a machine just added): told to the network straight away
      if (discovery) discovery.update();
      // the Z axis switched on or off, or its port or limits changed: connected again
      if (zKey(cfg) !== zBefore) machine.zaxis.connect().catch(() => {});
      return { config: cfg };
    },
    'GET /presets': () => ({ trotec: config.defaults('trotec'), ruida: config.defaults('ruida'), ruidaModels: ruidaModels.MODELS }),
    // Setup → Read from controller: the controller's own settings (read only). Takes the setup
    // being edited, so it also works while adding a machine, before it's saved.
    'POST /machine/read': async (b) => {
      const draft = config.merge(cfg, b || {});
      if (draft.controller !== 'ruida') throw err(409, 'Reading settings works with Ruida controllers');
      let raw;
      if (draft.connection.mode === 'sim') {
        // simulated: what a controller of this setup would report
        raw = { rangeX: draft.bed[0] * 1000, rangeY: draft.bed[1] * 1000, rangeU: 99999000, maxVelX: draft.speed * 1000, maxVelY: draft.speed * 1000, maxVelU: 200000,
          maxAccX: draft.acc * 1000, maxAccY: draft.acc * 1000, g0Vel: draft.speed * 1000, uWorkVel: 200000, out1Min: 0, out1Max: 16383, out2Min: 0, out2Max: 16383,
          out3Min: null, out3Max: null, out4Min: null, out4Max: null, machineType: 0x1155, mainboard: 0, cardId: 0x6445 };
      } else {
        raw = await withRuidaPort(draft, async (link) => link.readSettings());
      }
      log('read settings from the controller');
      return { raw, ...require('./ctrl/ruida/readback').interpret(raw) };
    },
    // ---- the Trotec's head camera (Setup → Camera, Jog → Camera)
    // stage 1, camera: the small (10 mm) checkerboard under the camera gives the pixel size and
    // how much the lens bends lines; a small head move gives which way the picture is turned
    'POST /camera/calibrate': async () => {
      const r = await machine.cameraTask('Calibrating the camera on the small checkerboard', () => machine.vision.calibrateCamera({ square: cfg.vision.camBoard && cfg.vision.camBoard.square }));
      await learnt({ vision: { ...(cfg.vision || {}), matrix: r.matrix, cameraAt: new Date().toISOString(), cameraLens: +r.lens.toFixed(4), cameraSensor: Number.isFinite(r.sensor) ? +r.sensor.toFixed(2) : null } }, 'camera: pixel size ' + (r.pixel * 1000).toFixed(3) + ' µm, turned ' + r.rotation.toFixed(2) + '° saved');
      return r;
    },
    // pixel size and rotation without the small board: a dot or checkerboard corner under the camera, the head moves a little
    'POST /camera/pixels': async () => {
      const r = await machine.cameraTask('Calibrating the camera\'s pixel size', () => machine.vision.calibratePixels());
      await learnt({ vision: { ...(cfg.vision || {}), matrix: r.matrix, calibrated: new Date().toISOString() } }, 'camera: pixel size ' + (r.pixel * 1000).toFixed(3) + ' µm, turned ' + r.rotation.toFixed(2) + '° saved');
      return r;
    },
    // camera offset: the laser marks scrap where the head is, the camera finds the mark
    'POST /camera/offset': async (b) => {
      if (machine.st.interlock) throw err(409, 'Close the lid: the laser fires to make the mark');
      const r = await machine.cameraTask('Calibrating the camera offset', (ctl) => machine.vision.calibrateOffset(b || {}, ctl));
      await learnt({ vision: { ...(cfg.vision || {}), offset: r.offset, calibrated: new Date().toISOString(), offsetAt: new Date().toISOString(), offsetCheck: r.check } }, 'camera: offset ' + r.offset.join(', ') + ' mm saved');
      return r;
    },
    // checkerboard: check (with the bed map on) or calibrate (measure as it is, save the map)
    'POST /camera/board': async (b) => {
      const calibrate = b && b.mode === 'calibrate';
      const r = await machine.cameraTask(calibrate ? 'Calibrating the bed with the checkerboard' : 'Checking the bed with the checkerboard', (ctl, status) => machine.vision.scanBoard({ raw: calibrate, board: b && b.board }, ctl, status));
      if (calibrate) {
        const map = r.map || fitting.bedMap(r.points, r.step, cfg.bed);
        // kept with the maps before it, and compared with the last: a big change is more likely
        // the board (bent, damp, laid differently) than the machine
        try { bedmaps.ensure(DATA, (cfg.vision || {}).map, (cfg.vision || {}).mapAt); } catch (e) { /* history only */ }
        let since = null;
        try { since = bedmaps.add(DATA, map, r.at, { points: r.points.length, missed: r.missed, bumps: r.bumps, noise: r.noise, model: r.model }).since; } catch (e) { log('bed map history: ' + e.message); }
        r.since = since;
        await learnt({ vision: { ...(cfg.vision || {}), map, mapOn: true, mapAt: r.at } }, 'camera: bed map saved (' + r.points.length + ' corners, worst ' + r.worst.toFixed(3) + ' mm before correcting)');
        if (since) log('camera: bed map against the one of ' + since.from + ': X scale ' + (since.scaleX >= 0 ? '+' : '') + since.scaleX + ' ‰, Y scale ' + (since.scaleY >= 0 ? '+' : '') + since.scaleY + ' ‰, squareness ' + (since.lean >= 0 ? '+' : '') + since.lean + '°' + (since.big ? ': more than a machine drifts; check the board is flat and dry, or cut a test rectangle and measure its diagonals' : ''));
      }
      return r;
    },
    'GET /camera/board': () => machine.vision.lastDrift || {},
    // put the camera where the laser is (to look at it), or the laser where the camera looks
    'POST /camera/goto': async (b) => {
      const o = machine.vision.cfg.offset;
      const p = machine.st.pos;
      const to = b && b.to === 'laser' ? [p.x - o[0], p.y - o[1]] : [p.x + o[0], p.y + o[1]];
      return machine.jog({ x: to[0], y: to[1] });
    },
    // Setup → Find on network: Ruida controllers that answer, with their IP, magic and card ID
    'POST /ruida/find': async () => {
      const RuidaLink = require('./ctrl/ruida/link');
      if (machine.run) throw err(409, 'Wait until the job has finished');
      const hadLink = machine.link instanceof RuidaLink;
      if (hadLink) { clearTimeout(machine.retry); machine.st.link = 'connecting'; await machine.link.close().catch(() => {}); }
      try { return { found: await RuidaLink.find(log) }; } finally { if (hadLink) machine.connect(); }
    },
    // ☰ → Remove machine (the screen asks twice first): forgets the machine's setup.
    // Queued jobs and history stay.
    'POST /machine/remove': async (b, req) => {
      if (!isLocalReq(req)) throw err(403, 'The machine can only be removed on its own screen');
      if (machine.run || machine.busy()) throw err(409, 'Stop the running job first');
      if (!cfg.configured) return { config: cfg };
      const name = cfg.name;
      const next = config.withoutMachine(cfg);
      await machine.reconfigure(next);
      cfg = next;
      config.save(DATA, cfg);
      log('machine removed: ' + name);
      if (discovery) discovery.update();
      return { config: cfg };
    },
    // this computer's network adapters and addresses (what Pathline connects to)
    'GET /network': async () => ({ port: PORT, adapters: await network.list(), canSet: process.platform === 'win32' || process.platform === 'linux' }),
    'POST /network': async (b, req) => {
      if (!isLocalReq(req)) throw err(403, 'The IP address can only be changed on the machine\'s own screen');
      if (machine.run) throw err(409, 'Wait until the job has finished');
      log('network: setting ' + b.adapter + ' to ' + (b.mode === 'static' ? b.ip + ' / ' + b.mask + (b.gateway ? ' via ' + b.gateway : '') : 'DHCP'));
      const adapters = await network.apply(b);
      log('network: done');
      return { port: PORT, adapters };
    },
    'POST /import': (b) => { const j = queueJob(validate.fromCjob(b), 'import'); return { id: j.id }; },
    // what's new: once after an update (then forgotten), and the whole list for ☰ → What's new
    'GET /whatsnew': () => { const w = whatsNew; whatsNew = []; return w; },
    'GET /changelog': () => changelog,
    'POST /update/check': (b, req) => { onlyHere(req); return updates.check(); },
    'POST /update/download': (b, req) => { onlyHere(req); return updates.download(); },
    'POST /update/install': (b, req) => {
      onlyHere(req);
      if (machine.run || machine.busy()) throw err(409, 'Wait until the job has finished');
      log('restarting to install the update');
      setTimeout(() => updates.install(), 300);
      return { restarting: true };
    },
    // press and hold on the Jog page: { axis, dir: 1 | -1, speed mm/s }, repeated while held
    'POST /jog/hold': (b) => machine.jogHold(b),
    'POST /jog/release': () => machine.jogRelease(),
    'POST /alarm/clear': () => machine.clearAlarm(),
    'POST /reconnect': () => { machine.connect(); return { ok: true }; },
    'POST /sim/lid': (b) => {
      if (!machine.link || !('lidOpen' in machine.link)) throw err(409, 'Only in simulation');
      machine.link.lidOpen = !!b.open;
      return { open: machine.link.lidOpen };
    }
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    if (req.method === 'GET' && (p === '/api/v1/events' || p === '/api/v1/monitor')) noteWatcher(req);
    try {
      // watchers (Pathline Monitor): the same answer as GET /api/v1/monitor, as it changes
      if (req.method === 'GET' && p === '/api/v1/events') return monitor.stream(req, res);
      if (p.startsWith('/api/v1/') || p.startsWith('/api/local/')) {
        const isLocal = p.startsWith('/api/local/');
        const route = req.method + ' ' + p.replace(/^\/api\/(v1|local)/, '');
        let m;
        if (!isLocal && (m = route.match(/^DELETE \/jobs\/(.+)$/))) {
          const id = decodeURIComponent(m[1]);
          const j = store.get(id);
          if (!j) return send(res, 404, { error: 'No job ' + id });
          if (j.status === 'running') return send(res, 409, { error: 'Job is running — stop it first' });
          store.remove(id);
          log('removed ' + id);
          return send(res, 200, { ok: true });
        }
        if (isLocal && (m = route.match(/^GET \/jobs\/([^/]+)\/package$/))) {
          const id = decodeURIComponent(m[1]);
          // running print and cut: the job as moved onto the marks it found (status.placed says when)
          const run = machine.run;
          const mine = run && run.job.id === id;
          const out = mine && run.placed ? withRows(id, { ...run.placed, placed: machine.st.placed }) : withRows(id, store.get(id) ? store.runPkg(id) : store.pkg(id));
          // continuing a stopped job: what's left of it (the screen draws the head along that)
          return send(res, 200, mine && run.resume ? { ...resumeView(out, run.resume), placed: machine.st.placed } : out);
        }
        // anchor the job's top-left corner to the head: where the head is when Start is pressed
        // (machine.start takes the position), for that run only. { clear: true } puts it back
        if (isLocal && (m = route.match(/^POST \/jobs\/([^/]+)\/anchor$/))) {
          const id = decodeURIComponent(m[1]);
          const j = store.get(id);
          if (!j) return send(res, 404, { error: 'No job ' + id });
          if (j.status === 'running') return send(res, 409, { error: 'The job is running' });
          const b = await body(req, 1024);
          if (b.clear) { store.setAnchor(id, null, false); log('anchor cleared for ' + j.name); return send(res, 200, { anchor: null, atStart: false }); }
          store.setAnchor(id, null, true);
          log(j.name + ' will start at the head when it\'s started');
          return send(res, 200, { anchor: null, atStart: true });
        }
        if (isLocal && (m = route.match(/^GET \/jobs\/([^/]+)\/export$/))) {
          const f = exportJob(decodeURIComponent(m[1]), url.searchParams.get('format'), url.searchParams.get('ctrl'));
          res.writeHead(200, { 'content-type': f.type, 'content-disposition': 'attachment; filename="' + encodeURIComponent(f.name) + '"; filename*=UTF-8\'\'' + encodeURIComponent(f.name) });
          return res.end(f.data);
        }
        // a queued job's process: { index, power?, speed? }
        if (isLocal && (m = route.match(/^POST \/jobs\/([^/]+)\/process$/))) {
          const b = await body(req, 4096);
          return send(res, 200, editProcess(decodeURIComponent(m[1]), b || {}));
        }
        if (isLocal && (m = route.match(/^POST \/jobs\/([^/]+)\/requeue$/))) {
          const b = await body(req, 1024);
          return send(res, 200, store.requeue(decodeURIComponent(m[1]), !!b.keepAnchor));
        }
        // the head camera's picture for the screen: 4 bytes (width, height as 16-bit), then grey bytes
        if (isLocal && route === 'GET /camera/frame') {
          // during a job only while it waits for a mark to be found by hand
          if (machine.camBusy || (machine.run && !machine.markWait)) return send(res, 409, { error: 'The camera is busy' });
          const f = await machine.vision.preview(Math.min(960, Number(url.searchParams.get('size')) || 480));
          const head = Buffer.alloc(4);
          head.writeUInt16BE(f.w, 0); head.writeUInt16BE(f.h, 2);
          res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
          return res.end(Buffer.concat([head, Buffer.from(f.data)]));
        }
        // material settings kept for Pathline Prepare (HMI-BRIEF §5.3): stored and given back as the
        // text received, so nothing is reordered or lost (materials.js)
        if (!isLocal && route === 'GET /materials') {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
          return res.end(materials.read(DATA));
        }
        if (!isLocal && route === 'PUT /materials') {
          const n = materials.write(DATA, await rawBody(req, 20 * 1048576, 'The materials list'));
          log('materials: ' + n + ' kept for Pathline Prepare');
          return send(res, 200, { ok: true, count: n });
        }
        const fn = (isLocal ? local : api)[route];
        if (!fn) return send(res, 404, { error: 'No route ' + route });
        const b = req.method === 'POST' || req.method === 'PUT' ? await body(req, 200 * 1024 * 1024) : {};
        return send(res, 200, (await fn(b, req)) || {});
      }
      if (req.method !== 'GET') return send(res, 404, { error: 'Not found' });
      const file = path.normalize(path.join(UI, p === '/' || p === '/hmi' ? 'index.html' : p));
      if (!file.startsWith(UI) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      if (!e.code || typeof e.code !== 'number') log('error ' + req.method + ' ' + p + ': ' + (e.stack || e.message));
      // what the screen was told when a camera task gave up, so the Diagnostics log shows it too
      else if (/\/camera\//.test(p)) log('camera: ' + e.message);
      send(res, typeof e.code === 'number' ? e.code : 500, { error: e.message, ...(e.detail ? { detail: e.detail } : {}) });
    }
  });

  // an idle kept-alive connection is closed after 30 s, not Node's 5 s: closed just as a client
  // (Prepare, Monitor's 2 s look) reused it, the request failed with ECONNRESET, most often right
  // after the server had been busy with the camera
  server.keepAliveTimeout = 30000;
  server.headersTimeout = 31000;
  return new Promise((resolve, reject) => {
    server.once('error', (e) => reject(e.code === 'EADDRINUSE' ? new Error('Port ' + PORT + ' is in use. Is Pathline Run (or the emulator) already running?') : e));
    server.listen(PORT, () => {
      log('Pathline Run ' + pkgJson.version + ' on http://localhost:' + PORT + ' · ' + CONTROLLERS[cfg.controller].label + ' · ' + cfg.connection.mode + ' · data in ' + DATA);
      machine.connect().then(() => machine.startPolling());
      // the head Z axis, when it's switched on (homes on connecting: upwards only)
      if (cfg.zaxis && cfg.zaxis.enabled) machine.zaxis.connect().catch(() => {});
      // simulated machines stay quiet unless asked (--announce), so a test run isn't found by Prepare
      if (opts.announce !== undefined ? opts.announce : !opts.sim) {
        try {
          discovery = require('./discovery').start(() => (cfg.configured ? { id: deviceId, ...infoView(), port: PORT } : null), { log, port: opts.mdnsPort });
        } catch (e) { log('discovery: not started (' + e.message + ')'); }
      }
      resolve({
        port: PORT,
        machine,
        log,
        deviceId,
        discovery,
        // stops the machine safely, then closes the server
        close: async () => {
          try { if (discovery) await discovery.close(); } catch (e) { /* closing anyway */ }
          try { await machine.zaxis.close(); } catch (e) { /* closing anyway */ }
          try { reporter.close(); } catch (e) { /* closing anyway */ }
          try { puller.close(); } catch (e) { /* closing anyway */ }
          try { monitor.close(); } catch (e) { /* closing anyway */ }
          try { await machine.stop('Pathline Run was closed'); } catch (e) { /* closing anyway */ }
          try { if (machine.link) await machine.link.close(); } catch (e) { /* closing anyway */ }
          server.close();
        }
      });
    });
  });
}

module.exports = { start };

if (require.main === module) {
  const argv = process.argv.slice(2);
  const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
  const flag = (k) => argv.includes('--' + k);
  start({ dataDir: config.dataDir(arg('data')), port: arg('port'), sim: flag('sim'), controller: arg('controller'), announce: flag('announce') || undefined, mdnsPort: arg('mdns-port') && Number(arg('mdns-port')) }).then((s) => {
    if (flag('open')) {
      const u = 'http://localhost:' + s.port + '/';
      const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', u]] : process.platform === 'darwin' ? ['open', [u]] : ['xdg-open', [u]];
      require('child_process').spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).unref();
    }
    const quit = async () => { await s.close(); process.exit(0); };
    process.on('SIGINT', quit);
    process.on('SIGTERM', quit);
  }, (e) => { console.error(e.message); process.exit(1); });
}
