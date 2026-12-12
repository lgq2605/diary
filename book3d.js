/* Diary of — the physical pages (3D).  Extends the existing diary; it replaces nothing.

   The original book has one solid block of paper on the right (pgBlk) and the open front cover on the left. This file adds what is needed for a
   book with many pages, using the same materials, lights and shadows as the rest of the scene:
     - the RIGHT stack is pgBlk itself, scaled in height to the number of sheets still on the right;
     - a LEFT stack (child of the open cover, so it follows the cover's slight tilt) grows with every sheet turned over;
     - the back cover gets endpaper that shows once the right stack is empty;
     - one TURNING SHEET: a closed, thick mesh (front, back and edges) bent along a curve that pivots about the spine. It casts and receives shadows,
       lands flush on the stack (it uses the cover's own tilt), and is lit by the scene like any other paper.
   Sheets are the physical unit: the diary has L sheets; with s sheets turned, s are on the left and L - s on the right. Which page text goes on which
   side is decided by DiaryDocs (editor-doc.js); this file only knows sheets, never content.

   Public API (window.Book3D):
     init(L)            build everything once the diary is open and the camera has settled; L = number of sheets
     setSheets(L)       the diary grew or shrank; spread stays
     showSpread(s)      instantly show spread s (s sheets on the left)
     begin(opts)        start turning one sheet (forward: dir=+1, backward: dir=-1); opts {dur, weight, quick, manual, onEnd}
     setProgress(p)     (manual mode) pose the sheet at progress p in 0..1;  end() finishes it
     setPaper(fn)       fn(slot) -> true for pages printed on PLAIN paper (no ruling): the diary's section pages. Slots are DiaryDocs slots (the cover is 0).
     leftTopCorners(o)  world corners of the top of the left stack (TL,TR,BR,BL), also while that stack is still empty: the navigation tabs sit on it
     leaf               read-only pose of the turning sheet for the overlay: nodes cx/cy (centre line), nx/ny (normals), th (angles)
     surfacePoint(...)  world position of a node of the sheet's visible surface                                                         */
