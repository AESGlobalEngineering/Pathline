// Part edges: a printed part's corner read as its whole outline (Prepare's Part edges, regMarks.kind
// 'edge'). The corner is where the part's two straight edges meet; with a rounded corner (radius r)
// the print never reaches it, and its straight edges only start r past it.
//
// Why not two straight lines (detect.findPlateCorner): on the Q500 (J0115, 20 Nov), each edge was a
// few mm of straight print past a 10 mm rounding, fitted on its own and carried 10 mm to where the
// two meet; three pictures from the same place gave corners 0.45 mm apart, and moving the camera
// 2–3 mm moved them up to 0.9 mm. And the camera's scale on the print isn't its calibration's: the
// print lies at another height (printed under the clear sheet, or the table not on it), 1–6 %
// different corner to corner on that sheet (lining up pictures taken with the head moved a known
// way said the same). A corner measured 10 mm from the picture's middle was pulled up to 0.5 mm
// towards it.
//
// So: locate() finds where the corner is in the picture, from the outline's shape (its straight
// edges and the arc), wherever it is, or just past the picture's side (the camera is then re-aimed
// on it); fit() fits the outline, two straight edges at right angles and the arc between, to the
// print's edge found across it at every 0.1 mm. Read with the corner in the middle of the picture,
// the camera's scale, a small turn of its calibration and any stretch all leave the corner where it
// is (lines through the middle stay through the middle); the arc's radius is left free (the scale
// shows in it: a 10 mm rounding read 9.25–10.2 mm on that sheet), and the edges' turn can be held at
// what all the job's corners say (Vision.readMarks), as a few mm of straight edge give it poorly.
// On J0115: each corner the same within 2–10 µm picture to picture and round to round; the sheet's
// opposite edges parallel within 0.025°, its width as the job's within 3 µm.
//
// Everything in bed mm round the picture's middle, through the camera's matrix M (pixel → mm).
'use strict';

const detect = require('./detect');

function frame(img, M) {
  const det = M[0] * M[3] - M[1] * M[2];
  if (!det) return null;
  const Mi = [M[3] / det, -M[1] / det, -M[2] / det, M[0] / det];
  const { w, h, data } = img;
  const cx = (w - 1) / 2, cy = (h - 1) / 2;
  const toPx = (X, Y) => [cx + Mi[0] * X + Mi[1] * Y, cy + Mi[2] * X + Mi[3] * Y];
  // brightness at a bed point (bilinear), NaN off the picture (2 px kept clear of its side)
  const at = (X, Y) => {
    const u = cx + Mi[0] * X + Mi[1] * Y, v = cy + Mi[2] * X + Mi[3] * Y;
    if (!(u >= 2 && v >= 2 && u <= w - 3 && v <= h - 3)) return NaN;
    const x0 = u | 0, y0 = v | 0, fx = u - x0, fy = v - y0, i = y0 * w + x0;
    return data[i] * (1 - fx) * (1 - fy) + data[i + 1] * fx * (1 - fy) + data[i + w] * (1 - fx) * fy + data[i + w + 1] * fx * fy;
  };
  const px = Math.sqrt(Math.abs(det));
  // how far the picture reaches from its middle along bed X and Y
  const half = [(Math.abs(M[0]) * w + Math.abs(M[1]) * h) / 2, (Math.abs(M[2]) * w + Math.abs(M[3]) * h) / 2];
  return { at, toPx, px, half };
}

// The outline near the corner in the part's own terms: a (into the part along its X), b (along its
// Y), with the inward normal; `len` mm of each straight edge past the arc, a point every `step` mm
function outlinePts(r, len, step) {
  const pts = [];
  for (let t = len; t > 0; t -= step) pts.push({ a: r + t, b: 0, na: 0, nb: 1, arc: null });
  if (r > 0) {
    const n = Math.max(4, Math.ceil(((Math.PI / 2) * r) / step));
    for (let k = 0; k <= n; k++) { const th = (k / n) * (Math.PI / 2); pts.push({ a: r - r * Math.cos(th), b: r - r * Math.sin(th), na: Math.cos(th), nb: Math.sin(th), arc: th }); }
  }
  for (let t = step; t <= len; t += step) pts.push({ a: 0, b: r + t, na: 1, nb: 0, arc: null });
  return pts;
}

