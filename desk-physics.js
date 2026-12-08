/* Desk physics for the "Diary of" entrance.

   A small 2-D rigid-body engine for loose things lying on the wooden desk (top view: x, z; y is height and never changes).
   The diary is a kinematic (scripted) body: it follows its own animation and pushes everything else.

   What it does (and why - see docs/PHYSICS.md):
   - Every item has a real collision shape: the convex hull of its sample points, rounded by its radius (a capsule for a pen,
     a rounded rectangle for a sheet, a disc for a sharpener). The old engine only tested the sample points themselves.
   - Items collide with the diary, the fixed objects (mug, organizer, laptop, plant, ...), the desk edges AND each other.
   - Contacts are solved with sequential impulses (normal + friction, warm-started), plus a separate position-correction pass that
     never adds velocity. Contacts are speculative, so nothing can tunnel, and the diary is swept through sub-steps
     (its pose is evaluated from the animation curve at every sub-step, never frozen for a whole frame).
   - Desk friction is Coulomb friction (force proportional to weight), so items stop when pushed no more instead of coasting on
     an invented exponential decay. A pen rolls easily sideways and slides stiffly along its axis.
   - Nothing is ever moved to "escape" a collision. If a loose sheet is squeezed between the diary and something that cannot
     yield, the diary rides over the sheet's edge (it slides under the cover), exactly like a real sheet of paper would.
   Items that already overlap at the start (the pile of sheets with pens lying on top of it) are resting on one another;
   they are left alone until they have moved apart. */
