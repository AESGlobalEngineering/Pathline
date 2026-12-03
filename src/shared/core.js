/*
 * Shared core: colour index, geometry helpers, the job time estimator and the
 * simulation timeline. Loaded by the main process (require) and by the pages
 * (<script>, exposed as window.CC), so both sides compute identical numbers.
 *
 * Units: millimetres and seconds. Job coordinates have their origin at the top
 * left of the bed with Y pointing down, matching what the screen shows.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CC = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------- colours
  const ACI_NAMES = { 1: 'Red', 2: 'Yellow', 3: 'Green', 4: 'Cyan', 5: 'Blue', 6: 'Magenta', 7: 'White / black', 8: 'Grey', 9: 'Light grey' };
  const ACI_BASE = { 1: '#FF0000', 2: '#FFFF00', 3: '#00FF00', 4: '#00FFFF', 5: '#0000FF', 6: '#FF00FF', 7: '#000000', 8: '#808080', 9: '#C0C0C0' };

  // AutoCAD Color Index 10-249 is a hue wheel in 24 steps with 5 shades in
  // full and half saturation; 250-255 are greys.
  const ACI_HEX = (() => {
    const out = { 0: '#000000', ...ACI_BASE };
    const hsv = (h, s, v) => {
      const f = (n) => {
        const k = (n + h / 60) % 6;
        return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
      };
      return [f(5), f(3), f(1)].map((c) => Math.round(c * 255));
    };
    const shades = [1, 0.8, 0.6, 0.5, 0.3];
    for (let i = 10; i <= 249; i++) {
      const h = Math.floor((i - 10) / 10) * 15;
      const j = (i - 10) % 10;
      const rgb = hsv(h, j % 2 ? 0.5 : 1, shades[Math.floor(j / 2)]);
      out[i] = '#' + rgb.map((c) => c.toString(16).padStart(2, '0')).join('').toUpperCase();
    }
    [0x33, 0x5b, 0x84, 0xad, 0xd6, 0xff].forEach((g, k) => {
      const h = g.toString(16).padStart(2, '0').toUpperCase();
      out[250 + k] = '#' + h + h + h;
    });
    return out;
  })();

  const aciHex = (n) => ACI_HEX[n] || '#5B6370';
  const aciName = (n) => ACI_NAMES[n] || 'ACI ' + n;
  const aciFg = (n) => ([2, 3, 4, 9].includes(n) ? '#15181E' : '#FFFFFF');
  // How a colour is drawn on the white canvas (ACI 7 is "white on dark, black on light").
  const aciStroke = (n) => (n === 7 ? '#15181E' : n === 2 ? '#C9B800' : n === 4 ? '#00B7C2' : aciHex(n));

  const hexToRgb = (h) => {
    const s = String(h).replace('#', '');
    const v = s.length === 3 ? s.split('').map((c) => c + c).join('') : s;
    const n = parseInt(v.slice(0, 6), 16);
    return Number.isNaN(n) ? [0, 0, 0] : [n >> 16, (n >> 8) & 255, n & 255];
  };

  // Map an RGB colour from an SVG/PDF to the closest colour index, preferring
  // the nine standard ones the process list works with.
  function rgbToAci(rgb) {
    const [r, g, b] = Array.isArray(rgb) ? rgb : hexToRgb(rgb);
    const dist = (n) => {
      const [R, G, B] = hexToRgb(ACI_HEX[n]);
      return (R - r) ** 2 + (G - g) ** 2 + (B - b) ** 2;
    };
    let best = 7, bd = Infinity;
    for (let n = 1; n <= 9; n++) {
      const d = dist(n);
      if (d < bd) { bd = d; best = n; }
    }
    if (bd < 40 * 40 * 3) return best;
    for (let n = 10; n <= 255; n++) {
      const d = dist(n);
      if (d < bd) { bd = d; best = n; }
    }
    return best;
  }

  // ---------------------------------------------------------------- ids
  let idSeq = 0;
  const uid = (p) => (p || 'x') + Date.now().toString(36) + (idSeq++).toString(36) + Math.random().toString(36).slice(2, 6);

  // ---------------------------------------------------------------- geometry
  // An entity holds one or more polylines: { paths: [{ p: [[x, y], ...], c: closed }] }
  const EMPTY_BOX = () => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
  function growBox(b, x, y) {
    if (x < b.x0) b.x0 = x;
    if (y < b.y0) b.y0 = y;
    if (x > b.x1) b.x1 = x;
    if (y > b.y1) b.y1 = y;
    return b;
  }
  function entityBox(e, b) {
    b = b || EMPTY_BOX();
    for (const path of e.paths || []) for (const pt of path.p) growBox(b, pt[0], pt[1]);
    return b;
  }
  function boxOf(entities) {
    const b = EMPTY_BOX();
    for (const e of entities) entityBox(e, b);
    return b;
  }
  const boxValid = (b) => b && Number.isFinite(b.x0) && b.x1 >= b.x0;
  const boxW = (b) => (boxValid(b) ? b.x1 - b.x0 : 0);
  const boxH = (b) => (boxValid(b) ? b.y1 - b.y0 : 0);

  function mapEntity(e, fn) {
    return { ...e, paths: e.paths.map((path) => ({ ...path, p: path.p.map(fn) })) };
  }
  const translate = (e, dx, dy) => mapEntity(e, ([x, y]) => [x + dx, y + dy]);
  function scaleAbout(e, sx, sy, cx, cy) {
    return mapEntity(e, ([x, y]) => [cx + (x - cx) * sx, cy + (y - cy) * sy]);
  }
  function rotateAbout(e, deg, cx, cy) {
    const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    return mapEntity(e, ([x, y]) => [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c]);
  }

  function polyLen(p, closed) {
    let L = 0;
    for (let i = 1; i < p.length; i++) L += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
    if (closed && p.length > 2) L += Math.hypot(p[0][0] - p[p.length - 1][0], p[0][1] - p[p.length - 1][1]);
    return L;
  }
  function polyArea(p) {
    let a = 0;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j][0] + p[i][0]) * (p[j][1] - p[i][1]);
    return a / 2;
  }
  function pointInPoly(x, y, p) {
    let inside = false;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      const xi = p[i][0], yi = p[i][1], xj = p[j][0], yj = p[j][1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function distToSeg(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const L = dx * dx + dy * dy;
    let t = L ? ((px - ax) * dx + (py - ay) * dy) / L : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }
  // Distance from a point to the nearest stroke of an entity (for click hit testing).
  function distToEntity(e, x, y) {
    let d = Infinity;
    for (const path of e.paths) {
      const p = path.p;
      for (let i = 1; i < p.length; i++) d = Math.min(d, distToSeg(x, y, p[i - 1][0], p[i - 1][1], p[i][0], p[i][1]));
      if (path.c && p.length > 2) d = Math.min(d, distToSeg(x, y, p[p.length - 1][0], p[p.length - 1][1], p[0][0], p[0][1]));
      if (path.c && p.length > 2 && pointInPoly(x, y, p)) d = Math.min(d, 0.0001 + d * 0.5);
    }
    return d;
  }

  function isClosedPts(p, tol) {
    if (p.length < 3) return false;
    const a = p[0], b = p[p.length - 1];
    return Math.hypot(a[0] - b[0], a[1] - b[1]) <= (tol || 0.01);
  }
  // Drop consecutive duplicate points and a duplicated closing point.
  function cleanPath(p, closed) {
    const out = [];
    for (const pt of p) {
      const last = out[out.length - 1];
      if (!last || Math.abs(last[0] - pt[0]) > 1e-6 || Math.abs(last[1] - pt[1]) > 1e-6) out.push([pt[0], pt[1]]);
    }
    if (closed && out.length > 2 && isClosedPts(out, 1e-6)) out.pop();
    return out;
  }

  // Shape builders used by the drawing tools.
  const shapes = {
    rect(x, y, w, h, r) {
      r = Math.max(0, Math.min(r || 0, Math.abs(w) / 2, Math.abs(h) / 2));
      if (!r) return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
      const pts = [];
      const arc = (cx, cy, a0) => {
        for (let i = 0; i <= 8; i++) {
          const a = a0 + (i / 8) * (Math.PI / 2);
          pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
        }
      };
      arc(x + w - r, y + r, -Math.PI / 2);
      arc(x + w - r, y + h - r, 0);
      arc(x + r, y + h - r, Math.PI / 2);
      arc(x + r, y + r, Math.PI);
      return pts;
    },
    ellipse(cx, cy, rx, ry) {
      const n = Math.max(24, Math.min(256, Math.round((Math.abs(rx) + Math.abs(ry)) * 1.5)));
      const pts = [];
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
      }
      return pts;
    },
    polygon(cx, cy, r, sides, rot) {
      const pts = [];
      for (let i = 0; i < sides; i++) {
        const a = (rot || -Math.PI / 2) + (i / sides) * Math.PI * 2;
        pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
      }
      return pts;
    },
    // Registration dot (as drawn on print-and-cut sheets).
    dot(cx, cy, d) {
      return shapes.ellipse(cx, cy, d / 2, d / 2);
    }
  };

  // ---------------------------------------------------------------- process ordering
  const PLOT_TOOL_ORDER = ['Pen', 'V-cut', 'Crease', 'Drag knife', 'Knife'];
  function toolRank(tool) {
    const t = String(tool || '');
    const i = PLOT_TOOL_ORDER.findIndex((k) => t.includes(k));
    return i < 0 ? 99 : i;
  }
  const toolSlot = (tool) => (String(tool || '').match(/T\d+/) || ['T?'])[0];

  // The tool heads a plotter process can use: the machine's own heads (slot
  // and tool, as read from it), else the standard four. toolFor gives the
  // machine's head in the same slot as a process's tool (or the tool as is).
  const STD_TOOLS = ['T1 · Knife', 'T2 · V-cut 45°', 'T3 · Crease wheel', 'T4 · Pen'];
  function toolOptions(machine, current) {
    const heads = ((machine && machine.info && machine.info.heads) || []).filter((h) => h && h.slot);
    const list = heads.length ? heads.map((h) => h.slot + ' · ' + (h.tool || 'Tool')) : STD_TOOLS.slice();
    if (current && !list.some((o) => toolSlot(o) === toolSlot(current))) list.push(current);
    return list;
  }
  const toolFor = (machine, tool) => toolOptions(machine, tool).find((o) => toolSlot(o) === toolSlot(tool)) || tool;
  // A material is offered on a machine when it has that machine's type and
  // the machine hasn't been taken off it (mat.off: machine ids)
  const matOnMachine = (mat, machine) => !!mat && !!machine && (mat.m || []).includes(machine.type) && !(mat.off || []).includes(machine.id);

  // Frame: the job's box traced from its top-right corner down, left, up and
  // right (path), at the machine's travel speed (the controller's own frame
  // speed is slow on a plotter). PROTOCOL.md /frame.
  function frameArgs(b, machine) {
    const info = (machine && machine.info) || {};
    const d = DEFAULTS[machine && machine.type === 'plotter' ? 'plotter' : 'laser'] || {};
    const speed = Number(info.travelSpeed) || Number(info.speed) || d.speed || 1000;
    return { box: [b.x0, b.y0, b.x1, b.y1], path: [[b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1], [b.x0, b.y0], [b.x1, b.y0]], speed };
  }

  // The machine's origin corner (tl, tr, bl, br): where the head starts and
  // parks. Set in Machine setup (machine.origin), which wins over what the
  // controller reports (info.origin, refreshed from it): Pathline Run reports
  // top left whatever the controller's own origin is.
  const ORIGINS = ['tl', 'tr', 'bl', 'br'];
  const originOf = (machine) => {
    const o = machine && (ORIGINS.includes(machine.origin) ? machine.origin : machine.info && machine.info.origin);
    return ORIGINS.includes(o) ? o : 'tl';
  };

  // ---------------------------------------------------------------- punch (plotter)
  // A plotter process can punch instead of cutting (mode 'punch'): the punch
  // head strikes along each line every punchSpace mm, or with centre punch on,
  // once at the centre of each closed shape.
  const PUNCH_SPACE = 5;
  // a process punches when set to, or when its tool head is a punch (by the
  // machine's name for that slot when the machine is given): a punch can't cut
  const isPunch = (p, machine) => !!p && (p.mode === 'punch' || /punch/i.test(machine ? toolFor(machine, p.tool) : p.tool || ''));
  const punchHead = (p, machine) => !!p && /punch/i.test(machine ? toolFor(machine, p.tool) : p.tool || '');
  const punchSpaceOf = (p) => Math.max(0.5, Number(p && p.punchSpace) || PUNCH_SPACE);
  // Where a punch process strikes on one path, in order. A closed line is
  // divided evenly, so there's no double hit where it starts and ends; an open
  // line is struck at both ends. Centre punch: the middle of a closed shape's
  // box (an open line is still struck along its length).
  function punchPoints(path, proc) {
    const p = path && path.p;
    if (!p || !p.length) return [];
    if (proc && proc.centre && path.c && p.length > 2) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y] of p) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      return [[(x0 + x1) / 2, (y0 + y1) / 2]];
    }
    const pts = path.c ? p.concat([p[0]]) : p;
    let L = 0;
    for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (L < 1e-9) return [p[0].slice()];
    const sp = punchSpaceOf(proc);
    const n = path.c ? Math.max(1, Math.round(L / sp)) : Math.max(1, Math.ceil(L / sp - 1e-9));
    const count = path.c ? n : n + 1;
    const step = L / n;
    const out = [];
    let seg = 1, before = 0;
    for (let k = 0; k < count; k++) {
      const want = k * step;
      while (seg < pts.length - 1 && before + Math.hypot(pts[seg][0] - pts[seg - 1][0], pts[seg][1] - pts[seg - 1][1]) < want - 1e-9) {
        before += Math.hypot(pts[seg][0] - pts[seg - 1][0], pts[seg][1] - pts[seg - 1][1]);
        seg++;
      }
      const a = pts[seg - 1], b = pts[seg];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const f = l > 0 ? Math.max(0, Math.min(1, (want - before) / l)) : 0;
      out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
    }
    return out;
  }
  // Laser jobs engrave first, then mark, then cut (so parts don't move before
  // they're engraved); plotter jobs run marking tools first and through-cuts last.
  // With the "By process" cut order they run in the job's own process order.
  // (Fastest may pick another order: the estimate returns it as procOrder.)
  function processOrder(job, isLaser) {
    const idx = job.processes.map((_, i) => i).filter((i) => job.processes[i].out !== false && !isRegProc(job.processes[i]));
    if (cutOrderOf(job).order === 'process') return idx;
    const rank = (p) => (isLaser ? ({ Engrave: 0, Mark: 1, Cut: 2 }[p.proc] ?? 3) : toolRank(p.tool));
    return idx.sort((a, b) => rank(job.processes[a]) - rank(job.processes[b]) || a - b);
  }
  // A process whose colours mark registration marks for the camera (not cut).
  const REG_PROC = 'Registration mark';
  // ('Reg mark' is the name older job files use)
  const isRegProc = (p) => !!p && (p.proc === REG_PROC || p.proc === 'Reg mark');
  // Which process an entity belongs to, through its colour index.
  function processOfAci(job, aci) {
    return job.processes.findIndex((p) => (p.aci || []).includes(aci));
  }

  // ---------------------------------------------------------------- motion model
  // Time to cover distance L starting at v0 and ending at v1, cruising at most
  // at v, with acceleration a (trapezoidal profile).
  function segTime(L, v0, v1, v, a) {
    if (L <= 0) return 0;
    if (!(a > 0)) return L / v;
    const da = Math.max(0, (v * v - v0 * v0) / (2 * a));
    const dd = Math.max(0, (v * v - v1 * v1) / (2 * a));
    if (da + dd <= L) return (v - v0) / a + (v - v1) / a + (L - da - dd) / v;
    // never reaches cruise speed: peak speed vp
    const vp = Math.sqrt(Math.max(v0 * v0, v1 * v1, (2 * a * L + v0 * v0 + v1 * v1) / 2));
    return Math.max(0, (vp - v0) / a) + Math.max(0, (vp - v1) / a);
  }
  // How a Trotec really moves along a cut (Pathline Run's measured model,
  // run/src/ctrl/trotec/compile.js cutProfile + runTime and arcs.js fitArcs;
  // Run's estimate is within ≈ 1 % of Ruby's real runs, where Prepare's
  // segment-by-segment time at the travel acc ran ≈ 10 % long):
  //  - it holds the set speed on straight lines and speeds up and slows down
  //    at 2000 mm/s² (not the 352 mm/s² GET /machine sends, which is travel);
  //  - Run sends radii (chains of short segments on one circle) as true
  //    arcs, taken at up to √(1000 · r) mm/s;
  //  - at a corner turning by φ the speed is √(20 · c / (1 − c)), c = cos(φ/2)
  //    (20: the Standard planner's vector setting);
  //  - it stops at each end of a cut;
  //  - travel between cuts accelerates about 4× harder than the planner's
  //    travel setting (GET /machine travelAcc) and each move costs 0.03 s
  //    more (stopping, the beam off and on): Run's travelTiming, fitted on 18 runs.
  // A machine may send its own (info.cutModel).
  const TROTEC_CUT = { acc: 2000, arc: 1000, corner: 20, travelAccScale: 4, moveExtra: 0.03 };
  function cutModelOf(machine) {
    const info = (machine && machine.info) || {};
    const own = info.cutModel;
    if (own && typeof own === 'object' && Number(own.acc) > 0) return { ...TROTEC_CUT, ...own };
    return machine && /trotec/i.test(machine.ctrl || info.ctrl || '') ? TROTEC_CUT : null;
  }
  // Stretches of a polyline that lie on one circle, as arcs (Run's arcs.js):
  // [{ to }] straight segments and [{ to, c, r, sweep }] arcs after pts[0]
  const ARC_LIMITS = { tol: 0.01, sag: 0.1, turn: (16 * Math.PI) / 180, minSegs: 3, maxR: 1000, minR: 0.05, maxSweep: Math.PI };
  function circle3(a, b, c) {
    const bx = b[0] - a[0], by = b[1] - a[1], cx = c[0] - a[0], cy = c[1] - a[1];
    const d = 2 * (bx * cy - by * cx);
    if (Math.abs(d) < 1e-12) return null;
    const b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
    const ux = (cy * b2 - by * c2) / d, uy = (bx * c2 - cx * b2) / d;
    return { c: [a[0] + ux, a[1] + uy], r: Math.hypot(ux, uy) };
  }
  const turnAngle = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  function fitArcs(pts) {
    const L = ARC_LIMITS;
    const p = [];
    for (const q of pts) if (!p.length || Math.hypot(q[0] - p[p.length - 1][0], q[1] - p[p.length - 1][1]) > 1e-6) p.push(q);
    const n = p.length;
    const turn = new Float64Array(n);
    for (let k = 1; k < n - 1; k++) turn[k] = turnAngle(p[k][0] - p[k - 1][0], p[k][1] - p[k - 1][1], p[k + 1][0] - p[k][0], p[k + 1][1] - p[k][1]);
    const arcOf = (i, j) => {
      if (j - i < L.minSegs) return null;
      const sg = Math.sign(turn[i + 1]);
      if (!sg) return null;
      for (let k = i + 1; k < j; k++) if (Math.sign(turn[k]) !== sg || Math.abs(turn[k]) > L.turn) return null;
      const C = circle3(p[i], p[(i + j) >> 1], p[j]);
      if (!C || C.r > L.maxR || C.r < L.minR) return null;
      let sweep = 0;
      for (let k = i; k <= j; k++) {
        if (Math.abs(Math.hypot(p[k][0] - C.c[0], p[k][1] - C.c[1]) - C.r) > L.tol) return null;
        if (k === j) break;
        const chord = Math.hypot(p[k + 1][0] - p[k][0], p[k + 1][1] - p[k][1]);
        if (chord > 2 * C.r || C.r - Math.sqrt(C.r * C.r - (chord * chord) / 4) > L.sag) return null;
        const a = turnAngle(p[k][0] - C.c[0], p[k][1] - C.c[1], p[k + 1][0] - C.c[0], p[k + 1][1] - C.c[1]);
        if (Math.sign(a) !== sg) return null;
        sweep += a;
      }
      if (Math.abs(sweep) > L.maxSweep + 1e-9) return null;
      return { to: p[j], c: C.c, r: C.r, sweep };
    };
    const out = [];
    let i = 0;
    while (i < n - 1) {
      let best = null, bj = i;
      for (let j = i + L.minSegs; j < n; j++) {
        const a = arcOf(i, j);
        if (!a) break;
        best = a; bj = j;
      }
      if (best) { out.push(best); i = bj; } else { out.push({ to: p[i + 1] }); i++; }
    }
    return out;
  }
  // Seconds to cut the polyline p (closed: back to its start) at speed v with a measured model
  function cutModelTime(p, closed, v, prof) {
    const pts = closed && p.length > 2 ? p.concat([p[0]]) : p;
    if (pts.length < 2) return 0;
    const pc = [];
    let at = pts[0];
    for (const m of fitArcs(pts)) {
      if (m.c) {
        const L = Math.abs(m.sweep) * m.r;
        const a0 = Math.atan2(at[1] - m.c[1], at[0] - m.c[0]), sg = Math.sign(m.sweep);
        if (L > 1e-6) pc.push({ L, cap: Math.min(v, Math.sqrt(prof.arc * m.r)), d0: a0 + (sg * Math.PI) / 2, d1: a0 + m.sweep + (sg * Math.PI) / 2 });
      } else {
        const L = Math.hypot(m.to[0] - at[0], m.to[1] - at[1]);
        if (L > 1e-6) { const d = Math.atan2(m.to[1] - at[1], m.to[0] - at[0]); pc.push({ L, cap: v, d0: d, d1: d }); }
      }
      at = m.to;
    }
    if (!pc.length) return 0;
    const vj = new Array(pc.length + 1).fill(0);
    for (let i = 1; i < pc.length; i++) {
      let th = Math.abs(pc[i].d0 - pc[i - 1].d1) % (2 * Math.PI);
      if (th > Math.PI) th = 2 * Math.PI - th;
      const c = Math.cos(th / 2);
      const lim = th < 1e-3 ? Infinity : c <= 1e-4 ? 0 : c >= 0.9999 ? Infinity : Math.sqrt((prof.corner * c) / (1 - c));
      vj[i] = Math.min(pc[i].cap, pc[i - 1].cap, lim);
    }
    for (let i = 0; i < pc.length; i++) vj[i + 1] = Math.min(vj[i + 1], Math.sqrt(vj[i] * vj[i] + 2 * prof.acc * pc[i].L));
    for (let i = pc.length - 1; i >= 0; i--) vj[i] = Math.min(vj[i], Math.sqrt(vj[i + 1] * vj[i + 1] + 2 * prof.acc * pc[i].L));
    let t = 0;
    for (let i = 0; i < pc.length; i++) {
      const u0 = vj[i], u1 = vj[i + 1], L = pc[i].L, a = prof.acc;
      const peak = Math.max(1e-6, Math.min(pc[i].cap, Math.sqrt((2 * a * L + u0 * u0 + u1 * u1) / 2)));
      const s1 = (peak * peak - u0 * u0) / (2 * a), s2 = (peak * peak - u1 * u1) / (2 * a);
      t += (peak - u0) / a + (peak - u1) / a + Math.max(0, L - s1 - s2) / peak;
    }
    return t;
  }

  const JUNCTION_DEV = 0.05; // mm, how far the head may round a corner at speed

  // Time to follow a polyline at feed speed v with acceleration a, slowing
  // at corners (grbl-style junction deviation) and stopping at both ends.
  function polyTime(p, closed, v, a) {
    const pts = closed && p.length > 2 ? p.concat([p[0]]) : p;
    const n = pts.length - 1;
    if (n < 1) return 0;
    const L = [], U = [];
    for (let i = 0; i < n; i++) {
      const dx = pts[i + 1][0] - pts[i][0], dy = pts[i + 1][1] - pts[i][1];
      const l = Math.hypot(dx, dy);
      L.push(l);
      U.push(l > 0 ? [dx / l, dy / l] : [0, 0]);
    }
    // max speed at each junction
    const vj = new Array(n + 1).fill(0);
    for (let i = 1; i < n; i++) {
      const cos = -(U[i - 1][0] * U[i][0] + U[i - 1][1] * U[i][1]);
      if (cos < -0.999999) vj[i] = v;
      else if (cos > 0.999999) vj[i] = 0;
      else {
        const s = Math.sqrt(0.5 * (1 - cos));
        vj[i] = Math.min(v, Math.sqrt((a * JUNCTION_DEV * s) / (1 - s)));
      }
    }
    // forward / backward passes so every segment's speed change is reachable
    for (let i = 1; i <= n; i++) vj[i] = Math.min(vj[i], Math.sqrt(vj[i - 1] ** 2 + 2 * a * L[i - 1]));
    for (let i = n - 1; i >= 0; i--) vj[i] = Math.min(vj[i], Math.sqrt(vj[i + 1] ** 2 + 2 * a * L[i]));
    let t = 0;
    for (let i = 0; i < n; i++) t += segTime(L[i], vj[i], vj[i + 1], v, a);
    return t;
  }
  // Rest-to-rest move of distance d with top speed v, acceleration a and jerk
  // j (S-curve: the acceleration itself builds up at most j mm/s³). Short
  // moves never reach a or v and take (32 d / j)^⅓, whatever the top speed:
  // on the Trotec (700 mm/s, 500 mm/s², 5000 mm/s³, Ruby's Standard) a 7 mm
  // hop takes 0.35 s, which is what the machine does.
  function jerkTime(d, v, a, j) {
    if (d <= 0) return 0;
    let tj = a / j;
    // the top speed is reached before full acceleration: a lower peak acceleration
    if (v < a * tj) { a = Math.sqrt(v * j); tj = a / j; }
    const ta = v / a - tj; // time at full acceleration while speeding up (≥ 0)
    const tAcc = 2 * tj + ta; // speeding up from rest to v
    const dMin = v * tAcc; // speeding up and slowing down again
    if (d >= dMin) return 2 * tAcc + (d - dMin) / v;
    // never reaches v; does it reach full acceleration?
    const t1 = Math.cbrt(d / (2 * j));
    if (j * t1 <= a) return 4 * t1;
    const tc = (-3 * tj + Math.sqrt(tj * tj + (4 * d) / a)) / 2;
    return 2 * (tc + 2 * tj);
  }
  // A travel move from rest to rest; with j (jerk) the S-curve, otherwise trapezoidal.
  const travelTime = (d, v, a, j) => (j > 0 && a > 0 ? jerkTime(d, v, a, j) : segTime(d, 0, 0, v, a));

  // Raster engraving: for each scan line, the head sweeps from the leftmost to
  // the rightmost crossing (plus overscan to accelerate) — even-odd fill for
  // closed shapes, a thin band for open ones.
  function rasterSpans(paths, dpi, base) {
    const step = 25.4 / Math.max(1, dpi);
    const edges = [];
    let y0 = Infinity, y1 = -Infinity;
    for (const path of paths) {
      const p = path.p;
      const n = p.length;
      const m = path.c ? n : n - 1;
      for (let i = 0; i < m; i++) {
        const a = p[i], b = p[(i + 1) % n];
        edges.push([a[0], a[1], b[0], b[1], path.c]);
        y0 = Math.min(y0, a[1], b[1]);
        y1 = Math.max(y1, a[1], b[1]);
      }
    }
    const rows = [];
    if (!edges.length) return { rows, step };
    // line up the scan lines on a shared grid (so separate shapes can share them)
    if (base !== undefined) y0 = base + Math.floor((y0 - base) / step) * step;
    // bucket edges by row for speed
    const nRows = Math.max(1, Math.ceil((y1 - y0) / step));
    const buckets = Array.from({ length: nRows + 1 }, () => []);
    edges.forEach((e, k) => {
      const lo = Math.max(0, Math.floor((Math.min(e[1], e[3]) - y0) / step));
      const hi = Math.min(nRows, Math.ceil((Math.max(e[1], e[3]) - y0) / step));
      for (let r = lo; r <= hi; r++) buckets[r].push(k);
    });
    for (let r = 0; r <= nRows; r++) {
      const y = y0 + r * step + step / 2;
      if (y > y1) break;
      let xmin = Infinity, xmax = -Infinity;
      for (const k of buckets[r]) {
        const [ax, ay, bx, by, closed] = edges[k];
        if ((ay > y) === (by > y)) {
          if (!closed && Math.abs(ay - y) <= step && Math.abs(by - y) <= step) {
            xmin = Math.min(xmin, ax, bx);
            xmax = Math.max(xmax, ax, bx);
          }
          continue;
        }
        const x = ax + ((y - ay) / (by - ay)) * (bx - ax);
        if (x < xmin) xmin = x;
        if (x > xmax) xmax = x;
      }
      if (xmax >= xmin) rows.push([y, xmin, xmax]);
    }
    return { rows, step };
  }

  // Scan settings of an engrave process:
  //   dir: 'down' (top down, the default) · 'up' (bottom up) · 'fastest' (whichever end is nearer)
  //   uni: true scans every line left to right only (one way), false both ways
  // (older jobs kept the direction as adv.Direction 'Top down' / 'Bottom up')
  const ENGRAVE_DIRS = ['down', 'up', 'fastest'];
  // engrave resolutions offered (DPI)
  const DPI_STEPS = [100, 300, 500, 1000];
  function engraveScan(proc) {
    const legacy = proc && proc.adv && ({ 'Top down': 'down', 'Bottom up': 'up' })[proc.adv.Direction];
    const dir = proc && ENGRAVE_DIRS.includes(proc.dir) ? proc.dir : legacy || 'down';
    return { dir, uni: !!(proc && proc.uni) };
  }
  // Time to engrave one scan line: the sweep, accelerating into and out of it,
  // and on one-way scans the return stroke to the start of the next line.
  function lineTime(x0, x1, speed, acc, uni, vTravel) {
    const t = (x1 - x0) / speed + (2 * speed) / acc;
    return uni ? t + travelTime(x1 - x0 + (speed * speed) / acc, Math.max(speed, vTravel || speed), acc) : t;
  }

  // How a controller really engraves, measured, when known. A Trotec (Ruby,
  // Q500; Pathline Run 0.7.13's PREPARE-ESTIMATE-FINDINGS, 1.6 % rms per
  // island over 34 steps, 100–600 mm/s, both directions):
  //  - lines are 25.4/DPI apart rounded down to its 6 µm steps (0.048 mm at 500 DPI);
  //  - every line sweeps the whole island's box width plus 10 mm each side;
  //  - each line costs a near-constant turnaround, 0.0770 s + 4.58e-5·v;
  //  - the sweep runs ≈ 4.5 % quicker than the set speed (× 0.955);
  //  - 0.32 s per island.
  // Its `acc` from GET /machine is for travel only; a line's turnaround and
  // overscan don't come from it. A machine may send its own (info.raster).
  // null: lines timed from acc (lineTime), each line over its own artwork.
  // Since Pathline Run 0.7.19 (v: 2, the model Run times jobs by and draws the
  // head with; 65 steps of 8 jobs, 3.3 % rms a step): only lines with
  // artwork on them are engraved; each sweeps the island's box plus the
  // overscan at the set speed, then turns in max(0.01, turn0 + turnPerV·v −
  // short/v) + narrow·max(0, wide − w) + pitchK·p/(1 + p/pitchS) s; the step
  // as a whole is `step` s off that (at least half). A machine sends its own
  // (GET /machine raster, with timeScale.engrave learnt from its jobs).
  const TROTEC_RASTER = { v: 2, grid: 0.006, over: 10, turn0: 0.0782, turnPerV: 2.295e-5, short: 3.43, narrow: 0.000288, wide: 50, pitchK: 0.261, pitchS: 0.15, step: -0.31, src: 'Trotec Q500, Pathline Run 0.7.19' };
  function rasterModelOf(machine) {
    const info = (machine && machine.info) || {};
    const own = info.raster;
    const ts = Number(info.timeScale && info.timeScale.engrave);
    const scale = ts >= 0.6 && ts <= 1.6 ? ts : 1;
    if (own && typeof own === 'object' && Number(own.over) >= 0 && Number(own.v) !== 2 && Number(own.turn) >= 0) return { grid: 0.006, sweep: 1, island: 0, turnPerV: 0, ...own, v: 1 };
    if (own && typeof own === 'object' && Number(own.v) === 2) return { ...TROTEC_RASTER, ...own, scale };
    return machine && /trotec/i.test(machine.ctrl || info.ctrl || '') ? { ...TROTEC_RASTER, scale } : null;
  }
  // line spacing a model really engraves at, mm
  const rasterPitch = (model, dpi) => {
    const p = 25.4 / Math.max(1, dpi);
    return model && model.grid > 0 ? Math.max(model.grid, Math.floor(p / model.grid + 1e-9) * model.grid) : p;
  };
  // seconds to engrave the art box `b` as one island with a measured model
  // inked: lines with artwork at the model's spacing (all lines in the box when not given)
  function rasterModelTime(model, b, dpi, speed, uni, vTravel, acc, inked) {
    const p = rasterPitch(model, dpi);
    const lines = Math.max(1, inked > 0 ? Math.round(inked) : Math.round((b.y1 - b.y0) / p));
    const W = b.x1 - b.x0 + 2 * model.over;
    if (model.v === 2) {
      const E = model;
      const turn = Math.max(0.01, E.turn0 + E.turnPerV * speed - E.short / speed) + E.narrow * Math.max(0, E.wide - W) + (E.pitchK * p) / (1 + p / E.pitchS);
      const perLine = W / speed + turn;
      const k = Number(E.scale) > 0 ? Number(E.scale) : 1;
      let t = k * Math.max(0.5 * lines * perLine, lines * perLine + E.step);
      // one way (Run's fit was on both-ways jobs): the return across the sweep on every line
      if (uni) t += lines * travelTime(W, Math.max(speed, vTravel || speed), acc);
      return { t, lines, p };
    }
    let t = lines * ((model.sweep * W) / speed + model.turn + model.turnPerV * speed) + model.island;
    // one way hasn't been measured: the return stroke across the sweep, as before
    if (uni) t += lines * travelTime(W, Math.max(speed, vTravel || speed), acc);
    return { t, lines, p };
  }

  // Split an engraving into islands: shapes whose outlines are within `gap` mm
  // of each other are engraved together, separate groups on their own. Each
  // island gets its own scan lines, time and box (in original drawing order).
  function rasterIslands(ents, dpi, speed, acc, withYs, gap, uni, vTravel, model) {
    gap = gap === undefined ? 2 : gap;
    const boxes = ents.map((e) => entityBox(e));
    const parent = ents.map((_, i) => i);
    const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    // sort by left edge so only nearby boxes are compared
    const idx = ents.map((_, i) => i).sort((a, b) => boxes[a].x0 - boxes[b].x0);
    for (let s = 0; s < idx.length; s++) {
      const a = boxes[idx[s]];
      for (let u = s + 1; u < idx.length; u++) {
        const b = boxes[idx[u]];
        if (b.x0 > a.x1 + gap) break;
        if (b.y0 <= a.y1 + gap && b.y1 >= a.y0 - gap) {
          const ra = find(idx[s]), rb = find(idx[u]);
          if (ra !== rb) parent[rb] = ra;
        }
      }
    }
    const groups = new Map();
    ents.forEach((e, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(e); });
    const out = [];
    for (const list of groups.values()) {
      const paths = [];
      list.forEach((e) => e.paths.forEach((p) => paths.push(p)));
      const { rows, step } = rasterSpans(paths, dpi);
      if (!rows.length) continue;
      const b = EMPTY_BOX();
      rows.forEach(([y, x0, x1]) => { growBox(b, x0, y); growBox(b, x1, y); });
      // on: seconds the beam is on (the sweep across the artwork; the turn
      // round past each end, often most of a line's time, is with it off)
      let dur = 0, area = 0, on = 0;
      for (const [, x0, x1] of rows) {
        if (!model) dur += lineTime(x0, x1, speed, acc, uni, vTravel);
        area += (x1 - x0) * step;
        on += (x1 - x0) / speed;
      }
      if (model) {
        // the whole art box, every line, at the controller's real spacing
        const art = boxOf(list);
        const m = rasterModelTime(model, art, dpi, speed, uni, vTravel, acc, rows.length * step / rasterPitch(model, dpi));
        dur = m.t;
        on *= step / m.p;
      }
      // sampled scan-line heights so the simulation can follow gaps
      const every = Math.max(1, Math.ceil(rows.length / 240));
      const ys = withYs ? rows.filter((_, k) => k % every === 0).map((x) => x[0]) : undefined;
      out.push({ ents: list.map((e) => e.id), rows, step, b, dur, area, ys, on });
    }
    return out;
  }

  // Islands at the same height can instead share scan lines: one side-to-side
  // scan at engrave speed over each island and travel speed across the gaps
  // between them. For each set of islands that overlap in height, whichever
  // is quicker is used — the islands one by one, or the shared scan.
  function rasterBands(isl, ents, dpi, speed, acc, vTravel, withYs, uni, model) {
    if (isl.length < 2) return isl;
    const over = model ? model.over : (speed * speed) / (2 * acc);
    const vGap = Math.max(speed, vTravel || speed);
    const startOf = (r) => [r.rows[0][1] - over, r.rows[0][0]];
    const endOf = (r) => { const l = r.rows[r.rows.length - 1]; return [uni || r.rows.length % 2 ? l[2] + over : l[1] - over, l[0]]; };
    const order = new Map(isl.map((r, i) => [r, i]));
    const byId = new Map(ents.map((e) => [e.id, e]));
    const bands = [];
    for (const r of isl.slice().sort((a, b) => a.b.y0 - b.b.y0)) {
      const cur = bands[bands.length - 1];
      if (cur && r.b.y0 <= cur.y1) { cur.list.push(r); cur.y1 = Math.max(cur.y1, r.b.y1); } else bands.push({ list: [r], y1: r.b.y1 });
    }
    const out = [];
    for (const { list } of bands) {
      if (list.length < 2) { out.push(list[0]); continue; }
      // one by one: each island's scan plus the travel to the next (nearest first)
      const left = list.slice().sort((a, b) => a.b.x0 - b.b.x0);
      let p = endOf(left.shift()), apart = list.reduce((s, r) => s + r.dur, 0);
      while (left.length) {
        let bi = 0, bd = Infinity;
        left.forEach((r, i) => { const s = startOf(r), d = Math.hypot(s[0] - p[0], s[1] - p[1]); if (d < bd) { bd = d; bi = i; } });
        apart += travelTime(bd, vGap, acc);
        p = endOf(left.splice(bi, 1)[0]);
      }
      // shared: every island's spans on a common grid of scan lines
      const base = Math.min(...list.map((r) => r.b.y0)) - 1;
      const lines = new Map();
      let step = 0;
      for (const r of list) {
        const paths = [];
        r.ents.forEach((id) => { const e = byId.get(id); if (e) e.paths.forEach((q) => paths.push(q)); });
        const sp = rasterSpans(paths, dpi, base);
        step = sp.step;
        for (const [y, x0, x1] of sp.rows) {
          const k = Math.round((y - base) / sp.step);
          if (!lines.has(k)) lines.set(k, { y, spans: [] });
          lines.get(k).spans.push([x0, x1]);
        }
      }
      const rows = [];
      let dur = 0, on = 0;
      const art = model ? boxOf(list.flatMap((r) => r.ents.map((id) => byId.get(id)).filter(Boolean))) : null;
      for (const k of [...lines.keys()].sort((a, b) => a - b)) {
        const { y, spans } = lines.get(k);
        spans.sort((a, b) => a[0] - b[0]);
        let t = (2 * speed) / acc, x0 = spans[0][0], x1 = spans[0][1];
        const first = x0;
        for (let i = 1; i < spans.length; i++) {
          const [a, b] = spans[i];
          if (a <= x1) { x1 = Math.max(x1, b); continue; }
          t += (x1 - x0) / speed + segTime(a - x1, speed, speed, vGap, acc);
          on += (x1 - x0) / speed;
          x0 = a; x1 = b;
        }
        t += (x1 - x0) / speed;
        on += (x1 - x0) / speed;
        // one way: back across the whole line to its start
        if (uni) t += travelTime(x1 - first + 2 * over, vGap, acc);
        dur += t;
        rows.push([y, first, x1]);
      }
      // a measured controller sweeps the whole shared box on every line
      if (model) { const m = rasterModelTime(model, art, dpi, speed, uni, vTravel, acc, rows.length * step / rasterPitch(model, dpi)); dur = m.t; on *= step / m.p; }
      if (!rows.length || dur >= apart) { list.forEach((r) => out.push(r)); continue; }
      const b = EMPTY_BOX();
      rows.forEach(([y, a, c]) => { growBox(b, a, y); growBox(b, c, y); });
      const every = Math.max(1, Math.ceil(rows.length / 240));
      const unit = {
        ents: list.flatMap((r) => r.ents), rows, step, b, dur, on, area: list.reduce((s, r) => s + r.area, 0),
        ys: withYs ? rows.filter((_, k) => k % every === 0).map((x) => x[0]) : undefined, shared: list.length
      };
      order.set(unit, Math.min(...list.map((r) => order.get(r))));
      out.push(unit);
    }
    // keep the drawing order of the first island in each unit
    return out.sort((a, b) => order.get(a) - order.get(b));
  }

  // ---------------------------------------------------------------- nesting
  // Pack parts (their bounding boxes, plus spacing) into areas with MaxRects.
  // Several sort orders and placement rules are tried, optionally with parts
  // turned 90°; the result using the fewest areas, then the least material
  // (smallest used height on the last area), wins.
  //   parts: [{ id, w, h }] · area: { w, h } (inside the margin)
  //   opts: { spacing, rotate, maxAreas } (maxAreas 1 = a single sheet; parts that don't fit are left out)
  // Returns { placed: [{ id, area, x, y, rot }], unplaced: [ids], areas, used, util }.
  function nestRects(parts, area, opts) {
    const sp = Math.max(0, Number(opts.spacing) || 0);
    const maxAreas = opts.maxAreas || Infinity;
    // free rectangles are grown by the spacing so parts can touch the far edges
    const W = area.w + sp, H = area.h + sp;
    const fits = (r, w, h) => w <= r.w + 1e-9 && h <= r.h + 1e-9;
    const score = {
      bssf: (r, w, h) => [Math.min(r.w - w, r.h - h), Math.max(r.w - w, r.h - h)],
      bl: (r) => [r.y, r.x],
      baf: (r, w, h) => [r.w * r.h - w * h, Math.min(r.w - w, r.h - h)]
    };
    function packOnce(order, rule) {
      const bins = [];
      const placed = [], unplaced = [];
      const newBin = () => { const b = { free: [{ x: 0, y: 0, w: W, h: H }], used: 0 }; bins.push(b); return b; };
      const place = (bin, x, y, w, h) => {
        const out = [];
        for (const f of bin.free) {
          if (x >= f.x + f.w || x + w <= f.x || y >= f.y + f.h || y + h <= f.y) { out.push(f); continue; }
          if (x > f.x) out.push({ x: f.x, y: f.y, w: x - f.x, h: f.h });
          if (x + w < f.x + f.w) out.push({ x: x + w, y: f.y, w: f.x + f.w - x - w, h: f.h });
          if (y > f.y) out.push({ x: f.x, y: f.y, w: f.w, h: y - f.y });
          if (y + h < f.y + f.h) out.push({ x: f.x, y: y + h, w: f.w, h: f.y + f.h - y - h });
        }
        // drop free rectangles contained in another
        bin.free = out.filter((a, i) => !out.some((b, j) => j !== i && a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h && (j < i || a.w !== b.w || a.h !== b.h || a.x !== b.x || a.y !== b.y)));
        bin.used = Math.max(bin.used, y + h);
      };
      for (const p of order) {
        const w0 = p.w + sp, h0 = p.h + sp;
        const turns = opts.rotate && Math.abs(p.w - p.h) > 1e-6 ? [[w0, h0, 0], [h0, w0, 90]] : [[w0, h0, 0]];
        let best = null;
        for (let bi = 0; bi < bins.length && !best; bi++) {
          for (const f of bins[bi].free) for (const [w, h, rot] of turns) {
            if (!fits(f, w, h)) continue;
            const s = score[rule](f, w, h);
            if (!best || s[0] < best.s[0] - 1e-9 || (Math.abs(s[0] - best.s[0]) <= 1e-9 && s[1] < best.s[1])) best = { bi, x: f.x, y: f.y, w, h, rot, s };
          }
        }
        if (!best && bins.length < maxAreas && turns.some(([w, h]) => w <= W + 1e-9 && h <= H + 1e-9)) {
          newBin();
          const bi = bins.length - 1, [w, h, rot] = turns.find(([tw, th]) => tw <= W + 1e-9 && th <= H + 1e-9);
          best = { bi, x: 0, y: 0, w, h, rot };
        }
        if (!best) { unplaced.push(p.id); continue; }
        place(bins[best.bi], best.x, best.y, best.w, best.h);
        placed.push({ id: p.id, area: best.bi, x: best.x, y: best.y, rot: best.rot });
      }
      return { placed, unplaced, areas: bins.length, last: bins.length ? bins[bins.length - 1].used : 0 };
    }
    const sorts = [
      (a, b) => b.w * b.h - a.w * a.h,
      (a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h),
      (a, b) => b.h - a.h,
      (a, b) => b.w - a.w,
      (a, b) => b.w + b.h - a.w - a.h
    ];
    let best = null;
    for (const s of sorts) for (const rule of ['bssf', 'bl', 'baf']) {
      const r = packOnce(parts.slice().sort(s), rule);
      const better = !best || r.unplaced.length < best.unplaced.length ||
        (r.unplaced.length === best.unplaced.length && (r.areas < best.areas || (r.areas === best.areas && r.last < best.last - 1e-9)));
      if (better) best = r;
    }
    best = best || { placed: [], unplaced: parts.map((p) => p.id), areas: 0, last: 0 };
    const partArea = parts.filter((p) => !best.unplaced.includes(p.id)).reduce((s, p) => s + p.w * p.h, 0);
    const used = best.areas ? (best.areas - 1) * area.w * area.h + area.w * Math.min(area.h, Math.max(0, best.last - sp)) : 0;
    return { placed: best.placed, unplaced: best.unplaced, areas: best.areas, used, util: used ? partArea / used : 0 };
  }

  // ---------------------------------------------------------------- path ordering
  // Is the path inner inside the closed outline outer (points)? Its box
  // must fit within outer's, outer must be clearly bigger, and a point well
  // inside it (the middle of its box; for an open line its middle point) must
  // be inside outer. Shapes that only touch, e.g. parts of the same size side
  // by side, are never one inside the other: a point on a shared edge can test
  // either way, and rounding can make one area a hair bigger.
  function insideOf(inner, ib, ia, outer, ob, oa) {
    const e = 1e-6;
    if (!(oa > ia * (1 + 1e-6) + 1e-6)) return false;
    if (ib.x0 < ob.x0 - e || ib.x1 > ob.x1 + e || ib.y0 < ob.y0 - e || ib.y1 > ob.y1 + e) return false;
    let [x, y] = inner.c ? [(ib.x0 + ib.x1) / 2, (ib.y0 + ib.y1) / 2] : inner.p[Math.floor(inner.p.length / 2)];
    // a concave shape's box middle can fall outside the shape itself: use one of its points then
    if (inner.c && inner.p.length > 2 && !pointInPoly(x, y, inner.p)) [x, y] = inner.p[0];
    return pointInPoly(x, y, outer);
  }
  // Engraving fills even-odd: a closed shape inside another engraved shape is
  // a hole in it (the lens of a magnifying glass), even when it was drawn as
  // a separate object. Pathline Run fills each object on its own, so the
  // objects inside another object of the same engrave process are joined to
  // the outermost one. Returns Map(inner entity id → outer entity id).
  function engraveHoles(job) {
    const out = new Map();
    const engr = new Set(job.processes.map((p, i) => (p.proc === 'Engrave' ? i : -1)).filter((i) => i >= 0));
    if (!engr.size) return out;
    const byProc = new Map();
    for (const e of job.entities || []) {
      if (e.hidden || !e.paths || !e.paths.length) continue;
      const pi = processOfAci(job, e.aci);
      if (!engr.has(pi)) continue;
      const closed = e.paths.filter((p) => p.c && p.p.length > 2);
      if (!closed.length || closed.length !== e.paths.length) continue;
      const rings = closed.map((p) => { const b = EMPTY_BOX(); p.p.forEach(([x, y]) => growBox(b, x, y)); return { p, b, a: Math.abs(polyArea(p.p)) }; });
      const box = EMPTY_BOX();
      rings.forEach((r) => { growBox(box, r.b.x0, r.b.y0); growBox(box, r.b.x1, r.b.y1); });
      if (!byProc.has(pi)) byProc.set(pi, []);
      byProc.get(pi).push({ e, rings, box, a: Math.max(...rings.map((r) => r.a)), bed: e.bed || 0 });
    }
    for (const list of byProc.values()) {
      if (list.length < 2) continue;
      // biggest first, so each object is tested only against bigger ones
      list.sort((u, v) => v.a - u.a);
      for (let i = 1; i < list.length; i++) {
        const it = list[i];
        let host = null;
        for (let k = 0; k < i; k++) {
          const o = list[k];
          if (o.bed !== it.bed || it.box.x0 < o.box.x0 || it.box.x1 > o.box.x1 || it.box.y0 < o.box.y0 || it.box.y1 > o.box.y1) continue;
          // every shape of it lies inside one of o's shapes
          if (it.rings.every((r) => o.rings.some((q) => insideOf(r.p, r.b, r.a, q.p.p, q.b, q.a)))) { host = o; break; }
        }
        // join the outermost object: the host's own host, if it has one
        if (host) out.set(it.e.id, out.get(host.e.id) || host.e.id);
      }
    }
    return out;
  }
  // how many closed paths a path is inside (an open line inside a closed shape
  // is inside it too, so it is cut before that shape's outline)
  function nestDepth(path, all) {
    let d = 0;
    for (const o of all) if (o !== path && o.c && insideOf(path, path.box, path.area || 0, o.p, o.box, o.area)) d++;
    return d;
  }
  // Job-level cut order settings.
  //   order:  'process' (processes in the job's list order) · 'speed' (fastest:
  //           any process order, passes back to back when quicker) · 'ordered'
  //           (marks, then engraving, then cutting; each pass a whole round)
  //   inside: 'part' (each part's holes, then its outline) · 'all' (every hole before any outline) · 'off'
  // Paths within a process always go to the nearest next one.
  const CUT_ORDER_DEFAULT = { order: 'speed', inside: 'part' };
  const CUT_ORDERS = ['process', 'speed', 'ordered'];
  function cutOrderOf(job) {
    const c = job.cutOrder || {};
    const legacy = job.optimise === undefined ? null : job.optimise ? 'speed' : 'ordered';
    // older jobs: 'file' (as drawn) and 'heat' (spread heat) both ran whole rounds
    const order = { file: 'ordered', heat: 'ordered' }[c.order] || c.order;
    return { order: CUT_ORDERS.includes(order) ? order : legacy || CUT_ORDER_DEFAULT.order, inside: c.inside || CUT_ORDER_DEFAULT.inside };
  }

  // Best place to start a path from point `at`: any vertex of a closed path,
  // either end of an open one. Returns { d, v, rev }.
  function entryOf(path, at, exact) {
    const p = path.p;
    if (!path.c) {
      const d0 = Math.hypot(p[0][0] - at[0], p[0][1] - at[1]);
      const d1 = Math.hypot(p[p.length - 1][0] - at[0], p[p.length - 1][1] - at[1]);
      return d1 < d0 ? { d: d1, v: 0, rev: true } : { d: d0, v: 0, rev: false };
    }
    const stride = exact ? 1 : Math.max(1, Math.floor(p.length / 16));
    let best = { d: Infinity, v: 0, rev: false };
    for (let v = 0; v < p.length; v += stride) {
      const d = Math.hypot(p[v][0] - at[0], p[v][1] - at[1]);
      if (d < best.d) best = { d, v, rev: false };
    }
    return best;
  }
  function startAt(it, e) {
    let p = it.path.p;
    if (it.path.c && e.v) p = p.slice(e.v).concat(p.slice(0, e.v));
    if (e.rev) p = p.slice().reverse();
    return { ...it, path: { ...it.path, p } };
  }
  const endOf = (path) => (path.c ? path.p[0] : path.p[path.p.length - 1]);

  // Sequence units (single paths or whole parts) from position `at`.
  // speed: nearest next. heat: the nearest unit that is well away from the
  // last few cuts, so the material cools between neighbouring cuts.
  function sequence(units, at, mode) {
    if (mode === 'file' || units.length < 2) return units;
    const left = units.slice();
    const out = [];
    const recent = [];
    let coolR = 0;
    if (mode === 'heat') {
      const diags = units.map((u) => Math.hypot(u.box.x1 - u.box.x0, u.box.y1 - u.box.y0)).sort((a, b) => a - b);
      coolR = Math.max(15, Math.min(150, 2 * diags[Math.floor(diags.length / 2)]));
    }
    // large jobs: compare by centre distance first, exact entry only for a short list
    while (left.length) {
      let bi = -1, bd = Infinity, far = -1, farD = -1;
      for (let i = 0; i < left.length; i++) {
        const u = left[i];
        const d = Math.hypot(u.cx - at[0], u.cy - at[1]) - u.r;
        if (mode === 'heat' && recent.length) {
          let md = Infinity;
          for (const q of recent) md = Math.min(md, Math.hypot(u.cx - q[0], u.cy - q[1]));
          if (md > farD) { farD = md; far = i; }
          if (md < coolR) continue;
        }
        if (d < bd) { bd = d; bi = i; }
      }
      if (bi < 0) bi = far;
      // smaller jobs: pick by the real distance to each path's best start point
      if (mode === 'speed' && left.length <= 400) {
        let best = Infinity;
        for (let i = 0; i < left.length; i++) {
          const e = left[i].entry(at);
          if (e < best) { best = e; bi = i; }
        }
      }
      const u = left.splice(bi, 1)[0];
      out.push(u);
      at = u.exit(at);
      if (mode === 'heat') { recent.push([u.cx, u.cy]); if (recent.length > 3) recent.shift(); }
    }
    return out;
  }

  /**
   * Common lines: where a path runs along part of a path earlier in the list
   * (within eps mm, either direction), that stretch is left out so the line is
   * cut once. Returns Map(path → pieces) for the paths that changed (pieces
   * are open paths; a path that is covered completely has none).
   */
  function commonLines(paths, eps) {
    eps = eps || 0.05;
    const CELL = 5, grid = new Map(), out = new Map();
    // grid cells along a segment (a little either side, for the tolerance)
    const cellsOf = (a, b) => {
      const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (CELL / 2)) + 1, ks = new Set();
      for (let i = 0; i <= n; i++) {
        const x = a[0] + ((b[0] - a[0]) * i) / n, y = a[1] + ((b[1] - a[1]) * i) / n;
        for (const dx of [-eps, eps]) for (const dy of [-eps, eps]) ks.add(Math.floor((x + dx) / CELL) + ',' + Math.floor((y + dy) / CELL));
      }
      return ks;
    };
    const segsOf = (path) => {
      const p = path.p, s = [];
      for (let i = 1; i < p.length; i++) s.push([p[i - 1], p[i]]);
      if (path.c && p.length > 2) s.push([p[p.length - 1], p[0]]);
      return s;
    };
    for (const path of paths) {
      const segs = segsOf(path);
      let changed = false;
      // the stretches (t from 0 to 1) of each segment that no earlier path covers
      const keep = segs.map(([a, b]) => {
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (L < 1e-9) return [[0, 1]];
        const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L, cov = [], seen = new Set();
        const off = (q) => Math.abs((q[0] - a[0]) * uy - (q[1] - a[1]) * ux);
        const along = (q) => ((q[0] - a[0]) * ux + (q[1] - a[1]) * uy) / L;
        for (const k of cellsOf(a, b)) {
          for (const c of grid.get(k) || []) {
            if (seen.has(c)) continue;
            seen.add(c);
            if (off(c[0]) > eps || off(c[1]) > eps) continue;
            const lo = Math.max(0, Math.min(along(c[0]), along(c[1]))), hi = Math.min(1, Math.max(along(c[0]), along(c[1])));
            if (hi - lo > eps / L) cov.push([lo, hi]);
          }
        }
        if (!cov.length) return [[0, 1]];
        cov.sort((x, y) => x[0] - y[0]);
        const free = [];
        let t = 0;
        for (const [lo, hi] of cov) { if (lo - t > eps / L) free.push([t, lo]); t = Math.max(t, hi); }
        if (1 - t > eps / L) free.push([t, 1]);
        changed = true;
        return free;
      });
      for (const s of segs) for (const k of cellsOf(s[0], s[1])) { if (!grid.has(k)) grid.set(k, []); grid.get(k).push(s); }
      if (!changed) continue;
      // join the uncovered stretches back into polylines
      const at = (s, t) => [s[0][0] + (s[1][0] - s[0][0]) * t, s[0][1] + (s[1][1] - s[0][1]) * t];
      const pieces = [];
      let cur = null;
      segs.forEach((s, i) => {
        if (!keep[i].length) cur = null;
        keep[i].forEach(([t0, t1]) => {
          if (cur && t0 === 0) cur.push(at(s, t1));
          else { cur = [at(s, t0), at(s, t1)]; pieces.push(cur); }
          if (t1 !== 1) cur = null;
        });
      });
      // a closed path: the last stretch runs on into the first
      if (path.c && pieces.length > 1 && keep[0].length && keep[0][0][0] === 0 && cur) {
        const first = pieces.shift();
        cur.push(...first.slice(1));
      }
      out.set(path, pieces.map((p) => ({ ...path, p, c: false })));
    }
    return out;
  }

  /**
   * Order a process's paths. opts: { inside, order, start, nest } where nest
   * says whether holes matter for this process (cuts) — when false, `inside`
   * is ignored. Closed paths then start wherever is most convenient on the
   * travel path (see refineStarts).
   */
  // The order to read registration marks in: always top left, then bottom
  // left, then top right (the shop's rule), any others after those, nearest
  // next. Bed y runs down from the top. The cutting then starts from the last
  // mark read.
  function markOrder(list, home) {
    if (list.length < 2) return list;
    const left = list.slice(), out = [];
    const take = (score) => { let bi = 0; left.forEach((m, i) => { if (score(m) < score(left[bi])) bi = i; }); out.push(left.splice(bi, 1)[0]); };
    take((m) => m.x + m.y); // top left
    if (left.length) take((m) => m.x - m.y); // bottom left
    if (left.length) take((m) => m.y - m.x); // top right
    while (left.length) { const a = out[out.length - 1]; take((m) => Math.hypot(m.x - a.x, m.y - a.y)); }
    return out;
  }

  // The order to visit parts in. The head leaves a part from its outline, and
  // the outline's start is placed afterwards on the side facing the next part,
  // so the hop between two parts is about the gap between their boxes (none
  // for touching parts), not the distance between their first holes. Nearest
  // by that gap (then by centre distance), then 2-opt on the same measure.
  function partOrder(units, start) {
    if (units.length < 2) return units;
    const gap = (a, b) => Math.hypot(Math.max(0, a.box.x0 - b.box.x1, b.box.x0 - a.box.x1), Math.max(0, a.box.y0 - b.box.y1, b.box.y0 - a.box.y1));
    const cen = (a, b) => Math.hypot(a.cx - b.cx, a.cy - b.cy);
    // the gap matters most; centre distance breaks ties between touching parts
    const cost = (a, b) => gap(a, b) + 0.01 * cen(a, b);
    const fromStart = (u) => Math.hypot(Math.max(0, u.box.x0 - start[0], start[0] - u.box.x1), Math.max(0, u.box.y0 - start[1], start[1] - u.box.y1)) + 0.01 * Math.hypot(u.cx - start[0], u.cy - start[1]);
    const left = units.slice(), out = [];
    let cur = null;
    while (left.length) {
      let bi = 0, bd = Infinity;
      left.forEach((u, i) => { const c = cur ? cost(cur, u) : fromStart(u); if (c < bd) { bd = c; bi = i; } });
      cur = left.splice(bi, 1)[0];
      out.push(cur);
    }
    if (out.length < 400) {
      const link = (i, j) => (i < 0 ? fromStart(out[j]) : cost(out[i], out[j]));
      for (let pass = 0, better = true; better && pass < 6; pass++) {
        better = false;
        for (let i = 0; i < out.length - 1; i++) {
          for (let k = i + 1; k < out.length; k++) {
            const now = link(i - 1, i) + (k + 1 < out.length ? cost(out[k], out[k + 1]) : 0);
            const rev = (i === 0 ? fromStart(out[k]) : cost(out[i - 1], out[k])) + (k + 1 < out.length ? cost(out[i], out[k + 1]) : 0);
            if (rev < now - 1e-9) { out.splice(i, k - i + 1, ...out.slice(i, k + 1).reverse()); better = true; }
          }
        }
      }
    }
    return out;
  }

  function orderPaths(items, opts) {
    // cost(d): seconds for a travel move of d mm (default: the distance itself)
    const cost = opts.cost || ((d) => d);
    const start = opts.start || [0, 0];
    let list = arrangePaths(items, opts);
    // every move is expensive: the start points are chosen together for the
    // whole run (bestStarts), then the order within each group (a nesting
    // layer or one part's layer) is improved with them, and again
    list = refineStarts(list, start, opts.order || 'file', cost, opts.startClear);
    list = twoOptGroups(list, start, cost, opts.budget == null ? 80 : opts.budget);
    return bestStarts(list, start, cost, opts.startClear);
  }
  const routeCost = (list, start, cost) => {
    let s = 0, at = start;
    for (const it of list) { const p = it.path.p[0]; s += cost(Math.hypot(p[0] - at[0], p[1] - at[1])); at = endOf(it.path); }
    return s;
  };

  // The start point of every path in a run, chosen together: a closed path
  // can start at any of its startPoints (and ends there too); an open path
  // either way round. Dynamic programming over the run finds the combination
  // with the least travel for this order (a choice for one path changes the
  // hops on both sides of it, so choosing one at a time falls short).
  function bestStarts(list, start, cost, clear) {
    const n = list.length;
    if (!n) return list;
    const opts = list.map((it) => {
      const p = it.path.p;
      if (it.path.c && p.length > 2) {
        let s = startPoints(p, clear);
        // very finely drawn shapes: every few candidates is plenty
        if (s.length > 16) { const k = Math.ceil(s.length / 16); s = s.filter((_, i) => i % k === 0); }
        return s.map((st) => { const q = pointOn(p, st); return { in: q, out: q, make: () => ({ ...it, path: { ...it.path, p: rotateTo(p, st) } }) }; });
      }
      if (!it.path.c && p.length > 1) {
        return [{ in: p[0], out: p[p.length - 1], make: () => it }, { in: p[p.length - 1], out: p[0], make: () => ({ ...it, path: { ...it.path, p: p.slice().reverse() } }) }];
      }
      return [{ in: p[0], out: endOf(it.path), make: () => it }];
    });
    const hop = (a, b) => cost(Math.hypot(a[0] - b[0], a[1] - b[1]));
    let dp = opts[0].map((o) => hop(start, o.in));
    const from = [opts[0].map(() => -1)];
    for (let i = 1; i < n; i++) {
      const prev = opts[i - 1], cur = opts[i];
      const nd = new Array(cur.length), nf = new Array(cur.length);
      for (let c = 0; c < cur.length; c++) {
        let best = Infinity, bi = 0;
        for (let p = 0; p < prev.length; p++) {
          const v = dp[p] + hop(prev[p].out, cur[c].in);
          if (v < best) { best = v; bi = p; }
        }
        nd[c] = best; nf[c] = bi;
      }
      dp = nd; from.push(nf);
    }
    let c = 0;
    for (let k = 1; k < dp.length; k++) if (dp[k] < dp[c]) c = k;
    const out = new Array(n);
    for (let i = n - 1; i >= 0; i--) { out[i] = opts[i][c].make(); c = from[i][c]; }
    return out;
  }

  // 2-opt: reverse a stretch of the run order when that makes the travel in
  // and out of it quicker. Closed paths start and end at the same point; open
  // paths in a reversed stretch are cut the other way. Only stretches inside
  // one group (same blk) move, so the inside-first order stays.
  // Local search on the run order of each group, until nothing improves (or
  // the time budget for the group is used up):
  //  - 2-opt: reverse a stretch when the travel in and out of it gets quicker;
  //  - or-opt: move one path, or a chain of 2–3, to the place (either way
  //    round) where it costs least.
  // Closed paths start and end at the same point; open paths in a reversed
  // stretch or chain are cut the other way. Only paths inside one group (same
  // blk) move, so the inside-first order stays.
  function twoOptGroups(list, start, cost, budgetMs) {
    const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    const ent = (it) => it.path.p[0];
    const ext = (it) => endOf(it.path);
    const flip = (it) => (it.path.c ? it : { ...it, path: { ...it.path, p: it.path.p.slice().reverse() } });
    const hop = (a, b) => (a && b ? cost(d(a, b)) : 0);
    const out = list.slice();
    const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    let i0 = 0;
    while (i0 < out.length) {
      let i1 = i0;
      while (i1 + 1 < out.length && out[i1 + 1].blk === out[i0].blk) i1++;
      // groups of up to 1500 paths (each sweep is n²)
      if (i1 - i0 >= 2 && i1 - i0 < 1500) {
        const deadline = now() + (budgetMs == null ? 250 : budgetMs);
        const before = (i) => (i === 0 ? start : i > i0 ? ext(out[i - 1]) : i0 > 0 ? ext(out[i0 - 1]) : start);
        const after = (k) => (k + 1 < out.length ? ent(out[k + 1]) : null);
        for (let better = true; better && now() < deadline;) {
          better = false;
          // 2-opt
          for (let i = i0; i < i1 && now() < deadline; i++) {
            const a = before(i);
            for (let k = i + 1; k <= i1; k++) {
              const b = after(k);
              if (hop(a, ext(out[k])) + hop(ent(out[i]), b) < hop(a, ent(out[i])) + hop(ext(out[k]), b) - 1e-9) {
                out.splice(i, k - i + 1, ...out.slice(i, k + 1).reverse().map(flip));
                better = true;
              }
            }
          }
          // or-opt: chains of 1–3 paths moved elsewhere in the group
          for (let L = 1; L <= 3; L++) {
            for (let i = i0; i + L - 1 <= i1 && now() < deadline; i++) {
              const k = i + L - 1;
              const a = before(i), b = after(k);
              const seg = out.slice(i, k + 1);
              // what taking the chain out saves
              const save = hop(a, ent(seg[0])) + hop(ext(seg[L - 1]), b) - hop(a, b);
              if (save <= 1e-9) continue;
              let best = null;
              for (let j = i0; j <= i1 + 1; j++) {
                if (j >= i && j <= k + 1) continue;
                const p = j === i0 ? before(i0) : ext(out[j - 1]);
                const q = j <= i1 ? ent(out[j]) : after(i1);
                const base = hop(p, q);
                const fwd = hop(p, ent(seg[0])) + hop(ext(seg[L - 1]), q) - base;
                const rev = hop(p, ext(seg[L - 1])) + hop(ent(seg[0]), q) - base;
                const c = Math.min(fwd, rev);
                if (c < save - 1e-9 && (!best || c < best.c)) best = { j, c, rev: rev < fwd };
              }
              if (!best) continue;
              const moved = best.rev ? seg.slice().reverse().map(flip) : seg;
              out.splice(i, L);
              const at = best.j > k ? best.j - L : best.j;
              out.splice(at, 0, ...moved);
              better = true;
            }
          }
        }
      }
      i0 = i1 + 1;
    }
    return out;
  }

  // Pick each closed path's start (= end) point so the travel in from the
  // previous cut plus the travel out to the next cut is shortest; open paths
  // may also be cut in reverse when optimising. Two sweeps, as each choice
  // moves its neighbours' best points.
  // A closed path starts and finishes at the same point, from a standstill, so
  // that point gets the beam twice while the head is slow: on a corner it
  // melts. Starts are kept off corners: a point along a straight edge,
  // START_CLEAR from either end or at its middle (the head only slows within a fraction of
  // a millimetre of a corner at cutting speeds), or a vertex where the path
  // hardly turns (on a curve). Only a shape with neither (tiny) starts on a
  // corner. Each start is { v, t }: t along the segment from vertex v.
  // mm between a start and the nearest corner by default; each cut process
  // can set its own (proc.startClear, Start/stop gap), down to 0, which also
  // allows starting right on a corner
  const START_CLEAR = 0.07;
  // a cut process's own gap (its settings, saved with the material), else the default. (A
  // job-wide gap, Job settings before 1.6.25, isn't used: every job carried the old default.)
  const gapOf = (o) => { const v = o && o.startClear; return v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null; };
  const startClearOf = (job, proc) => { const p = gapOf(proc); return p !== null ? p : START_CLEAR; };
  function startPoints(p, clear) {
    clear = clear == null ? START_CLEAR : clear;
    const n = p.length, out = [];
    for (let v = 0; v < n; v++) {
      const a = p[(v + n - 1) % n], b = p[v], c = p[(v + 1) % n];
      const ux = b[0] - a[0], uy = b[1] - a[1], wx = c[0] - b[0], wy = c[1] - b[1];
      const lu = Math.hypot(ux, uy), lw = Math.hypot(wx, wy);
      // a vertex on a curve: the direction changes by less than 20°
      if (lu > 1e-9 && lw > 1e-9 && (ux * wx + uy * wy) / (lu * lw) > Math.cos(Math.PI / 9)) out.push({ v, t: 0 });
      // a gap of 0: the corners themselves are starts too
      if (clear <= 0) out.push({ v, t: 0 });
      if (lw >= 3 * clear && lw > 1e-9) {
        const m = clear / lw;
        for (const t of clear > 0 ? [m, 0.5, 1 - m] : [0.5]) out.push({ v, t });
      }
    }
    return out.length ? out : p.map((_, v) => ({ v, t: 0 }));
  }
  const pointOn = (p, s) => {
    const a = p[s.v], b = p[(s.v + 1) % p.length];
    return s.t ? [a[0] + (b[0] - a[0]) * s.t, a[1] + (b[1] - a[1]) * s.t] : a;
  };
  // the closed path p starting (and ending) at start s
  const rotateTo = (p, s) => (s.t ? [pointOn(p, s)].concat(p.slice(s.v + 1), p.slice(0, s.v + 1)) : p.slice(s.v).concat(p.slice(0, s.v)));

  function refineStarts(list, start, order, cost, clear) {
    // the travel time of a hop (default: its length)
    const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    const d = cost ? (a, b) => cost(dist(a, b)) : dist;
    // the start candidates of each closed path, worked out once (from its first shape)
    const cands = list.map((it) => (it.path.c && it.path.p.length > 2 ? { p: it.path.p, s: startPoints(it.path.p, clear) } : null));
    for (let sweep = 0; sweep < 2; sweep++) {
      let prev = start;
      for (let i = 0; i < list.length; i++) {
        const path = list[i].path, p = path.p;
        const next = list[i + 1] ? list[i + 1].path.p[0] : null;
        if (cands[i]) {
          const base = cands[i].p;
          let bs = null, bd = Infinity;
          for (const s of cands[i].s) {
            const q = pointOn(base, s);
            const c = d(prev, q) + (next ? d(q, next) : 0);
            if (c < bd) { bd = c; bs = s; }
          }
          list[i] = { ...list[i], path: { ...path, p: rotateTo(base, bs) } };
        } else if (!path.c && order !== 'file' && p.length > 1) {
          const keep = d(prev, p[0]) + (next ? d(p[p.length - 1], next) : 0);
          const flip = d(prev, p[p.length - 1]) + (next ? d(p[0], next) : 0);
          if (flip < keep) list[i] = { ...list[i], path: { ...path, p: p.slice().reverse() } };
        }
        prev = endOf(list[i].path);
      }
    }
    return list;
  }

  function arrangePaths(items, opts) {
    const order = opts.order || 'file';
    const inside = opts.nest ? opts.inside || 'off' : 'off';
    let at = opts.start || [0, 0];
    // annotated copies so the job's own path objects stay untouched
    const note = (path) => {
      const b = EMPTY_BOX();
      path.p.forEach(([x, y]) => growBox(b, x, y));
      return { ...path, area: path.c ? Math.abs(polyArea(path.p)) : 0, box: b };
    };
    // shape: the drawn path an item comes from (a piece left by commonLines
    // still nests, and belongs to its part, as the whole outline)
    const shapes = new Map();
    items = items.map((it, n) => {
      const path = note(it.path);
      const from = it.orig || it.path;
      if (!shapes.has(from)) shapes.set(from, from === it.path ? path : note(from));
      return { ...it, n, path, shape: shapes.get(from) };
    });
    if (inside !== 'off') {
      const all = [...shapes.values()];
      items.forEach((it) => { it.depth = nestDepth(it.shape, all); });
    }
    const pathUnit = (it) => {
      const b = it.path.box;
      return {
        it, box: b, cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2, r: Math.hypot(b.x1 - b.x0, b.y1 - b.y0) / 2,
        entry: (a) => entryOf(it.path, a).d,
        exit: (a) => endOf(startAt(it, entryOf(it.path, a, true)).path)
      };
    };
    // place each path at its best start point (when optimising) and walk the list
    // blk names the group a path belongs to (a nesting layer, or one part's
    // layer); passes repeat a whole group before the next group starts
    const emit = (list, out, blk) => {
      for (const it of list) {
        const e = order === 'file' ? { v: 0, rev: false } : entryOf(it.path, at, true);
        const placed = { ...startAt(it, e), blk: blk || 'all' };
        out.push(placed);
        at = endOf(placed.path);
      }
    };
    const out = [];
    if (inside === 'all') {
      // every hole before any outline. A hole and whatever is inside it go
      // together (the inner ones first); the holes are then taken in the
      // order that travels least, with no job-wide "deepest first" layer
      // (which sent the head to a tiny inner shape wherever it was)
      const holes = items.filter((it) => it.depth > 0);
      const outlines = items.filter((it) => !(it.depth > 0));
      const tops = [...new Set(holes.filter((it) => it.depth === 1 && it.shape.c).map((it) => it.shape))];
      const groups = new Map(tops.map((s) => [s, []]));
      const alone = [];
      for (const it of holes) {
        if (groups.has(it.shape)) { groups.get(it.shape).push(it); continue; }
        // the smallest depth-1 hole around it
        const [x, y] = it.shape.c ? it.shape.p[0] : it.shape.p[Math.floor(it.shape.p.length / 2)];
        let home = null;
        for (const s of tops) {
          const b = s.box;
          if (s === it.shape || x < b.x0 || x > b.x1 || y < b.y0 || y > b.y1 || s.area <= (it.shape.area || 0)) continue;
          if (pointInPoly(x, y, s.p) && (!home || s.area < home.area)) home = s;
        }
        if (home) groups.get(home).push(it);
        else alone.push(it);
      }
      // single holes (most of them) go in one run the 2-opt pass can reorder;
      // a hole with something inside is a fixed little sequence, deepest first
      const units = [...groups.values()].filter((l) => l.length).concat(alone.map((it) => [it])).map((list) => {
        const b = EMPTY_BOX();
        list.forEach((it) => { growBox(b, it.path.box.x0, it.path.box.y0); growBox(b, it.path.box.x1, it.path.box.y1); });
        const sorted = list.slice().sort((p, q) => (q.depth || 0) - (p.depth || 0) || p.n - q.n);
        return {
          list: sorted, box: b, cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2, r: Math.hypot(b.x1 - b.x0, b.y1 - b.y0) / 2,
          entry: (a) => entryOf(sorted[0].path, a).d,
          exit: () => endOf(sorted[sorted.length - 1].path)
        };
      });
      let k = 0;
      for (const u of sequence(units, at, order)) {
        if (u.list.length === 1) emit(u.list, out, 'holes');
        else { k++; u.list.forEach((it) => emit([it], out, 'nest' + k + 'd' + it.depth)); }
      }
      emit(sequence(outlines.map(pathUnit), at, order).map((u) => u.it), out, 'outlines');
      return out;
    }
    if (inside === 'part') {
      // a part = an outermost closed contour and everything inside it
      const roots = [...new Set(items.filter((it) => it.shape.c && it.depth === 0).map((it) => it.shape))];
      const parts = new Map(roots.map((r) => [r, []]));
      const loose = [];
      for (const it of items) {
        if (parts.has(it.shape)) { parts.get(it.shape).push(it); continue; }
        const [x, y] = it.shape.p[0];
        let home = null;
        for (const r of roots) {
          const b = r.box;
          if (x < b.x0 || x > b.x1 || y < b.y0 || y > b.y1) continue;
          if (pointInPoly(x, y, r.p) && (!home || r.area < home.area)) home = r;
        }
        if (home) parts.get(home).push(it);
        else loose.push([it]);
      }
      // a part with no holes has nothing to protect: its pieces (several once
      // shared lines are merged) go in freely with the other such pieces, so
      // touching parts are cut as continuous lines; parts with holes stay whole
      const whole = [], free = [];
      for (const list of [...parts.values()].concat(loose)) {
        if (list.every((it) => !(it.depth > 0))) free.push(...list.map((it) => [it]));
        else whole.push(list);
      }
      const units = whole.concat(free).map((list) => {
        const b = EMPTY_BOX();
        list.forEach((it) => { growBox(b, it.path.box.x0, it.path.box.y0); growBox(b, it.path.box.x1, it.path.box.y1); });
        return {
          list, box: b, cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2, r: Math.hypot(b.x1 - b.x0, b.y1 - b.y0) / 2,
          entry: (a) => Math.min(...list.slice(0, 8).map((it) => entryOf(it.path, a).d)),
          exit: () => endOf(list[0].path)
        };
      });
      let partNo = 0;
      const freeSet = new Set(free.map((l) => l[0]));
      for (const u of partOrder(units, at)) {
        // free pieces next to each other share a group, so the 2-opt pass can reorder them
        if (u.list.length === 1 && freeSet.has(u.list[0])) { emit(u.list, out, 'free' + partNo); continue; }
        partNo++;
        // inside the part: deepest holes first, outline last
        const byDepth = u.list.slice().sort((a, b) => (b.depth || 0) - (a.depth || 0) || a.n - b.n);
        const groups = [];
        byDepth.forEach((it) => {
          const g = groups[groups.length - 1];
          if (g && g.d === (it.depth || 0)) g.items.push(it);
          else groups.push({ d: it.depth || 0, items: [it] });
        });
        for (const g of groups) emit(sequence(g.items.map(pathUnit), at, order === 'file' ? 'file' : 'speed').map((x) => x.it), out, 'p' + partNo + 'd' + g.d);
      }
      return out;
    }
    emit(sequence(items.map(pathUnit), at, order).map((u) => u.it), out);
    return out;
  }

  // ---------------------------------------------------------------- estimator
  // Beds a plotter job uses (loop rather than Math.max(...) — jobs can hold 100k+ entities).
  function bedCount(job) {
    let n = Math.max(1, job.beds || 1);
    for (const e of job.entities || []) if ((e.bed || 0) + 1 > n) n = (e.bed || 0) + 1;
    return n;
  }

  const DEFAULTS = {
    // a machine that doesn't report its motion is taken as slow: the Trotec's measured
    // travel (Ruby's Standard: 700 mm/s, 500 mm/s², jerk 5000 mm/s³)
    laser: { speed: 700, acc: 500, jerk: 5000 },
    plotter: { speed: 1000, acc: 8000, toolDown: 0.15, toolUp: 0.12, toolChange: 8, feedSpeed: 200, feedSettle: 3, dashLift: 0.08, punch: 0.3 }
  };

  /**
   * Estimate a job on a machine. Returns the total time, a per-process
   * breakdown, motion statistics and (with opts.timeline) the ordered list of
   * operations the Simulation page animates. procOrder is the order the
   * processes run in: with the Fastest cut order, whichever order is quickest.
   */
  function estimate(job, machine, opts) {
    opts = opts || {};
    const isLaser = (machine && machine.type ? machine.type : job.machineType) !== 'plotter';
    const base = processOrder(job, isLaser);
    if (opts.procOrder || cutOrderOf(job).order !== 'speed' || base.length < 2) return estimateIn(job, machine, opts, opts.procOrder || base);
    // Fastest: engraving may come before or after cutting, but never inside a
    // shape that has already been cut out. The candidates are every order of
    // the processes (up to 5) that keeps to that, and on a laser a part-by-part
    // plan (each part's engraving, then its cuts, parts nearest next). The
    // quickest one runs.
    const ents = (job.entities || []).filter((e) => !e.hidden && !e.isRegMark);
    const procOf = (e) => base.find((pi) => (job.processes[pi].aci || []).includes(e.aci));
    const through = (pi) => pi !== undefined && (isLaser ? job.processes[pi].proc === 'Cut' : /Knife/.test(job.processes[pi].tool || ''));
    const cuts = ents.filter((e) => through(procOf(e)))
      .map((e) => ({ e, b: entityBox(e), rings: (e.paths || []).filter((p) => p.c && p.p.length > 2).map((p) => p.p) }))
      .filter((c) => c.rings.length);
    // the cut shapes around an entity: bigger than it, with its centre inside
    // one of their closed paths
    const boxArea = (b) => boxW(b) * boxH(b);
    const encl = new Map(ents.map((e) => {
      const b = entityBox(e), x = (b.x0 + b.x1) / 2, y = (b.y0 + b.y1) / 2, a = boxArea(b);
      return [e, cuts.filter((c) => c.e !== e && boxArea(c.b) > a * (1 + 1e-6) + 1e-6 && x >= c.b.x0 && x <= c.b.x1 && y >= c.b.y0 && y <= c.b.y1 && c.rings.some((r) => pointInPoly(x, y, r)))];
    }));
    // "Cut inside shapes first": a closed cut path inside another closed cut
    // path is a hole (open cuts go with the holes: nothing drops out)
    const inside = cutOrderOf(job).inside;
    const rings = cuts.flatMap((c) => c.e.paths.filter((p) => p.c && p.p.length > 2).map((p) => ({ p, a: Math.abs(polyArea(p.p)), b: entityBox({ paths: [p] }) })));
    const isHole = (path) => {
      if (!path.c) return true;
      const a = Math.abs(polyArea(path.p)), b = entityBox({ paths: [path] });
      return rings.some((r) => r.p !== path && insideOf(path, b, a, r.p.p, r.b, r.a));
    };
    const hasHole = new Set(), hasOuter = new Set();
    for (const c of cuts) for (const p of c.e.paths) (isHole(p) ? hasHole : hasOuter).add(procOf(c.e));
    const allowed = (p) => {
      const pos = new Map(p.map((pi, k) => [pi, k]));
      // all insides: no cut process with outlines before one with holes
      if (inside === 'all' && p.some((a, i) => hasOuter.has(a) && p.slice(i + 1).some((b) => b !== a && hasHole.has(b)))) return false;
      return ents.every((e) => {
        const pe = procOf(e);
        // engraving never inside a part already cut out; with inside-first on,
        // a cut inside another process's shape goes first as well
        if (pe === undefined || (through(pe) && inside === 'off')) return true;
        return encl.get(e).every((c) => procOf(c.e) === pe || pos.get(procOf(c.e)) > pos.get(pe));
      });
    };
    const cands = [];
    if (base.length <= 5) {
      const perm = (done, left) => {
        if (!left.length) { if (allowed(done)) cands.push({ order: done }); return; }
        left.forEach((p, i) => perm(done.concat(p), left.filter((_, k) => k !== i)));
      };
      perm([], base);
    }
    if (!cands.length) cands.push({ order: base });
    if (isLaser && cuts.length) {
      // each entity goes with the outermost cut shape around it (or stands alone)
      const area = (b) => boxW(b) * boxH(b);
      const groups = new Map();
      for (const e of ents) {
        if (procOf(e) === undefined) continue;
        const cs = encl.get(e);
        const o = cs.length ? cs.reduce((a, c) => (area(c.b) > area(a.b) ? c : a)).e : e;
        if (!groups.has(o)) groups.set(o, []);
        groups.get(o).push(e);
      }
      // parts nearest next, from where the head is when cutting begins: the
      // machine origin, or the last registration mark read (the same order
      // the estimate reads them in)
      const bedSize = bedOf(machine), o = originOf(machine);
      const home = [o.includes('r') ? bedSize[0] : 0, o.includes('b') ? bedSize[1] : 0];
      let at = home;
      if (isLaser) {
        const read = markOrder(regMarks(job, machine), home);
        if (read.length) at = [read[read.length - 1].x, read[read.length - 1].y];
      }
      const left = [...groups.values()].map((list) => { const b = boxOf(list); return { list, c: [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2] }; });
      // within a part: engraving (and marking), then its holes, then its
      // outlines (Per part); with All insides every outline waits until every
      // hole in the job is cut; with Off the cuts go in any order
      const plan = [], later = [];
      while (left.length) {
        let bi = 0, bd = Infinity;
        left.forEach((g, i) => { const d = Math.hypot(g.c[0] - at[0], g.c[1] - at[1]); if (d < bd) { bd = d; bi = i; } });
        const g = left.splice(bi, 1)[0];
        at = g.c;
        const eng = [], holes = [], outs = [];
        for (const pi of base) {
          const list = g.list.filter((e) => procOf(e) === pi);
          if (!list.length) continue;
          const ids = new Set(list);
          if (!through(pi)) { eng.push({ pi, ids }); continue; }
          if (inside === 'off') { holes.push({ pi, ids }); continue; }
          const paths = list.flatMap((e) => e.paths);
          const h = new Set(paths.filter(isHole)), o2 = new Set(paths.filter((p) => !h.has(p)));
          if (h.size) holes.push({ pi, ids, only: h });
          if (o2.size) outs.push({ pi, ids, only: o2 });
        }
        plan.push(...eng, ...holes);
        if (inside === 'all') later.push(...outs); else plan.push(...outs);
      }
      // all insides: the outlines last, one run per process (nearest next across the job)
      for (const pi of base) {
        const mine = later.filter((s) => s.pi === pi);
        if (mine.length) plan.push({ pi, ids: new Set(mine.flatMap((s) => [...s.ids])), only: new Set(mine.flatMap((s) => [...s.only])) });
      }
      if (plan.length > base.length) cands.push({ order: [...new Set(plan.map((s) => s.pi))], plan });
    }
    let best = cands[0], bt = Infinity;
    if (cands.length > 1) {
      for (const c of cands) {
        const t = estimateIn(job, machine, { ...opts, timeline: false }, c.order, c.plan).total;
        if (t < bt - 1e-6) { bt = t; best = c; }
      }
    }
    return estimateIn(job, machine, opts, best.order, best.plan);
  }
  // plan (Fastest, part by part): [{ pi, ids: Set of entities, only?: Set of
  // their paths to cut }] run in that order instead of whole processes
  function estimateIn(job, machine, opts, order, plan) {
    const isLaser = (machine && machine.type ? machine.type : job.machineType) !== 'plotter';
    const info = (machine && machine.info) || {};
    const D = isLaser ? DEFAULTS.laser : DEFAULTS.plotter;
    const vMax = Number(info.speed) || D.speed;
    const acc = Number(info.acc) || D.acc;
    const plot = { ...DEFAULTS.plotter, ...(info.timing || {}) };
    const ents = (job.entities || []).filter((e) => !e.hidden && !e.isRegMark);
    const nBeds = isLaser ? 1 : bedCount(job);
    const feedLen = Number(info.feedLen) || (info.bed ? info.bed[1] : 1000);

    const per = job.processes.map((p, i) => ({ idx: i, name: p.name, time: 0, cut: 0, travel: 0, area: 0, ops: 0 }));
    const timeline = [];
    let t = 0, travel = 0, travelT = 0, cutLen = 0, engArea = 0, toolChanges = 0, feeds = 0, punches = 0;
    const trav = { fromOrigin: 0, between: 0, toOrigin: 0 };
    const cut = cutOrderOf(job);
    // the head starts (and ends) at the machine's origin corner
    const bedSize = bedOf(machine);
    const o = originOf(machine);
    const home = [o.includes('r') ? bedSize[0] : 0, o.includes('b') ? bedSize[1] : 0];
    const vTravel = Math.min(vMax, Number(info.travelSpeed) || vMax);
    // travel between cuts: top speed, acceleration and, when known, jerk (an
    // S-curve; short hops then cost ~0.35 s each however fast the top speed)
    const accTravel = Number(info.travelAcc) || acc;
    // how a Trotec really cuts (measured), else segment by segment from acc
    const cModel = isLaser ? cutModelOf(machine) : null;
    const jerk = Number(info.jerk) || (info.acc ? 0 : D.jerk || 0);
    const moveT = cModel
      ? (d) => (d > 0 ? travelTime(d, vTravel, accTravel * (cModel.travelAccScale || 1), jerk) + (cModel.moveExtra || 0) : 0)
      : (d) => travelTime(d, vTravel, accTravel, jerk);
    // the route itself is chosen to travel as little as possible: distance,
    // plus a fixed charge for every move so carrying straight on into the next
    // cut always wins (moveT still gives the time)
    const ROUTE_MOVE_MM = 5;
    const routeCost = (d) => (d > 0.01 ? d + ROUTE_MOVE_MM : d);
    let moves = 0;
    let at = home;
    let first = true;
    let curTool = null;
    // job.repeat: the whole job (each bed's work, on a plotter) runs this many
    // times over, every step once before any is repeated; each step says its round
    const repeats = Math.max(1, Math.min(50, Math.round(Number(job.repeat) || 1)));
    let round = 1;
    const push = (o2) => {
      if (opts.timeline) timeline.push({ ...o2, ...(repeats > 1 ? { round } : {}), start: t, end: t + o2.dur });
      t += o2.dur;
    };
    const travelTo = (pt, bedNo, proc, kind) => {
      const d = Math.hypot(pt[0] - at[0], pt[1] - at[1]);
      if (d < 1e-6) return;
      const dur = moveT(d);
      const leg = kind || (first ? 'fromOrigin' : 'between');
      if (leg === 'between') moves++;
      first = false;
      travel += d;
      travelT += dur;
      trav[leg] += dur;
      if (proc >= 0) per[proc].travel += d;
      push({ kind: 'travel', leg, proc, bed: bedNo, dur, from: at, to: pt });
      at = pt;
    };

    // Passes repeat a whole group back to back before the next group starts:
    // an engraving is engraved, then engraved again; cut paths go in groups —
    // all the inside shapes of a layer (or of one part), every one of them once,
    // then all of them again, then the outlines once, then again. On a plotter
    // this all happens per bed, before the conveyor moves on.
    const passesOf = (proc) => Math.max(1, Math.round(Number(proc.passes) || 1));
    // overlapping lines within a process (on one bed) are merged, worked out once
    const common = new Map();
    const commonOf = (pi, bed) => {
      const k = pi + '|' + bed;
      if (!common.has(k)) common.set(k, commonLines(ents.filter((e) => (job.processes[pi].aci || []).includes(e.aci) && (isLaser || (e.bed || 0) === bed)).flatMap((e) => e.paths)));
      return common.get(k);
    };
    // Run order: registration marks are read first (the camera visits each
    // mark), then engraving, then cutting (processOrder).
    let inspectTime = 0, dwellTime = 0;
    const regIdx = job.processes.findIndex(isRegProc);
    const markTime = Number(info.markTime) || 1.5;
    // read the marks top left, bottom left, top right (markOrder); the job
    // then runs from the last one
    const marks = markOrder(isLaser ? regMarks(job, machine) : [], home);

    marks.forEach((m, i) => {
      travelTo([m.x, m.y], 0, -1);
      inspectTime += markTime;
      push({ kind: 'inspect', proc: regIdx, bed: 0, dur: markTime, at: [m.x, m.y], d: m.d, mark: i + 1, of: marks.length, markKind: m.kind, toward: m.toward, cornerR: m.r || 0, part: m.part });
    });
    for (let bed = 0; bed < nBeds; bed++) {
      const bedEnts = isLaser ? ents : ents.filter((e) => (e.bed || 0) === bed);
      const work = (plan && isLaser
        ? plan.map((s, k) => ({ pi: s.pi, key: 's' + k, only: s.only, mine: bedEnts.filter((e) => s.ids.has(e)) }))
        : order.map((pi) => ({ pi, key: pi, mine: bedEnts.filter((e) => (job.processes[pi].aci || []).includes(e.aci)) }))).filter((w) => w.mine.length);
      const cache = new Map();
      for (round = 1; round <= repeats; round++) {
        // a process marked once (e.g. a test grid's labels) isn't repeated
        for (const { pi, key, only, mine } of work) if (round === 1 || !job.processes[pi].once) runPass(bed, pi, job.processes[pi], mine, passesOf(job.processes[pi]), cache, key, only);
      }
      round = repeats;
      if (!isLaser && bed < nBeds - 1) {
        const dur = travelTime(feedLen, plot.feedSpeed, 500) + plot.feedSettle;
        feeds++;
        push({ kind: 'feed', proc: -1, bed, dur });
        at = home;
      }
    }
    // return to origin at the end
    if (t > 0) travelTo(home, nBeds - 1, -1, 'toOrigin');

    // Fastest: each item's passes back to back, or every item once and then
    // every item again — whichever needs less travel and waiting (a dwell
    // between passes is paid once per round instead of once per item).
    function backToBack(units, startOf, endOf, passes, dwell) {
      if (passes < 2) return true;
      const tt = (a, b) => moveT(Math.hypot(a[0] - b[0], a[1] - b[1]));
      let item = 0, group = 0, p = at;
      for (const u of units) { item += tt(p, startOf(u)) + (passes - 1) * (dwell + tt(endOf(u), startOf(u))); p = endOf(u); }
      p = at;
      for (let k = 1; k <= passes; k++) {
        if (k > 1) group += dwell;
        for (const u of units) { group += tt(p, startOf(u)); p = endOf(u); }
      }
      return item <= group;
    }

    // One process on one bed, with all its passes.
    function runPass(bed, pi, proc, mine, passes, cache, key, only) {
      const passNo = (k) => (passes > 1 ? k : null);
      // laser processes can wait between passes (the head stays put, the beam off)
      const dwell = isLaser ? Math.max(0, Number(proc.dwell) || 0) : 0;
      const dwellBefore = (k) => {
        if (k < 2 || !dwell) return;
        dwellTime += dwell;
        push({ kind: 'dwell', proc: pi, bed, dur: dwell, pass: k });
      };
      const speed = Math.max(0.1, Math.min(Number(proc.speed) || 1, vMax, isEngraveProc(proc) ? Infinity : MAX_PROCESS_SPEED));
      if (!isLaser) {
        const slot = toolSlot(proc.tool);
        if (curTool !== null && slot !== curTool) {
          toolChanges++;
          push({ kind: 'change', proc: pi, bed, dur: plot.toolChange, tool: slot });
          per[pi].time += plot.toolChange;
        }
        curTool = slot;
      }

      if (!isLaser && isPunch(proc, machine)) {
        // each line's strikes in a row; lines nearest next. A ring of strikes
        // starts at its strike nearest the head, an open line at its nearer end.
        let items = cache.get(key);
        if (!items) {
          const left = [];
          mine.forEach((e) => e.paths.forEach((path) => {
            if (only && !only.has(path)) return;
            const pts = punchPoints(path, proc);
            if (pts.length) left.push({ ent: e.id, pts, ring: !!path.c && !(proc.centre && path.p.length > 2) && pts.length > 1 });
          }));
          items = [];
          let p0 = at;
          const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
          while (left.length) {
            let bi = 0, bk = 0, bd = Infinity;
            left.forEach((it, i) => {
              const cand = it.ring ? it.pts.map((_, k) => k) : it.pts.length > 1 ? [0, it.pts.length - 1] : [0];
              for (const k of cand) { const d = d2(it.pts[k], p0); if (d < bd) { bd = d; bi = i; bk = k; } }
            });
            const it = left.splice(bi, 1)[0];
            const pts = it.ring ? it.pts.slice(bk).concat(it.pts.slice(0, bk)) : bk ? it.pts.slice().reverse() : it.pts;
            items.push({ ent: it.ent, pts });
            p0 = pts[pts.length - 1];
          }
          cache.set(key, items);
        }
        const hit = Math.max(0, Number(plot.punch) || 0);
        const punchOne = (it, k) => {
          travelTo(it.pts[0], bed, pi);
          let dur = it.pts.length * hit, len = 0;
          for (let i = 1; i < it.pts.length; i++) { const l = Math.hypot(it.pts[i][0] - it.pts[i - 1][0], it.pts[i][1] - it.pts[i - 1][1]); len += l; dur += moveT(l); }
          per[pi].time += dur;
          per[pi].ops++;
          per[pi].hits = (per[pi].hits || 0) + it.pts.length;
          punches += it.pts.length;
          push({ kind: 'op', mode: 'punch', proc: pi, bed, dur, ent: it.ent, path: { p: it.pts, c: false }, len, hits: it.pts.length, passes: 1, pass: passNo(k) });
          at = it.pts[it.pts.length - 1];
        };
        for (let k = 1; k <= passes; k++) items.forEach((it) => punchOne(it, k));
        return;
      }

      if (isLaser && proc.proc === 'Engrave') {
        // each separate island of artwork is engraved on its own, unless one
        // side-to-side scan across islands at the same height is quicker
        const dpi = Number(proc.f) || 500;
        // how this controller really engraves (measured), else from acc
        const rModel = rasterModelOf(machine);
        const over = rModel ? rModel.over : (speed * speed) / (2 * acc);
        const scan = engraveScan(proc);
        // an island's scan lines run top down, or bottom up (reversed)
        const rowsOf = (r, up) => (up ? r.rowsUp || (r.rowsUp = r.rows.slice().reverse()) : r.rows);
        const startAt = (rows) => [rows[0][1] - over, rows[0][0]];
        const endAt = (rows) => { const l = rows[rows.length - 1]; return [scan.uni || rows.length % 2 ? l[2] + over : l[1] - over, l[0]]; };
        const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
        // bottom up when set, or for "fastest" when the bottom line is nearer the head
        const goesUp = (r, from) => scan.dir === 'up' || (scan.dir === 'fastest' && dist(startAt(rowsOf(r, true)), from) < dist(startAt(r.rows), from));
        let isl = cache.get(key);
        if (!isl) {
          isl = rasterBands(rasterIslands(mine, dpi, speed, acc, opts.timeline, undefined, scan.uni, vTravel, rModel), mine, dpi, speed, acc, vTravel, opts.timeline, scan.uni, rModel);
          isl.forEach((r) => { per[pi].area += r.area; engArea += r.area; });
          // order the islands like cuts: nearest next
          {
            const left = isl.slice(), out = [];
            let p0 = at;
            while (left.length) {
              let bi = 0, bd = Infinity;
              left.forEach((r, i) => { const d = dist(startAt(rowsOf(r, goesUp(r, p0))), p0); if (d < bd) { bd = d; bi = i; } });
              const r = left.splice(bi, 1)[0];
              out.push(r);
              p0 = endAt(rowsOf(r, goesUp(r, p0)));
            }
            isl = out;
          }
          cache.set(key, isl);
        }
        const engrave = (r, k) => {
          const up = goesUp(r, at);
          const rows = rowsOf(r, up);
          travelTo(startAt(rows), bed, pi);
          per[pi].time += r.dur;
          per[pi].ops++;
          push({ kind: 'op', mode: 'raster', proc: pi, bed, dur: r.dur, box: r.b, rows: rows.length, step: r.step, ys: up && r.ys ? r.ys.slice().reverse() : r.ys, dir: up ? 'up' : 'down', uni: scan.uni, dpi, passes: 1, pass: passNo(k), ents: r.ents, shared: r.shared || 0, on: r.on });
          at = endAt(rows);
        };
        // fastest: each island's passes back to back unless whole rounds are
        // quicker; otherwise every island once, then every island again
        const rStart = (r) => startAt(rowsOf(r, scan.dir === 'up'));
        const rEnd = (r) => endAt(rowsOf(r, scan.dir === 'up'));
        if (cut.order === 'speed' && backToBack(isl, rStart, rEnd, passes, dwell)) isl.forEach((r) => { for (let k = 1; k <= passes; k++) { dwellBefore(k); engrave(r, k); } });
        else for (let k = 1; k <= passes; k++) { dwellBefore(k); isl.forEach((r) => engrave(r, k)); }
        return;
      }

      // the cut order is worked out once and repeated on later passes
      let ordered = cache.get(key);
      if (!ordered) {
        const items = [];
        // lines shared with another path of this process are cut once (commonLines)
        const shared = commonOf(pi, bed);
        mine.forEach((e) => e.paths.forEach((path, k) => {
          if (only && !only.has(path)) return;
          for (const q of shared.get(path) || [path]) items.push({ ent: e.id, k, path: q, orig: path });
        }));
        ordered = orderPaths(items, {
          nest: isLaser ? proc.proc === 'Cut' : /Knife/.test(proc.tool || ''),
          inside: cut.inside, order: 'speed', start: at, cost: opts.routeCost || routeCost, budget: opts.quick ? 0 : opts.routeBudget || 150, startClear: startClearOf(job, proc)
        });
        cache.set(key, ordered);
      }
      // consecutive paths of the same group (nesting layer / part layer) form a block
      const blocks = [];
      for (const it of ordered) {
        const b = blocks[blocks.length - 1];
        if (b && b.key === it.blk) b.items.push(it);
        else blocks.push({ key: it.blk, items: [it] });
      }
      const cutOne = (it, k) => {
        const p = it.path.p;
        if (p.length < 2) return;
        travelTo(p[0], bed, pi);
        const L = polyLen(p, it.path.c);
        // a Trotec as measured (cutModelOf), else from acc segment by segment
        let dur = cModel ? cutModelTime(p, it.path.c, speed, cModel) : polyTime(p, it.path.c, speed, acc);
        if (!isLaser) {
          dur += plot.toolDown + plot.toolUp;
          if (proc.dash) dur += Math.floor(L / Math.max(0.5, (Number(proc.dl) || 5) + (Number(proc.gl) || 2))) * plot.dashLift;
        }
        cutLen += L;
        per[pi].cut += L;
        per[pi].time += dur;
        per[pi].ops++;
        push({ kind: 'op', mode: 'vector', proc: pi, bed, dur, ent: it.ent, path: it.path, len: L, passes: 1, pass: passNo(k) });
        at = it.path.c ? p[0] : p[p.length - 1];
      };
      for (const blk of blocks) {
        // fastest: repeat each path straight away (a closed path ends where it
        // starts, so the next pass needs no travel); otherwise the whole group
        // once, then the whole group again
        const live = blk.items.filter((it) => it.path.p.length >= 2);
        const vEnd = (it) => (it.path.c ? it.path.p[0] : it.path.p[it.path.p.length - 1]);
        if (cut.order === 'speed' && backToBack(live, (it) => it.path.p[0], vEnd, passes, dwell)) live.forEach((it) => { for (let k = 1; k <= passes; k++) { dwellBefore(k); cutOne(it, k); } });
        else for (let k = 1; k <= passes; k++) { dwellBefore(k); blk.items.forEach((it) => cutOne(it, k)); }
      }
    }

    return {
      total: t,
      perProcess: per.filter((p) => p.ops > 0),
      travel, travelTime: travelT, travelLegs: trav, home, cutOrder: cut, inspectTime, dwellTime, marks: marks.length,
      cutLen, engArea, toolChanges, feeds, punches, beds: nBeds, procOrder: order, repeats, moves,
      machine: { speed: vMax, acc, travelSpeed: vTravel, travelAcc: accTravel, jerk },
      timeline: opts.timeline ? timeline : undefined
    };
  }

  // Head position at time t along a timeline (for the Simulation page).
  function headAt(timeline, t) {
    if (!timeline.length) return { x: 0, y: 0, op: null, i: -1 };
    let lo = 0, hi = timeline.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (timeline[mid].end <= t) lo = mid + 1;
      else hi = mid;
    }
    const op = timeline[lo];
    const f = op.dur > 0 ? Math.max(0, Math.min(1, (t - op.start) / op.dur)) : 1;
    let x = 0, y = 0;
    if (op.kind === 'travel') {
      x = op.from[0] + (op.to[0] - op.from[0]) * f;
      y = op.from[1] + (op.to[1] - op.from[1]) * f;
    } else if (op.kind === 'op' && (op.mode === 'vector' || op.mode === 'punch')) {
      const p = op.path.c ? op.path.p.concat([op.path.p[0]]) : op.path.p;
      let want = f * (op.len || polyLen(op.path.p, op.path.c));
      x = p[0][0]; y = p[0][1];
      for (let i = 1; i < p.length; i++) {
        const l = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
        if (want <= l) {
          const k = l ? want / l : 0;
          x = p[i - 1][0] + (p[i][0] - p[i - 1][0]) * k;
          y = p[i - 1][1] + (p[i][1] - p[i - 1][1]) * k;
          break;
        }
        want -= l;
        x = p[i][0]; y = p[i][1];
      }
    } else if (op.kind === 'inspect') {
      x = op.at[0]; y = op.at[1];
    } else if (op.kind === 'op' && op.mode === 'raster') {
      const b = op.box;
      const rows = Math.max(1, op.rows);
      const r = Math.min(rows - 1, Math.floor(f * rows));
      const fr = f * rows - r;
      // both ways: alternate lines run back; one way: every line left to right
      x = b.x0 + (b.x1 - b.x0) * (!op.uni && r % 2 ? 1 - fr : fr);
      if (op.ys && op.ys.length) {
        const k = Math.min(op.ys.length - 1, Math.floor((r / rows) * op.ys.length));
        y = op.ys[k];
      } else {
        const k = r / Math.max(1, rows - 1);
        y = op.dir === 'up' ? b.y1 - (b.y1 - b.y0) * k : b.y0 + (b.y1 - b.y0) * k;
      }
    } else {
      const prev = timeline[lo - 1];
      const pt = prev ? (prev.kind === 'travel' ? prev.to : headAt(timeline, prev.end - 1e-9)) : { x: 0, y: 0 };
      x = Array.isArray(pt) ? pt[0] : pt.x;
      y = Array.isArray(pt) ? pt[1] : pt.y;
    }
    return { x, y, op, i: lo, f };
  }

  function fmtDuration(s, long) {
    s = Math.max(0, Math.round(s || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    if (!long) return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(sec).padStart(2, '0');
    if (h) return h + ' h ' + String(m).padStart(2, '0') + ' min';
    if (m) return m + ' min ' + String(sec).padStart(2, '0') + ' s';
    return sec + ' s';
  }
  const fmtLen = (mm) => (mm >= 1000 ? (mm / 1000).toFixed(1) + ' m' : Math.round(mm) + ' mm');
  // areas in mm², switching to m² from one square metre
  // A point inside a closed path (the middle of its first span across its
  // middle height), for telling which shapes lie inside which
  function insidePoint(p) {
    let y0 = Infinity, y1 = -Infinity;
    for (const q of p) { if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
    const y = (y0 + y1) / 2 + (y1 - y0) * 1e-4;
    const xs = [];
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      const a = p[j], b = p[i];
      if ((a[1] > y) !== (b[1] > y)) xs.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
    }
    xs.sort((u, v) => u - v);
    return xs.length >= 2 ? [(xs[0] + xs[1]) / 2, y] : p[0];
  }
  // The area of some objects, mm²: their closed outlines, with a shape inside
  // another taken out of it (even-odd, as it is cut), so a part with slots
  // gives the material it's made of. Shapes side by side simply add up.
  function areaOf(ents) {
    const polys = [];
    for (const e of ents || []) {
      if (e.hidden) continue;
      for (const q of e.paths) {
        if (!q.c || q.p.length < 3) continue;
        const a = Math.abs(polyArea(q.p));
        if (a > 1e-9) polys.push({ p: q.p, a, b: entityBox({ paths: [q] }) });
      }
    }
    polys.sort((u, v) => v.a - u.a);
    let total = 0;
    polys.forEach((q, i) => {
      const [x, y] = insidePoint(q.p);
      let depth = 0;
      for (let j = 0; j < i; j++) {
        const o = polys[j];
        if (o.a <= q.a || x < o.b.x0 || x > o.b.x1 || y < o.b.y0 || y > o.b.y1) continue;
        if (pointInPoly(x, y, o.p)) depth++;
      }
      total += depth % 2 ? -q.a : q.a;
    });
    return Math.max(0, total);
  }
  const fmtArea = (mm2) => (mm2 >= 1e6 ? (mm2 / 1e6).toFixed(2) + ' m²' : Math.round(mm2 || 0).toLocaleString('en-GB') + ' mm²');

  // A material's presets for one machine: its own list (each machine can
  // need different power settings), else the shared list for its type.
  function presetsFor(mat, machine) {
    if (!mat || !mat.presets || !machine) return [];
    const own = mat.presets[machine.id];
    return Array.isArray(own) ? own : mat.presets[machine.type] || [];
  }

  // ---------------------------------------------------------------- processing speed limit
  // No machine moves faster than this while cutting or plotting (owner's
  // rule): the speed controls stop here, presets are held to it, and a
  // process set faster runs at this speed (the estimate and the package).
  // Engraving is limited by the machine's own travel speed instead.
  const MAX_PROCESS_SPEED = 200;
  const isEngraveProc = (p) => !!p && p.proc === 'Engrave';
  // the fastest a process may run on a machine
  const speedLimitOf = (p, machine) => {
    if (!isEngraveProc(p)) return MAX_PROCESS_SPEED;
    const info = (machine && machine.info) || {};
    return Number(info.speed) || DEFAULTS[machine && machine.type === 'plotter' ? 'plotter' : 'laser'].speed;
  };
  const processSpeedOf = (p, machine) => Math.min(speedLimitOf(p, machine), Number(p && p.speed) || 0);
  const capSpeeds = (list) => list.map((p) => (!isEngraveProc(p) && Number(p.speed) > MAX_PROCESS_SPEED ? { ...p, speed: MAX_PROCESS_SPEED } : p));

  // ---------------------------------------------------------------- default presets
  // Starting presets for a material, scaled by thickness (mm).
  function defaultPresets(type, t) { return capSpeeds(defaultPresetsRaw(type, t)); }
  function defaultPresetsRaw(type, t) {
    t = Number(t) || 3;
    if (type === 'plotter') {
      const ks = Math.max(150, Math.round(450 - t * 30));
      return [
        { name: 'Knife through', tool: 'T1 · Knife', speed: ks, passes: t > 4 ? 2 : 1, dash: false, dl: 5, gl: 2, out: true, aci: [1] },
        { name: 'Perforate', tool: 'T1 · Knife', speed: ks, passes: 1, dash: true, dl: 8, gl: 2, out: true, aci: [6] },
        { name: 'V-cut 45°', tool: 'T2 · V-cut 45°', speed: 250, passes: 1, dash: false, dl: 5, gl: 2, out: true, aci: [5] },
        { name: 'Crease', tool: 'T3 · Crease wheel', speed: 300, passes: 1, dash: false, dl: 5, gl: 2, out: true, aci: [3] },
        { name: 'Pen', tool: 'T4 · Pen', speed: 500, passes: 1, dash: false, dl: 5, gl: 2, out: false, aci: [7, 8] }
      ].map((p) => ({ ...p, adv: {} }));
    }
    const cs = Math.max(4, Math.round(60 / t));
    return [
      { name: 'Cut contour', proc: 'Cut', power: 90, speed: cs, f: 5000, passes: 1, air: 'On', dash: false, dl: 5, gl: 2, out: true, aci: [1, 6] },
      { name: 'Tear-off line', proc: 'Cut', power: 90, speed: cs, f: 5000, passes: 1, air: 'On', dash: true, dl: 4, gl: 1, out: true, aci: [3] },
      { name: 'Engrave outline', proc: 'Engrave', power: 45, speed: 300, f: 500, passes: 1, air: 'Off', dash: false, dl: 5, gl: 2, out: true, aci: [5] },
      { name: 'Engrave fill', proc: 'Engrave', power: 60, speed: 400, f: 500, passes: 1, air: 'Off', dash: false, dl: 5, gl: 2, out: true, aci: [7] },
      { name: 'Kiss cut', proc: 'Cut', power: 40, speed: cs * 3, f: 5000, passes: 1, air: 'On', dash: false, dl: 5, gl: 2, out: false, aci: [] }
    ].map((p) => ({ ...p, adv: {} }));
  }

  // What a new material starts with: one cut and one engrave on a laser
  // (ACI 1 and 7), one knife cut on a plotter (ACI 1). The operator adds the rest.
  function starterPresets(type, t) {
    const all = defaultPresets(type, t);
    if (type === 'plotter') return [{ ...all.find((p) => p.name === 'Knife through'), aci: [1] }];
    return [{ ...all.find((p) => p.name === 'Cut contour'), aci: [1] }, { ...all.find((p) => p.name === 'Engrave fill'), aci: [7] }];
  }

  // Starting presets for metal sheet. On a CO2 laser bare metal is marked
  // through a marking spray/coating (anodised aluminium marks directly);
  // cutting needs a fibre source or very thin sheet, hence the slow cut.
  function metalPresets(t) { return capSpeeds(metalPresetsRaw(t)); }
  function metalPresetsRaw(t) {
    t = Number(t) || 1;
    return [
      { name: 'Cut contour', proc: 'Cut', power: 100, speed: Math.max(1, Math.round(10 / t)), f: 5000, passes: t > 1 ? 2 : 1, air: 'On', dash: false, dl: 5, gl: 2, out: true, aci: [1, 6] },
      { name: 'Engrave outline', proc: 'Engrave', power: 90, speed: 150, f: 500, passes: 1, air: 'Off', dash: false, dl: 5, gl: 2, out: true, aci: [5] },
      { name: 'Engrave fill', proc: 'Engrave', power: 100, speed: 120, f: 600, passes: 1, air: 'Off', dash: false, dl: 5, gl: 2, out: true, aci: [7] }
    ].map((p) => ({ ...p, adv: {} }));
  }

  // ---------------------------------------------------------------- thermal
  // Reference properties, fixed (not editable per material): density kg/m³,
  // specific heat J/kg·K, conductivity W/m·K, the temperature where the
  // material is damaged, and absorption of the beam (CO2 10.6 µm / fibre
  // 1.06 µm, room-temperature values from Steen & Mazumder, Laser Material
  // Processing). `src` names where the bulk values come from.
  const THERMAL = {
    acrylic: { name: 'Cast acrylic (PMMA)', rho: 1190, c: 1470, k: 0.19, aCO2: 0.95, aFiber: 0.1, limit: 105, limitLabel: 'softens (glass transition)', src: 'Evonik PLEXIGLAS GS technical data' },
    wood: { name: 'Plywood', rho: 680, c: 1600, k: 0.17, aCO2: 0.9, aFiber: 0.3, limit: 250, limitLabel: 'scorches', src: 'EN ISO 10456 (plywood); charring ≈ 250 °C' },
    mdf: { name: 'MDF / fibreboard', rho: 750, c: 1700, k: 0.17, aCO2: 0.9, aFiber: 0.3, limit: 250, limitLabel: 'scorches', src: 'EN ISO 10456 (fibreboard); charring ≈ 250 °C' },
    card: { name: 'Paper board', rho: 700, c: 1340, k: 0.07, aCO2: 0.85, aFiber: 0.3, limit: 230, limitLabel: 'can ignite', src: 'Engineering ToolBox (paper/cardboard); paper ignition ≈ 230 °C' },
    foam: { name: 'Polystyrene foam board', rho: 30, c: 1300, k: 0.035, aCO2: 0.8, aFiber: 0.2, limit: 90, limitLabel: 'foam melts', src: 'EN ISO 10456 (EPS); polystyrene softens ≈ 90–100 °C' },
    film: { name: 'Polyester film (PET)', rho: 1390, c: 1170, k: 0.15, aCO2: 0.9, aFiber: 0.1, limit: 150, limitLabel: 'film shrinks', src: 'DuPont Teijin Mylar physical properties' },
    magnetic: { name: 'Flexible magnet (ferrite in rubber)', rho: 3600, c: 900, k: 0.5, aCO2: 0.9, aFiber: 0.5, limit: 85, limitLabel: 'demagnetises', src: 'Typical flexible-magnet data sheets (max. working 85 °C)' },
    ss304: { name: 'Stainless steel 304', rho: 8000, c: 500, k: 16.2, aCO2: 0.1, aFiber: 0.35, limit: 1400, limitLabel: 'melts', src: 'AISI 304 data (ASM Handbook); melts 1400–1450 °C', mech: { E: 193, alpha: 17.3, nu: 0.29, yield: 205, src: 'ASTM A240 304 minimum yield; ASM thermal expansion 0–100 °C' } },
    ss316: { name: 'Stainless steel 316', rho: 8000, c: 500, k: 16.3, aCO2: 0.1, aFiber: 0.35, limit: 1375, limitLabel: 'melts', src: 'AISI 316 data (ASM Handbook); melts 1375–1400 °C', mech: { E: 193, alpha: 15.9, nu: 0.3, yield: 205, src: 'ASTM A240 316 minimum yield; ASM thermal expansion 0–100 °C' } },
    mildsteel: { name: 'Mild steel (1018)', rho: 7870, c: 486, k: 51.9, aCO2: 0.1, aFiber: 0.35, limit: 1420, limitLabel: 'melts', src: 'AISI 1018 data (ASM Handbook); melts ≈ 1420–1460 °C', mech: { E: 205, alpha: 12, nu: 0.29, yield: 220, src: 'AISI 1018 hot rolled (ASM Handbook)' } },
    aluminium: { name: 'Aluminium 5052', rho: 2680, c: 880, k: 138, aCO2: 0.03, aFiber: 0.1, limit: 607, limitLabel: 'melts', src: 'Aluminium 5052-H32 data (ASM Handbook); melts 607–650 °C', mech: { E: 70.3, alpha: 23.8, nu: 0.33, yield: 193, src: 'Aluminium 5052-H32 (ASM Handbook)' } },
    anodised: { name: 'Anodised aluminium 5005', rho: 2700, c: 900, k: 200, aCO2: 0.8, aFiber: 0.3, limit: 632, limitLabel: 'melts', src: 'Aluminium 5005 data (ASM Handbook); the oxide layer absorbs 10.6 µm', mech: { E: 68.9, alpha: 23.8, nu: 0.33, yield: 165, src: 'Aluminium 5005-H34 (ASM Handbook)' } },
    brass: { name: 'Brass C26000', rho: 8530, c: 375, k: 120, aCO2: 0.03, aFiber: 0.1, limit: 915, limitLabel: 'melts', src: 'C26000 cartridge brass (Copper Development Association); melts 915–955 °C', mech: { E: 110, alpha: 19.9, nu: 0.375, yield: 275, src: 'C26000 quarter-hard (Copper Development Association)' } }
  };
  // Reference properties for a material, matched on its name and group.
  // Values stored on a material are ignored; no match means no thermal data.
  function thermalKey(mat) {
    const n = (((mat && mat.name) || '') + ' ' + ((mat && mat.g) || '')).toLowerCase();
    if (/anodi/.test(n)) return 'anodised';
    if (/alumin/.test(n)) return 'aluminium';
    if (/316/.test(n)) return 'ss316';
    if (/stainless|304/.test(n)) return 'ss304';
    if (/steel/.test(n)) return 'mildsteel';
    if (/brass/.test(n)) return 'brass';
    if (/acryl|pmma|perspex|plexi/.test(n)) return 'acrylic';
    if (/mdf|fibreboard|fiberboard|hardboard/.test(n)) return 'mdf';
    if (/foam|polystyrene/.test(n)) return 'foam';
    if (/magnet/.test(n)) return 'magnetic';
    if (/film|polyester|\bpet\b|mylar/.test(n)) return 'film';
    if (/board|card|grey|paper/.test(n)) return 'card';
    if (/wood|ply|birch|oak|poplar|bamboo/.test(n)) return 'wood';
    return null;
  }
  // Sheet metal bends when one area gets hotter than the rest: the hot area
  // tries to expand and the cold sheet around it holds it back, squeezing it
  // (a hot disc in a large cold plate: σ = E·α·ΔT / 2). Two limits, as a rise
  // in °C over the cold sheet:
  //  - set: the squeeze reaches the yield strength, so the bend stays after
  //    it cools: ΔT = 2·σy / (E·α), whatever the size of the hot area;
  //  - bow: a wide hot area on thin sheet buckles out of plane first (a disc
  //    of radius a, held at its edge: σcr = 1.22·E·(t/a)² / (1 − ν²)), so
  //    ΔT = 2.45·(t/a)² / ((1 − ν²)·α). It springs back once the heat evens out
  //    unless it also went past set.
  // Strengths at room temperature; hot metal yields sooner, so these are on
  // the high side once the sheet is a few hundred °C.
  function bendLimit(props, tMm, hotDiaMm) {
    const m = props && props.mech;
    if (!m) return null;
    const alpha = m.alpha * 1e-6;
    const set = (2 * m.yield) / (m.E * 1000 * alpha);
    const a = Math.max(0.5, (Number(hotDiaMm) || 0) / 2);
    const bow = hotDiaMm > 0 ? (2.45 * Math.pow(tMm / a, 2)) / ((1 - m.nu * m.nu) * alpha) : Infinity;
    return { set, bow, rise: Math.min(set, bow), by: bow < set ? 'bow' : 'set' };
  }
  function thermalOf(mat) {
    const key = thermalKey(mat);
    return key ? { key, ...THERMAL[key] } : null;
  }
  // The material's colour, from its name (clear, black, white…) or else its
  // swatch: { label, dark 0–1, clear }. null when neither says (the default
  // swatch is not a colour).
  const DEFAULT_SWATCH = '#e1e4e8';
  function colourOf(mat) {
    const n = (((mat && mat.name) || '') + ' ' + ((mat && mat.notes) || '')).toLowerCase();
    if (/clear|transparent|crystal/.test(n)) return { label: 'Clear', dark: 0, clear: true };
    if (/frost|translucent|opal/.test(n)) return { label: 'Translucent', dark: 0.1, clear: true };
    if (/black/.test(n)) return { label: 'Black', dark: 1 };
    if (/white/.test(n)) return { label: 'White', dark: 0 };
    const named = [['grey', 0.5], ['gray', 0.5], ['red', 0.55], ['blue', 0.65], ['green', 0.6], ['yellow', 0.2], ['orange', 0.35], ['brown', 0.7], ['silver', 0.3], ['gold', 0.35]].find(([w]) => new RegExp('\\b' + w + '\\b').test(n));
    if (named) return { label: named[0][0].toUpperCase() + named[0].slice(1), dark: named[1] };
    const sw = String((mat && mat.sw) || '').toLowerCase();
    const m = sw.match(/^#([0-9a-f]{6})$/);
    if (!m || sw === DEFAULT_SWATCH) return null;
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return { label: 'Swatch ' + sw.toUpperCase(), dark: Math.round((1 - lum) * 100) / 100 };
  }
  // Beam absorption for a material and its colour. At CO2's 10.6 µm plastics,
  // wood and paper absorb whatever their colour, so colour moves it only a
  // little (±3 %); at fibre's 1.06 µm a clear or white sheet lets most of the
  // beam through or reflects it and a black one takes most of it. Bare metals
  // reflect either way (no colour).
  const BARE_METAL = new Set(['ss304', 'ss316', 'mildsteel', 'aluminium', 'brass']);
  // Bare metal marked through a marking spray (CerMark, TherMark, Enduramark…):
  // the coating is made to take the beam and fuses onto the metal, so most of
  // the power ends up in the sheet. No published absorption figure at 10.6 µm,
  // so 70 % is an estimate (dark ceramic coatings absorb ≈ 80–90 %, less what
  // the coating reflects or burns off).
  const SPRAY_ABSORB = 0.7;
  const isBareMetal = (props) => !!props && BARE_METAL.has(props.key);
  // whether the heat model takes the metal as sprayed: the job's own choice
  // (Simulation → Thermal map → Marking spray), else the material's name or notes
  const markingSprayOf = (mat, job) => (job && typeof job.thermalSpray === 'boolean' ? job.thermalSpray
    : /spray|coated|cermark|thermark|enduramark|marking compound/i.test(((mat && mat.name) || '') + ' ' + ((mat && mat.notes) || '')));
  function absorptionOf(props, mat, fibre, spray) {
    if (spray && isBareMetal(props)) return { absorb: SPRAY_ABSORB, colour: null, spray: true };
    const base = fibre ? props.aFiber : props.aCO2;
    const col = BARE_METAL.has(props.key) ? null : colourOf(mat);
    if (!col) return { absorb: base, colour: null };
    if (!fibre) return { absorb: Math.min(0.98, Math.max(0.02, base + (col.dark - 0.5) * 0.06)), colour: col };
    const lo = col.clear ? 0.03 : 0.08, hi = 0.9;
    return { absorb: Math.round((lo + (hi - lo) * col.dark) * 100) / 100, colour: col };
  }

  /**
   * Heat build-up in the sheet during a job. The sheet is split into cells;
   * the laser's absorbed power (rated power × process power × absorption,
   * less the part carried off with the cut/vaporised material) is added at
   * the head as it moves along the simulated toolpath, then the heat spreads
   * through the material and is lost to the air from both faces.
   * Temperatures are cell averages (a few mm across), not the spot itself.
   */
  function thermalSim(job, machine, material, timeline) {
    const info = (machine && machine.info) || {};
    const props = thermalOf(material);
    if (!props) return null;
    const fibre = /fib/i.test(info.source || '');
    // the material's colour changes how much of the beam it takes (mostly on
    // fibre); bare metal takes far more through a marking spray
    const spray = isBareMetal(props) && markingSprayOf(material, job);
    const { absorb, colour } = absorptionOf(props, material, fibre, spray);
    const rated = Number(info.power) || 80;
    const t_m = Math.max(0.1, Number(material && material.t) || 3) / 1000;
    // Every laser has a robust extraction system, so the sheet is cooled by
    // forced airflow rather than still air (h ≈ 10 W/m²·K): ≈ 50 W/m²·K across
    // the top and ≈ 25 underneath, where the air is drawn through the bed.
    const T0 = 20, hTop = 50, hBottom = 25;
    // area covered by the job (+ margin)
    const b = boxOf((job.entities || []).filter((e) => !e.hidden));
    if (!boxValid(b) || !timeline || !timeline.length) return null;
    const pad = 15;
    const x0 = b.x0 - pad, y0 = b.y0 - pad, W = b.x1 - b.x0 + 2 * pad, H = b.y1 - b.y0 + 2 * pad;
    const total = timeline[timeline.length - 1].end;
    const a = props.k / (props.rho * props.c); // m²/s
    let dx = Math.max(1, Math.max(W, H) / 110);
    // keep the work bounded: coarser cells for very conductive metals or long jobs
    for (;;) {
      const dxm = dx / 1000, dt = Math.min(0.25, (0.2 * dxm * dxm) / a);
      const work = (total / dt) * Math.ceil(W / dx) * Math.ceil(H / dx);
      if (work < 1.5e8 || dx > 40) break;
      dx *= 1.4;
    }
    const nx = Math.max(2, Math.ceil(W / dx)), ny = Math.max(2, Math.ceil(H / dx));
    const dxm = dx / 1000;
    const dt = Math.min(0.25, (0.2 * dxm * dxm) / a);
    const C = props.rho * props.c * dxm * dxm * t_m; // J/K per cell
    const cool = (hTop + hBottom) / (props.rho * props.c * t_m); // 1/s
    const lam = (a * dt) / (dxm * dxm);
    // fastest head speed in the job, to sample the head often enough
    const vmax = Math.max(50, ...job.processes.map((p) => Number(p.speed) || 0));
    const samples = Math.max(1, Math.min(200, Math.ceil((dt * vmax) / (dx / 2))));
    const powerOf = (op) => {
      const p = job.processes[op.proc];
      if (!p || op.kind !== 'op') return 0;
      // most of a cut's energy leaves with the vaporised material; engraving
      // keeps more, and marking metal (nothing is removed) keeps nearly all of it
      const residual = props.mech ? (p.proc === 'Cut' ? 0.5 : 0.9) : p.proc === 'Cut' ? 0.3 : 0.45;
      // engraving: the beam is only on while crossing the artwork, not while
      // the head turns round past each end of a line
      const duty = op.mode === 'raster' && op.on > 0 && op.dur > 0 ? Math.min(1, op.on / op.dur) : 1;
      return rated * ((Number(p.power) || 0) / 100) * absorb * residual * duty;
    };
    let T = new Float32Array(nx * ny).fill(T0), N = new Float32Array(nx * ny);
    let time = 0, peak = T0, peakAt = 0;
    // sheet metal: the hot area (where the rise is at least half the hottest
    // cell's) and how close it is to bending (bendLimit), worst so far
    const tMm = t_m * 1000;
    const hotSpot = () => {
      let m = T0;
      for (let k = 0; k < T.length; k++) if (T[k] > m) m = T[k];
      const rise = m - T0;
      if (rise < 0.5) return { rise: 0, dia: 0, limit: bendLimit(props, tMm, 0) };
      let n = 0;
      for (let k = 0; k < T.length; k++) if (T[k] - T0 >= rise / 2) n++;
      const dia = 2 * Math.sqrt((n * dx * dx) / Math.PI);
      return { rise, dia, limit: bendLimit(props, tMm, dia) };
    };
    let bend = 0, bendAt = 0, lastBend = -1;
    const snaps = [{ time: 0, T: T.slice(), peak, peakAt, bend, bendAt }];
    const step = () => {
      // heat from the beam
      for (let s = 1; s <= samples; s++) {
        const hd = headAt(timeline, time + (dt * s) / samples);
        const P = hd.op ? powerOf(hd.op) : 0;
        if (!P) continue;
        const i = Math.floor((hd.x - x0) / dx), j = Math.floor((hd.y - y0) / dx);
        if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
        T[j * nx + i] += (P * dt) / samples / C;
      }
      // spread and cool (insulated edges)
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const k = j * nx + i, v = T[k];
          const l = i > 0 ? T[k - 1] : v, r = i < nx - 1 ? T[k + 1] : v, u = j > 0 ? T[k - nx] : v, d = j < ny - 1 ? T[k + nx] : v;
          N[k] = v + lam * (l + r + u + d - 4 * v) - dt * cool * (v - T0);
        }
      }
      const tmp = T; T = N; N = tmp;
      time += dt;
      for (let k = 0; k < T.length; k++) if (T[k] > peak) { peak = T[k]; peakAt = time; }
      if (props.mech && time - lastBend >= 0.5) {
        lastBend = time;
        const h = hotSpot();
        const f = h.limit ? h.rise / h.limit.rise : 0;
        if (f > bend) { bend = f; bendAt = time; }
      }
      if (time - snaps[snaps.length - 1].time >= 5) snaps.push({ time, T: T.slice(), peak, peakAt, bend, bendAt });
    };
    const api = {
      nx, ny, dx, x0, y0, T0, props, absorb, colour, fibre, spray, cellMm: dx,
      get T() { return T; }, get time() { return time; }, get peak() { return peak; }, get peakAt() { return peakAt; },
      // sheet metal only: the hot area now { rise, dia, limit }, and the worst
      // share of the bending limit reached so far (1 = starts to bend) and when
      hotSpot, get bend() { return bend; }, get bendAt() { return bendAt; }, tMm,
      // advance (or rewind to a snapshot and advance) to time t
      to(t) {
        t = Math.max(0, Math.min(total, t));
        if (t < time) {
          let s = snaps[0];
          for (const x of snaps) if (x.time <= t) s = x;
          T = s.T.slice(); time = s.time; peak = s.peak; peakAt = s.peakAt; bend = s.bend; bendAt = s.bendAt; lastBend = -1;
          snaps.length = snaps.indexOf(s) + 1;
        }
        while (time + dt <= t) step();
        return api;
      },
      at(x, y) {
        const i = Math.floor((x - x0) / dx), j = Math.floor((y - y0) / dx);
        return i < 0 || j < 0 || i >= nx || j >= ny ? T0 : T[j * nx + i];
      },
      max() { let m = T0; for (let k = 0; k < T.length; k++) if (T[k] > m) m = T[k]; return m; }
    };
    return api;
  }

  // ---------------------------------------------------------------- reg marks
  const bedOf = (machine) => (machine && machine.info && machine.info.bed) || (machine && machine.type === 'plotter' ? [1600, 1000] : [813, 508]);
  const REG_NEEDED = { pos: 2, linear: 3, nonlinear: 3 };
  // Colours assigned to the reg-mark process, while reg marks are switched on.
  function regMarkAci(job) {
    if (!job.regMode || job.regMode === 'off') return new Set();
    return new Set(job.processes.filter(isRegProc).flatMap((p) => p.aci || []));
  }
  // What the camera looks for (job.regKind; Pathline Run reads it as each
  // inspect step's kind, from Run 0.7.13):
  //  - 'dot': a printed dark dot on white (the default, and what older jobs mean);
  //  - 'hole': a hole already cut through the plate, white card under it;
  //  - 'corner': the plate's own corners, on a white background. The plate is
  //    a box (rectangle along X and Y, corners square or rounded) drawn in the
  //    Registration marks colour; its corners are where its straight edges meet.
  //  - 'edge': part edges, for a full printed sheet with no printed marks.
  //    The camera reads four printed corners, fitted linearly. The boxes it
  //    reads are rectangles along X and Y (square or rounded): boxes in the
  //    Registration marks colour, which aren't cut, when that process has a
  //    colour; otherwise the parts' own cut outlines. By default the
  //    corners are the outer corners of the boxes at the sheet's corners; each
  //    can be moved to any corner of any box (job.edgeCorners). Sent to Run as
  //    plate corners ('corner', with toward and r).
  const REG_KINDS = ['dot', 'hole', 'corner', 'edge'];
  const regKindOf = (job) => (job && REG_KINDS.includes(job.regKind) ? job.regKind : 'dot');
  // plate corners read: job.regCorners (1–3), else from the mode (2 for
  // Position & rotation, 3 otherwise). Run fits corners by shift and turn
  // only, whatever the mode, and one corner is enough (its two edges give the turn)
  // Part edges always read 4 corners
  const regCornersOf = (job) => {
    if (regKindOf(job) === 'edge') return 4;
    const n = Math.round(Number(job && job.regCorners));
    return n >= 1 && n <= 3 ? n : job && job.regMode === 'pos' ? 2 : 3;
  };
  // part edges read boxes in the Registration marks colour when that process
  // has a colour, else the parts' cut lines
  const edgeSourceOf = (job) => (job && (job.processes || []).some((p) => isRegProc(p) && (p.aci || []).length) ? 'mark' : 'cut');
  const EDGE_SLOTS = ['tl', 'tr', 'bl', 'br'];
  // what the operator has to do for each kind (job sheet and the marks menu)
  const REG_TIPS = {
    hole: 'Put white card or paper under the plate, so the holes show light.',
    corner: 'Draw the plate\'s outline as a box in the Registration marks colour. Lay the plate on white, with at least 10 mm of white showing past both edges at each corner that\'s read. Don\'t push those corners against a fence.',
    edge: 'The camera reads four printed corners (the Ls on the bed; drag one to read another corner): on the cut lines, or on a box given the Registration marks colour, which is not cut. Print a sharp edge there (no bleed past it), and on clear material put white paper or card under those corners.'
  };
  // which corners, by count: the diagonal for two (the longest baseline)
  const CORNER_SETS = { 1: ['tl'], 2: ['tl', 'br'], 3: ['tl', 'tr', 'bl'], 4: ['tl', 'tr', 'bl', 'br'] };
  // toward: which way the plate lies from the corner, along X and Y
  const CORNERS = { tl: { fx: 0, fy: 0, toward: [1, 1] }, tr: { fx: 1, fy: 0, toward: [-1, 1] }, bl: { fx: 0, fy: 1, toward: [1, -1] }, br: { fx: 1, fy: 1, toward: [-1, -1] } };
  // The plate for plate corners: the biggest closed shape in the mark colour.
  // { e, box, r: corner radius (0 for square corners), square: it is a
  // rectangle along X and Y, count: objects in the mark colour } or null
  function plateOutline(job) {
    const acis = regMarkAci(job);
    const ents = (job.entities || []).filter((e) => !e.hidden && acis.has(e.aci));
    let best = null;
    for (const e of ents) {
      const p = e.paths.find((q) => q.c && q.p.length > 2);
      if (!p) continue;
      const a = Math.abs(polyArea(p.p));
      if (!best || a > best.a) best = { e, p, a };
    }
    if (!best) return ents.length ? { e: null, count: ents.length } : null;
    const b = entityBox({ paths: [best.p] });
    const W = b.x1 - b.x0, H = b.y1 - b.y0;
    // a rounded corner of radius r leaves its arc r·(√2 − 1) from the box's
    // corner along the diagonal: the nearest outline point gives r
    const near = (x, y) => best.p.p.reduce((m, q) => Math.min(m, Math.hypot(q[0] - x, q[1] - y)), Infinity);
    const rs = [[b.x0, b.y0], [b.x1, b.y0], [b.x0, b.y1], [b.x1, b.y1]].map(([x, y]) => near(x, y) / (Math.SQRT2 - 1));
    let r = Math.min(...rs);
    if (r < 0.2) r = 0;
    r = Math.round(r * 10) / 10;
    // a rectangle along X and Y fills its box, less the rounded corners
    const square = Math.abs(best.a - (W * H - (4 - Math.PI) * r * r)) <= 0.02 * W * H && W > 2 * r && H > 2 * r;
    return { e: best.e, box: b, r, square, count: ents.length };
  }
  // A closed path's box and corner radius, and whether it is a rectangle along
  // X and Y (square or rounded corners): { box, r, square }
  function rectShape(path) {
    const b = entityBox({ paths: [path] });
    const W = b.x1 - b.x0, H = b.y1 - b.y0;
    const a = Math.abs(polyArea(path.p));
    // a rounded corner of radius r leaves its arc r·(√2 − 1) from the box's corner along the diagonal
    const near = (x, y) => path.p.reduce((m, q) => Math.min(m, Math.hypot(q[0] - x, q[1] - y)), Infinity);
    let r = Math.min(...[[b.x0, b.y0], [b.x1, b.y0], [b.x0, b.y1], [b.x1, b.y1]].map(([x, y]) => near(x, y) / (Math.SQRT2 - 1)));
    if (r < 0.2) r = 0;
    r = Math.round(r * 10) / 10;
    const square = W > 2 * r && H > 2 * r && Math.abs(a - (W * H - (4 - Math.PI) * r * r)) <= 0.02 * W * H;
    return { box: b, r, square };
  }
  // Part edges: the boxes the camera can read. From boxes in the Registration
  // marks colour when it has one, else the parts' cut outlines (output laser
  // Cut processes): an object's biggest closed path that is a
  // rectangle along X and Y, 10 mm or more each way. [{ e, box, r }]
  function edgeBoxes(job) {
    const acis = edgeSourceOf(job) === 'mark'
      ? new Set(job.processes.filter(isRegProc).flatMap((p) => p.aci || []))
      : new Set(job.processes.filter((p) => p.proc === 'Cut' && p.out !== false && !p.hidden && !isRegProc(p)).flatMap((p) => p.aci || []));
    const parts = [];
    for (const e of job.entities || []) {
      if (e.hidden || !acis.has(e.aci)) continue;
      // the outline: the object's biggest closed path
      let best = null, ba = 0;
      for (const q of e.paths) { if (!q.c || q.p.length < 4) continue; const a = Math.abs(polyArea(q.p)); if (a > ba) { ba = a; best = q; } }
      if (!best) continue;
      const bb = entityBox({ paths: [best] });
      if (bb.x1 - bb.x0 < 10 || bb.y1 - bb.y0 < 10) continue;
      const sh = rectShape(best);
      if (sh.square) parts.push({ e, ...sh });
    }
    return parts;
  }
  const boxCorner = (b, k) => [b.x0 + CORNERS[k].fx * (b.x1 - b.x0), b.y0 + CORNERS[k].fy * (b.y1 - b.y0)];
  // The four corners read, by slot (tl, tr, bl, br): by default the outer
  // corner of the box at that corner of the sheet; job.edgeCorners[slot] =
  // { part, corner } moves a slot to another box's corner (while that box is
  // still there). No two slots read the same spot: a moved corner that lands
  // where another already reads is dropped (after parts are moved or nested),
  // and a default goes to the next box out whose corner is free.
  // { count, corners: { slot: { e, box, r, corner } } }
  const spotOf = (p, c) => boxCorner(p.box, c).map((v) => v.toFixed(2)).join(',');
  function partCorners(job) {
    const parts = edgeBoxes(job);
    if (!parts.length) return { count: 0, corners: {} };
    const score = { tl: (b) => -(b.x0 + b.y0), tr: (b) => b.x1 - b.y0, bl: (b) => b.y1 - b.x0, br: (b) => b.x1 + b.y1 };
    const set = job.edgeCorners || {};
    const corners = {}, taken = new Set();
    for (const k of EDGE_SLOTS) {
      const o = set[k];
      const p = o && CORNERS[o.corner] && parts.find((q) => q.e.id === o.part);
      if (!p || taken.has(spotOf(p, o.corner))) continue;
      taken.add(spotOf(p, o.corner));
      corners[k] = { ...p, corner: o.corner };
    }
    for (const k of EDGE_SLOTS) {
      if (corners[k]) continue;
      let p = null;
      for (const q of parts.slice().sort((a, b) => score[k](b.box) - score[k](a.box))) if (!taken.has(spotOf(q, k))) { p = q; break; }
      p = p || parts.reduce((m, q) => (score[k](q.box) > score[k](m.box) ? q : m));
      taken.add(spotOf(p, k));
      corners[k] = { ...p, corner: k };
    }
    return { count: parts.length, corners };
  }
  // The box corner nearest to (x, y), for moving a part-edge corner (slot)
  // there: { part, corner, x, y, toward, r } or null. Spots the other slots
  // read are skipped. Parts butted together share corners: of those, the
  // corner of the part the point is over (nearest its middle).
  function snapEdgeCorner(job, x, y, slot) {
    const pc = slot ? partCorners(job) : null;
    const used = new Set(pc ? EDGE_SLOTS.filter((k) => k !== slot && pc.corners[k]).map((k) => spotOf(pc.corners[k], pc.corners[k].corner)) : []);
    let best = null, bd = Infinity;
    for (const p of edgeBoxes(job)) {
      const mid = Math.hypot((p.box.x0 + p.box.x1) / 2 - x, (p.box.y0 + p.box.y1) / 2 - y);
      for (const k of EDGE_SLOTS) {
        if (used.has(spotOf(p, k))) continue;
        const [cx, cy] = boxCorner(p.box, k);
        const d = Math.round(Math.hypot(cx - x, cy - y) * 1000) / 1000 + mid * 1e-6;
        if (d < bd) { bd = d; best = { part: p.e.id, corner: k, x: cx, y: cy, toward: CORNERS[k].toward.slice(), r: p.r }; }
      }
    }
    return best;
  }
  // Print-and-cut registration marks: the objects drawn in a reg-mark colour
  // (nothing is placed automatically), each reported by its centre; or, for
  // plate corners, the corners of the plate's outline (where its straight
  // edges meet, so outside a rounded corner). { id, x, y, d, kind, toward?, r? }
  function regMarks(job, machine) {
    if (machine && machine.type === 'plotter') return [];
    if (!job.regMode || job.regMode === 'off') return [];
    const kind = regKindOf(job);
    if (kind === 'edge') {
      // four box corners (slots tl, tr, bl, br), each read as a plate corner
      const pc = partCorners(job);
      if (!pc.count) return [];
      return EDGE_SLOTS.map((k) => {
        const p = pc.corners[k];
        const [x, y] = boxCorner(p.box, p.corner);
        return { id: p.e.id + '-' + p.corner, slot: k, x, y, d: 0, kind: 'corner', part: p.e.id, toward: CORNERS[p.corner].toward.slice(), r: p.r };
      });
    }
    if (kind === 'corner') {
      const pl = plateOutline(job);
      if (!pl || !pl.e) return [];
      const b = pl.box;
      return CORNER_SETS[regCornersOf(job)].map((k) => {
        const c = CORNERS[k];
        return { id: pl.e.id + '-' + k, x: b.x0 + c.fx * (b.x1 - b.x0), y: b.y0 + c.fy * (b.y1 - b.y0), d: 0, kind, toward: c.toward.slice(), r: pl.r };
      });
    }
    const acis = regMarkAci(job);
    if (!acis.size) return [];
    return (job.entities || []).filter((e) => !e.hidden && acis.has(e.aci)).map((e) => {
      const b = entityBox(e);
      return { id: e.id, x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2, d: Math.max(b.x1 - b.x0, b.y1 - b.y0), kind };
    });
  }
  // Hole marks have to be holes before the job runs: the marks a cut in this
  // same job goes through (within the mark, or right round it), numbered from 1
  function marksCutByJob(job, machine) {
    if (regKindOf(job) !== 'hole') return [];
    const cutAci = new Set(job.processes.filter((p) => p.proc === 'Cut' && p.out !== false && !isRegProc(p)).flatMap((p) => p.aci || []));
    const cuts = (job.entities || []).filter((e) => !e.hidden && cutAci.has(e.aci));
    const segDist = (x, y, a, b) => {
      const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l2)) : 0;
      return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
    };
    const out = [];
    regMarks(job, machine).forEach((m, i) => {
      const r = m.d / 2 + 0.5;
      const hit = cuts.some((e) => {
        const b = entityBox(e);
        if (m.x < b.x0 - r || m.x > b.x1 + r || m.y < b.y0 - r || m.y > b.y1 + r) return false;
        return e.paths.some((p) => {
          const q = p.c ? p.p.concat([p.p[0]]) : p.p;
          for (let k = 1; k < q.length; k++) if (segDist(m.x, m.y, q[k - 1], q[k]) <= r) return true;
          return false;
        });
      });
      if (hit) out.push(i + 1);
    });
    return out;
  }
  // Where the head camera can read a registration mark: the machine's
  // markArea [x0, y0, x1, y1] (bed mm, from Pathline Run's GET /machine; Run
  // works it out from the camera offset and how far the head can travel, which
  // Prepare doesn't know). Marks are kept REACH_MARGIN inside it, mark centre,
  // since Run re-centres on each mark and looks for later ones where the first
  // predict them. Only the marks are limited: parts may go right up to the bed
  // edge. null for a plotter, a camera switched off, or no markArea (older
  // Run): nothing is checked then.
  const REACH_MARGIN = 2;
  function camReach(machine) {
    if (!machine || machine.type === 'plotter') return null;
    const info = machine.info || {};
    if (info.f && info.f.camera === false) return null;
    const a = Array.isArray(info.markArea) ? info.markArea.map(Number) : null;
    if (!a || a.length !== 4 || !a.every(Number.isFinite) || a[2] <= a[0] || a[3] <= a[1]) return null;
    const [W, H] = bedOf(machine);
    // what the camera can see (on the bed), and the area marks are kept in
    const see = { x0: Math.max(0, a[0]), y0: Math.max(0, a[1]), x1: Math.min(W, a[2]), y1: Math.min(H, a[3]) };
    const keep = { x0: see.x0 + REACH_MARGIN, x1: see.x1 - REACH_MARGIN, y0: see.y0 + REACH_MARGIN, y1: see.y1 - REACH_MARGIN };
    return { see, keep, W, H };
  }
  const round1 = (v) => Math.round(v * 10) / 10;
  // a move rounded away from zero to 0.1 mm, so it never falls just short
  const roundOut = (v) => Math.sign(v) * Math.ceil(Math.abs(v) * 10 - 1e-9) / 10;
  // The registration marks the camera can't reach, numbered as in the job:
  // [{ n, id, x, y, edge, from, see, keep }] — `from` is how far the mark is
  // from that edge of the bed, `see` how far in the camera can first see,
  // `keep` where marks should be (the margin added).
  function marksOutOfReach(job, machine) {
    const R = camReach(machine);
    if (!R || !job.regMode || job.regMode === 'off') return [];
    const out = [];
    regMarks(job, machine).forEach((m, i) => {
      const n = i + 1;
      if (m.x < R.keep.x0) out.push({ n, id: m.id, x: m.x, y: m.y, edge: 'left', from: round1(m.x), see: round1(R.see.x0), keep: round1(R.keep.x0) });
      if (m.x > R.keep.x1) out.push({ n, id: m.id, x: m.x, y: m.y, edge: 'right', from: round1(R.W - m.x), see: round1(R.W - R.see.x1), keep: round1(R.W - R.keep.x1) });
      if (m.y < R.keep.y0) out.push({ n, id: m.id, x: m.x, y: m.y, edge: 'back', from: round1(m.y), see: round1(R.see.y0), keep: round1(R.keep.y0) });
      if (m.y > R.keep.y1) out.push({ n, id: m.id, x: m.x, y: m.y, edge: 'front', from: round1(R.H - m.y), see: round1(R.H - R.see.y1), keep: round1(R.H - R.keep.y1) });
    });
    return out;
  }
  // How far to move the whole job (marks and artwork together, so the print
  // still lines up) to bring every mark into the camera's reach, as little as
  // possible and keeping the job on the bed where it can.
  // { dx, dy } (0, 0 when nothing needs to move), or { tooWide: 'x' | 'y',
  // span, reach } when the marks are further apart than the camera can reach.
  function reachShift(job, machine) {
    const R = camReach(machine);
    const marks = R && job.regMode && job.regMode !== 'off' ? regMarks(job, machine) : [];
    if (!marks.length) return { dx: 0, dy: 0 };
    const mb = { x0: Math.min(...marks.map((m) => m.x)), x1: Math.max(...marks.map((m) => m.x)), y0: Math.min(...marks.map((m) => m.y)), y1: Math.max(...marks.map((m) => m.y)) };
    const eb = boxOf((job.entities || []).filter((e) => !e.hidden));
    const axis = (k, lo, hi, m0, m1, e0, e1, size) => {
      // marks: lo − m0 ≤ d ≤ hi − m1; the job on the bed: −e0 ≤ d ≤ size − e1
      const a = lo - m0, b = hi - m1;
      if (a > b + 1e-9) return { tooWide: k, span: round1(m1 - m0), reach: round1(hi - lo) };
      const a2 = Math.max(a, -e0), b2 = Math.min(b, size - e1);
      const [p, q] = a2 <= b2 + 1e-9 ? [a2, b2] : [a, b];
      return { d: Math.min(Math.max(0, p), q) };
    };
    const x = axis('x', R.keep.x0, R.keep.x1, mb.x0, mb.x1, eb.x0, eb.x1, R.W);
    if (x.tooWide) return x;
    const y = axis('y', R.keep.y0, R.keep.y1, mb.y0, mb.y1, eb.y0, eb.y1, R.H);
    if (y.tooWide) return y;
    return { dx: roundOut(x.d), dy: roundOut(y.d) };
  }

  // A new reg-mark process (added when reg marks are switched on).
  const regProcess = () => ({ name: 'Registration marks', proc: REG_PROC, power: 0, speed: 0, f: 0, passes: 1, dash: false, dl: 5, gl: 2, out: true, aci: [], adv: {}, src: 'job' });
  // A job's processes after taking a material's presets: the job's own
  // Registration marks process (and its colours) stays, and presets never bring one
  function withPresets(job, presets) {
    const reg = ((job && job.processes) || []).find(isRegProc);
    const list = (presets || []).filter((p) => !isRegProc(p));
    return reg ? list.concat(reg) : list;
  }
  // The job's processes brought up to date with its material's presets for
  // this machine (after the library was edited): processes taken from the
  // material (src not 'job') get the preset of the same name; a job with no
  // overrides of its own takes the material's list as it is now. Returns the
  // same job when nothing changed.
  function refreshFromMaterial(job, mat, machine) {
    if (!job || !mat || !machine || !matOnMachine(mat, machine)) return job;
    const presets = presetsFor(mat, machine).filter((p) => !isRegProc(p));
    if (!presets.length) return job;
    const procs = job.processes || [];
    const own = procs.filter((p) => !isRegProc(p) && p.src === 'job');
    let next;
    if (!own.length) next = withPresets(job, presets.map((p) => ({ ...JSON.parse(JSON.stringify(p)), src: 'preset' })));
    else next = procs.map((p) => {
      if (isRegProc(p) || p.src === 'job') return p;
      const pre = presets.find((x) => x.name === p.name);
      return pre ? { ...JSON.parse(JSON.stringify(pre)), src: 'preset' } : p;
    });
    const strip = (l) => JSON.stringify(l.map(({ hidden, ...p }) => ({ ...p, src: p.src === 'job' ? 'job' : 'preset' })));
    if (strip(next) === strip(procs)) return job;
    // keep which processes are hidden on the bed
    const hid = new Set(procs.filter((p) => p.hidden).map((p) => p.name));
    return { ...job, processes: next.map((p) => (hid.has(p.name) ? { ...p, hidden: true } : p)) };
  }
  // Registration marks on means the job has a Registration marks process to give colours to
  function ensureRegProcess(job) {
    if (!job || !job.regMode || job.regMode === 'off' || (job.processes || []).some(isRegProc)) return job;
    return { ...job, processes: (job.processes || []).concat(regProcess()) };
  }

  // ---------------------------------------------------------------- job checks
  function checkJob(job, machine) {
    const isLaser = machine ? machine.type !== 'plotter' : true;
    const bed = (machine && machine.info && machine.info.bed) || (isLaser ? [813, 508] : [1600, 1000]);
    const ents = (job.entities || []).filter((e) => !e.hidden);
    const out = [];
    const used = new Set(ents.filter((e) => !e.isRegMark).map((e) => e.aci));
    const assigned = new Set(job.processes.flatMap((p) => p.aci || []));
    const orphan = [...used].filter((a) => !assigned.has(a));
    if (!ents.length) out.push({ ok: false, l: 'No objects in job' });
    const b = boxOf(ents);
    if (ents.length) {
      const inside = b.x0 >= -0.01 && b.y0 >= -0.01 && b.x1 <= bed[0] + 0.01 && b.y1 <= bed[1] + 0.01;
      out.push(inside ? { ok: true, l: isLaser ? 'Job inside bed' : 'Parts inside bed edges' } : { ok: false, l: 'Objects outside the bed' });
    }
    if (orphan.length) out.push({ ok: false, l: 'No process for ACI ' + orphan.join(', ') });
    // objects whose process has output switched off are not sent: say so (by process)
    const offNames = job.processes.filter((p) => p.out === false && !isRegProc(p) && (p.aci || []).some((a) => used.has(a))).map((p) => p.name);
    if (offNames.length) out.push({ ok: false, warn: true, l: 'Output off: ' + offNames.join(', ') });
    // a whole-job repeat is easy to forget (e.g. a job that started as a test grid): always say so
    const rep = Math.max(1, Math.round(Number(job.repeat) || 1));
    if (rep > 1 && ents.length) out.push({ ok: false, warn: true, repeat: true, l: 'Whole job ×' + rep });
    if (isLaser) {
      const cutAci = new Set(job.processes.filter((p) => p.proc === 'Cut' && p.out !== false).flatMap((p) => p.aci || []));
      // open lines are fine (tear-off lines, perforations); a contour whose ends
      // almost meet is usually a drawing error that leaves the part attached
      let open = 0, nearly = 0;
      for (const e of ents) {
        if (!cutAci.has(e.aci)) continue;
        for (const p of e.paths) {
          if (p.c) continue;
          open++;
          if (p.p.length < 2) continue;
          const a = p.p[0], z = p.p[p.p.length - 1];
          const gap = Math.hypot(a[0] - z[0], a[1] - z[1]);
          if (p.p.length > 2 && gap > 0.001 && gap < 1) nearly++;
        }
      }
      if (ents.length && cutAci.size) {
        out.push(nearly ? { ok: false, warn: true, l: nearly + ' cut contour' + (nearly > 1 ? 's' : '') + ' not quite closed' }
          : { ok: true, l: open ? 'Cut paths OK · ' + open + ' open line' + (open > 1 ? 's' : '') : 'All cut paths closed' });
      }
      // processing speed limit: a process set faster runs at the limit
      const fast = job.processes.filter((p) => p.out !== false && !isRegProc(p) && !isEngraveProc(p) && !isPunch(p, machine) && Number(p.speed) > MAX_PROCESS_SPEED && ents.some((e) => (p.aci || []).includes(e.aci)));
      if (fast.length) out.push({ ok: false, warn: true, l: fast.map((p) => p.name).join(', ') + ' set above ' + MAX_PROCESS_SPEED + ' mm/s · runs at ' + MAX_PROCESS_SPEED });
      if (job.regMode && job.regMode !== 'off') {
        const kind = regKindOf(job);
        if (kind === 'edge') {
          // the camera reads the parts' own printed corners: there must be rectangular part outlines to read
          const pc = partCorners(job);
          const ms = regMarks(job, machine);
          const rs = [...new Set(ms.map((m) => m.r))];
          const fromMark = edgeSourceOf(job) === 'mark';
          const spots = new Set(ms.map((m) => m.x.toFixed(2) + ',' + m.y.toFixed(2)));
          if (!pc.count) out.push({ ok: false, block: true, l: fromMark ? 'Part edges: no box in the Registration marks colour' : 'Part edges: no part outline' });
          else if (spots.size < 4) out.push({ ok: false, block: true, l: 'Part edges: two on the same corner' });
          else out.push({ ok: true, l: 'Part edges · 4 corners' + (rs.length === 1 && rs[0] ? ' · r ' + rs[0] + ' mm' : '') });
        } else if (kind === 'corner') {
          // the plate is one box in the mark colour: none, or several, and the camera can't be told where to look
          const pl = plateOutline(job);
          const n = regMarks(job, machine).length;
          if (!pl || !pl.e) out.push({ ok: false, block: true, l: 'Plate corners: no box in the Registration marks colour' });
          else if (pl.count > 1) out.push({ ok: false, block: true, l: 'Plate corners: one box only (' + pl.count + ' in the colour)' });
          else if (!pl.square) out.push({ ok: false, block: true, l: 'Plate corners: the box must be a rectangle' });
          else out.push({ ok: true, l: 'Plate corners · ' + n + (pl.r ? ' · r ' + pl.r + ' mm' : '') });
        } else {
          const need = REG_NEEDED[job.regMode] || 3;
          const have = regMarks(job, machine).length;
          const name = { pos: 'Position & rotation', linear: 'Full linear', nonlinear: 'Non-linear' }[job.regMode] || job.regMode;
          const what = kind === 'hole' ? 'holes' : 'marks';
          // too many marks is ambiguous for the camera, so the job can't be sent
          if (have > need) out.push({ ok: false, block: true, l: 'Registration ' + what + ' · ' + have + ' found, ' + name + ' uses ' + need + ' — remove ' + (have - need) });
          else out.push(have === need ? { ok: true, l: 'Registration ' + what + ' · ' + have + ' · ' + name }
            : { ok: false, warn: true, l: 'Registration ' + what + ' · ' + have + ' of ' + need });
          // a hole mark must already be in the plate: the camera reads it before any cutting
          const cutHere = marksCutByJob(job, machine);
          if (cutHere.length) out.push({ ok: false, warn: true, l: (cutHere.length > 1 ? 'Holes ' + cutHere.join(', ') + ' are' : 'Hole ' + cutHere[0] + ' is') + ' cut by this job; the camera reads ' + (cutHere.length > 1 ? 'them' : 'it') + ' before cutting starts — cut the holes in a job of their own first' });
        }
        // the head camera has to reach every mark (it sits beside the beam):
        // the job can't be sent until they're in reach; Move into reach fixes it
        const far = marksOutOfReach(job, machine);
        if (far.length) {
          const sh = reachShift(job, machine);
          const f = far[0];
          const more = far.length > 1 ? ' (and ' + (far.length - 1) + ' more)' : '';
          out.push(sh.tooWide
            ? { ok: false, block: true, l: 'Marks ' + sh.span + ' mm apart · camera reach ' + sh.reach + ' mm · too big' }
            : { ok: false, block: true, reach: true, l: 'Mark ' + f.n + more + ' out of camera reach (' + f.edge + ' edge) · click to move the job' });
        }
      }
    }
    return out;
  }

  return {
    ACI_HEX, ACI_NAMES, aciHex, aciName, aciFg, aciStroke, rgbToAci, hexToRgb,
    uid, EMPTY_BOX, growBox, entityBox, boxOf, boxValid, boxW, boxH,
    mapEntity, translate, scaleAbout, rotateAbout, polyLen, polyArea, pointInPoly, areaOf, distToEntity, isClosedPts, cleanPath, shapes,
    processOrder, processOfAci, engraveHoles, toolSlot, isPunch, punchHead, punchPoints, punchSpaceOf, PUNCH_SPACE, toolOptions, toolFor, STD_TOOLS, matOnMachine, frameArgs, originOf, toolRank, polyTime, travelTime, rasterSpans, orderPaths,
    estimate, headAt, fmtDuration, fmtLen, fmtArea, checkJob, regMarks, regMarkAci, regKindOf, regCornersOf, marksCutByJob, plateOutline, partCorners, rectShape, edgeBoxes, snapEdgeCorner, edgeSourceOf, EDGE_SLOTS, REG_KINDS, REG_TIPS, camReach, marksOutOfReach, reachShift, regProcess, withPresets, ensureRegProcess, isRegProc, REG_PROC, REG_NEEDED,
    cutOrderOf, CUT_ORDER_DEFAULT, START_CLEAR, commonLines, bedOf, bedCount, defaultPresets, DEFAULTS,
    rasterIslands, engraveScan, ENGRAVE_DIRS, DPI_STEPS, starterPresets, nestRects, THERMAL, thermalKey, thermalOf, colourOf, absorptionOf, thermalSim, bendLimit, cutModelOf, cutModelTime, fitArcs, TROTEC_CUT, rasterModelOf, rasterPitch, rasterModelTime, TROTEC_RASTER, isBareMetal, markingSprayOf, SPRAY_ABSORB, metalPresets, presetsFor, MAX_PROCESS_SPEED, processSpeedOf, speedLimitOf, capSpeeds, refreshFromMaterial, startClearOf
  };
});