// Where is the corner? Every place it could be (a 0.5 mm grid over the picture and r + 5 mm past
// it), the outline (5 mm of each straight edge and the arc) laid there; just inside it against
// just outside it (0.4 and 0.9 mm each way), steady all along it (a corner, not a patch of one
// edge or the card's side). opts.dark: true / false to take only a print darker / lighter than
// past it (known after the job's first corner). Returns the best { c: [X, Y] mm from the middle,
// value, seen (the share of the outline in the picture), dark } or null.
// opts.also: { img, shift: [X, Y] }, a second picture with the camera moved shift mm: only what's in
// both at the same place on the bed counts. A polished plate mirrors the head's lamp, and its
// reflection's sharp corner is in every picture at the same place, wherever the camera is: on
// J0138 (30 Nov, steel on white acrylic) it outscored the plate's corner in the picture's middle,
// and the camera was aimed on it again and again, 36 mm into the plate. A real corner moves across
// the picture as the camera moves; the reflection doesn't.
// opts.near: { c: [X, Y], within } mm, only there (the corner known roughly already)
// (A shrunk copy, ~400 px across: about 0.2 s for a 5 MP picture, twice that with also)
function locate(img, M, toward, r, opts = {}) {
  const [sx, sy] = toward;
  const R = Math.max(0, Number(r) || 0), len = 5;
  const offs = [0.4, 0.9];
  // Both straight edges must show, each on its own: the head's lamp lights one side of the picture
  // (J0138: the plate's top edge white acrylic over dark steel, its other edge dim acrylic against
  // it), and a place partway along the bright edge, the other edge laid over plain steel, scored as
  // well as the corner taken as one outline. And brightness as its log (opts.log false: as is): an
  // edge as plain in the dim side of the picture as in the lit one, and a step judged as a ratio.
  // Taken as is, J0138's plate on black card (30 grey levels on 10) scored 0.02 against the lamp's
  // glare (255) and the black filling the picture's range, and wasn't found; on white it scored
  // 0.11–0.13, only just found. (Its log puts the corner on the shadow's edge past a plate's
  // side; legs() then finds the plate's.)
  const scorer = (pic) => {
    const sm = detect.shrink(pic, opts.size || 400);
    const k = pic.w / sm.w;
    const useLog = opts.log !== false;
    const F = frame(useLog ? { w: sm.w, h: sm.h, data: sm.data.map((v) => 40 * Math.log(1 + Math.max(0, v))) } : sm, M.map((v) => v * k));
    if (!F) return null;
    const { at } = F;
    const vals = Float32Array.from(sm.data).map((v) => (useLog ? 40 * Math.log(1 + Math.max(0, v)) : v)).sort();
    const span = Math.max(8, vals[Math.floor(vals.length * 0.97)] - vals[Math.floor(vals.length * 0.03)]);
    const P = outlinePts(R, len, Math.max(0.25, F.px));
    // which part of the outline each point is: 0 the edge along a, 1 the arc, 2 the edge along b
    const part = P.map((p) => (p.arc !== null ? 1 : p.b === 0 ? 0 : 2));
    const per = [0, 0, 0].map((_, i) => part.filter((q) => q === i).length);
    const score = (cX, cY) => {
      const s = [0, 0, 0], ss = [0, 0, 0], n = [0, 0, 0];
      for (let i = 0; i < P.length; i++) {
        const p = P[i];
        let d = 0, m = 0;
        for (const o of offs) {
          const vi = at(cX + sx * (p.a + p.na * o), cY + sy * (p.b + p.nb * o)), vo = at(cX + sx * (p.a - p.na * o), cY + sy * (p.b - p.nb * o));
          if (vi !== vi || vo !== vo) continue;
          d += vo - vi; m++;
        }
        if (!m) continue;
        const g = part[i];
        s[g] += d / m; ss[g] += (d / m) ** 2; n[g]++;
      }
      const seen = (n[0] + n[1] + n[2]) / P.length;
      if (seen < 0.45 || n[0] < 0.3 * per[0] || n[2] < 0.3 * per[2]) return null;
      const all = (s[0] + s[1] + s[2]) / (n[0] + n[1] + n[2]);
      if (opts.dark === true && all < 0) return null;
      if (opts.dark === false && all > 0) return null;
      // each part's own step, the same way round as the whole, steady along it: the weakest counts
      let value = Infinity;
      for (let g = 0; g < 3; g++) {
        if (!n[g]) continue;
        const mean = s[g] / n[g], sd = Math.sqrt(Math.max(0, ss[g] / n[g] - mean * mean));
        const v = mean * Math.sign(all) <= 0 ? 0 : (Math.abs(mean) / span) * Math.min(1, Math.abs(mean) / (sd + 0.1 * span));
        value = Math.min(value, v);
      }
      if (!(value > 0)) return null;
      return { c: [cX, cY], step: all / span, seen, value: value * Math.sqrt(seen) };
    };
    return { F, score };
  };
  const A = scorer(img);
  if (!A) return null;
  const F = A.F;
  const B = opts.also && opts.also.img ? scorer(opts.also.img) : null;
  const sh = B ? opts.also.shift : null;
  const near = opts.near && opts.near.c ? opts.near : null;
  const score = (cX, cY) => {
    if (near && Math.hypot(cX - near.c[0], cY - near.c[1]) > near.within) return null;
    const a = A.score(cX, cY);
    if (!a || !B) return a;
    // (the same corner of the bed in the other picture, the same way round)
    const b = B.score(cX - sh[0], cY - sh[1]);
    if (!b || b.step > 0 !== a.step > 0) return null;
    return { c: a.c, step: a.step, seen: Math.min(a.seen, b.seen), value: Math.min(a.value, b.value) };
  };
  const g = 0.5;
  const lo = near ? [near.c[0] - near.within, near.c[1] - near.within] : [-(F.half[0] + len + R), -(F.half[1] + len + R)];
  const hi = near ? [near.c[0] + near.within, near.c[1] + near.within] : [F.half[0] + len + R, F.half[1] + len + R];
  let best = null;
  for (let X = lo[0]; X <= hi[0] + 1e-9; X += g) for (let Y = lo[1]; Y <= hi[1] + 1e-9; Y += g) { const q = score(X, Y); if (q && (!best || q.value > best.value)) best = q; }
  if (!best) return null;
  const c0 = best.c;
  for (let X = c0[0] - g; X <= c0[0] + g + 1e-9; X += g / 5) for (let Y = c0[1] - g; Y <= c0[1] + g + 1e-9; Y += g / 5) { const q = score(X, Y); if (q && q.value > best.value) best = q; }
  return { c: best.c, value: +best.value.toFixed(3), seen: +best.seen.toFixed(2), dark: best.step > 0 };
}

