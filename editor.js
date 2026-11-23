/* Diary of — writing layer: places the editors on the real 3D pages and switches between reading and editing.

   Modules (all plain scripts, loaded in this order): vendor/tiptap.js (bundle) -> editor-doc.js (page data) -> editor-page.js (one Tiptap editor
   per page + overflow guard) -> editor-toolbar.js (toolbar UI) -> this file (surfaces, camera registration, modes).

   - Registration: every frame (the scene calls DiaryScene.frame() right after it renders) the four world-space corners of each paper face are
     projected through the live camera and an exact perspective transform (a 3x3 homography, written as CSS matrix3d) maps the page's HTML surface
     onto that quad. Surfaces therefore follow the camera, zoom and window resizes with no per-case code. The surface's CSS size equals the page's
     size on screen, so text stays crisp and the matrix only adds the perspective.
   - Reading mode: the same Tiptap editors, non-editable, drawn transparently on the paper (no borders, toolbar or pointer capture).
   - Edit mode: editors editable, toolbar shown, faint page outlines. Content lives in DiaryDocs (memory only, until the IndexedDB phase). */
(() => {
  'use strict';
  const DS = window.DiaryScene, T = window.THREE, Docs = window.DiaryDocs;
  if (!DS || !T || !DS.camera) return;                      // the scene did not start: leave the site exactly as it was
  if (!window.DiaryTiptap || !Docs || !window.DiaryPage || !window.DiaryToolbar) { console.warn('Diary editor not started: a module failed to load'); return; }
  const C = DS.camera, doc = document, PAGES = ['left', 'right'];

  /* ---------- DOM ---------- */
  const h = (tag, cls) => { const e = doc.createElement(tag); if (cls) e.className = cls; return e; };
  const root = h('div', 'ed-root'); root.id = 'ed-root';
  const btn = h('button', 'ed-btn'); btn.id = 'ed-btn'; btn.type = 'button'; btn.hidden = true;
  btn.setAttribute('aria-pressed', 'false'); btn.setAttribute('aria-label', 'Edit the diary'); btn.title = 'Edit the diary';
  btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M3.5 20.5l.9-3.9L16.9 4.1a2.1 2.1 0 0 1 3 3L7.4 19.6l-3.9.9z"/><path d="M14.7 6.3l3 3"/></svg><span>Edit</span>';
  const label = btn.querySelector('span');

  const pg = {};
  let activeId = 'right', spreadIndex = 0, editing = false, shown = false, dead = false;
  const toolbar = window.DiaryToolbar.create({ getEditor: () => pg[activeId] && pg[activeId].ctl.editor });
  for (const id of PAGES) {
    const box = h('div', 'ed-page'), write = h('div', 'ed-write'), full = h('div', 'ed-full');
    box.dataset.page = id; full.textContent = 'page full'; full.setAttribute('aria-live', 'polite');
    for (const k of ['tl', 'tr', 'br', 'bl']) box.appendChild(h('i', 'ed-c ' + k));   // corner markers (visible only in debug)
    box.append(full, write); root.appendChild(box);
    const p = pg[id] = { id, box, write, full, w: 0, h: 0, tf: '', blockTimer: 0 };
    p.ctl = window.DiaryPage.create({
      id, host: write, label: id === 'left' ? 'Left page' : 'Right page',
      onFocus: () => { activeId = id; toolbar.refresh(); },
      onState: sid => { if (sid === activeId) toolbar.refresh(); },
      onFull: (_, f) => box.classList.toggle('is-full', f),
      onBlocked: () => { box.classList.remove('is-blocked'); void box.offsetWidth; box.classList.add('is-blocked'); clearTimeout(p.blockTimer); p.blockTimer = setTimeout(() => box.classList.remove('is-blocked'), 900); }
    });
    p.ctl.mount(Docs.spread(spreadIndex)[id]);
    box.addEventListener('mousedown', e => {                                  // a click on the page margin or below the text still starts writing, caret at the end
      if (!editing || e.button || (e.target !== box && e.target !== write)) return;
      e.preventDefault(); p.ctl.focus('end');
    });
  }
  doc.body.append(root, btn);
  if (/[?&]editdebug\b/.test(location.search)) root.classList.add('ed-debug');

  const text = () => ({ left: pg.left.ctl.editor ? pg.left.ctl.editor.getText() : '', right: pg.right.ctl.editor ? pg.right.ctl.editor.getText() : '' });
  /* Updates: pwa.js never reloads the page while this returns true (README: "hooks so an update can never lose text"). */
  if (typeof window.pwaUnsaved !== 'function') window.pwaUnsaved = () => Docs.anyText();

  /* ---------- geometry ---------- */
  const rules = DS.paper.right.rules, PITCH_WORLD = rules.step * DS.size('right').d;   // one line of the printed ruling, in world units
  /* Where the first baseline falls inside a line box depends on how the browser rounds the font's ascent/descent, so measure it instead of
     computing it: a hidden, untransformed copy of the writing style with a zero-size probe sitting on the baseline. */
  const meas = h('div', 'ed-write'), probe = h('span');
  meas.style.cssText = 'position:fixed;left:-9999px;top:0;width:200px;height:auto;padding:0;overflow:visible;visibility:hidden;pointer-events:none';
  probe.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline'; meas.appendChild(probe);
  function baselineOffset(fs, pitch) {
    if (!meas.isConnected) doc.body.appendChild(meas);
    meas.style.setProperty('--fs', fs + 'px'); meas.style.setProperty('--pitch', pitch + 'px');
    return probe.getBoundingClientRect().top - meas.getBoundingClientRect().top;
  }
  if (doc.fonts) {
    if (doc.fonts.load) doc.fonts.load("500 20px 'Cormorant Garamond'").then(() => { for (const id of PAGES) pg[id].w = 0; }).catch(() => {});   // re-place once the base font is in
    if (doc.fonts.addEventListener) doc.fonts.addEventListener('loadingdone', () => { for (const id of PAGES) pg[id].ctl.recheck(); });    // a font arriving changes text widths
  }

  const P = [0, 1, 2, 3].map(() => new T.Vector3());
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  function project(id) {                                                       // the page's 4 corners in screen pixels (TL, TR, BR, BL)
    DS.corners(id, P);
    return P.map(v => { v.project(C); return [(v.x + 1) / 2 * innerWidth, (1 - v.y) / 2 * innerHeight]; });
  }
  /* Perspective transform taking the w×h box onto the quad q (Heckbert's square-to-quad), as a CSS matrix3d (column-major). */
  function homography(q, w, hh) {
    const [x0, y0] = q[0], [x1, y1] = q[1], [x2, y2] = q[2], [x3, y3] = q[3];
    const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
    const den = dx1 * dy2 - dx2 * dy1; if (Math.abs(den) < 1e-9) return null;
    const g = (dx3 * dy2 - dx2 * dy3) / den, k = (dx1 * dy3 - dx3 * dy1) / den;
    const a = x1 - x0 + g * x1, b = x3 - x0 + k * x3, d = y1 - y0 + g * y1, e = y3 - y0 + k * y3;
    return [a / w, d / w, 0, g / w, b / hh, e / hh, 0, k / hh, 0, 0, 1, 0, x0, y0, 0, 1];
  }
  /* (Re)size a surface to the page's size on screen and place its writing area. Only runs when the size really changed (>1%),
     so text does not re-wrap from the camera's sub-pixel sway; the matrix absorbs the small remainder. */
  function resize(p, w, hh) {
    p.w = w; p.h = hh;
    const size = DS.size(p.id), pitch = PITCH_WORLD / size.d * hh, fs = pitch * .74, padX = fs * .3;
    p.box.style.width = w + 'px'; p.box.style.height = hh + 'px';
    let x, y, bw, bh;
    if (p.id === 'right') {                                                   // sit each line exactly on the printed rules of the title page
      x = rules.x0 * w; bw = (rules.x1 - rules.x0) * w; bh = rules.n * pitch;
      y = rules.y0 * hh - baselineOffset(fs, pitch);                     // first baseline on the first rule
    } else {                                                                  // inside of the cover: inside the dotted border, same line pitch
      x = .105 * w; bw = .79 * w; y = .095 * hh; bh = Math.floor(.81 * hh / pitch) * pitch;
    }
    const s = p.write.style;
    s.setProperty('--fs', fs.toFixed(2) + 'px'); s.setProperty('--pitch', pitch.toFixed(2) + 'px');
    s.left = (x - padX) + 'px'; s.width = (bw + 2 * padX) + 'px'; s.top = y + 'px'; s.height = bh + 'px'; s.padding = '0 ' + padX + 'px';
    const f = p.full.style; f.left = x + 'px'; f.width = bw + 'px'; f.top = (y + bh + pitch * .12) + 'px'; f.fontSize = (fs * .62).toFixed(2) + 'px';
    p.ctl.recheck();
  }
  function layout() {
    if (Math.abs(C.aspect - innerWidth / innerHeight) > .002) return;          // the scene has not caught up with a resize yet: keep the last placement
    C.updateMatrixWorld();
    for (const id of PAGES) {
      const p = pg[id], q = project(id);
      const w = (dist(q[0], q[1]) + dist(q[3], q[2])) / 2, hh = (dist(q[0], q[3]) + dist(q[1], q[2])) / 2;
      if (!(w > 8 && hh > 8)) continue;
      if (!p.w || Math.abs(w - p.w) > p.w * .01 || Math.abs(hh - p.h) > p.h * .01) resize(p, Math.round(w), Math.round(hh));
      const m = homography(q, p.w, p.h); if (!m) continue;
      const tf = 'matrix3d(' + m.map(n => +n.toPrecision(10)).join(',') + ')';
      if (tf !== p.tf) { p.tf = tf; p.box.style.transform = tf; }
    }
  }

  /* ---------- reading <-> editing ---------- */
  function enter() {
    if (editing || dead || !DS.isOpen()) return;
    editing = true; layout();                                                  // placed before the outlines fade in
    root.classList.add('on'); PAGES.forEach(id => pg[id].ctl.setEditable(true));
    btn.setAttribute('aria-pressed', 'true'); btn.setAttribute('aria-label', 'Finish editing'); btn.title = 'Finish editing (Esc)'; label.textContent = 'Done';
    toolbar.show();
    if (matchMedia('(pointer: fine)').matches) pg[activeId].ctl.focus('end');   // on touch screens a tap on a page opens the keyboard
  }
  function exit() {
    if (!editing) return;
    editing = false;
    const had = root.contains(doc.activeElement) || toolbar.el.contains(doc.activeElement);
    PAGES.forEach(id => pg[id].ctl.setEditable(false)); root.classList.remove('on'); toolbar.hide();
    btn.setAttribute('aria-pressed', 'false'); btn.setAttribute('aria-label', 'Edit the diary'); btn.title = 'Edit the diary'; label.textContent = 'Edit';
    if (had) btn.focus({ preventScroll: true });
  }
  btn.addEventListener('click', () => (editing ? exit() : enter()));
  doc.addEventListener('keydown', e => {
    if (!editing || e.key !== 'Escape' || e.isComposing) return;
    e.preventDefault(); if (toolbar.popOpen) toolbar.closePop(); else exit();
  });

  /* ---------- per-frame hook (called by the scene right after it renders) ---------- */
  function fail(err) {                                                         // the editing layer can never be allowed to break the diary
    dead = true; DS.frame = null; try { console.error('Diary editor disabled:', err); PAGES.forEach(id => pg[id].ctl.destroy()); root.remove(); btn.remove(); toolbar.el.remove(); } catch (e) { /* nothing */ }
  }
  DS.frame = () => {
    try {
      if (!shown && (DS.isSettled ? DS.isSettled() : DS.isOpen())) {          // the diary has opened and the camera has settled: show the text and the Edit control
        shown = true; layout(); root.classList.add('shown'); btn.hidden = false; requestAnimationFrame(() => btn.classList.add('on'));
      }
      if (shown) layout();                                                     // reading mode shows the text too, so it must stay registered
    } catch (err) { fail(err); }
  };

  /* Developer hook (no UI yet): show another spread's pages in the two editors. It exists to prove that each page keeps its own document;
     the 3D page-turning animation is a separate, later piece of work. */
  function showSpread(i) {
    Docs.ensureSpread(i); spreadIndex = i;
    PAGES.forEach(id => { pg[id].ctl.mount(Docs.spread(i)[id]); pg[id].ctl.setEditable(editing); pg[id].ctl.recheck(); });
    toolbar.refresh();
  }
  window.DiaryEditor = {
    enter, exit, text, showSpread, docs: Docs, toolbar, pages: pg,
    get editing() { return editing; }, get spread() { return spreadIndex; }, get active() { return activeId; },   // active = the page the toolbar currently targets
    debug: on => root.classList.toggle('ed-debug', on !== false)
  };
})();
