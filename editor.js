/* Diary of — writing layer: places the editors on the real 3D pages, turns the pages and switches between reading and editing.

   Modules (plain scripts, loaded in this order): vendor/tiptap.js -> editor-doc.js (pages, order, settings: DATA) -> editor-page.js (one Tiptap editor
   per page + page-full guard) -> editor-toolbar.js -> book3d.js (the physical sheets) -> this file -> editor-nav.js (page controls, keys, swipes).

   - Registration: every frame (the scene calls DiaryScene.frame() right after it renders) the four world-space corners of each visible paper face
     are projected through the live camera and an exact perspective transform (matrix3d) maps the page's HTML surface onto that quad.
   - Two page surfaces exist (left and right of the open book); which page of the diary each shows is decided by the spread (DiaryDocs). Navigation
     state (current spread, turning) lives HERE, never in the page content.
   - Turning a page: the 3D sheet (book3d.js) bends and swings over the spine. Its text cannot be an HTML box, so the sheet's two sides are drawn as
     24 narrow strips of the real page DOM, each warped onto its segment of the bent sheet (front or back, whichever faces up). The pages underneath get
     a clip-path hole cut to the sheet's exact projected outline, so text disappears exactly where the paper covers it.
   - Sections (sections.js, tabs.js): the book continues after the diary's pages with the Calendar, Memories, Bookmarks, Mood and Settings chapters. Their pages
     sit on the same two page surfaces and turn exactly like writing pages; only what is drawn on a surface differs (a section page instead of an editor).
     Navigation is by CHAPTER: the arrows, edges and swipes turn pages inside the current chapter; the tabs (and openPage) move between chapters with the same
     physical page turning. Leaving the diary remembers the exact page (and caret); closeSection() brings the reader back to it.
   - Reading mode: the same Tiptap editors, non-editable, drawn on the paper. Edit mode: editable, toolbar shown. Page numbers are drawn from the
     page's position in the diary (never typed into the document). Content lives in DiaryDocs (memory only until the IndexedDB phase). */