// The outline fitted: corner (X, Y), turn theta and, with opts.fitR, the radius, from init { c, dark,
// theta (degrees) }. At every point of the outline (len mm of each straight edge, the arc), the
// print's edge is where the brightness changes fastest across it (over ±0.02 mm) within the window
// (±1 mm, then ±0.5, 0.3, 0.2 mm as the fit settles), the right way (a dark print darker inside);
// points far off the rest count less and less (Tukey, 4.7 × their typical spread), weak ones not at
// all. opts.theta (degrees): the turn held there, not fitted.
// Returns { bed: [X, Y], theta (degrees), r, spread (mm, the points' typical distance from the
// outline), points, used, arc (points on the arc) } or { fail }.
function fit(img, M, toward, r, init, opts = {}) {
  const F = frame(img, M);
  if (!F) return { fail: 'no camera matrix' };
  const { at, px } = F;
  const [sx, sy] = toward;
  const r0 = Math.max(0, Number(r) || 0);
  const local = outlinePts(r0, opts.len || 12, 0.1);
  let X = init.c[0], Y = init.c[1], R = r0;
  const holdTh = Number.isFinite(opts.theta);
  let th = ((holdTh ? opts.theta : init.theta || 0) * Math.PI) / 180;
  const fitR = !!opts.fitR && r0 > 0;
  const sgn = init.dark === false ? 1 : -1;
  const step = px / 2, ker = Math.max(1, Math.round(0.02 / step));
  let last = null;
  // (the last steps at ±0.2 mm repeated while the outline still moves, up to 4 more; a short straight
  // edge leaves the turn loose and the fit can wander along it, so the last two are averaged)
  // (opts.ws: the windows, for a fit started on the edges already: legs() below)
  const Ws = opts.ws || [1.0, 0.5, 0.3, 0.2, 0.2, 0.2];
  const hist = [];
  for (let it = 0; it < Ws.length + 4; it++) {
    if (it >= Ws.length && last.move <= 0.02) break;
    const W = Ws[Math.min(it, Ws.length - 1)];
    const ex = [Math.cos(th), Math.sin(th)], ey = [-Math.sin(th), Math.cos(th)];
    const rows = [];
    const lim = Math.round(W / step), m = lim + ker + 2;
    const prof = new Float64Array(2 * m + 1);
    for (const p of local) {
      // the point with the radius in use (the straight edges start R past the corner)
      const A = p.arc !== null ? R - R * Math.cos(p.arc) : p.b === 0 ? p.a - r0 + R : 0;
      const B = p.arc !== null ? R - R * Math.sin(p.arc) : p.a === 0 ? p.b - r0 + R : 0;
      const P = [X + sx * A * ex[0] + sy * B * ey[0], Y + sx * A * ex[1] + sy * B * ey[1]];
      const n = [sx * p.na * ex[0] + sy * p.nb * ey[0], sx * p.na * ex[1] + sy * p.nb * ey[1]];
      let bad = false;
      for (let k = -m; k <= m; k++) { const v = at(P[0] + n[0] * k * step, P[1] + n[1] * k * step); if (v !== v) { bad = true; break; } prof[k + m] = v; }
      if (bad) continue;
      const g = (k) => sgn * (prof[k + m + ker] - prof[k + m - ker]);
      let top = 0, bk = 0;
      for (let k = -lim; k <= lim; k++) { const v = g(k); if (v > top) { top = v; bk = k; } }
      if (top <= 0) continue;
      const g0 = g(bk - 1), g2 = g(bk + 1), den = g0 - 2 * top + g2;
      const t = (bk + (den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (g0 - g2)) / den)) : 0)) * step;
      // how the residual t (edge found − outline, inward) changes with the corner, the turn, the radius
      const dTh = [sx * A * ey[0] - sy * B * ex[0], sx * A * ey[1] - sy * B * ex[1]];
      const dR = p.arc === null ? 0 : -((sx * (1 - Math.cos(p.arc)) * ex[0] + sy * (1 - Math.sin(p.arc)) * ey[0]) * n[0] + (sx * (1 - Math.cos(p.arc)) * ex[1] + sy * (1 - Math.sin(p.arc)) * ey[1]) * n[1]);
      rows.push({ t, g: top, J: [-n[0], -n[1], holdTh ? 0 : -(dTh[0] * n[0] + dTh[1] * n[1]), dR], arc: p.arc !== null });
    }
    if (rows.length < 30) return { fail: 'only ' + rows.length + ' points of the outline in the picture' };
    const abs = rows.map((q) => Math.abs(q.t)).sort((a, b) => a - b);
    const s = Math.max(px, 1.4826 * abs[abs.length >> 1]);
    const gs = rows.map((q) => q.g).sort((a, b) => a - b), gmed = gs[gs.length >> 1];
    const np = fitR ? 4 : 3;
    const N = Array.from({ length: np }, () => new Array(np).fill(0)), b = new Array(np).fill(0);
    if (holdTh) N[2][2] += 1;
    let used = 0;
    for (const q of rows) {
      const u = q.t / (4.685 * s);
      const w = q.g < 0.3 * gmed || Math.abs(u) >= 1 ? 0 : (1 - u * u) ** 2;
      if (!w) continue;
      used++;
      for (let i = 0; i < np; i++) { b[i] -= w * q.J[i] * q.t; for (let j = 0; j < np; j++) N[i][j] += w * q.J[i] * q.J[j]; }
    }
    if (used < 30) return { fail: 'only ' + used + ' points on the outline' };
    const d = solve(N, b);
    if (!d) return { fail: 'the outline couldn\'t be placed' };
    X += d[0]; Y += d[1]; th += d[2]; if (fitR) R += d[3];
    if (fitR && (!(R > 0.3 * r0) || R > 2 * r0 + 1)) return { fail: 'the rounding read ' + R.toFixed(2) + ' mm, not ' + r0 + ': not this corner' };
    last = { used, n: rows.length, s, arc: rows.filter((q) => q.arc).length, move: Math.hypot(d[0], d[1]) };
    hist.push([X, Y, th, R]);
  }
  // settled: the last step under 0.05 mm (opts.settle). Not settled is a failure only where asked
  // (opts.mustSettle): a rough first read (to aim the camera, and a turn to start from) still does
  const a = hist[hist.length - 1], b = hist[hist.length - 2] || a;
  const settled = last.move <= (opts.settle || 0.05);
  if (!settled && opts.mustSettle) return { fail: 'the outline didn\'t settle (' + (last.move * 1000).toFixed(0) + ' µm a step)' };
  const mean = settled ? a : a.map((v, i) => (v + b[i]) / 2);
  return { bed: [mean[0], mean[1]], theta: (mean[2] * 180) / Math.PI, r: mean[3], spread: last.s, points: last.n, used: last.used, arc: last.arc, settled, step: last.move };
}

