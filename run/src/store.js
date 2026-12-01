// Received jobs and history, kept on disk so the queue survives a restart.
//   <data>/jobs/<id>/package.json   the package (without files)
//   <data>/jobs/<id>/job.dxf, job.svg, job-sheet.txt, job.cjob
//   <data>/queue.json, history.json
'use strict';

const fs = require('fs');
const path = require('path');
const anchor = require('./job/anchor');
const safefile = require('./safefile');

const KEEP_DONE = 30;      // finished jobs listed in GET /jobs
const KEEP_HISTORY = 200;
const KEEP_DAYS = 30;      // a finished job's folder (Run again from History), cleanup()

class Store {
  constructor(dir) {
    this.dir = dir;
    this.jobsDir = path.join(dir, 'jobs');
    fs.mkdirSync(this.jobsDir, { recursive: true });
    this.jobs = this.read('queue.json', []);
    this.history = this.read('history.json', []);
    // a job that was running when the app stopped didn't finish
    for (const j of this.jobs) if (j.status === 'running') j.status = 'stopped';
    // jobs that have run keep no anchor (it was for that run: run again, the switch as it starts
    // for that job); queued before the switch had a default, they get it
    for (const j of this.jobs) {
      if (j.status !== 'queued') { j.anchor = null; j.anchorAtStart = this.anchorDefault(j.id); } else if (j.anchorAtStart === undefined) j.anchorAtStart = this.anchorDefault(j.id);
    }
    this.seq = this.jobs.concat(this.history).reduce((n, j) => Math.max(n, Number(String(j.id).replace(/\D/g, '')) || 0), 0);
    // Stopped jobs now show in the queue (Run's screen left them out, so a job stopped or
    // cancelled looked deleted; 23 of them sat out of sight from weeks back). The ones stopped
    // before that change go to History only, once.
    const flag = path.join(dir, 'queue-stopped-shown');
    if (!fs.existsSync(flag)) {
      for (const j of this.jobs) if (j.status === 'stopped') j.hidden = true;
      try { this.flush(); fs.writeFileSync(flag, new Date().toISOString()); } catch (e) { /* next start */ }
    }
  }

  // Anchor to toolhead as a job starts out: on for print and cut (put the head over its top-left
  // mark, the camera finds the marks from there wherever the sheet lies), off otherwise (the job
  // runs where Pathline placed it)
  anchorDefault(idOrPkg) {
    try {
      const pkg = typeof idOrPkg === 'string' ? this.pkg(idOrPkg) : idOrPkg;
      return !!(pkg && (pkg.toolpath || []).some((s) => s.type === 'inspect'));
    } catch (e) { return false; }
  }

  read(name, d) {
    try { return JSON.parse(fs.readFileSync(path.join(this.dir, name), 'utf8')); } catch (e) { return d; }
  }

  flush() {
    safefile.write(path.join(this.dir, 'queue.json'), JSON.stringify(this.jobs, null, 1));
    safefile.write(path.join(this.dir, 'history.json'), JSON.stringify(this.history.slice(0, KEEP_HISTORY), null, 1));
  }

  jobDir(id) { return path.join(this.jobsDir, id); }

  // seconds: the controller's own estimate when it makes one (the Trotec), else Pathline's
  add(pkg, warnings, source, seconds) {
    const id = 'J' + String(++this.seq).padStart(4, '0');
    const files = pkg.files || {};
    const clean = { ...pkg };
    delete clean.files;
    const dir = this.jobDir(id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(clean));
    if (files.dxf) fs.writeFileSync(path.join(dir, 'job.dxf'), files.dxf);
    if (files.svg) fs.writeFileSync(path.join(dir, 'job.svg'), files.svg);
    if (files.sheet) fs.writeFileSync(path.join(dir, 'job-sheet.txt'), files.sheet);
    if (files.cjob) fs.writeFileSync(path.join(dir, 'job.cjob'), JSON.stringify(files.cjob));
    const job = {
      id, name: (pkg.job && pkg.job.name) || id, status: 'queued', progress: 0,
      seconds: Number.isFinite(seconds) ? seconds : (pkg.estimate && pkg.estimate.totalSeconds) || 0,
      material: pkg.material ? pkg.material.name + (pkg.material.thickness ? ' ' + pkg.material.thickness + ' mm' : '') : '',
      receivedAt: new Date().toISOString(), finishedAt: null, warnings: warnings || [], source: source || 'pathline', runs: 0,
      anchor: null, anchorAtStart: this.anchorDefault(clean)
    };
    this.jobs.push(job);
    this.prune();
    this.flush();
    return job;
  }

  pkg(id) {
    return JSON.parse(fs.readFileSync(path.join(this.jobDir(id), 'package.json'), 'utf8'));
  }

  // the package as it will run: moved to its anchor when the operator anchored it to the head
  runPkg(id) {
    const j = this.get(id);
    return anchor.apply(this.pkg(id), j && j.anchor);
  }

  // at: where the job's top-left corner goes (taken when the job starts); atStart: Anchor to
  // toolhead is on (the position is taken at Start). Both last one run: finish() puts them back
  // to the job's default (anchorDefault), for a job run again from the queue or from History
  setAnchor(id, at, atStart) {
    const j = this.get(id);
    if (!j) return null;
    j.anchor = at || null;
    if (atStart !== undefined) j.anchorAtStart = !!atStart;
    this.flush();
    return j;
  }

  get(id) { return this.jobs.find((j) => j.id === id); }
  next() { return this.jobs.find((j) => j.status === 'queued'); }