(function (root) {
  'use strict';
  const M = Math, SLOP = .004;

  /* ---------- geometry ---------- */
  function hullOf(pts) {                               /* convex hull, counter-clockwise (x right, z up); 1 point -> circle, 2 -> segment */
    const P = pts.map(p => [p[0], p[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]), U = [];
    for (const p of P) if (!U.length || M.hypot(p[0] - U[U.length - 1][0], p[1] - U[U.length - 1][1]) > 1e-9) U.push(p);
    if (U.length < 3) return U;
    const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), lo = [], up = [];
    for (const p of U) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 1e-12) lo.pop(); lo.push(p) }
    for (let i = U.length - 1; i >= 0; i--) { const p = U[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], p) <= 1e-12) up.pop(); up.push(p) }
    lo.pop(); up.pop();
    const H = lo.concat(up);
    return H.length < 3 ? [U[0], U[U.length - 1]] : H;
  }
  /* a shape in world space: n vertices (x[], z[]), outward edge normals (nx[], nz[]), skin radius r */
  function mkShape(local, r) {
    const n = local.length, s = { n, r, loc: local, x: new Array(n), z: new Array(n), nx: new Array(n), nz: new Array(n), cx: 0, cz: 0, br: 0 };
    let ax = 0, az = 0; for (const p of local) { ax += p[0]; az += p[1] } ax /= n; az /= n;
    for (const p of local) s.br = M.max(s.br, M.hypot(p[0] - ax, p[1] - az));
    s.br += r; return s;
  }
  function place(s, px, pz, a) {                       /* rotate by `a` exactly like three.js rotation.y, then translate */
    const c = M.cos(a), sn = M.sin(a), n = s.n;
    let ax = 0, az = 0;
    for (let i = 0; i < n; i++) {
      const l = s.loc[i]; s.x[i] = px + l[0] * c + l[1] * sn; s.z[i] = pz - l[0] * sn + l[1] * c; ax += s.x[i]; az += s.z[i];
    }
    s.cx = ax / n; s.cz = az / n;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, dx = s.x[j] - s.x[i], dz = s.z[j] - s.z[i], l = M.hypot(dx, dz) || 1;
      s.nx[i] = dz / l; s.nz[i] = -dx / l;
    }
  }
  const SG = { f1: 0, f2: 0, x1: 0, z1: 0, x2: 0, z2: 0 }, cl01 = v => v < 0 ? 0 : v > 1 ? 1 : v;
  function segSeg(p1x, p1z, q1x, q1z, p2x, p2z, q2x, q2z) {   /* closest points of two segments (Ericson) */
    const d1x = q1x - p1x, d1z = q1z - p1z, d2x = q2x - p2x, d2z = q2z - p2z, rx = p1x - p2x, rz = p1z - p2z;
    const a = d1x * d1x + d1z * d1z, e = d2x * d2x + d2z * d2z, f = d2x * rx + d2z * rz;
    let s = 0, t = 0;
    if (a <= 1e-12 && e <= 1e-12) { s = t = 0 }
    else if (a <= 1e-12) { t = cl01(f / e) }
    else {
      const c = d1x * rx + d1z * rz;
      if (e <= 1e-12) { s = cl01(-c / a) }
      else {
        const b = d1x * d2x + d1z * d2z, den = a * e - b * b;
        s = den > 1e-12 ? cl01((b * f - c * e) / den) : 0; t = (b * s + f) / e;
        if (t < 0) { t = 0; s = cl01(-c / a) } else if (t > 1) { t = 1; s = cl01((b - c) / a) }
      }
    }
    SG.f1 = s; SG.f2 = t; SG.x1 = p1x + d1x * s; SG.z1 = p1z + d1z * s; SG.x2 = p2x + d2x * t; SG.z2 = p2z + d2z * t;
  }
  /* manifold output: up to two points, normal pointing from A to B, s = gap between the rounded surfaces (negative = overlap) */
  const MF = { n: 0, nx: 0, nz: 0, px: [0, 0], pz: [0, 0], s: [0, 0], id: [0, 0] }, MS = { s: 0, i: 0 };
  function maxSep(A, B) {
    let best = -1e18, bi = 0;
    for (let i = 0; i < A.n; i++) {
      const nx = A.nx[i], nz = A.nz[i], ax = A.x[i], az = A.z[i];
      let m = 1e18;
      for (let j = 0; j < B.n; j++) { const s = (B.x[j] - ax) * nx + (B.z[j] - az) * nz; if (s < m) m = s }
      if (m > best) { best = m; bi = i }
    }
    MS.s = best; MS.i = bi;
  }
  function circleHull(C, H, margin) {                   /* disc C against rounded hull H; manifold normal runs from H to C */
    const cx = C.x[0], cz = C.z[0], R = C.r + H.r;
    let best = 1e18, qx = 0, qz = 0, inside = H.n >= 3, mx = -1e18, mi = 0;
    for (let i = 0; i < H.n; i++) {
      const j = (i + 1) % H.n, ex = H.x[j] - H.x[i], ez = H.z[j] - H.z[i], l2 = ex * ex + ez * ez;
      const t = l2 > 1e-12 ? cl01(((cx - H.x[i]) * ex + (cz - H.z[i]) * ez) / l2) : 0, px = H.x[i] + ex * t, pz = H.z[i] + ez * t;
      const d2 = (cx - px) * (cx - px) + (cz - pz) * (cz - pz);
      if (d2 < best) { best = d2; qx = px; qz = pz }
      const sp = (cx - H.x[i]) * H.nx[i] + (cz - H.z[i]) * H.nz[i];
      if (sp > mx) { mx = sp; mi = i } if (sp > 0) inside = false;
    }
    let nx, nz, s;
    if (!inside) {
      const d = M.sqrt(best); if (d > R + margin) return false;
      if (d > 1e-9) { nx = (cx - qx) / d; nz = (cz - qz) / d } else { nx = H.nx[mi]; nz = H.nz[mi] }
      s = d - R;
    } else { nx = H.nx[mi]; nz = H.nz[mi]; s = mx - R }
    MF.n = 1; MF.nx = nx; MF.nz = nz; MF.s[0] = s; MF.px[0] = cx - nx * (C.r + s / 2); MF.pz[0] = cz - nz * (C.r + s / 2); MF.id[0] = 1; return true;
  }
  function polyPoly(A, B, margin) {                     /* SAT + reference-face clipping, with a corner-to-corner case */
    const R = A.r + B.r, lim = R + margin;
    maxSep(A, B); const sA = MS.s, iA = MS.i; if (sA > lim) return false;
    maxSep(B, A); const sB = MS.s, iB = MS.i; if (sB > lim) return false;
    let flip = false, ref = A, inc = B, i1 = iA, sep = sA;
    if (sB > sA + .1 * SLOP) { flip = true; ref = B; inc = A; i1 = iB; sep = sB }
    const nx = ref.nx[i1], nz = ref.nz[i1], i2 = (i1 + 1) % ref.n;
    let j1 = 0, md = 1e18;
    for (let j = 0; j < inc.n; j++) { const d = nx * inc.nx[j] + nz * inc.nz[j]; if (d < md) { md = d; j1 = j } }
    const j2 = (j1 + 1) % inc.n, v1x = ref.x[i1], v1z = ref.z[i1], v2x = ref.x[i2], v2z = ref.z[i2];
    if (sep > .1 * SLOP) {                              /* cores are apart: corner-to-corner contacts must use the corner direction */
      segSeg(v1x, v1z, v2x, v2z, inc.x[j1], inc.z[j1], inc.x[j2], inc.z[j2]);
      if ((SG.f1 === 0 || SG.f1 === 1) && (SG.f2 === 0 || SG.f2 === 1)) {
        const dx = SG.x2 - SG.x1, dz = SG.z2 - SG.z1, d = M.hypot(dx, dz); if (d > lim) return false;
        let ux = nx, uz = nz; if (d > 1e-9) { ux = dx / d; uz = dz / d }
        const s = d - R; MF.n = 1; MF.nx = flip ? -ux : ux; MF.nz = flip ? -uz : uz; MF.s[0] = s;
        MF.px[0] = SG.x1 + ux * (ref.r + s / 2); MF.pz[0] = SG.z1 + uz * (ref.r + s / 2); MF.id[0] = 100 + (flip ? 1 : 0) * 16 + i1 * 4 + j1; return true;
      }
    }
    let tx = v2x - v1x, tz = v2z - v1z; const len = M.hypot(tx, tz); if (len < 1e-9) return false; tx /= len; tz /= len;
    let ax = inc.x[j1], az = inc.z[j1], bx = inc.x[j2], bz = inc.z[j2];
    let da = (ax - v1x) * tx + (az - v1z) * tz, db = (bx - v1x) * tx + (bz - v1z) * tz;          /* clip to  t.(p-v1) >= 0 */
    if (da < 0 && db < 0) return false;
    if (da < 0) { const k = da / (da - db); ax += (bx - ax) * k; az += (bz - az) * k }
    else if (db < 0) { const k = db / (db - da); bx += (ax - bx) * k; bz += (az - bz) * k }
    da = len - ((ax - v1x) * tx + (az - v1z) * tz); db = len - ((bx - v1x) * tx + (bz - v1z) * tz);   /* clip to  t.(p-v1) <= len */
    if (da < 0 && db < 0) return false;
    if (da < 0) { const k = da / (da - db); ax += (bx - ax) * k; az += (bz - az) * k }
    else if (db < 0) { const k = db / (db - da); bx += (ax - bx) * k; bz += (az - bz) * k }
    let c = 0;
    for (let q = 0; q < 2; q++) {
      const px = q ? bx : ax, pz = q ? bz : az, s = (px - v1x) * nx + (pz - v1z) * nz - R;
      if (s > margin) continue;
      MF.px[c] = px - nx * (inc.r + s / 2); MF.pz[c] = pz - nz * (inc.r + s / 2); MF.s[c] = s; MF.id[c] = (flip ? 1 : 0) * 16 + i1 * 4 + j1 + c * 64; c++;
    }
    if (!c) return false;
    MF.n = c; MF.nx = flip ? -nx : nx; MF.nz = flip ? -nz : nz; return true;
  }
  function collide(A, B, margin) {
    if (A.n === 1 && B.n === 1) {
      const dx = B.x[0] - A.x[0], dz = B.z[0] - A.z[0], d = M.hypot(dx, dz), R = A.r + B.r; if (d > R + margin) return false;
      const nx = d > 1e-9 ? dx / d : 1, nz = d > 1e-9 ? dz / d : 0, s = d - R;
      MF.n = 1; MF.nx = nx; MF.nz = nz; MF.s[0] = s; MF.px[0] = A.x[0] + nx * (A.r + s / 2); MF.pz[0] = A.z[0] + nz * (A.r + s / 2); MF.id[0] = 1; return true;
    }
    if (A.n === 1) { if (!circleHull(A, B, margin)) return false; MF.nx = -MF.nx; MF.nz = -MF.nz; return true }
    if (B.n === 1) return circleHull(B, A, margin);
    return polyPoly(A, B, margin);
  }

  /* ---------- the engine ---------- */
  function create(cfg) {
    const bodies = cfg.bodies, statics = cfg.statics, pose = cfg.pose, walls = cfg.walls, DV = cfg.diary, D = cfg.D;
    const G = cfg.gravity || 60,        /* the scene's "g" in units/s^2: desk friction decelerates an item by mu * G */
      HMAX = 1 / 240,                   /* longest sub-step */
      TRAVEL = .02,                     /* the diary never travels further than this inside one sub-step */
      MAXSUB = 400, MARGIN = .05,       /* speculative contact distance */
      BETA = .25, CORR = 1.4,           /* position correction: fraction per sub-step, and its speed limit (never becomes momentum) */
      ITER = 10, RIDE = .06,            /* solver iterations; how deep a squeezed sheet may be pressed into the diary before it is ridden over */
      VMAX = 9, WMAX = 14, REST_V = 1.2,
      RAMP = .14, SUPW = .12;           /* paper: how far in from its edge a sheet reaches full height / full friction contact (the edge is a short ramp, never a step) */      /* safety limits (units/s, rad/s) and the closing speed below which a contact does not bounce */
    const dShape = mkShape([[-DV.hu, -DV.hv], [DV.hu, -DV.hv], [DV.hu, DV.hv], [-DV.hu, DV.hv]], 0);
    const lShape = mkShape([[DV.lock.u0, -DV.lock.hv], [DV.lock.u1, -DV.lock.hv], [DV.lock.u1, DV.lock.hv], [DV.lock.u0, DV.lock.hv]], 0);
    const sShapes = statics.map(s => {
      const sh = s.hx ? mkShape([[-s.hx, -s.hz], [s.hx, -s.hz], [s.hx, s.hz], [-s.hx, s.hz]], 0) : mkShape([[0, 0]], s.r);
      place(sh, s.x, s.z, 0); sh.k = s.k; return sh;
    });
    const exempt = new Set(), DK = { vx: 0, vz: 0, w: 0 }, PV = { x: 0, z: 0 };
    let ready = false, started = false, uNow = 0, cons = [], cache = new Map();
    const minS = () => M.min(MF.s[0], MF.n > 1 ? MF.s[1] : 1e9);

    function setup() {
      bodies.forEach((b, i) => {
        b.idx = i; b.hl = hullOf(b.pts); b.sh = mkShape(b.hl, b.r); b.im = 1 / b.m; b.ii = 1 / b.I;
        const mu = M.max(.05, M.min(.6, b.mu / 12));    /* sliding friction coefficient on the wood, from the item's former "mu" */
        b.fS = b.pen ? .3 * G : mu * G;                  /* sliding deceleration */
        b.fR = b.pen ? .05 * G : b.fS;                   /* a pen rolls freely sideways but slides stiffly along its length */
        b.fW = .9 * (b.pen ? .3 : mu) * G / M.max(.15, M.sqrt(b.I / b.m));   /* spin deceleration, rad/s^2 */
        b.mc = b.pen ? .15 : .3;                         /* surface-to-surface friction when two items rub */
        b.pvx = b.pvz = b.pw = 0; b.ride = 0;
        b.hx = b.hy = 0; for (const q of b.pts) { b.hx = M.max(b.hx, M.abs(q[0])); b.hy = M.max(b.hy, M.abs(q[1])) } b.hx += b.r; b.hy += b.r;   /* half size of a sheet's footprint */
        if (b.stop == null) b.stop = .006;               /* height of the sheet's top face above its own y */
        b.lift = 0; b.pitch = 0; b.sup = null; b.sw = 0; b.ld = 0;
      });
    }

    /* ---- paper as a supporting layer: things rest ON a sheet (height), and a sheet carries them by friction ---- */
    const SM = t => t * t * (3 - 2 * t);
    function inside(s, px, pz) {                         /* distance of a point inside the sheet's footprint (negative outside) */
      const c = M.cos(s.a), n = M.sin(s.a), dx = px - s.x, dz = pz - s.z;
      return M.min(s.hx - M.abs(dx * c - dz * n), s.hy - M.abs(dx * n + dz * c));
    }
    function heightAt(b, px, pz) {                       /* top of the highest sheet under the point, above the desk; the edge is a ramp */
      let best = 0;
      for (const s of bodies) {
        if (!s.thin || s === b || (b.thin && !(s.y < b.y))) continue;
        const d = inside(s, px, pz); if (d <= 0) continue;
        const t = (s.y + s.stop) * SM(M.min(1, d / RAMP)); if (t > best) best = t;
      }
      return best;
    }
    function settle() {                                  /* sets b.lift (and a pen's pitch) so that nothing sinks into or hangs above the paper */
      if (!ready) { setup(); snapshotExemptions(); ready = true }
      for (const b of bodies) {
        if (b.thin) continue;
        const c = M.cos(b.a), n = M.sin(b.a), P = b.pts, L = P.length;
        const at = q => heightAt(b, b.x + q[0] * c + q[1] * n, b.z - q[0] * n + q[1] * c);
        let h = 0;
        for (let i = 0; i < L; i++) { h = M.max(h, at(P[i])); if (i) h = M.max(h, at([(P[i][0] + P[i - 1][0]) / 2, (P[i][1] + P[i - 1][1]) / 2])) }
        if (b.pen) {
          const hA = at(P[0]), hB = at(P[L - 1]), len = M.hypot(P[L - 1][0] - P[0][0], P[L - 1][1] - P[0][1]);
          b.pitch = M.atan2(hB - hA, len); b.lift = M.max((hA + hB) / 2, at([0, 0]));
        } else { b.lift = h; b.pitch = 0 }
      }
    }
    function supportOf(b) {                              /* the topmost sheet under the item's centre carries it */
      let top = -1; b.sup = null; b.sw = 0;
      for (const s of bodies) {
        if (!s.thin || s === b || (b.thin && !(s.y < b.y))) continue;
        const d = inside(s, b.x, b.z); if (d <= 0 || s.y <= top) continue;
        top = s.y; b.sup = s; b.sw = SM(M.min(1, d / SUPW));
      }
    }
    function carry(b, h) {                               /* Coulomb friction between an item and the sheet under it: sticks while it can, slides when it cannot */
      const s = b.sup, k = b.sw; if (!s || k <= 0) return;
      const rx = b.x - s.x, rz = b.z - s.z, rvx = b.vx - (s.vx + s.w * rz), rvz = b.vz - (s.vz - s.w * rx), rs = M.hypot(rvx, rvz);
      if (rs > 1e-9) {
        const J = M.min(rs / (b.im + s.im), b.mc * G * k * b.m * h), jx = -rvx / rs * J, jz = -rvz / rs * J;
        b.vx += jx * b.im; b.vz += jz * b.im; s.vx -= jx * s.im; s.vz -= jz * s.im; s.w -= (rz * jx - rx * jz) * s.ii;
      }
      const rw = b.w - s.w;
      if (rw) {
        const dw = M.max(-1, M.min(1, rw / (M.abs(rw) || 1))) * M.min(M.abs(rw), .9 * b.mc * G * k * h / M.max(.15, M.sqrt(b.I / b.m)));
        b.w -= dw; s.w += dw * b.I * s.ii;
      }
    }
    /* things that overlap at the start are lying on top of one another: they ignore each other until they have moved apart */
    function snapshotExemptions() {
      exempt.clear(); for (const b of bodies) place(b.sh, b.x, b.z, b.a);
      for (let i = 0; i < bodies.length; i++) {
        for (let j = i + 1; j < bodies.length; j++) {
          if (bodies[i].thin || bodies[j].thin) continue;      /* a sheet is a thin layer: items rest on it and slide over it, it slides under them */
          if (collide(bodies[i].sh, bodies[j].sh, 0) && minS() < 0) exempt.add(i * 64 + j);
        }
        for (let k = 0; k < sShapes.length; k++) if (collide(sShapes[k], bodies[i].sh, 0) && minS() < 0) exempt.add(10000 + i * 64 + k);
      }
    }
    function reset() { ready = false; started = false; cache = new Map(); exempt.clear(); for (const b of bodies) { b.ride = 0; b.pvx = b.pvz = b.pw = 0 } }

    /* ---- contacts: normal always runs from A to B; b is the dynamic body, a is the other dynamic body (or null for the diary / fixed things) ---- */
    function addContacts(A, B, kind, a, b, key, kst, skip) {
      if (!collide(A, B, MARGIN)) return 99;
      let m = 99;
      for (let q = 0; q < MF.n; q++) {
        m = M.min(m, MF.s[q]);
        if (!skip) cons.push({ a, b, kind, kst, nx: MF.nx, nz: MF.nz, px: MF.px[q], pz: MF.pz[q], s: MF.s[q], ck: (key * 256 + MF.id[q]) * 4096 + (a ? a.idx + 1 : 0) * 64 + b.idx, jn: 0, jt: 0, pj: 0 });
      }
      return m;
    }
    function build() {
      cons = [];
      for (const b of bodies) place(b.sh, b.x, b.z, b.a);
      const clearIfApart = (k, hit) => { if (!hit || minS() > .03) exempt.delete(k) };
      for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i], bs = b.sh;
        if (M.hypot(bs.cx - dShape.cx, bs.cz - dShape.cz) < bs.br + dShape.br + MARGIN) {     /* the diary (kinematic) */
          const sd = addContacts(dShape, bs, 1, null, b, 1, 0, b.ride);
          if (b.ride && sd > .03) b.ride = 0;
          addContacts(lShape, bs, 1, null, b, 2, 0, false);
        }
        for (let k = 0; k < sShapes.length; k++) {                                              /* fixed objects */
          const S = sShapes[k]; if (M.hypot(bs.cx - S.cx, bs.cz - S.cz) > bs.br + S.br + MARGIN) continue;
          const key = 10000 + i * 64 + k;
          if (exempt.has(key)) { clearIfApart(key, collide(S, bs, MARGIN)); continue }
          addContacts(S, bs, 0, null, b, 3 + k, S.k, false);
        }
        for (let w = 0; w < walls.length; w++) {                                                /* desk edges */
          const W = walls[w];
          for (let v = 0; v < bs.n; v++) {
            const s = bs.x[v] * W.nx + bs.z[v] * W.nz - W.d - bs.r; if (s > MARGIN) continue;
            cons.push({ a: null, b, kind: 2, kst: 0, nx: W.nx, nz: W.nz, px: bs.x[v] - W.nx * (bs.r + s / 2), pz: bs.z[v] - W.nz * (bs.r + s / 2), s, ck: ((20 + w) * 256 + v) * 4096 + b.idx, jn: 0, jt: 0, pj: 0 });
          }
        }
        for (let j = i + 1; j < bodies.length; j++) {                                           /* other items */
          const o = bodies[j]; if (b.thin || o.thin) continue;
          if (M.hypot(bs.cx - o.sh.cx, bs.cz - o.sh.cz) > bs.br + o.sh.br + MARGIN) continue;
          const key = i * 64 + j;
          if (exempt.has(key)) { clearIfApart(key, collide(bs, o.sh, MARGIN)); continue }
          addContacts(bs, o.sh, 0, b, o, 40 + key, 0, false);
        }
      }
      /* solve order: diary first, immovable things last - in an impossible squeeze it is the diary that overlaps, never the laptop or the desk */
      const rank = c => c.kind === 1 ? 0 : c.a ? 1 : 2;
      cons.sort((p, q) => rank(p) - rank(q));
    }

    /* ---- solver (sequential impulses) ---- */
    function pointVel(c) {                               /* velocity of b relative to the other surface, at the contact point */
      const b = c.b; let vx = b.vx + b.w * c.rbz, vz = b.vz - b.w * c.rbx;
      if (c.a) { const a = c.a; vx -= a.vx + a.w * c.raz; vz -= a.vz - a.w * c.rax }
      else if (c.kind === 1) { vx -= DK.vx + DK.w * c.rdz; vz -= DK.vz - DK.w * c.rdx }
      PV.x = vx; PV.z = vz;
    }
    function applyImp(c, jx, jz) {
      const b = c.b; b.vx += jx * b.im; b.vz += jz * b.im; b.w += (c.rbz * jx - c.rbx * jz) * b.ii;
      if (c.a) { const a = c.a; a.vx -= jx * a.im; a.vz -= jz * a.im; a.w -= (c.raz * jx - c.rax * jz) * a.ii }
    }
    function prep(c, h) {                                /* effective masses and closing speed; nothing is applied yet */
      const a = c.a, b = c.b, nx = c.nx, nz = c.nz, tx = -nz, tz = nx;
      c.rbx = c.px - b.x; c.rbz = c.pz - b.z;
      const cbn = c.rbz * nx - c.rbx * nz, cbt = c.rbz * tx - c.rbx * tz;
      let k = b.im + cbn * cbn * b.ii, kt = b.im + cbt * cbt * b.ii;
      if (a) { c.rax = c.px - a.x; c.raz = c.pz - a.z; const can = c.raz * nx - c.rax * nz, cat = c.raz * tx - c.rax * tz; k += a.im + can * can * a.ii; kt += a.im + cat * cat * a.ii }
      else if (c.kind === 1) { c.rdx = c.px - D.x; c.rdz = c.pz - D.z }
      c.kn = 1 / k; c.kt = 1 / kt; c.mu = M.sqrt(b.mc * (a ? a.mc : .3));
      pointVel(c); c.rv = PV.x * nx + PV.z * nz;
      c.tgt = M.min(CORR, BETA * M.max(0, -c.s - SLOP) / h);
    }
    function warm(c, h) {
      const nx = c.nx, nz = c.nz, tx = -nz, tz = nx;
      c.bias = c.s > 0 ? -c.s / h : 0;                   /* speculative: the gap may close, but never beyond touching */
      if (c.rv < -REST_V) c.bias = M.max(c.bias, -(c.kind === 1 ? .04 : .1) * c.rv);
      const old = cache.get(c.ck);
      if (old) { c.jn = old.jn * .9; c.jt = old.jt * .9; applyImp(c, c.jn * nx + c.jt * tx, c.jn * nz + c.jt * tz) }
    }
    /* The diary can only ever need to give the pile in front of it the momentum that closes the gap between them. Anything beyond
       that means the pile is wedged against something immovable: the diary then overlaps it (a sheet is ridden over) - forces never blow up. */
    function capDiary() {
      const par = bodies.map((_, i) => i), find = i => { while (par[i] !== i) i = par[i] = par[par[i]]; return i };
      for (const c of cons) if (c.a && c.s < .02) par[find(c.a.idx)] = find(c.b.idx);
      const mass = new Array(bodies.length).fill(0);
      for (const b of bodies) mass[find(b.idx)] += b.m;
      for (const c of cons) if (c.kind === 1) c.cap = mass[find(c.b.idx)] * (1.25 * M.max(0, -c.rv) + .3);
    }
    function solve() {
      for (let it = 0; it < ITER; it++) {
        for (const c of cons) {
          const nx = c.nx, nz = c.nz, tx = -nz, tz = nx;
          pointVel(c);                                   /* friction, bounded by the normal impulse gathered so far */
          let dj = -(PV.x * tx + PV.z * tz) * c.kt, nj = M.max(-c.mu * c.jn, M.min(c.mu * c.jn, c.jt + dj)); dj = nj - c.jt; c.jt = nj;
          if (dj) applyImp(c, dj * tx, dj * tz);
          pointVel(c);                                   /* normal */
          dj = -(PV.x * nx + PV.z * nz - c.bias) * c.kn; nj = M.max(0, c.jn + dj); if (c.kind === 1 && nj > c.cap) nj = c.cap; dj = nj - c.jn; c.jn = nj;
          if (dj) applyImp(c, dj * nx, dj * nz);
        }
      }
    }
    function solvePos() {                                /* pseudo-velocities: they separate overlapping items but never turn into momentum */
      for (let it = 0; it < 4; it++) {
        for (const c of cons) {
          if (c.s >= -SLOP) continue;
          const b = c.b, a = c.a;
          let vx = b.pvx + b.pw * c.rbz, vz = b.pvz - b.pw * c.rbx;
          if (a) { vx -= a.pvx + a.pw * c.raz; vz -= a.pvz - a.pw * c.rax }
          let dj = (c.tgt - (vx * c.nx + vz * c.nz)) * c.kn; const nj = M.max(0, c.pj + dj); dj = nj - c.pj; c.pj = nj;
          if (!dj) continue;
          const jx = dj * c.nx, jz = dj * c.nz;
          b.pvx += jx * b.im; b.pvz += jz * b.im; b.pw += (c.rbz * jx - c.rbx * jz) * b.ii;
          if (a) { a.pvx -= jx * a.im; a.pvz -= jz * a.im; a.pw -= (c.raz * jx - c.rax * jz) * a.ii }
        }
      }
    }
    const towardZero = (v, a) => v > a ? v - a : v < -a ? v + a : 0;

    function substep(u, h) {
      const p0 = pose(u), p1 = pose(u + h);
      DK.vx = (p1.x - p0.x) / h; DK.vz = (p1.z - p0.z) / h; DK.w = (p1.yaw - p0.yaw) / h;
      D.x = p0.x; D.z = p0.z; D.yaw = p0.yaw; D.vx = DK.vx; D.vz = DK.vz; D.w = DK.w;
      place(dShape, p0.x, p0.z, p0.yaw); place(lShape, p0.x, p0.z, p0.yaw);
      for (const b of bodies) { supportOf(b); b.ld = 0 }
      for (const b of bodies) if (b.sup) b.sup.ld += b.sw * b.m;     /* what a sheet carries presses it onto the desk */
      for (const b of bodies) {                          /* desk friction: Coulomb, so an item stops when it is no longer pushed */
        const fk = (1 - b.sw) * (1 + b.ld / b.m);       /* an item on paper touches the paper, not the desk; a loaded sheet grips the desk harder */
        const fS = b.fS * fk, fR = b.fR * fk, fW = b.fW * fk;
        if (b.pen) {
          const ca = M.cos(b.a), sa = M.sin(b.a);
          const ve = towardZero(b.vx * ca - b.vz * sa, fS * h), vp = towardZero(b.vx * sa + b.vz * ca, fR * h);
          b.vx = ve * ca + vp * sa; b.vz = -ve * sa + vp * ca;
        } else {
          const sp = M.hypot(b.vx, b.vz);
          if (sp > 0) { const k = M.max(0, sp - fS * h) / sp; b.vx *= k; b.vz *= k }
        }
        b.w = towardZero(b.w, fW * h); b.pvx = b.pvz = b.pw = 0;
      }
      for (const b of bodies) carry(b, h);
      build();
      for (const c of cons) prep(c, h);
      capDiary();
      for (const c of cons) warm(c, h);
      solve(); solvePos();
      for (const b of bodies) {
        const ps = M.hypot(b.pvx, b.pvz); if (ps > 2 * CORR) { b.pvx *= 2 * CORR / ps; b.pvz *= 2 * CORR / ps }
        const sp = M.hypot(b.vx, b.vz); if (sp > VMAX) { b.vx *= VMAX / sp; b.vz *= VMAX / sp }
        b.w = M.max(-WMAX, M.min(WMAX, b.w));
        b.x += (b.vx + b.pvx) * h; b.z += (b.vz + b.pvz) * h; b.a += (b.w + b.pw) * h;
      }
      const next = new Map();
      for (const c of cons) {
        const b = c.b;
        if (c.kind === 1 && b.thin && !b.ride && c.jn > 0) {     /* a loose sheet still pressed into the diary although nothing can give way: the diary rides over it */
          pointVel(c);
          if (c.s + (PV.x * c.nx + PV.z * c.nz + b.pvx * c.nx + b.pvz * c.nz) * h < -RIDE) b.ride = 1;
        }
        if (cfg.onImpact && c.kst && c.jn > 0) cfg.onImpact(c.kst, c.jn);
        next.set(c.ck, c);
      }
      cache = next;
    }

    /* advance the simulation to animation time u1 (the diary's pose comes from cfg.pose(u), evaluated at every sub-step) */
    function advance(u1) {
      if (!ready) { setup(); snapshotExemptions(); ready = true }
      if (!started) { started = true; uNow = u1; const p = pose(u1); D.x = p.x; D.z = p.z; D.yaw = p.yaw; D.vx = D.vz = D.w = 0; return }
      const dt = u1 - uNow; if (dt <= 0) return;
      const p0 = pose(uNow), p1 = pose(u1), trav = M.hypot(p1.x - p0.x, p1.z - p0.z) + M.abs(p1.yaw - p0.yaw) * 3;
      const n = M.max(1, M.min(MAXSUB, M.ceil(M.max(dt / HMAX, trav * 1.25 / TRAVEL)))), h = dt / n;
      for (let k = 0; k < n; k++) substep(uNow + k * h, h);
      uNow = u1; const e = pose(u1); D.x = e.x; D.z = e.z; D.yaw = e.yaw;
    }
    return { advance, reset, settle, exempt, shapes: { dShape, lShape } };
  }
  const api = { create, collide, mkShape, place, hullOf, _MF: MF };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.DeskPhysics = api;
})(typeof window !== 'undefined' ? window : globalThis);