// A plate's edges past its shadow (Part edges on a bare plate on white: J0138, 30 Nov, 1.2 mm
// stainless on white acrylic). The head's lamp makes a plate with any thickness cast a shadow on
// the white past two of its sides (on the Q500 toward +X, 2.5–3 mm, with a sharp outer edge; and
// toward −Y, a 3 mm ramp), and the outline fit took the shadow's edge for the plate's: the
// steel's own edge was a few grey levels, or none where mirror-dark steel met the darkest of the
// shadow. What tells them apart: the lamp moves with the camera, so with the camera moved the
// shadow (and the lamp's light on the steel) moves too, and the plate's edge stays where it is.
// So, for each straight edge, its brightness across it averaged along it (r + 1 to r + 7 mm past
// the corner) in two pictures, the second with the camera moved (shift, mm): where the
// brightness levels off going into the plate (a knee: the shadow's ramp meeting the steel, a step's
// inner foot) at the same place on the bed in both (0.1 mm) is an edge; the outermost of those
// (from 1.2 mm outside the fitted line to 4 mm inside it) is the plate's, placed where the
// brightness steps into the plate just outside the knee (or at the knee, less its blur, where
// it only levels off). A print's edge stays put too, and its shadow on card under clear acrylic
// moves: the same rule reads it. c: the corner (mm from picture A's middle), theta (degrees), R:
// the radius in use, dark: the plate darker than past it. Returns { a, b } for the edge along a
// (sy side) and along b, each { d (mm, + into the plate, from the fitted line), knee, n (knees
// seen in A) } or null where no knee was in both, and corner: c moved onto those edges.
// scale: the camera's scale on the print against its calibration (a rounded corner's radius read
// against its own, fit()): the second picture has the corner 8 mm off its middle, and a print
// 6 % off would put its edge half a mm from where the first picture has it. Its texture match
// measures that too; where the match isn't sharp along an axis, scale gives it.
function legs(imgA, imgB, M, shift, c, theta, toward, R, dark, scale = 1) {
  const FA = frame(imgA, M), FB = frame(imgB, M);
  if (!FA || !FB) return null;
  const [sx, sy] = toward;
  const th = (theta * Math.PI) / 180, ex = [Math.cos(th), Math.sin(th)], ey = [-Math.sin(th), Math.cos(th)];
  const st = 0.02, D0 = -2.0, D1 = 4.6, IN0 = -1.2, IN1 = 4.0;
  const nD = Math.round((D1 - D0) / st) + 1;
  const sgn = dark === false ? -1 : 1;
  const smooth = (p, sig) => {
    const k = Math.ceil((3 * sig) / st), w = [];
    for (let j = -k; j <= k; j++) w.push(Math.exp(-0.5 * ((j * st) / sig) ** 2));
    return p.map((_, i) => { let s = 0, n = 0; for (let j = -k; j <= k; j++) { const q = p[i + j]; if (q === undefined || q !== q) continue; s += q * w[j + k]; n += w[j + k]; } return n ? s / n : NaN; });
  };
  const one = (F, cc, alongA) => {
    const raw = new Array(nD).fill(NaN);
    const T = [];
    for (let t = R + 1; t <= R + 7 + 1e-9; t += 0.05) T.push(t);
    for (let i = 0; i < nD; i++) {
      const d = D0 + i * st;
      let s = 0, n = 0;
      for (const t of T) {
        const a = alongA ? t : d, b = alongA ? d : t;
        const q = F.at(cc[0] + sx * a * ex[0] + sy * b * ey[0], cc[1] + sx * a * ex[1] + sy * b * ey[1]);
        if (q === q) { s += q; n++; }
      }
      if (n >= 0.3 * T.length) raw[i] = s / n;
    }
    const p1 = smooth(raw, 0.03), p2 = smooth(raw, 0.08);
    const g = p1.map((_, i) => sgn * (p1[i + 2] - p1[i - 2]) / (4 * st)); // + where it brightens going in
    const cv = p2.map((_, i) => sgn * (p2[i + 4] - 2 * p2[i] + p2[i - 4]) / (16 * st * st)); // + levelling off going in
    const i0 = Math.round((IN0 - D0) / st), i1 = Math.round((IN1 - D0) / st);
    let top = 0;
    for (let i = i0; i <= i1; i++) if (cv[i] > top) top = cv[i];
    const knees = [];
    // each knee: where (d), and how sharp against the sharpest here (s)
    if (top > 0) for (let i = i0; i <= i1; i++) { const v = cv[i]; if (v >= 0.12 * top && v >= cv[i - 1] && v > cv[i + 1] && v >= cv[i - 3] && v >= cv[i + 3]) knees.push({ d: D0 + i * st, s: v / top }); }
    return { knees, g, i0 };
  };
  // the second picture lined up on the first over the plate's own texture (specks, grain, brush
  // lines: they stay put as the lamp moves), 3.5 mm in past the corner's rounding. The camera's scale and turn
  // a little off on the plate move all of it alike, by that error times the camera's move: on
  // J0138's corner 4 0.26 mm along X and Y, the plate's crisp edge read 0.26 mm apart in the two
  // pictures without it
  const reg = register(FA, FB, shift, [c[0] + sx * (R + 3.5), c[1] + sy * (R + 3.5)]);
  // (taken along an axis only where the match is sharp along it: J0138's brushed steel matched its
  // texture 0.3 well along X, and that X put the plate's crisp edges 0.12 mm apart, not 0.08)
  const ks = Number.isFinite(scale) && scale > 0.8 && scale < 1.2 ? scale : 1;
  const o = [0, 1].map((i) => (reg && reg.ncc >= 0.15 && reg.drop[i] >= 0.3 ? reg.o[i] : (1 - ks) * shift[i]));
  const cB = [c[0] - shift[0] + o[0], c[1] - shift[1] + o[1]];
  const out = { reg };
  for (const alongA of [true, false]) {
    const A = one(FA, c, alongA), B = one(FB, cB, alongA);
    // (0.1 mm: a knee of the shadow's ramp moved 0.12 mm with the camera moved 8 mm, J0138's
    // corner 1; the plate's edge read up to 0.1 mm apart, the second picture's scale on the plate
    // a little off the calibration's)
    // (each as sharp as 30 % of the sharpest in its picture at least: the shadow's ramp has soft
    // knees of its own, and two 0.08 mm apart were taken for the edge on J0138's corner 1)
    const hit = A.knees.find((q) => q.s >= 0.3 && B.knees.some((e) => e.s >= 0.3 && Math.abs(e.d - q.d) <= 0.1 + 1e-9));
    if (!hit) { out[alongA ? 'a' : 'b'] = null; continue; }
    const k = hit.d;
    // the step into the plate just outside the knee (0.3 mm at most), against the slope 0.35–0.5 mm
    // further out (the shadow's ramp, where there is one): the outermost stretch where the
    // brightness falls more than halfway from that slope to the steepest, placed at its middle
    // (weighted by how far over halfway). J0138's corner 1 had two small steps 0.16 mm apart (the
    // sheared edge's rounded top), the steeper of them changing from one placing of the laser to the
    // next; corner 4 one step 0.2 mm wide with a flat top. A step that doesn't stand out from the
    // slope past it (1.5 ×): the knee less its blur
    const ik = Math.round((k - D0) / st), lo = Math.max(2, ik - Math.round(0.3 / st)), hi = Math.min(nD - 3, ik + 1);
    const ng = (i) => (Number.isFinite(A.g[i]) ? -A.g[i] : 0);
    let steep = 0;
    for (let i = lo; i <= hi; i++) steep = Math.max(steep, ng(i));
    let ramp = 0, nr = 0;
    for (let i = Math.max(2, ik - Math.round(0.5 / st)); i <= ik - Math.round(0.35 / st); i++) { ramp += Math.max(0, ng(i)); nr++; }
    ramp = nr ? ramp / nr : 0;
    let d = k - 0.08;
    if (steep > 1.5 * ramp && steep > 0) {
      const thr = ramp + 0.5 * (steep - ramp);
      let i = lo;
      while (i <= hi && ng(i) < thr) i++;
      let sw = 0, si = 0;
      for (; i <= hi + 5 && i < nD - 2 && ng(i) >= thr; i++) { sw += ng(i) - thr; si += (ng(i) - thr) * i; }
      if (sw > 0) d = D0 + (si / sw) * st;
    }
    out[alongA ? 'a' : 'b'] = { d, knee: k, n: A.knees.length };
  }
  const dA = out.a ? out.a.d : 0, dB = out.b ? out.b.d : 0;
  out.corner = [c[0] + sy * dA * ey[0] + sx * dB * ex[0], c[1] + sy * dA * ey[1] + sx * dB * ex[1]];
  return out;
}