  remove(id) {
    const i = this.jobs.findIndex((j) => j.id === id);
    if (i < 0) return false;
    this.jobs.splice(i, 1);
    if (!this.history.some((h) => h.id === id)) fs.rmSync(this.jobDir(id), { recursive: true, force: true });
    this.flush();
    return true;
  }

  order(ids) {
    const rank = (j) => { const k = ids.indexOf(j.id); return k < 0 ? Infinity : k; };
    const queued = this.jobs.filter((j) => j.status === 'queued').sort((a, b) => rank(a) - rank(b));
    let k = 0;
    for (let i = 0; i < this.jobs.length; i++) if (this.jobs[i].status === 'queued') this.jobs[i] = queued[k++];
    this.flush();
  }

  // reason: why a stopped job stopped (who pressed Stop, or what went wrong), for History
  finish(job, result, startedAt, removeDone, reason) {
    job.status = result === 'Completed' ? 'done' : 'stopped';
    job.finishedAt = new Date().toISOString();
    job.runs = (job.runs || 0) + 1;
    if (result === 'Completed') job.progress = 1;
    this.history.unshift({
      id: job.id, name: job.name, material: job.material, startedAt, finishedAt: job.finishedAt,
      seconds: Math.round((Date.parse(job.finishedAt) - Date.parse(startedAt)) / 1000), result,
      ...(reason ? { reason: String(reason).slice(0, 300) } : {})
    });
    if (removeDone && result === 'Completed') job.hidden = true;
    // anchored for that run only: run again, the switch is back as the job started out
    job.anchor = null; job.anchorAtStart = this.anchorDefault(job.id);
    this.prune();
    this.flush();
    try { this.cleanup(); } catch (e) { /* tidying only */ }
  }

  // what the controller reported through a run (positions, markers), for working out how it really
  // moves: <data>/runs/<id>-<time>.json, the last 30 kept
  saveRun(job, rec) {
    try {
      const dir = path.join(this.dir, 'runs');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, job.id + '-' + rec.startedAt.replace(/[:.]/g, '-') + '.json'), JSON.stringify({ id: job.id, name: job.name, ...rec }));
      const all = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
      for (const f of all.slice(0, Math.max(0, all.length - 30))) fs.rmSync(path.join(dir, f), { force: true });
    } catch (e) { /* only a record */ }
  }

  // put a job (from the queue or history) back in the queue
  requeue(id, keepAnchor) {
    const j = this.get(id);
    if (j) {
      if (j.status === 'running') return j;
      j.status = 'queued'; j.progress = 0; j.hidden = false; j.finishedAt = null;
      // from History: the switch as the job started out. Start on a completed job kept in the
      // queue keeps the switch as it was set since it finished (keepAnchor)
      if (!keepAnchor) { j.anchor = null; j.anchorAtStart = this.anchorDefault(j.id); }
      this.jobs.splice(this.jobs.indexOf(j), 1);
      this.jobs.push(j);
      this.flush();
      return j;
    }
    let pkg;
    try { pkg = this.pkg(id); } catch (e) { throw Object.assign(new Error('This job\'s files were removed (kept ' + KEEP_DAYS + ' days). Send it again from Pathline.'), { code: 404 }); }
    return this.add(pkg, [], 'history');
  }

  // Finished jobs kept in the queue: the last KEEP_DONE of those out of sight, and of those shown,
  // counted apart (the hidden ones counted against the shown, so each new run pushed out a job
  // still on the screen). A stopped job stays until Remove or Start: it didn't do its work.
  prune() {
    const cap = (list) => { for (const j of list.slice(0, Math.max(0, list.length - KEEP_DONE))) this.jobs.splice(this.jobs.indexOf(j), 1); };
    cap(this.jobs.filter((j) => (j.status === 'done' || j.status === 'stopped') && j.hidden));
    cap(this.jobs.filter((j) => j.status === 'done' && !j.hidden));
  }

  // Old jobs' folders (the package and its files, up to 7 MB a job) were never deleted: 69 on
  // Ruby, 167 MB, after two weeks. A folder is kept while something still needs it: a job in the
  // queue (any state), a run the head drawing learns from (data/runs), or a History entry from
  // the last KEEP_DAYS days (Run again). Older History entries keep their line, without Run
  // again (gone: true). Returns { removed, bytes }.
  cleanup(opts = {}) {
    const days = opts.days || KEEP_DAYS;
    const cutoff = Date.now() - days * 864e5;
    const keep = new Set(this.jobs.map((j) => j.id));
    try { for (const f of fs.readdirSync(path.join(this.dir, 'runs'))) { const m = f.match(/^(J\d+)-/); if (m) keep.add(m[1]); } } catch (e) { /* no runs yet */ }
    for (const h of this.history.slice(0, KEEP_HISTORY)) if (Date.parse(h.finishedAt || h.startedAt || 0) >= cutoff) keep.add(h.id);
    let removed = 0, bytes = 0;
    let dirs = [];
    try { dirs = fs.readdirSync(this.jobsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch (e) { return { removed, bytes }; }
    for (const id of dirs) {
      if (keep.has(id)) continue;
      const dir = this.jobDir(id);
      try {
        for (const f of fs.readdirSync(dir)) { try { bytes += fs.statSync(path.join(dir, f)).size; } catch (e) { /* gone */ } }
        fs.rmSync(dir, { recursive: true, force: true });
        removed++;
      } catch (e) { /* in use: next time */ }
    }
    let marked = false;
    for (const h of this.history) if (!h.gone && !keep.has(h.id) && !fs.existsSync(this.jobDir(h.id))) { h.gone = true; marked = true; }
    if (marked || removed) this.flush();
    return { removed, bytes };
  }
}

module.exports = Store;