(() => {
  'use strict';
  const DS = window.DiaryScene, T = window.THREE, Docs = window.DiaryDocs, B3 = window.Book3D;
  if (!DS || !T || !DS.camera) return;                      // the scene did not start: leave the site exactly as it was
  if (!window.DiaryTiptap || !Docs || !window.DiaryPage || !window.DiaryToolbar || !B3) { console.warn('Diary editor not started: a module failed to load'); return; }
  const C = DS.camera, doc = document, PAGES = ['left', 'right'], NSTRIP = B3.N;

  /* ---------- DOM ---------- */
  const h = (tag, cls) => { const e = doc.createElement(tag); if (cls) e.className = cls; return e; };
  const root = h('div', 'ed-root'); root.id = 'ed-root';
  const dock = h('div', 'ed-dock'); dock.id = 'ed-dock';
  const btn = h('button', 'ed-btn'); btn.id = 'ed-btn'; btn.type = 'button'; btn.hidden = true;
  btn.setAttribute('aria-pressed', 'false'); btn.setAttribute('aria-label', 'Edit the diary'); btn.title = 'Edit the diary';
  btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M3.5 20.5l.9-3.9L16.9 4.1a2.1 2.1 0 0 1 3 3L7.4 19.6l-3.9.9z"/><path d="M14.7 6.3l3 3"/></svg><span>Edit</span>';
  const label = btn.querySelector('span');
  dock.appendChild(btn);

  const pg = {};
  let activeId = 'right', spread = 0, editing = false, shown = false, live = false, dead = false, busy = false, turnState = null;
  const subs = new Set(), selMap = new Map();          // selMap: remembered caret per page id
  const fire = (type, data) => subs.forEach(fn => { try { fn(Object.assign({ type }, data)); } catch (e) { console.error(e); } });
  const SEC = () => window.DiarySections, FINE = () => matchMedia('(pointer: fine)').matches;
  let secNow = null, ret = null;                    // the section being read (null = the diary itself) and where the reader was in the diary
  const toolbar = window.DiaryToolbar.create({ getEditor: () => pg[activeId] && pg[activeId].ctl.editor });

  const mkEdge = (cls, label) => { const e = h('button', 'ed-edge ' + cls); e.type = 'button'; e.tabIndex = -1; e.setAttribute('aria-hidden', 'true'); e.dataset.tip = label; e.innerHTML = '<i></i>'; return e; };
  for (const id of PAGES) {
    const box = h('div', 'ed-page'), write = h('div', 'ed-write'), full = h('div', 'ed-full'), num = h('div', 'ed-num'), sec = h('div', 'ed-sec'); sec.hidden = true;
    box.dataset.page = id; full.textContent = 'page full'; full.setAttribute('aria-live', 'polite');
    for (const k of ['tl', 'tr', 'br', 'bl']) box.appendChild(h('i', 'ed-c ' + k));   // corner markers (visible only in debug)
    const edge = mkEdge(id === 'left' ? 'prev' : 'next', id === 'left' ? 'Previous page' : 'Next page');
    box.append(full, write, sec, num, edge); root.appendChild(box);
    const p = pg[id] = { id, box, write, full, num, sec, edge, sig: '', w: 0, h: 0, tf: '', hm: null, blockTimer: 0, pageId: null, slot: -1 };
    p.ctl = window.DiaryPage.create({
      id, host: write, label: id === 'left' ? 'Left page' : 'Right page',
      onFocus: () => { setActive(id); toolbar.refresh(); },
      onState: sid => { if (sid === activeId) toolbar.refresh(); },
      onFull: (_, f) => box.classList.toggle('is-full', f),
      onBlocked: () => { box.classList.remove('is-blocked'); void box.offsetWidth; box.classList.add('is-blocked'); clearTimeout(p.blockTimer); p.blockTimer = setTimeout(() => box.classList.remove('is-blocked'), 900); }
    });
    box.addEventListener('mousedown', e => {                                  // a click on the page margin or below the text still starts writing, caret at the end
      if (!editing || busy || e.button || box.classList.contains('is-sec') || (e.target !== box && e.target !== write)) return;
      e.preventDefault(); p.ctl.focus('end');
    });
  }
  for (const id of PAGES) pg[id].box.addEventListener('pointerdown', () => setActive(id), true);      // the page-tools bar (date, mood, favourite, bookmark) acts on the page last touched
  const tabsBox = h('div', 'ed-tabs'); tabsBox.setAttribute('role', 'navigation'); tabsBox.setAttribute('aria-label', 'Diary sections'); root.appendChild(tabsBox);   // tabs.js fills it; it is drawn on the left stack like a page
  const leafBox = h('div', 'ed-leaf'); leafBox.inert = true; root.appendChild(leafBox);      // the turning sheet's text strips live here
  doc.body.append(root, dock);
  if (/[?&]editdebug\b/.test(location.search)) root.classList.add('ed-debug');

  const text = () => ({ left: pg.left.ctl.editor ? pg.left.ctl.editor.getText() : '', right: pg.right.ctl.editor ? pg.right.ctl.editor.getText() : '' });
  /* Updates: pwa.js never reloads the page while this returns true (README: "hooks so an update can never lose text"). */
  if (typeof window.pwaUnsaved !== 'function') window.pwaUnsaved = () => Docs.anyText();

  /* ---------- page designs: where the writing area sits on each kind of paper ---------- */
  const titleRules = DS.paper.right.rules, PITCH_WORLD = titleRules.step * B3.PD;     // one printed line, in world units (same on every page)
  function designOf(slot, pageId) {
    if (pageId && Docs.isSection(pageId)) return { kind: 'section', depth: B3.PD };                          // section pages and the blank leaf before them: plain paper
    if (slot === 0) return { kind: 'cover', depth: DD };                                                       // inside of the front cover: dotted endpaper
    if (slot === 1) return { kind: 'title', rules: titleRules, depth: B3.PD };                                 // first page: the printed title page
    return { kind: slot % 2 ? 'leafR' : 'leafL', rules: B3.DESIGN[slot % 2 ? 'leafR' : 'leafL'].rules, depth: B3.PD };
  }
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
  /* Size a page's box and place its writing area, page number and "page full" note for the given design. */
  function layoutInto(e, design, w, hh) {
    e.box.style.setProperty('--hfs', (PITCH_WORLD / B3.PD * hh * .74 * .6).toFixed(2) + 'px');            // the entry header (date, mood) is set in the page's own scale
    if (design.kind === 'section') {                                         // a section page fills the writing area with its own (scaled) layout
      e.box.style.width = w + 'px'; e.box.style.height = hh + 'px';
      const q = e.sec.style; q.left = (.105 * w) + 'px'; q.top = (.082 * hh) + 'px'; q.width = (.79 * w) + 'px'; q.height = (.84 * hh) + 'px'; q.fontSize = (w * .031).toFixed(2) + 'px';
      return;
    }
    const pitch = PITCH_WORLD / design.depth * hh, fs = pitch * .74, padX = fs * .3;
    e.box.style.width = w + 'px'; e.box.style.height = hh + 'px';
    let x, y, bw, bh;
    if (design.rules) {                                                       // sit each line exactly on the printed rules
      const r = design.rules; x = r.x0 * w; bw = (r.x1 - r.x0) * w; bh = r.n * pitch; y = r.y0 * hh - baselineOffset(fs, pitch);
    } else { x = .105 * w; bw = .79 * w; y = .095 * hh; bh = Math.floor(.81 * hh / pitch) * pitch; }
    const s = e.write.style;
    s.setProperty('--fs', fs.toFixed(2) + 'px'); s.setProperty('--pitch', pitch.toFixed(2) + 'px');
    s.left = (x - padX) + 'px'; s.width = (bw + 2 * padX) + 'px'; s.top = y + 'px'; s.height = bh + 'px'; s.padding = '0 ' + padX + 'px';
    if (e.full) { const f = e.full.style; f.left = x + 'px'; f.width = bw + 'px'; f.top = (y + bh + pitch * .12) + 'px'; f.fontSize = (fs * .62).toFixed(2) + 'px'; }
    if (e.num) { e.num.style.fontSize = (fs * .66).toFixed(2) + 'px'; }
  }
  function resize(p, w, hh) { p.w = w; p.h = hh; layoutInto(p, p.design || designOf(p.slot, p.pageId), w, hh); p.ctl.recheck(); }

  if (doc.fonts) {
    if (doc.fonts.load) doc.fonts.load("500 20px 'Cormorant Garamond'").then(() => { for (const id of PAGES) pg[id].w = 0; }).catch(() => {});   // re-place once the base font is in
    if (doc.fonts.addEventListener) doc.fonts.addEventListener('loadingdone', () => { for (const id of PAGES) pg[id].ctl.recheck(); });    // a font arriving changes text widths
  }

  /* ---------- geometry ---------- */
  const P4 = [0, 1, 2, 3].map(() => new T.Vector3()), PV = new T.Vector3(), tb = { w: 0, h: 0, tf: '' };
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const toScreen = v => { v.project(C); return [(v.x + 1) / 2 * innerWidth, (1 - v.y) / 2 * innerHeight]; };
  function project(id) { DS.corners(id, P4); return P4.map(v => toScreen(v)); }       // the page's 4 corners in screen pixels (TL, TR, BR, BL)
  /* Perspective transform taking the w×h box onto the quad q (Heckbert's square-to-quad), as a CSS matrix3d (column-major). */
  function homography(q, w, hh) {
    const [x0, y0] = q[0], [x1, y1] = q[1], [x2, y2] = q[2], [x3, y3] = q[3];
    const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
    const den = dx1 * dy2 - dx2 * dy1; if (Math.abs(den) < 1e-9) return null;
    const g = (dx3 * dy2 - dx2 * dy3) / den, k = (dx1 * dy3 - dx3 * dy1) / den;
    const a = x1 - x0 + g * x1, b = x3 - x0 + k * x3, d = y1 - y0 + g * y1, e = y3 - y0 + k * y3;
    return [a / w, d / w, 0, g / w, b / hh, e / hh, 0, k / hh, 0, 0, 1, 0, x0, y0, 0, 1];
  }
  const css3d = m => 'matrix3d(' + m.map(n => +n.toPrecision(10)).join(',') + ')';
  function toLocal(m, X, Y) {                                                   // screen point -> page-local px, using that page's matrix (inverse of the 3x3 homography)
    const a = m[0], d = m[1], g = m[3], b = m[4], e = m[5], hh = m[7], c = m[12], f = m[13];
    const w = (d * hh - e * g) * X + (b * g - a * hh) * Y + (a * e - b * d);
    return [((e - f * hh) * X + (c * hh - b) * Y + (b * f - c * e)) / w, ((f * g - d) * X + (a - c * g) * Y + (c * d - a * f)) / w];
  }
  /* Nothing to do while the camera and the pages' surfaces have not moved since the last placement (most frames of a resting diary): the page boxes keep
     their transforms, and no matrices, strings or layout reads are produced. */
  const lsig = new Float64Array(5 * 16 + 2); let lsigOk = false, lfm = null;
  function sceneMoved() {
    let i = 0, ch = !lsigOk;
    const put = (a, n) => { for (let k = 0; k < n; k++, i++) if (lsig[i] !== a[k]) { lsig[i] = a[k]; ch = true; } };
    put(C.matrixWorld.elements, 16); put(C.projectionMatrix.elements, 16); put(DS.face('left').matrixWorld.elements, 16); put(DS.face('right').matrixWorld.elements, 16);
    if (B3.ready) { if (!lfm) lfm = B3.stacks().left; put(lfm.matrixWorld.elements, 16); } else i += 16;
    lsig[i++] = innerWidth; lsig[i] = innerHeight;
    lsigOk = true; return ch;
  }
  /* While the cover swings open its inside (the left page) is first seen almost edge-on: the left page and the tabs, which ride on it, are shown from the
     moment it is nearly down, the right page as soon as the cover has left it. A page that cannot be placed is hidden, never left where it was. */
  const SHOW_RIGHT = Math.PI * .53, SHOW_LEFT = 2.55;
  const away = (el, b) => { if (b !== el._away) { el._away = b; el.classList.toggle('is-away', b); } };
  function layout() {
    if (Math.abs(C.aspect - innerWidth / innerHeight) > .002) return;          // the scene has not caught up with a resize yet: keep the last placement
    let unplaced = false; for (let k = 0; k < PAGES.length; k++) { const p = pg[PAGES[k]]; if (p.pageId && !p.box.hidden && (!p.tf || !p.w)) { unplaced = true; break; } }
    if (!sceneMoved() && !unplaced) return;
    C.updateMatrixWorld();
    const settled = DS.isSettled ? DS.isSettled() : true, ang = DS.coverAngle === undefined ? Math.PI : DS.coverAngle;
    const tol = settled ? .01 : .07;                                           // while the camera moves the text is only re-set when the page has grown 7%: the transform scales it in between
    for (const id of PAGES) {
      const p = pg[id]; if (p.box.hidden || !p.pageId) continue;
      if (!settled && ang < (id === 'left' ? SHOW_LEFT : SHOW_RIGHT)) { away(p.box, true); continue; }
      const q = project(id);
      const w = (dist(q[0], q[1]) + dist(q[3], q[2])) / 2, hh = (dist(q[0], q[3]) + dist(q[1], q[2])) / 2;
      if (!(w > 8 && hh > 8)) { away(p.box, true); continue; }
      if (!p.w || Math.abs(w - p.w) > p.w * tol || Math.abs(hh - p.h) > p.h * tol) resize(p, Math.round(w), Math.round(hh));
      const m = homography(q, p.w, p.h); if (!m) { away(p.box, true); continue; }
      p.hm = m; const tf = css3d(m);
      if (tf !== p.tf) { p.tf = tf; p.box.style.transform = tf; }
      away(p.box, false);
    }
    if (B3.ready) {                                                            // the navigation tabs ride on the top of the left stack, wherever it is
      if (!settled && ang < SHOW_LEFT) { away(tabsBox, true); return; }
      B3.leftTopCorners(P4); const q = P4.map(v => toScreen(v)), w = (dist(q[0], q[1]) + dist(q[3], q[2])) / 2, hh = (dist(q[0], q[3]) + dist(q[1], q[2])) / 2;
      if (w > 8 && hh > 8) {
        if (!tb.w || Math.abs(w - tb.w) > tb.w * tol || Math.abs(hh - tb.h) > tb.h * tol) { tb.w = Math.round(w); tb.h = Math.round(hh); tabsBox.style.width = tb.w + 'px'; tabsBox.style.height = tb.h + 'px'; fire('tabs', { w: tb.w, h: tb.h }); }
        const m = homography(q, tb.w, tb.h); if (m) { const tf = css3d(m); if (tf !== tb.tf) { tb.tf = tf; tabsBox.style.transform = tf; } away(tabsBox, false); } else away(tabsBox, true);
      } else away(tabsBox, true);
    }
  }

  /* ---------- which page is on which side ---------- */
  function updateNum(p) { const n = p.pageId ? Docs.pageNumber(p.pageId) : null; p.num.textContent = n || ''; p.num.hidden = !n; }
  const range = () => Docs.chapterRange(Docs.chapterOf(spread)) || { first: 0, last: Docs.spreadCount() - 1 };     // the spreads of the chapter being read
  function updateEdges() {
    const r = range(); pg.left.edge.hidden = !(spread > r.first && pg.left.pageId); pg.right.edge.hidden = !(spread < r.last && pg.right.pageId);
  }
  /* The diary or one of its sections is on view: show the writing tools only for the diary (editing stays switched on underneath, so coming back finds it as left). */
  function applyChapter() {
    const c = Docs.chapterOf(spread), now = c === 'diary' ? null : c, changed = now !== secNow; secNow = now;
    root.classList.toggle('in-sec', !!secNow); dock.classList.toggle('in-sec', !!secNow);
    if (secNow) toolbar.hide(); else if (editing) toolbar.show();
    return changed;
  }
  /* The entry's date, mood and favourite flag are written small at the top of the page. Drawn from the data each time
     (never typed into the text); the same function dresses the off-screen copies that are carried on a turning sheet. */
  function decorate(box, pageId) {
    const live = !!pageId && Docs.isDiaryPage(pageId), m = live ? Docs.meta(pageId) : null, S = SEC();
    let hd = box.querySelector(':scope > .ed-hd');
    const show = live && (Docs.hasContent(pageId) || m.mood || m.fav || m.date);
    if (show) {
      if (!hd) { hd = h('div', 'ed-hd'); box.insertBefore(hd, box.firstChild); }
      hd.innerHTML = '<span class="d">' + (m.date && S ? S.fmtShort(m.date) : '') + '</span>' + (m.mood && S ? S.glyph(m.mood, 'hd') : '') + (m.fav && S ? S.star(true) : ''); hd.hidden = false;
    } else if (hd) hd.hidden = true;
    const old = box.querySelector(':scope > .ed-rib'); if (old) old.remove();                              // (bookmarks are real ribbons in the 3D scene now: book3d.js)
  }
  const markSig = p => (p.pageId && Docs.isDiaryPage(p.pageId) ? JSON.stringify([Docs.meta(p.pageId), Docs.hasContent(p.pageId)]) : '');
  function updateMarks() { PAGES.forEach(id => { const p = pg[id], sg = markSig(p); if (sg !== p.sig) { p.sig = sg; decorate(p.box, p.pageId); } }); }
  function setActive(id) { if (!pg[id]) return; if (activeId !== id) { activeId = id; fire('active'); } PAGES.forEach(k => pg[k].box.classList.toggle('is-target', k === id && !!pg[k].pageId && Docs.isDiaryPage(pg[k].pageId))); }

  function mountSlot(id, pageId) {
    const p = pg[id]; p.pageId = pageId; p.w = 0; p.tf = ''; p.sig = '';
    if (p.sec.dataset.key && SEC()) SEC().unmount(p.sec);
    if (!pageId) { p.ctl.destroy(); p.box.hidden = true; p.slot = -1; p.design = null; p.box.classList.remove('is-sec', 'is-target'); decorate(p.box, null); return; }
    const sec = Docs.isSection(pageId);
    p.box.hidden = false; p.slot = Docs.slotOf(pageId); p.design = designOf(p.slot, pageId);
    p.box.classList.toggle('is-sec', sec); p.write.hidden = sec; p.sec.hidden = !sec;
    if (sec) { p.ctl.destroy(); const key = Docs.sectionKey(pageId); if (key !== 'pad' && SEC()) SEC().mount(p.sec, key); }
    else { p.ctl.mount(pageId); p.ctl.setEditable(editing && !busy); }
    updateNum(p); p.sig = markSig(p); decorate(p.box, pageId); setActive(activeId);
  }
  const commitAll = () => PAGES.forEach(id => { const c = pg[id].ctl; if (c.commit) c.commit(); });
  function remember() { PAGES.forEach(id => { const p = pg[id]; if (p.pageId) { const s = p.ctl.getSelection(); if (s) selMap.set(p.pageId, s); } }); }
  function mountSpread(s) {
    spread = s; const sp = Docs.spread(s);
    PAGES.forEach(id => mountSlot(id, sp[id])); applyChapter(); updateEdges(); toolbar.refresh(); fire('spread');
  }

  /* ---------- reading <-> editing ---------- */
  function enter() {
    if (editing || dead || !DS.isOpen() || !Docs.canEdit()) return;               // a view-only visitor can read, never write
    editing = true; layout();                                                  // placed before the outlines fade in
    root.classList.add('on'); if (!busy) PAGES.forEach(id => pg[id].ctl.setEditable(true));
    btn.setAttribute('aria-pressed', 'true'); btn.setAttribute('aria-label', 'Finish editing'); btn.title = 'Finish editing (Esc)'; label.textContent = 'Done';
    if (!secNow) toolbar.show();
    if (!busy && !secNow && matchMedia('(pointer: fine)').matches) focusPage(pg[activeId].pageId ? activeId : 'left');   // on touch screens a tap on a page opens the keyboard
    fire('mode');
  }
  function exit() {
    if (!editing) return;
    editing = false;
    const had = root.contains(doc.activeElement) || toolbar.el.contains(doc.activeElement);
    commitAll(); remember(); PAGES.forEach(id => pg[id].ctl.setEditable(false)); root.classList.remove('on'); toolbar.hide();
    btn.setAttribute('aria-pressed', 'false'); btn.setAttribute('aria-label', 'Edit the diary'); btn.title = 'Edit the diary'; label.textContent = 'Edit';
    if (had) btn.focus({ preventScroll: true });
    fire('mode');
  }
  function focusPage(id, where) {                                               // focus a page's editor, restoring where the caret was there before (or at `where`)
    const p = pg[id]; if (!p || !p.pageId) return false;
    p.ctl.focus(where || selMap.get(p.pageId) || 'end'); return true;
  }
  btn.addEventListener('click', () => (editing ? exit() : enter()));
  doc.addEventListener('keydown', e => {
    if (!editing || e.key !== 'Escape' || e.isComposing) return;
    e.preventDefault(); if (toolbar.popOpen) toolbar.closePop(); else exit();
  });

  /* ===================================================================================================================
     TURNING PAGES
     =================================================================================================================== */
  const cleanClone = el => {                                                     // a static, inert copy of a page box for use inside the turning sheet
    el.querySelectorAll('.ed-c,.ed-full,.ed-edge').forEach(n => n.remove());
    el.querySelectorAll('[contenteditable],[tabindex],[role],[aria-label]').forEach(n => ['contenteditable', 'tabindex', 'role', 'aria-label', 'aria-multiline'].forEach(a => n.removeAttribute(a)));
    el.hidden = false; el.style.transform = ''; el.style.clipPath = ''; el.classList.add('ed-clone'); return el;
  };
  /* The page as it will look on the sheet: a copy of the live box, or (for a page that is not on screen yet) a hidden off-screen editor laid out like that page. */
  function pageSnapshot(pageId, w, hh, liveBox) {
    if (liveBox) return cleanClone(liveBox.cloneNode(true));
    const g = h('div', 'ed-page ed-ghost'), wr = h('div', 'ed-write'), nm = h('div', 'ed-num'), sc = h('div', 'ed-sec'), isSec = Docs.isSection(pageId);
    g.dataset.page = Docs.slotOf(pageId) % 2 ? 'right' : 'left';                 // decides which outer corner the page number sits in
    g.classList.toggle('is-sec', isSec); wr.hidden = isSec; sc.hidden = !isSec;
    g.append(wr, sc, nm); g.style.cssText = 'position:fixed;left:-10000px;top:0;visibility:hidden'; doc.body.appendChild(g);
    const slot = Docs.slotOf(pageId), design = designOf(slot, pageId), e = { box: g, write: wr, sec: sc, num: nm, full: null };
    layoutInto(e, design, w, hh);
    let ctl = null;
    if (isSec) { const key = Docs.sectionKey(pageId); if (key !== 'pad' && SEC()) SEC().renderInto(sc, key); }
    else { ctl = window.DiaryPage.create({ id: 'ghost', host: wr, label: '' }); ctl.mount(pageId); ctl.setEditable(false); }
    const n = Docs.pageNumber(pageId); nm.textContent = n || ''; nm.hidden = !n; decorate(g, pageId);
    const copy = cleanClone(g.cloneNode(true)); copy.style.cssText = ''; copy.style.width = w + 'px'; copy.style.height = hh + 'px';
    if (ctl) ctl.destroy(); g.remove(); return copy;
  }

  function buildStrips(frontEl, backEl, fw, fh, bw, bh) {                        // 2 x NSTRIP strips, each an overflow-hidden window onto a copy of the page
    leafBox.textContent = ''; const out = { front: [], back: [] };
    for (const [list, el, w, hh] of [[out.front, frontEl, fw, fh], [out.back, backEl, bw, bh]]) {
      const wj = w / NSTRIP;
      for (let j = 0; j < NSTRIP; j++) {
        const s = h('div', 'ed-strip'), inn = h('div', 'ed-strip-in'); s.style.width = (wj + .6) + 'px'; s.style.height = hh + 'px'; s.style.display = 'none';
        inn.style.left = (-j * wj) + 'px'; inn.style.width = w + 'px'; inn.style.height = hh + 'px';
        inn.appendChild(j ? el.cloneNode(true) : el); s.appendChild(inn); leafBox.appendChild(s); list.push({ s, wj, w, h: hh, shown: false });
      }
    }
    return out;
  }

  const spt = [[null, null], [null, null]];                                      // per-frame cache of projected node points
  function leafFrame() {
    const ts = turnState; if (!ts || !B3.leaf.active) return;
    const L = B3.leaf, n1 = L.N + 1;
    C.updateMatrixWorld();
    const cache = {}; const P = (i, zs, side) => { const k = i * 4 + (zs < 0 ? 0 : 2) + (side === 'front' ? 0 : 1); return cache[k] || (cache[k] = toScreen(B3.surfacePoint(i, zs, side, PV))); };
    const sideAt = i => (L.th[i] < Math.PI / 2 ? 'front' : 'back');
    if (ts.strips) {
      for (let j = 0; j < L.N; j++) {
        const side = (L.th[j] + L.th[j + 1]) / 2 < Math.PI / 2 ? 'front' : 'back';
        const hide = side === 'front' ? ts.strips.back[j] : ts.strips.front[j], me = side === 'front' ? ts.strips.front[j] : ts.strips.back[j];
        if (hide.shown) { hide.s.style.display = 'none'; hide.shown = false; }
        const a = side === 'front' ? j : j + 1, b = side === 'front' ? j + 1 : j;       // back side: content runs the other way along the sheet
        const jc = side === 'front' ? j : L.N - 1 - j;                                    // which column of the page copy this segment shows
        const q = [P(a, -1, side), P(b, -1, side), P(b, 1, side), P(a, 1, side)];
        const m = homography(q, me.wj + .6, me.h); if (!m) { if (me.shown) { me.s.style.display = 'none'; me.shown = false; } continue; }
        if (me.col !== jc) { me.s.firstChild.style.left = (-jc * me.wj) + 'px'; me.col = jc; }
        me.s.style.transform = css3d(m); if (!me.shown) { me.s.style.display = ''; me.shown = true; }
      }
    }
    /* the sheet's outline on screen, used to cut it out of the pages underneath */
    const top = [], bot = [];
    for (let i = 0; i < n1; i++) { const sd = sideAt(i); top.push(P(i, -1, sd)); bot.push(P(i, 1, sd)); }
    const outline = top.concat(bot.reverse());
    for (const id of PAGES) {
      const p = pg[id]; if (p.box.hidden || !p.hm || !p.pageId) continue;
      const hole = outline.map(([X, Y]) => { const [x, y] = toLocal(p.hm, X, Y); return Math.round(x * 10) / 10 + 'px ' + Math.round(y * 10) / 10 + 'px'; });
      p.box.style.clipPath = 'polygon(evenodd,0px 0px,' + p.w + 'px 0px,' + p.w + 'px ' + p.h + 'px,0px ' + p.h + 'px,0px 0px,' + hole.join(',') + ',' + hole[0] + ',0px 0px)';
      if (ts.hold[id]) { if (L.p > ts.hold[id]) { p.box.style.visibility = ''; ts.hold[id] = 0; } else p.box.style.visibility = 'hidden'; }
    }
  }
  function clearTurnVisuals() {
    leafBox.textContent = ''; PAGES.forEach(id => { pg[id].box.style.clipPath = ''; pg[id].box.style.visibility = ''; }); root.classList.remove('turning');
  }

  /* One full-detail turn (dir = +1 forward / -1 backward). Resolves when the sheet has landed and the editors show the new pages. */
  function turnOnce(dir, o) {
    return new Promise(done => {
      const target = spread + dir, sp = Docs.spread(spread), np = Docs.spread(target);
      const wasEditing = editing; remember(); toolbar.closePop();
      busy = true; root.classList.add('turning'); PAGES.forEach(id => pg[id].ctl.setEditable(false)); if (doc.activeElement && root.contains(doc.activeElement)) doc.activeElement.blur();
      const fw = pg.right.w || pg.left.w, fh = pg.right.h || pg.left.h, bw = pg.left.w || fw, bh = pg.left.h || fh;
      let frontEl, backEl;
      if (dir === 1) {                      // the right page is carried over; the new left page is its back; the new right page is revealed
        frontEl = pageSnapshot(sp.right, fw, fh, pg.right.box); backEl = pageSnapshot(np.left, bw, bh, null);
        mountSlot('right', np.right); turnState = { hold: { right: .05, left: 0 } };
      } else {                              // the left page is carried back; the new right page is its back; the new left page is revealed
        backEl = pageSnapshot(sp.left, bw, bh, pg.left.box); frontEl = pageSnapshot(np.right, fw, fh, null);
        mountSlot('left', np.left); turnState = { hold: { left: .05, right: 0 } };
      }
      turnState.strips = buildStrips(frontEl, backEl, fw, fh, bw, bh);
      B3.begin({
        dir, onEnd() {
          if (dir === 1) mountSlot('left', np.left); else mountSlot('right', np.right);
          spread = target; turnState = null; clearTurnVisuals(); busy = false; applyChapter(); updateEdges(); updateMarks();
          PAGES.forEach(id => pg[id].ctl.setEditable(editing));
          if (wasEditing && editing && !secNow && matchMedia('(pointer: fine)').matches) focusPage((o && o.side) || (dir === 1 ? (pg.left.pageId ? 'left' : 'right') : (pg.right.pageId ? 'right' : 'left')));
          toolbar.refresh(); fire('spread'); done(true);
        }
      });
      fire('turning');
    });
  }
  /* A jump of several spreads: a quick flick of up to 5 sheets (each stands for several), text hidden meanwhile, ending exactly on the target. */
  async function flickTo(target, o) {
    const n = target - spread, dir = n > 0 ? 1 : -1, total = Math.abs(n), k = Math.min(total, 5);
    const wasEditing = editing; remember(); toolbar.closePop();
    busy = true; root.classList.add('turning', 'flicking'); PAGES.forEach(id => pg[id].ctl.setEditable(false)); if (doc.activeElement && root.contains(doc.activeElement)) doc.activeElement.blur();
    fire('turning');
    let left = total;
    for (let i = 0; i < k; i++) {
      const w = i === k - 1 ? left : Math.round(total / k); left -= w;
      await new Promise(res => B3.begin({ dir, quick: true, weight: w, dur: .26, onEnd: res }));
    }
    B3.showSpread(target); mountSpread(target); root.classList.remove('turning', 'flicking'); busy = false;
    PAGES.forEach(id => pg[id].ctl.setEditable(editing)); applyChapter(); updateEdges();
    if (wasEditing && editing && !secNow && matchMedia('(pointer: fine)').matches) focusPage((o && o.side) || (dir === 1 ? (pg.left.pageId ? 'left' : 'right') : (pg.right.pageId ? 'right' : 'left')));
    toolbar.refresh(); fire('spread'); return true;
  }

  function goTo(target, o) {
    if (busy || !B3.ready || !live) return Promise.resolve(false);
    target = Math.max(0, Math.min(Docs.spreadCount() - 1, Math.round(target)));
    const n = target - spread; if (!n) return Promise.resolve(true);
    commitAll();                                                               // text still being composed (Telex / VNI / IME) is taken into the document first
    if (window.DiaryStore && DiaryStore.flush) DiaryStore.flush();             // whatever was typed is on its way to storage before the pages move
    return Math.abs(n) === 1 ? turnOnce(n, o) : flickTo(target, o);
  }
  /* Page by page: only inside the chapter being read (the diary, or one section). A move that is not possible answers false. */
  const next = () => (spread < range().last ? goTo(spread + 1) : Promise.resolve(false));
  const prev = () => (spread > range().first ? goTo(spread - 1) : Promise.resolve(false));

  /* ----- chapters: the navigation tabs ----- */
  const sideOfPage = pid => (Docs.slotOf(pid) % 2 ? 'right' : 'left');
  function rememberDiaryPlace() {                                              // exactly where the reader is in the diary, so closeSection() can bring them back
    if (secNow) return;
    const pick = id => pg[id].pageId && Docs.isDiaryPage(pg[id].pageId) ? { pageId: pg[id].pageId, side: id } : null, a = pick(activeId) || pick(activeId === 'left' ? 'right' : 'left');
    ret = { spread, pageId: a ? a.pageId : null, side: a ? a.side : activeId };
  }
  async function openSection(sid) {
    const r = Docs.chapterRange(sid); if (busy || !r || !B3.ready || !live) return false;
    if (secNow === sid) return true;
    rememberDiaryPlace();
    return goTo(r.first);
  }
  async function closeSection() {
    if (busy || !secNow) return false;
    const r = ret || { spread: 0, pageId: null, side: 'right' };
    let target = r.pageId ? Docs.spreadOf(r.pageId) : -1; if (target < 0 || Docs.chapterOf(target) !== 'diary') target = Math.min(r.spread, Docs.chapterRange('diary').last);
    const side = r.pageId && Docs.spreadOf(r.pageId) === target ? sideOfPage(r.pageId) : r.side;
    const ok = await goTo(target, { side }); if (ok) { setActive(side); fire('return'); } return ok;
  }
  /* Go to a page of the diary (from the calendar, a bookmark, a memory ...): the sheets turn there, and the reader may start writing at once. */
  async function openPage(pid, o) {
    if (busy || !B3.ready || !live || !Docs.isDiaryPage(pid)) return false;
    const target = Docs.spreadOf(pid), side = sideOfPage(pid);
    const ok = await goTo(target, { side }); if (!ok) return false;
    setActive(side);
    if (o && o.edit) { if (!editing) enter(); if (FINE()) focusPage(side, 'end'); }
    else if (editing && !secNow && FINE()) focusPage(side);
    fire('open'); return true;
  }

  /* New blank page at the end of the diary, then show it. */
  async function addPage() {
    if (busy || !B3.ready || secNow) return null;                              // new pages belong to the diary, never to a section
    const id = Docs.addPage(); if (!id) return null;                          // (refused: the diary is view-only)
    B3.setSheets(Docs.leafCount());
    const target = Docs.spreadOf(id);
    if (target === spread) {                                                    // the book ended on the back cover: the new page appears on the right
      mountSlot('right', id); updateEdges(); layout(); if (editing) focusPage('right'); fire('pages'); return id;
    }
    updateEdges(); fire('pages'); await goTo(target); return id;
  }
  /* Delete a page of the diary (owner only; the diary always keeps at least one page).
     An empty page goes at once. A page with anything on it asks first, in the diary's own card. Then: the sheets turn to the neighbouring page (the previous one, or the next
     one when the first page goes) while the doomed page is out of sight, the page is dropped WITHOUT being saved again, and DiaryDocs removes it together with its bookmark and
     memories. diary-store.js and cloud-store.js see the removal and clean up the rest (the page record, its photos, the cloud rows and files, the page order). */
  async function deletePage(pid) {
    pid = pid || window.DiaryEditor.targetPage();
    if (busy || !B3.ready || !live || secNow || !Docs.canEdit() || !pid || !Docs.isDiaryPage(pid) || Docs.pageCount <= 1) return false;
    if (!Docs.pageIsEmpty(pid)) {
      const n = Docs.pageIds().indexOf(pid) + 1, cloud = window.DiaryCloud && DiaryCloud.mode === 'cloud' && DiaryCloud.info().mode === 'cloud';
      const yes = window.DiaryDialog ? await DiaryDialog.confirm({ title: 'Delete page ' + n + '?', body: 'Everything written on this page, with its photos and websites, will be removed for good from this device' + (cloud ? ' and from the cloud' : '') + '. This cannot be undone.', ok: 'Delete page', cancel: 'Cancel' }) : false;
      if (!yes) return false;
      if (busy || !Docs.canEdit() || !Docs.isDiaryPage(pid) || Docs.pageCount <= 1) return false;          // (things may have changed while the card was up)
    }
    const ids = Docs.pageIds(), i = ids.indexOf(pid), nb = ids[i > 0 ? i - 1 : 1], side = nb ? sideOfPage(nb) : 'left';
    PAGES.forEach(k => { if (pg[k].pageId !== pid && pg[k].ctl.commit) pg[k].ctl.commit(); });
    if (i > 0 && Docs.spreadOf(nb) !== Docs.spreadOf(pid)) { if (!(await goTo(Docs.spreadOf(nb), { side }))) return false; }   // turn away first, with the real page turn
    if (busy || !Docs.isDiaryPage(pid)) return false;
    PAGES.forEach(k => { if (pg[k].pageId === pid) pg[k].ctl.abandon(); });                                      // no late autosave of this page
    selMap.delete(pid);
    if (!Docs.removePage(pid)) { mountSpread(spread); return false; }
    const ts = Docs.spreadOf(nb); if (!busy && ts >= 0 && ts !== spread) await goTo(ts, { side });
    if (nb) { setActive(sideOfPage(nb)); if (editing && FINE()) focusPage(sideOfPage(nb)); }
    fire('deleted', { id: pid }); return true;
  }
  function syncBookmarks() {
    if (!B3.setBookmarks) return;
    B3.setBookmarks(Docs.bookmarks().map(b => ({ id: b.id, pageId: b.pageId, slot: Docs.slotOf(b.pageId) })));
  }
  {
    const app = doc.getElementById('app'), coarse = matchMedia('(pointer: coarse)');
    const pick = e => (live && !busy && !(window.DiaryPortal && DiaryPortal.busy) && B3.pickBookmark ? B3.pickBookmark(e.clientX, e.clientY, coarse.matches ? 26 : 14) : null);
    if (app) {
      app.addEventListener('pointermove', e => { if (e.pointerType !== 'touch' && pick(e)) app.style.cursor = 'pointer'; });      // (the scene's own handler has just set the default cursor)
      app.addEventListener('click', e => { const b = pick(e); if (b && b.pageId) openPage(b.pageId); });
    }
  }
  Docs.onChange(e => {
    if (e.type === 'extras' || e.type === 'pages' || e.type === 'import') syncBookmarks();
    if (e.type === 'access') { if (editing && !Docs.canEdit()) exit(); fire('access'); }
    else if (e.type === 'settings') { root.classList.toggle('nums-off', !Docs.getSetting('pageNumbers')); fire('settings'); }
    else if (e.type === 'meta' || e.type === 'extras' || e.type === 'change') { if (shown) updateMarks(); if (e.type !== 'change') fire(e.type, { id: e.id, what: e.what }); }
    else if (e.type === 'pages' || e.type === 'import') {
      if (B3.ready) B3.setSheets(Docs.leafCount());
      if (!busy) {
        /* in a section the sections move when the diary gains or loses pages: stay on the same section page, not on the same number */
        const keep = secNow ? [pg.left.pageId, pg.right.pageId].find(x => x && x !== Docs.PAD_ID && Docs.isSection(x)) : null, ks = keep ? Docs.spreadOf(keep) : -1;
        spread = ks >= 0 ? ks : Math.min(spread, Docs.spreadCount() - 1); if (!keep && secNow) spread = Math.min(spread, Docs.chapterRange('diary').last);
        mountSpread(spread); if (B3.ready) B3.showSpread(spread);
      } fire('pages');
    }
  });
  root.classList.toggle('nums-off', !Docs.getSetting('pageNumbers'));
  B3.setPaper(slot => slot > Docs.pageCount);                                  // everything after the diary's last page (the blank leaf, the sections) is plain, unruled paper

  /* ---------- the caret at the edge of a page's text (used by the arrow-key page navigation) ---------- */
  function caretEdge() {
    const p = pg[activeId]; const e = p && p.ctl.editor; if (!e || !e.view.hasFocus() || !e.isEditable) return null;
    /* Read the REAL caret (the DOM selection): ProseMirror's own state learns about native selection moves asynchronously, so right after a key press it can lag. */
    const ds = getSelection(); if (!ds || !ds.rangeCount || !ds.isCollapsed || !e.view.dom.contains(ds.anchorNode)) return null;
    let pos; try { pos = e.view.posAtDOM(ds.anchorNode, ds.anchorOffset); } catch (err) { return null; }
    const Sel = e.state.selection.constructor, end = Sel.atEnd(e.state.doc).from, start = Sel.atStart(e.state.doc).from;
    return { atStart: pos <= start, atEnd: pos >= end, id: activeId };
  }

  /* ---------- per-frame hook (called by the scene right after it renders) ---------- */
  function fail(err) {                                                         // the editing layer can never be allowed to break the diary
    dead = true; DS.frame = null; DS.pre = null; try { console.error('Diary editor disabled:', err); PAGES.forEach(id => pg[id].ctl.destroy()); root.remove(); dock.remove(); toolbar.el.remove(); } catch (e) { /* nothing */ }
  }
  DS.frame = () => {
    try {
      const settled = DS.isSettled ? DS.isSettled() : DS.isOpen();
      /* The writing layer appears as soon as the opening cover frees the pages (and keeps following the camera through the whole zoom), instead of popping in
         when the zoom has finished. The controls (Edit, tabs, page turning, the dock) only come alive once the camera has settled. */
      if (!shown && (settled || (DS.coverAngle !== undefined && DS.coverAngle >= SHOW_RIGHT))) {
        shown = true; B3.init(Docs.leafCount()); syncBookmarks(); mountSpread(0); B3.showSpread(0); layout(); root.classList.add('shown');
      }
      if (shown) { layout(); if (turnState) leafFrame(); }                      // reading mode shows the text too, so it must stay registered
      if (shown && !live && settled) {
        live = true; layout(); btn.hidden = false; requestAnimationFrame(() => { btn.classList.add('on'); dock.classList.add('on'); fire('ready'); });
      }
    } catch (err) { fail(err); }
  };

  /* Developer hook: show a spread instantly, with no animation. */
  function showSpread(i) {
    if (busy) return; i = Math.max(0, Math.min(Docs.spreadCount() - 1, i));
    if (B3.ready) B3.showSpread(i); mountSpread(i);
  }
  window.DiaryEditor = {
    enter, exit, text, showSpread, goTo, next, prev, addPage, caretEdge, focusPage, docs: Docs, toolbar, pages: pg, dock, button: btn,
    openSection, closeSection, openPage, deletePage, setActive, tabsBox, get range() { return range(); },
    targetPage() { const p = pg[activeId]; return p && p.pageId && Docs.isDiaryPage(p.pageId) ? p.pageId : null; },
    on(fn) { subs.add(fn); return () => subs.delete(fn); },
    get editing() { return editing; }, get section() { return secNow; }, get spread() { return spread; }, get active() { return activeId; }, get busy() { return busy; },   // active = the page the toolbar currently targets
    get spreadCount() { return Docs.spreadCount(); }, get ready() { return live; },
    debug: on => root.classList.toggle('ed-debug', on !== false)
  };
})();