// Where picture B's view of a 3 mm patch round P (mm from A's middle) is against A's: both
// sampled every 0.02 mm, each less its mean over 0.34 mm (the lamp's light, which moves, gone),
// matched by normalised cross-correlation over ±0.6 mm, 0.1 mm steps then 0.02 mm.
// Returns { o: [X, Y] mm (B's view of a point is o past where A puts it, less the camera's
// move), ncc } or null.
function register(FA, FB, shift, P) {
  const st = 0.02, half = 1.5, pad = 0.6, n = Math.round((2 * half) / st), m = Math.round((2 * (half + pad)) / st);
  const grid = (F, cx, cy, N) => {
    const g = new Float64Array(N * N);
    let bad = 0;
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) { const v = F.at(cx - (N * st) / 2 + i * st, cy - (N * st) / 2 + j * st); if (v !== v) bad++; g[i * N + j] = v === v ? v : 0; }
    return bad > 0.05 * N * N ? null : g;
  };
  const hp = (g, N, r) => {
    const I = new Float64Array((N + 1) * (N + 1));
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) I[(i + 1) * (N + 1) + j + 1] = g[i * N + j] + I[i * (N + 1) + j + 1] + I[(i + 1) * (N + 1) + j] - I[i * (N + 1) + j];
    const o = new Float64Array(N * N);
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      const a = Math.max(0, i - r), b = Math.min(N, i + r + 1), c = Math.max(0, j - r), d = Math.min(N, j + r + 1);
      o[i * N + j] = g[i * N + j] - (I[b * (N + 1) + d] - I[a * (N + 1) + d] - I[b * (N + 1) + c] + I[a * (N + 1) + c]) / ((b - a) * (d - c));
    }
    return o;
  };
  const a0 = grid(FA, P[0], P[1], n), b0 = grid(FB, P[0] - shift[0], P[1] - shift[1], m);
  if (!a0 || !b0) return null;
  const ga = hp(a0, n, 8), gb = hp(b0, m, 8);
  const off = Math.round(pad / st);
  let saa = 0;
  for (let i = 0; i < n * n; i++) saa += ga[i] * ga[i];
  const ncc = (di, dj) => {
    let sab = 0, sbb = 0;
    for (let i = 0; i < n; i++) { const ra = i * n, rb = (i + off + di) * m + off + dj; for (let j = 0; j < n; j++) { const b = gb[rb + j]; sab += ga[ra + j] * b; sbb += b * b; } }
    return sab / Math.sqrt(saa * sbb + 1e-9);
  };
  let best = { v: -2, di: 0, dj: 0 };
  for (let di = -off; di <= off; di += 5) for (let dj = -off; dj <= off; dj += 5) { const v = ncc(di, dj); if (v > best.v) best = { v, di, dj }; }
  const c0 = best;
  for (let di = c0.di - 4; di <= c0.di + 4; di++) for (let dj = c0.dj - 4; dj <= c0.dj + 4; dj++) { if (Math.abs(di) > off || Math.abs(dj) > off) continue; const v = ncc(di, dj); if (v > best.v) best = { v, di, dj }; }
  // how sharply the match falls off 0.1 mm away along X and along Y: brush lines along one axis
  // pin the match across them, not along them
  const at5 = (ai, aj) => ncc(Math.max(-off, Math.min(off, best.di + ai)), Math.max(-off, Math.min(off, best.dj + aj)));
  const drop = [best.v - (at5(5, 0) + at5(-5, 0)) / 2, best.v - (at5(0, 5) + at5(0, -5)) / 2];
  return { o: [best.di * st, best.dj * st], ncc: best.v, drop };
}

function solve(A, b) {
  const n = b.length, m = A.map((row, i) => row.concat([b[i]]));
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let k = i + 1; k < n; k++) if (Math.abs(m[k][i]) > Math.abs(m[p][i])) p = k;
    [m[i], m[p]] = [m[p], m[i]];
    if (Math.abs(m[i][i]) < 1e-12) return null;
    for (let k = 0; k < n; k++) if (k !== i) { const f = m[k][i] / m[i][i]; for (let c = i; c <= n; c++) m[k][c] -= f * m[i][c]; }
  }
  return m.map((row, i) => row[n] / row[i]);
}

module.exports = { locate, fit, frame, legs };
