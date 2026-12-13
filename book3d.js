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
     surfacePoint(...)  world position of a node of the sheet's visible surface
     setBookmarks(list) the diary's bookmarks as real satin ribbons: list = [{ id, pageId, slot }]. Each ribbon lies on the page it marks and hangs out of the
                        bottom edge of the stack that page is in: the RIGHT stack while the page is still ahead, the LEFT stack once it has been turned
                        past, on top of the stack while the page is on view. A ribbon rides on its sheet while that sheet turns (never teleports).
     pickBookmark(x,y,r) id of the ribbon whose hanging end is within r px of the screen point (or null)                                    */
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
  let grow = 1, growT0 = null;                              // 0 -> 1: the stacks thicken from the original 10-sheet block (0.34) to their real height without a jump
  const GROW_DUR = 1.1;
  const tEff = () => { const f = SHEET_FULL / st.L, t1 = tLeaf(st.L); return f + (t1 - f) * grow; };   // thickness of one sheet right now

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
                 frontTitle: false, onEnd: null, A: null, B: null, s0: 0, weight: 1 };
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
    const t = tEff(), hr = st.Lr * t, hl = st.Ll * t;
    rFactor = hr / SHEET_FULL; ribDirty = true;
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
    if (rib.size) flyRibbons();
  }

  function begin(o) {
    if (!ready || leaf.active) return false;
    o = o || {}; const dir = o.dir === -1 ? -1 : 1, w = o.weight || 1, reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (grow < 1) { grow = 1; applyStacks(); }                               // a page turn always starts from the final thickness
    leaf.t = tLeaf(st.L); leaf.dir = dir; leaf.K = reduce ? 0 : (o.quick ? .5 : .75); leaf.dur = reduce ? .35 : (o.dur || .95); leaf.t0 = null; leaf.manual = !!o.manual; leaf.onEnd = o.onEnd || null; leaf.weight = w;
    const Lr0 = st.Lr, Ll0 = st.Ll; let fS = 1, bS = 2, rS = 1, lS = 0;
    leaf.s0 = dir === 1 ? Math.round(Ll0) : Math.round(Ll0 - w);                 // first sheet index in flight (ribbons on these sheets ride along)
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

  /* ---------- bookmarks: satin ribbons that lie on the page they mark ----------
     One ribbon per bookmark, built as a thin strip (3 vertices per row: left edge, middle, right edge; the last row's middle is pulled back to cut a swallow
     tail). Everything is computed in the diary's frame so the left and the right stack use the same code:
       - the ribbon lies on its page's face for RB.inLen, leaves the stack through the bottom edge, and hangs out for RB.tail, sagging under gravity;
         over the cover's lip it falls to the desk, and it never sinks into the cover or the desk (floor clamp);
       - the height of its face comes from the sheet's index in the stack, so it always sits between the right two sheets: a page still ahead lies in the
         RIGHT stack, a page already turned lies in the LEFT stack, the page on view lies on top of its stack;
       - while that sheet turns, the ribbon follows the sheet's own surface (cx, cy, th of the node it lies on) and lands in the other stack: no teleporting;
       - new ribbons slide out of the book, removed ones slide back in (rb.k), instead of popping. */
  const RB = { w: .15, inLen: .56, tail: .46, lift: .012, nIn: 5, nOut: 12, drop: 3.4, notch: .1 };
  const RB_COL = [0x6a1a2f, 0x7f6027, 0x3d5c49, 0x472c56, 0x213a5c, 0x1c5a5f];             // crimson, antique gold, sage, plum, navy, teal: deep satin (the scene's light brightens them), never paper-coloured like the chapter tabs
  const RB_D = [.74, .84, .66, .79, .70, .86, .62, .77];                                    // distance from the gutter as a fraction of the page width, per ribbon number: toward the outer corners, clear of the centred dock
  const DESK_Y = -.05, LIP_Z = DD / 2;                                                      // the desk top in the diary's frame; the cover's front edge
  const rib = new Map(); let ribDirty = false, pendingMarks = null, ribTex = null, lastCov = null, lastRibT = null, legacy = null;
  const ease3 = k => k * k * (3 - 2 * k);
  const _fr = { x: 0, y: 0, tx: 1, ty: 0 }, _lp = new T.Vector3();

  function ribMaterial(col) {
    if (!ribTex) {
      const c = cvs(32, 128), g = c.getContext('2d'), gr = g.createLinearGradient(0, 0, 32, 0);
      gr.addColorStop(0, '#9c9c9c'); gr.addColorStop(.14, '#e4e4e4'); gr.addColorStop(.5, '#ffffff'); gr.addColorStop(.86, '#e4e4e4'); gr.addColorStop(1, '#9c9c9c');
      g.fillStyle = gr; g.fillRect(0, 0, 32, 128);
      for (let x = 1; x < 32; x += 2) { g.fillStyle = 'rgba(0,0,0,.05)'; g.fillRect(x, 0, 1, 128); }                     // the weave
      const sh = g.createLinearGradient(0, 0, 0, 128); sh.addColorStop(0, 'rgba(255,255,255,0)'); sh.addColorStop(.5, 'rgba(255,255,255,.2)'); sh.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = sh; g.fillRect(0, 0, 32, 128); ribTex = tex(c);                                                         // a soft satin sheen
    }
    return std({ map: ribTex, color: col, roughness: .6, metalness: 0, envMapIntensity: .4, side: T.DoubleSide });   // matte-ish satin: a glossy one blows out under the bright room light
  }
  function makeRib(id, num) {
    const rows = RB.nIn + 1 + RB.nOut, geo = new T.BufferGeometry(), uv = new Float32Array(rows * 6), idx = [];
    geo.setAttribute('position', new T.BufferAttribute(new Float32Array(rows * 9), 3));
    for (let j = 0; j < rows; j++) for (let c = 0; c < 3; c++) { uv[(j * 3 + c) * 2] = c / 2; uv[(j * 3 + c) * 2 + 1] = j / (rows - 1); }
    for (let j = 0; j < rows - 1; j++) { const a = j * 3, b = a + 3; idx.push(a, b, a + 1, a + 1, b, b + 1, a + 1, b + 1, a + 2, a + 2, b + 1, b + 2); }
    geo.setAttribute('uv', new T.BufferAttribute(uv, 2)); geo.setIndex(idx);
    const mesh = new T.Mesh(geo, ribMaterial(RB_COL[num % RB_COL.length])); mesh.frustumCulled = false; mesh.castShadow = false; mesh.receiveShadow = true; mesh.visible = false; diary.add(mesh);
    const r = rnd();
    return { id, num, d: RB_D[num % RB_D.length], mesh, geo, k: 0, gone: false, dirty: true, phase: r * 6.28, yaw: (r - .5) * .16, pageId: null, slot: 0, sheet: 0, front: true, pk: new Float32Array(9) };
  }
  const flying = rb => leaf.active && rb.sheet >= leaf.s0 && rb.sheet < leaf.s0 + leaf.weight;

  /* where the ribbon leaves its page: x, y at the bottom edge (diary frame) and the direction of its width */
  function ribFrame(rb, f) {
    const i = rb.sheet, face = rb.front ? 0 : 1;
    if (flying(rb)) {                                                                       // riding on the turning sheet, at the node it lies on
      const q = rb.d * N, i0 = Math.min(N - 1, Math.floor(q)), a = q - i0, L = (A, B) => A[i0] + (B[i0 + 1] - A[i0]) * a;
      const cx = L(leaf.cx, leaf.cx), cy = L(leaf.cy, leaf.cy), nx = L(leaf.nx, leaf.nx), ny = L(leaf.ny, leaf.ny), th = L(leaf.th, leaf.th), off = rb.front ? leaf.t : 0;
      f.x = cx + nx * off; f.y = cy + ny * off + RB.lift; f.tx = Math.cos(th); f.ty = Math.sin(th); return;
    }
    const te = tEff(), turned = i < (leaf.active ? leaf.s0 : Math.round(st.Ll));
    if (!turned) { f.x = XS + G0 + rb.d * PW; f.y = BASE + (st.L - i - face) * te + RB.lift; f.tx = 1; f.ty = 0; return; }       // ahead: lying in the right stack
    covG.updateMatrix();                                                                    // behind: lying in the left stack (it follows the cover's tilt)
    _lp.set(NEAR_LX + rb.d * PW, -(COVER_REST + (i + face) * te + RB.lift), 0).applyMatrix4(covG.matrix);
    const ang = covG.rotation.z; f.x = _lp.x; f.y = _lp.y; f.tx = Math.cos(ang); f.ty = Math.sin(ang);
  }
  function buildRib(rb) {
    const m = rb.mesh;
    if (rb.sheet >= st.L || rb.k <= .001) { m.visible = false; return; }
    const f = _fr; ribFrame(rb, f);
    const pos = rb.geo.attributes.position.array, rows = RB.nIn + 1 + RB.nOut, w2 = RB.w / 2, D2 = PD / 2, slide = (1 - ease3(rb.k)) * (RB.tail + .14);
    for (let j = 0; j < rows; j++) {
      const s = (j <= RB.nIn ? -RB.inLen * (1 - j / RB.nIn) : RB.tail * (j - RB.nIn) / RB.nOut) - slide;      // distance from the page edge along the ribbon
      let z = D2 + s, y = f.y, x = f.x; const over = Math.max(0, z - D2);
      if (over > 0) {
        x += Math.sin(over * 9 + rb.phase) * .012 * Math.min(1, over / .2) + over * rb.yaw;                   // a little cloth wobble and drift
        y -= RB.drop * over * over;                                                                           // gravity
        const floor = z <= LIP_Z ? BASE + .006 : DESK_Y + .006; if (y < floor) y = floor;                      // never through the cover or the desk
      }
      const last = j === rows - 1, o = j * 9, zc = last ? z - RB.notch : z;
      pos[o] = x - f.tx * w2; pos[o + 1] = y - f.ty * w2; pos[o + 2] = z;
      pos[o + 3] = x; pos[o + 4] = y; pos[o + 5] = zc;
      pos[o + 6] = x + f.tx * w2; pos[o + 7] = y + f.ty * w2; pos[o + 8] = z;
      if (j === RB.nIn + 1) { rb.pk[0] = x; rb.pk[1] = y; rb.pk[2] = z; }                                    // the hanging part, for picking: root, middle, tip
      else if (j === RB.nIn + 1 + (RB.nOut >> 1)) { rb.pk[3] = x; rb.pk[4] = y; rb.pk[5] = z; }
      else if (last) { rb.pk[6] = x; rb.pk[7] = y; rb.pk[8] = z; }
    }
    rb.geo.attributes.position.needsUpdate = true; rb.geo.computeVertexNormals(); rb.geo.computeBoundingSphere(); m.visible = true;
  }
  function flyRibbons() { for (const rb of rib.values()) if (flying(rb)) buildRib(rb); }
  function tickRibbons(t) {
    if (legacy) {                                                                           // the closed diary's loose ribbon is drawn back into the book
      if (legacy.t0 === null) legacy.t0 = t;
      const k = clamp01((t - legacy.t0) / .9); legacy.m.position.z = legacy.z0 - 1.25 * ease3(k); if (k >= 1) { legacy.m.visible = false; legacy = null; } else if (DS.wake) DS.wake(300);
    }
    if (!rib.size) return;
    if (lastRibT === null) lastRibT = t; const dt = Math.min(.05, Math.max(0, t - lastRibT)); lastRibT = t;
    const cov = covG.rotation.z, covMoved = cov !== lastCov; lastCov = cov; let moving = false;
    for (const rb of rib.values()) {
      const tgt = rb.gone ? 0 : 1;
      if (rb.k !== tgt) { rb.k = tgt > rb.k ? Math.min(1, rb.k + dt / .6) : Math.max(0, rb.k - dt / .4); rb.dirty = true; moving = true; }
      if (rb.gone && rb.k <= 0) { diary.remove(rb.mesh); rb.geo.dispose(); rb.mesh.material.dispose(); rib.delete(rb.id); continue; }
      if (rb.dirty || ribDirty || covMoved) { if (!flying(rb)) buildRib(rb); rb.dirty = rb.k !== tgt; }
    }
    ribDirty = false; if (moving && DS.wake) DS.wake(300);
  }
  function setBookmarks(list, instant) {
    if (!ready) { pendingMarks = list; return; }
    const seen = new Set();
    (list || []).forEach(b => {
      if (!b || !(b.slot >= 1)) return; seen.add(b.id);
      let rb = rib.get(b.id);
      if (!rb) { const used = new Set([...rib.values()].filter(r => !r.gone).map(r => r.num)); let num = 0; while (used.has(num)) num++; rb = makeRib(b.id, num); rib.set(b.id, rb); if (instant) rb.k = 1; }
      rb.gone = false; rb.pageId = b.pageId; rb.slot = b.slot; rb.sheet = Math.ceil(b.slot / 2) - 1; rb.front = b.slot % 2 === 1; rb.dirty = true;
    });
    for (const rb of rib.values()) if (!seen.has(rb.id)) { rb.gone = true; rb.dirty = true; }
    ribDirty = true; if (DS.wake) DS.wake(900);
  }
  /* the bookmark whose hanging end is within r CSS px of the point (x, y) in the window, or null */
  const _pp = new T.Vector3();
  function pickBookmark(x, y, r) {
    if (!rib.size || leaf.active) return null;
    const cam = DS.camera, w = innerWidth, h = innerHeight; let best = null, bd = (r || 16);
    const scr = (lx, ly, lz) => { _pp.set(lx, ly, lz); diary.localToWorld(_pp); _pp.project(cam); return [(_pp.x + 1) * w / 2, (1 - _pp.y) * h / 2]; };
    for (const rb of rib.values()) {
      if (rb.gone || rb.k < .6 || !rb.mesh.visible) continue;
      const a = scr(rb.pk[0], rb.pk[1], rb.pk[2]), b = scr(rb.pk[3], rb.pk[4], rb.pk[5]), c = scr(rb.pk[6], rb.pk[7], rb.pk[8]);
      for (const [p, q] of [[a, b], [b, c]]) {                                                  // distance from the point to the segment
        const dx = q[0] - p[0], dy = q[1] - p[1], l2 = dx * dx + dy * dy || 1, u = clamp01(((x - p[0]) * dx + (y - p[1]) * dy) / l2), d = Math.hypot(x - (p[0] + dx * u), y - (p[1] + dy * u));
        if (d < bd) { bd = d; best = { id: rb.id, pageId: rb.pageId }; }
      }
    }
    return best;
  }
  function retireLegacy() { const m = DS.legacyRibbon; if (m && m.visible && !legacy) legacy = { m, z0: m.position.z, t0: null }; }

  function init(L) {
    if (!built) build();
    st.L = Math.max(1, L); st.Lr = st.L; st.Ll = 0; leaf.t = tLeaf(st.L); ready = true; applyStacks(); syncTextures();
    if (window.DiaryTheme) DiaryTheme.refresh();                             // the pages built here follow Day / Night too
    grow = 0; growT0 = null; applyStacks(); if (DS.wake) DS.wake(1800);
    DS.pre = t => {                                                          // runs every frame just before drawing
      if (grow < 1) {                                                        // the page block settles to its real thickness over ~1 s
        if (growT0 === null) growT0 = t;
        const k = clamp01((t - growT0) / GROW_DUR); grow = k * k * (3 - 2 * k); if (k >= 1) grow = 1; applyStacks();
      }
      pgBlk.scale.y *= rFactor; pgBlk.position.y = BASE + st.Lr * tEff() / 2;
      update(t); tickRibbons(t);
    };
    retireLegacy(); if (pendingMarks) { const m = pendingMarks; pendingMarks = null; setBookmarks(m, true); }
  }
  function setSheets(L) { if (!ready) return; st.L = Math.max(1, L); leaf.t = tLeaf(st.L); st.Lr = Math.min(st.L, Math.max(0, st.L - Math.round(st.Ll))); applyStacks(); syncTextures(); }
  function showSpread(s) { if (!ready || leaf.active) return; st.Ll = Math.max(0, Math.min(st.L, s)); st.Lr = st.L - st.Ll; applyStacks(); syncTextures(); }

  /* world-space corners of the top of the left stack, ordered like DiaryScene.corners (TL, TR, BR, BL as the reader sees them) */
  const _inv = new T.Matrix4(), _tv = new T.Vector3(), _sx = [-1, 1, 1, -1], _sz = [-1, -1, 1, 1], _lc = [0, 1, 2, 3].map(() => ({ p: new T.Vector3(), l: new T.Vector3() }));   // scratch: this runs every frame
  function leftTopCorners(out) {
    const m = lfBlk, g = m.geometry.parameters, hx = g.width / 2, hy = g.height / 2, hz = g.depth / 2;
    m.updateWorldMatrix(true, false); diary.updateWorldMatrix(true, false); _inv.copy(diary.matrixWorld).invert();
    const wy = y => _tv.set(0, y, 0).applyMatrix4(m.matrixWorld).y, y = wy(hy) >= wy(-hy) ? hy : -hy;
    for (let i = 0; i < 4; i++) { const q = _lc[i]; q.p.set(_sx[i] * hx, y, _sz[i] * hz).applyMatrix4(m.matrixWorld); q.l.copy(q.p).applyMatrix4(_inv); }
    _lc.sort((a, b) => a.l.z - b.l.z); const t0 = _lc[0], t1 = _lc[1], b0 = _lc[2], b1 = _lc[3];
    const tl = t0.l.x <= t1.l.x ? t0 : t1, tr = tl === t0 ? t1 : t0, bl = b0.l.x <= b1.l.x ? b0 : b1, br = bl === b0 ? b1 : b0;
    out[0].copy(tl.p); out[1].copy(tr.p); out[2].copy(br.p); out[3].copy(bl.p); return out;
  }
  function setPaper(fn) { plainFn = typeof fn === 'function' ? fn : null; if (ready) syncTextures(); }

  window.Book3D = {
    DESIGN, G0, PW, PD, N, init, setSheets, showSpread, begin, end, surfacePoint, setPaper, leftTopCorners, setBookmarks, pickBookmark,
    setProgress: p => { if (leaf.active) pose(clamp01(p)); },
    leaf, get ready() { return ready; }, get busy() { return leaf.active; },
    get state() { return { L: st.L, Lr: st.Lr, Ll: st.Ll, thickness: tLeaf(st.L) }; },
    stacks: () => ({ left: lfBlk, right: pgBlk, back: backEnd, leafMesh })
  };
})();