(() => {
  'use strict';
  const DS = window.DiaryScene;
  if (!DS || typeof THREE === 'undefined' || typeof diary === 'undefined' || typeof pgBlk === 'undefined') return;
  const T = THREE, PI = Math.PI;
  const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);

  /* ---------- geometry constants (diary-local units) ---------- */
  const BASE = .12;                                   // top of the back cover = base of both stacks
  const PW = W - .25, PD = DD - .2;                   // page size 3.95 x 5.4 (same as pgBlk)
  const XS = -W / 2 + .04;                            // spine axis
  const G0 = (.08 - PW / 2) - XS;                     // gutter between the spine axis and the pages (0.165)
  const COVER_REST = .06;                             // inside surface of the open cover, in the cover's own frame
  const NEAR_LX = (-W / 2 - .07) - (XS - G0);         // left stack's spine-side edge, in the cover's frame
  const N = 24;                                       // segments along the sheet
  const SHEET_FULL = .34;                             // pgBlk's original height = 10 sheets
  const tLeaf = L => Math.min(.034, .5 / Math.max(1, L));   // thickness of one sheet (the block stops growing at ~0.5)

  /* printed ruling of a generic page, as fractions of the page: shared with the writing layer so text lines sit on the printed lines */
  const DESIGN = {
    leafR: { rules: { x0: 74 / 512, x1: 440 / 512, y0: 96 / 680, step: 34 / 680, n: 15 } },
    leafL: { rules: { x0: 72 / 512, x1: 438 / 512, y0: 96 / 680, step: 34 / 680, n: 15 } }
  };

  /* ---------- paper textures (same look as the title page: ivory, speckle, gutter shade, hairline frame, blue-grey rules) ---------- */
  function paintLeaf(side, plain) {
    const c = cvs(512, 680), g = c.getContext('2d'), R = side === 'R', rl = DESIGN[R ? 'leafR' : 'leafL'].rules;
    g.fillStyle = '#f7f0df'; g.fillRect(0, 0, 512, 680);
    for (let i = 0; i < 6000; i++) { g.fillStyle = `rgba(${rnd() < .5 ? '140,110,60' : '255,252,240'},${rnd() * .06})`; g.fillRect(rnd() * 512, rnd() * 680, rnd() * 4 + 1, rnd() * 4 + 1); }
    const gg = g.createLinearGradient(R ? 0 : 512, 0, R ? 512 : 0, 0);                 // shade near the binding
    gg.addColorStop(0, 'rgba(120,90,50,.2)'); gg.addColorStop(.1, 'rgba(120,90,50,0)'); g.fillStyle = gg; g.fillRect(0, 0, 512, 680);
    g.strokeStyle = 'rgba(150,115,70,.35)'; g.lineWidth = 1.5; g.strokeRect(46, 46, 420, 588);
    g.strokeStyle = 'rgba(120,150,190,.22)'; g.lineWidth = 1;
    if (!plain) for (let k = 0; k < rl.n; k++) { const y = (rl.y0 + k * rl.step) * 680; g.beginPath(); g.moveTo(rl.x0 * 512, y); g.lineTo(rl.x1 * 512, y); g.stroke(); }
    g.strokeStyle = 'rgba(142,42,67,.3)'; g.lineWidth = 1.5;
    [[60, 60, 1, 1], [452, 60, -1, 1], [60, 620, 1, -1], [452, 620, -1, -1]].forEach(([x, y, a, b]) => { g.beginPath(); g.moveTo(x, y + b * 26); g.quadraticCurveTo(x, y, x + a * 26, y); g.stroke(); });
    return c;
  }

  let built = false, ready = false;
  let lfBlk, backEnd, leafMesh, leafGeo, mFront, mBack, mEdge, tR, tL, tLtop, mRtop, mLtop, tRp, tLp, tLptop, mRtopP, mLtopP, plainFn = null;
  const st = { L: 10, Lr: 10, Ll: 0 };                 // sheets in total / on the right / on the left (fractional while a sheet is in flight)
  const leaf = { active: false, manual: false, dir: 1, p: 0, t0: null, dur: .95, N, g0: G0, Wp: PW, D: PD, t: .034, K: .75,
                 cx: new Float32Array(N + 1), cy: new Float32Array(N + 1), nx: new Float32Array(N + 1), ny: new Float32Array(N + 1), th: new Float32Array(N + 1),
                 frontTitle: false, onEnd: null, A: null, B: null };
  let rFactor = 1;

  function build() {
    tR = tex(paintLeaf('R')); tL = tex(paintLeaf('L'));
    tLtop = tex(paintLeaf('L')); tLtop.center.set(.5, .5); tLtop.rotation = PI;     // the left stack's top face is the cover's flipped face: its texture reads rotated by 180 degrees
    mRtop = std({ map: tR, roughness: .92 }); mLtop = std({ map: tLtop, roughness: .92 });
    tRp = tex(paintLeaf('R', true)); tLp = tex(paintLeaf('L', true));                 // the same paper without the printed ruling, for the section pages
    tLptop = tex(paintLeaf('L', true)); tLptop.center.set(.5, .5); tLptop.rotation = PI;
    mRtopP = std({ map: tRp, roughness: .92 }); mLtopP = std({ map: tLptop, roughness: .92 });
    lfBlk = new T.Mesh(new T.BoxGeometry(PW, 1, PD), [paper2, paper2, paper2, mLtop, paper2, paper2]);
    lfBlk.castShadow = lfBlk.receiveShadow = true; covG.add(lfBlk);
    backEnd = new T.Mesh(new T.PlaneGeometry(W, DD).rotateX(-PI / 2), endM);
    backEnd.position.set(0, BASE + .0007, 0); backEnd.receiveShadow = true; backEnd.visible = false; diary.add(backEnd);

    /* the turning sheet: front surface, back surface and edge strips as one closed mesh (separate vertex sets so each part is shaded on its own) */
    const n1 = N + 1, V = 2 * n1 * 4 + 4, pos = new Float32Array(V * 3), uv = new Float32Array(V * 2), idx = [];
    const F = 0, B = 2 * n1, ET = 4 * n1, EB = 6 * n1, EF = 8 * n1;
    for (let i = 0; i < n1; i++) {
      const u = i / N;
      uv.set([u, 1, u, 0], (F + 2 * i) * 2); uv.set([1 - u, 1, 1 - u, 0], (B + 2 * i) * 2);
    }
    const g0 = idx.length;
    for (let i = 0; i < N; i++) { const a = F + 2 * i, b = a + 1, c = a + 2, d = a + 3; idx.push(a, b, c, b, d, c); }                       // front (normal +n)
    const g1 = idx.length;
    for (let i = 0; i < N; i++) { const a = B + 2 * i, b = a + 1, c = a + 2, d = a + 3; idx.push(a, c, b, b, c, d); }                       // back (normal -n)
    const g2 = idx.length;
    for (let i = 0; i < N; i++) { const a = ET + 2 * i, b = a + 1, c = a + 2, d = a + 3; idx.push(a, c, b, b, c, d); }                     // long edge at the top (-z)
    for (let i = 0; i < N; i++) { const a = EB + 2 * i, b = a + 1, c = a + 2, d = a + 3; idx.push(a, b, c, b, d, c); }                     // long edge at the bottom (+z)
    idx.push(EF, EF + 1, EF + 2, EF + 1, EF + 3, EF + 2);                                                                                  // free edge
    leafGeo = new T.BufferGeometry();
    leafGeo.setAttribute('position', new T.BufferAttribute(pos, 3).setUsage(T.DynamicDrawUsage));
    leafGeo.setAttribute('uv', new T.BufferAttribute(uv, 2));
    leafGeo.setIndex(idx); leafGeo.addGroup(g0, g1 - g0, 0); leafGeo.addGroup(g1, g2 - g1, 1); leafGeo.addGroup(g2, idx.length - g2, 2);
    mFront = std({ map: fpMat.map, roughness: .92 }); mBack = std({ map: tL, roughness: .92 }); mEdge = std({ color: 0xe9dfc8, roughness: .95 });
    leafMesh = new T.Mesh(leafGeo, [mFront, mBack, mEdge]);
    leafMesh.castShadow = leafMesh.receiveShadow = true; leafMesh.frustumCulled = false; leafMesh.visible = false; diary.add(leafMesh);
    /* An invisible holder keeps every paper material reachable by the Day / Night code (it finds the diary's paper by walking the scene), even while
       a material is not on any face. */
    const holder = new T.Mesh(new T.BufferGeometry(), [mRtop, mRtopP, mLtop, mLtopP, mFront, mBack]); holder.visible = false; diary.add(holder);
    built = true;
  }

  /* ---------- stacks ---------- */
  function applyStacks() {
    const t = tLeaf(st.L), hr = st.Lr * t, hl = st.Ll * t;
    rFactor = hr / SHEET_FULL;
    pgBlk.visible = hr > .0004;
    lfBlk.visible = hl > .0004; lfBlk.scale.y = Math.max(hl, 1e-4); lfBlk.position.set(NEAR_LX + PW / 2, -(COVER_REST + hl / 2), 0);
    backEnd.visible = st.Lr < .0005;
    DS.setFace('left', hl > .0004 ? lfBlk : DS.cover); DS.setFace('right', pgBlk);
  }
  const plainAt = slot => !!(plainFn && plainFn(slot));
  /* which paper is on top of each stack: rs / ls are the DiaryDocs slots of the page on top of the right / left stack (slot 1 is the printed title page) */
  function tops(rs, ls) { pgBlk.material[2] = rs === 1 ? fpMat : (plainAt(rs) ? mRtopP : mRtop); lfBlk.material[3] = plainAt(ls) ? mLtopP : mLtop; }
  function syncTextures() { if (leaf.active) return; const n = Math.round(st.Ll); tops(2 * n + 1, 2 * n); }
  const setMap = (m, map) => { m.map = map; m.emissiveMap = map; m.needsUpdate = true; };         // keep the night-time glow in step with the picture

  /* ---------- the turning sheet ---------- */
  const poseR = below => ({ px: XS, py: BASE + below * leaf.t, phi: 0 });                 // lying on the right, `below` sheets underneath it
  function poseL(below) {                                                                   // lying on the left stack (follows the cover's tilt)
    const ang = covG.rotation.z, p = new T.Vector3(NEAR_LX, -(COVER_REST + (below + 1) * leaf.t), 0).applyMatrix4(covG.matrix);
    return { px: p.x - G0 * Math.cos(ang), py: p.y - G0 * Math.sin(ang), phi: ang };
  }
  const ease = p => (p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);

  function pose(p) {
    leaf.p = p; const e = ease(p), A = leaf.A, B = leaf.B;
    const px = A.px + (B.px - A.px) * e, py = A.py + (B.py - A.py) * e, phi = A.phi + (B.phi - A.phi) * e;
    const bend = leaf.dir * leaf.K * Math.sin(PI * p);
    const n1 = N + 1, pos = leafGeo.attributes.position.array, t = leaf.t, D2 = PD / 2;
    let x = px, y = py, s = 0;
    /* The edge leads the root (the sheet is dragged by its outer edge), but no part may turn beyond the orientation the sheet lands in: otherwise the
       edge would curl down through the stack as the sheet settles. Clamping makes the outer part touch down flat while the rest peels onto it. */
    const lim = leaf.B.phi, thAt = s2 => { const th = phi + bend * Math.pow(Math.max(0, (s2 - G0) / PW), 1.6); return leaf.dir === 1 ? Math.min(th, lim) : Math.max(th, lim); };
    const gut = G0 / 4; for (let k = 0; k < 4; k++) { const th = thAt(s + gut / 2); x += Math.cos(th) * gut; y += Math.sin(th) * gut; s += gut; }
    for (let i = 0; i < n1; i++) {
      const si = G0 + PW * i / N; if (i > 0) { const th = thAt((s + si) / 2); x += Math.cos(th) * (si - s); y += Math.sin(th) * (si - s); s = si; }
      const th = thAt(si), tx = Math.cos(th), ty = Math.sin(th), nx = -ty, ny = tx;
      leaf.cx[i] = x; leaf.cy[i] = y; leaf.nx[i] = nx; leaf.ny[i] = ny; leaf.th[i] = th;
      const fx = x + nx * t, fy = y + ny * t;
      const F = 2 * i, B = 2 * n1 + 2 * i, ET = 4 * n1 + 2 * i, EB = 6 * n1 + 2 * i;
      const set = (v, X, Y, Z) => { pos[v * 3] = X; pos[v * 3 + 1] = Y; pos[v * 3 + 2] = Z; };
      set(F, fx, fy, -D2); set(F + 1, fx, fy, D2); set(B, x, y, -D2); set(B + 1, x, y, D2);
      set(ET, fx, fy, -D2); set(ET + 1, x, y, -D2); set(EB, fx, fy, D2); set(EB + 1, x, y, D2);
      if (i === N) { const E = 8 * n1; set(E, fx, fy, -D2); set(E + 1, fx, fy, D2); set(E + 2, x, y, -D2); set(E + 3, x, y, D2); }
    }
    leafGeo.attributes.position.needsUpdate = true; leafGeo.computeVertexNormals();
  }

  function begin(o) {
    if (!ready || leaf.active) return false;
    o = o || {}; const dir = o.dir === -1 ? -1 : 1, w = o.weight || 1, reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    leaf.t = tLeaf(st.L); leaf.dir = dir; leaf.K = reduce ? 0 : (o.quick ? .5 : .75); leaf.dur = reduce ? .35 : (o.dur || .95); leaf.t0 = null; leaf.manual = !!o.manual; leaf.onEnd = o.onEnd || null; leaf.weight = w;
    const Lr0 = st.Lr, Ll0 = st.Ll; let fS = 1, bS = 2, rS = 1, lS = 0;
    if (dir === 1) {                                                         // the top sheet of the right stack lifts off
      leaf.frontTitle = Math.round(Ll0) === 0;
      st.Lr = Lr0 - w; leaf.A = poseR(st.Lr); leaf.B = poseL(Ll0);
      fS = 2 * Math.round(Ll0) + 1; bS = 2 * Math.round(Ll0 + w); rS = 2 * Math.round(Ll0 + w) + 1; lS = 2 * Math.round(Ll0);
    } else {                                                                 // the top sheet of the left stack lifts off
      leaf.frontTitle = Math.round(Ll0 - w) === 0;
      st.Ll = Ll0 - w; leaf.A = poseL(st.Ll); leaf.B = poseR(Lr0);
      fS = 2 * Math.round(Ll0 - w) + 1; bS = 2 * Math.round(Ll0); rS = 2 * Math.round(Ll0) + 1; lS = 2 * Math.round(Ll0 - w);
    }
    setMap(mFront, leaf.frontTitle ? fpMat.map : (plainAt(fS) ? tRp : tR)); setMap(mBack, plainAt(bS) ? tLp : tL);
    leaf.active = true; leaf.endLr = dir === 1 ? st.Lr : Lr0 + w; leaf.endLl = dir === 1 ? Ll0 + w : st.Ll;
    applyStacks(); tops(rS === 1 ? 3 : rS, lS);                              // whatever is now on top of the right stack is never the title page while a sheet is in flight
    leafMesh.visible = true; pose(0); if (!o.quick) sfx('paper');
    return true;
  }
  function end() {
    if (!leaf.active) return;
    st.Lr = leaf.endLr; st.Ll = leaf.endLl; leaf.active = false; leafMesh.visible = false;
    applyStacks(); syncTextures();
    const cb = leaf.onEnd; leaf.onEnd = null; if (cb) cb();
  }
  function update(t) {
    if (!leaf.active || leaf.manual) return;
    if (leaf.t0 === null) leaf.t0 = t;
    const p = clamp01((t - leaf.t0) / leaf.dur); pose(p); if (p >= 1) end();
  }

  /* world position of node i of the sheet's visible surface (zSign -1 = top edge of the page, +1 = bottom edge) */
  const _v = new T.Vector3();
  function surfacePoint(i, zSign, side, out) {
    const k = side === 'front' ? leaf.t : 0;
    out = out || _v; out.set(leaf.cx[i] + leaf.nx[i] * k, leaf.cy[i] + leaf.ny[i] * k, zSign * PD / 2); return diary.localToWorld(out);
  }

  function init(L) {
    if (!built) build();
    st.L = Math.max(1, L); st.Lr = st.L; st.Ll = 0; leaf.t = tLeaf(st.L); ready = true; applyStacks(); syncTextures();
    if (window.DiaryTheme) DiaryTheme.refresh();                             // the pages built here follow Day / Night too
    DS.pre = t => {                                                          // runs every frame just before drawing
      pgBlk.scale.y *= rFactor; pgBlk.position.y = BASE + st.Lr * tLeaf(st.L) / 2;
      update(t);
    };
  }
  function setSheets(L) { if (!ready) return; st.L = Math.max(1, L); leaf.t = tLeaf(st.L); st.Lr = Math.min(st.L, Math.max(0, st.L - Math.round(st.Ll))); applyStacks(); syncTextures(); }
  function showSpread(s) { if (!ready || leaf.active) return; st.Ll = Math.max(0, Math.min(st.L, s)); st.Lr = st.L - st.Ll; applyStacks(); syncTextures(); }

  /* world-space corners of the top of the left stack, ordered like DiaryScene.corners (TL, TR, BR, BL as the reader sees them) */
  const _inv = new T.Matrix4(), _tv = new T.Vector3();
  function leftTopCorners(out) {
    const m = lfBlk, g = m.geometry.parameters, hx = g.width / 2, hy = g.height / 2, hz = g.depth / 2;
    m.updateWorldMatrix(true, false); diary.updateWorldMatrix(true, false); _inv.copy(diary.matrixWorld).invert();
    const wy = y => _tv.set(0, y, 0).applyMatrix4(m.matrixWorld).y, y = wy(hy) >= wy(-hy) ? hy : -hy;
    const c = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sz]) => { const p = new T.Vector3(sx * hx, y, sz * hz).applyMatrix4(m.matrixWorld); return { p, l: p.clone().applyMatrix4(_inv) }; });
    c.sort((a, b) => a.l.z - b.l.z); const top = c.slice(0, 2).sort((a, b) => a.l.x - b.l.x), bot = c.slice(2).sort((a, b) => a.l.x - b.l.x);
    [top[0], top[1], bot[1], bot[0]].forEach((q, i) => out[i].copy(q.p)); return out;
  }
  function setPaper(fn) { plainFn = typeof fn === 'function' ? fn : null; if (ready) syncTextures(); }

  window.Book3D = {
    DESIGN, G0, PW, PD, N, init, setSheets, showSpread, begin, end, surfacePoint, setPaper, leftTopCorners,
    setProgress: p => { if (leaf.active) pose(clamp01(p)); },
    leaf, get ready() { return ready; }, get busy() { return leaf.active; },
    get state() { return { L: st.L, Lr: st.Lr, Ll: st.Ll, thickness: tLeaf(st.L) }; },
    stacks: () => ({ left: lfBlk, right: pgBlk, back: backEnd, leafMesh })
  };
})();
