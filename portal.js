/* Diary of — website portals.

   A diary page can hold a picture of an independent website (a Tiptap block, see tools/src/diary-tiptap.js). Clicking it zooms the picture from its exact
   place on the paper until it fills the screen, while the real website loads in an iframe; then only the website is visible, with a small back arrow that
   belongs to the Diary. The websites live in Websites/<folder>/ and are listed in Websites/registry.js. Full documentation: docs/PORTALS.md.

   Pieces of this file
   - registry     validated list of websites (id, title, entry URL, preview, ...)
   - sessions     one iframe per website, created on first open and then KEPT (hidden, never destroyed) so leaving and coming back resumes it;
                  a page reload starts everything fresh (iframes only exist for the life of this page); optional sessionStorage prefixes are cleared on load
   - transition   open(): overlay quad that starts exactly on the picture's projected corners and grows to the viewport; close(): the reverse
   - node view    the picture on the page, its click behaviour and the edit tool bar
   - seeding      registry `page`: one-time placement of a portal on a blank page
   Needs: DiaryScene (suspend/resume of the 3D loop), optionally DiaryEditor / DiaryDocs / DiaryStore. If anything is missing the diary works exactly as before. */
(() => {
  'use strict';
  const doc = document, DS = window.DiaryScene, reduceQ = matchMedia('(prefers-reduced-motion: reduce)');
  const el = (tag, cls, html) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const raf2 = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const SESSION = 'ps_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);   // new for every load of the Diary
  const notice = msg => { if (window.DiaryStore && DiaryStore.notice) DiaryStore.notice(msg); else console.warn(msg); };

  /* =====================================================================================================================
     REGISTRY
     ===================================================================================================================== */
  const SITES_BASE = new URL('Websites/', doc.baseURI);
  const sites = new Map();
  function resolveEntry(entry) {                                   // -> absolute URL string, or null when unusable
    let u; try { u = new URL(String(entry), doc.baseURI); } catch (e) { return null; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;                       // never javascript:, data:, blob: ...
    if (u.origin === location.origin && !u.pathname.startsWith(SITES_BASE.pathname)) return null;   // a same-site entry must live inside Websites/ (else the diary could load itself)
    return u.href;
  }
  (function loadRegistry() {
    const raw = window.DiaryWebsiteRegistry;
    if (!Array.isArray(raw)) return;
    for (const r of raw) {
      if (!r || typeof r.id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(r.id)) { console.warn('Website registry: entry without a valid id was ignored', r); continue; }
      if (sites.has(r.id)) { console.warn('Website registry: duplicate id ignored: ' + r.id); continue; }
      const url = resolveEntry(r.entry);
      if (!url) console.warn('Website registry: "' + r.id + '" has an invalid entry path (it must point inside Websites/): ' + r.entry);
      let pv = null; if (typeof r.preview === 'string' && r.preview) { try { pv = new URL(r.preview, doc.baseURI).href; } catch (e) { /* no preview */ } }
      sites.set(r.id, {
        id: r.id, title: String(r.title || r.id), url, previewUrl: pv, aspect: /^\d+(\.\d+)?\s*\/\s*\d+(\.\d+)?$/.test(r.aspect || '') ? r.aspect.replace(/\s/g, '') : '16/10',
        background: typeof r.background === 'string' && r.background ? r.background : '#fff', page: Number.isInteger(r.page) && r.page > 0 ? r.page : 0,
        prefixes: Array.isArray(r.sessionStorageKeys) ? r.sessionStorageKeys.filter(k => typeof k === 'string' && k.length >= 2) : []
      });
    }
  })();
  const get = id => sites.get(id) || null;
  const list = () => [...sites.values()];

  /* =====================================================================================================================
     SESSIONS — one kept-alive iframe per website
     ===================================================================================================================== */
  function clearSession(site) {                                    // ONLY sessionStorage keys the website declared; localStorage / IndexedDB are never touched
    if (!site.prefixes.length) return;
    try { for (const k of Object.keys(sessionStorage)) if (site.prefixes.some(p => k.startsWith(p))) sessionStorage.removeItem(k); } catch (e) { /* storage blocked: nothing to clear */ }
  }
  sites.forEach(clearSession);                                     // this is what makes "refresh the Diary" start every website fresh

  const layer = el('div', 'pt-layer'); layer.setAttribute('aria-hidden', 'true');
  const exitBtn = el('button', 'pt-exit', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6"/></svg>');
  exitBtn.type = 'button'; exitBtn.setAttribute('aria-label', 'Back to the diary'); exitBtn.title = 'Back to the diary';
  doc.body.append(layer, exitBtn);

  const frames = new Map();                                        // id -> { site, iframe, ready:Promise, loaded, shown, origin }
  const post = (f, type, extra) => { try { if (f.iframe.contentWindow) f.iframe.contentWindow.postMessage(Object.assign({ source: 'diary-of', type, websiteId: f.site.id, sessionId: SESSION }, extra), f.origin); } catch (e) { /* the website may be gone or cross-origin: it is optional */ } };

  async function preflight(url) {                                  // a missing page must be a clear error, not a blank frame (hosts answer 404 with a normal HTML page)
    if (new URL(url).origin !== location.origin) return;           // cross-origin: cannot be inspected
    let res; try { res = await fetch(url, { cache: 'no-cache' }); } catch (e) { throw new Error('offline'); }
    if (res.body && res.body.cancel) res.body.cancel().catch(() => {});
    if (!res.ok) throw new Error('missing');
  }
  function makeFrame(site) {
    const iframe = el('iframe', 'pt-frame'), f = { site, iframe, loaded: false, shown: false, origin: new URL(site.url).origin };
    iframe.title = site.title; iframe.setAttribute('allow', 'autoplay; fullscreen; clipboard-write; web-share'); iframe.setAttribute('allowfullscreen', '');
    iframe.style.setProperty('--pt-bg', site.background);
    f.ready = (async () => {
      await preflight(site.url);
      await new Promise((ok, no) => {
        const t = setTimeout(() => no(new Error('timeout')), 20000);
        iframe.addEventListener('load', () => { clearTimeout(t); ok(); }, { once: true });
        iframe.src = site.url; layer.appendChild(iframe);          // address BEFORE inserting: an iframe inserted without one fires a load event for its blank page, which would count as "loaded"
      });
      f.loaded = true; post(f, 'portal:session', { fresh: true });
    })();
    f.ready.catch(() => { if (frames.get(site.id) === f) frames.delete(site.id); iframe.remove(); });   // a failed frame is thrown away so "Retry" starts clean
    return f;
  }
  function frameFor(site) { let f = frames.get(site.id); if (!f) { f = makeFrame(site); frames.set(site.id, f); } return f; }
  function reset(id) {                                             // developer hook: forget a website's session (next open is fresh)
    const f = frames.get(id), s = sites.get(id); if (!f || state !== 'closed') return false;
    f.iframe.remove(); frames.delete(id); if (s) clearSession(s); return true;
  }

  /* =====================================================================================================================
     GEOMETRY — the picture's real on-screen corners (the page is warped onto the 3D paper with matrix3d) and the zoom maths
     ===================================================================================================================== */
  function readQuad(door) {                                        // four zero-size markers sit on the picture's corners; the browser reports where they really are
    const q = ['tl', 'tr', 'br', 'bl'].map(c => { const m = door.querySelector('.pt-c.' + c); const r = m ? m.getBoundingClientRect() : null; return r ? [r.left, r.top] : null; });
    const ok = q.every(p => p && isFinite(p[0]) && isFinite(p[1]));
    const xs = ok ? q.map(p => p[0]) : [], ys = ok ? q.map(p => p[1]) : [];
    if (!ok || Math.max(...xs) - Math.min(...xs) < 8 || Math.max(...ys) - Math.min(...ys) < 8) {   // not laid out: grow from the middle of the screen instead
      const w = innerWidth * .3, h = innerHeight * .3, x = (innerWidth - w) / 2, y = (innerHeight - h) / 2; return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
    }
    return q;
  }
  function homography(q, w, h) {                                   // the w×h box onto the quad q (square-to-quad), as a CSS matrix3d — same maths editor.js uses
    const [x0, y0] = q[0], [x1, y1] = q[1], [x2, y2] = q[2], [x3, y3] = q[3];
    const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
    const den = dx1 * dy2 - dx2 * dy1; if (Math.abs(den) < 1e-9) return null;
    const g = (dx3 * dy2 - dx2 * dy3) / den, k = (dx1 * dy3 - dx3 * dy1) / den;
    const a = x1 - x0 + g * x1, b = x3 - x0 + k * x3, d = y1 - y0 + g * y1, e = y3 - y0 + k * y3;
    return 'matrix3d(' + [a / w, d / w, 0, g / w, b / h, e / h, 0, k / h, 0, 0, 1, 0, x0, y0, 0, 1].map(n => +n.toPrecision(10)).join(',') + ')';
  }
  const lerp = (a, b, t) => a + (b - a) * t;
  const ease = k => (k < .5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);      // the same ease-in-out cubic the site's camera moves use

  /* The zoom overlay. progress 0 = exactly on the picture on the paper, 1 = filling the viewport. */
  function makeZoom(door, site) {
    const root = el('div', 'pt-zoom'), dim = el('div', 'pt-dim'), card = el('div', 'pt-card'), img = el('img', 'pt-zimg'), spin = el('div', 'pt-spin');
    const src = door.querySelector('.pt-img'); img.alt = ''; img.draggable = false; if (src && src.getAttribute('src')) img.src = src.currentSrc || src.src;
    card.style.setProperty('--pt-bg', site.background); card.append(img, spin); root.append(dim, card); doc.body.appendChild(root);
    const z = { root, dim, card, q0: readQuad(door), w0: door.offsetWidth || 200, h0: door.offsetHeight || 125, k: 0 };
    z.set = k => {
      z.k = k; const e = ease(k), W = innerWidth, H = innerHeight;
      dim.style.opacity = String(Math.min(1, e * 1.1));
      card.style.width = lerp(z.w0, W, e) + 'px'; card.style.height = lerp(z.h0, H, e) + 'px'; card.style.borderRadius = lerp(2, 0, e) + 'px';
      if (k >= 1) { card.style.transform = 'none'; return; }
      const V = [[0, 0], [W, 0], [W, H], [0, H]], q = z.q0.map((p, i) => [lerp(p[0], V[i][0], e), lerp(p[1], V[i][1], e)]);
      card.style.transform = homography(q, lerp(z.w0, W, e), lerp(z.h0, H, e)) || 'none';
    };
    z.run = (from, to, ms) => new Promise(done => {                // animate progress from -> to; always resolves (a hidden tab pauses rAF, so a timer finishes it)
      const t0 = performance.now(); let end = false;
      const fin = () => { if (end) return; end = true; z.set(to); done(); };
      const step = t => { if (end) return; const k = Math.min(1, (t - t0) / ms); z.set(lerp(from, to, k)); if (k < 1) requestAnimationFrame(step); else fin(); };
      z.set(from); requestAnimationFrame(step); setTimeout(fin, ms + 600);
    });
    z.remove = () => root.remove();
    return z;
  }

  /* =====================================================================================================================
     OPEN / CLOSE
     ===================================================================================================================== */
  let state = 'closed', cur = null, audioWasOn = false;           // closed | opening | waiting | open | closing
  const inerted = [];
  function setDiaryHidden(on) {                                    // the diary stops being painted AND reachable (keyboard, assistive tech) while a website is open
    if (on) {
      for (const c of doc.body.children) { if (c === layer || c === exitBtn || c.classList.contains('pt-zoom') || /^(SCRIPT|STYLE|LINK)$/.test(c.tagName) || c.inert) continue; c.inert = true; inerted.push(c); }
      doc.body.classList.add('pt-active');
    } else { inerted.forEach(c => { c.inert = false; }); inerted.length = 0; doc.body.classList.remove('pt-active'); }
  }
  const fire = (type, id) => doc.dispatchEvent(new CustomEvent('diary-portal', { detail: { type, id } }));
  function findDoor(id) { return doc.querySelector('.ed-page:not([hidden]) .ed-portal[data-website-id="' + id + '"] .pt-door'); }
  const away = (door, on) => { const f = door && door.closest('.ed-portal'); if (f) f.classList.toggle('pt-away', on); };

  function errorPanel(z, site, kind) {                             // resolves 'retry' or 'abort'
    return new Promise(res => {
      const p = el('div', 'pt-err'); p.setAttribute('role', 'alertdialog');
      p.innerHTML = '<b></b><p></p><button type="button" class="retry">Try again</button><button type="button" class="ghost back">Back to the diary</button>';
      p.querySelector('b').textContent = 'This website could not be opened';
      p.querySelector('p').textContent = kind === 'offline' ? 'You seem to be offline, and “' + site.title + '” has not been opened here before.' : kind === 'missing' ? '“' + site.title + '” was not found. Its address in the registry may be wrong.' : '“' + site.title + '” took too long to load.';
      z.root.classList.remove('pt-wait'); z.root.appendChild(p); p.querySelector('.retry').focus({ preventScroll: true });
      const done = v => { p.remove(); res(v); };
      p.querySelector('.retry').onclick = () => { z.root.classList.add('pt-wait'); done('retry'); };
      p.querySelector('.back').onclick = () => done('abort');
      cur.wake = done;
    });
  }

  async function open(id, door, viaKeyboard) {
    if (state !== 'closed') return false;
    const site = sites.get(id);
    if (!site) { notice('That website is not in the registry'); return false; }
    if (!site.url) { notice('That website has an invalid address'); return false; }
    if (window.DiaryEditor && (DiaryEditor.busy || DiaryEditor.editing)) return false;
    if (!door || !door.isConnected) return false;
    state = 'opening'; const tok = cur = { site, door, key: !!viaKeyboard, aborted: false, wake: null, zoom: null, shield: null };
    fire('opening', id);
    const reduce = reduceQ.matches;
    doc.body.classList.add('pt-diving');                           // the dock and the sun button fade away while the camera moves (css), and come back on exit
    if (DS && DS.audioState) { audioWasOn = DS.audioState() === 'running'; if (audioWasOn) DS.audio(false); }
    let f = frameFor(site);                                        // loading starts now and runs while the camera moves
    /* ENTERING = the real scene camera moves toward the picture (index.html: DiaryScene.portalDive). The picture stays exactly where it is on the paper; it only
       looks bigger because the camera gets closer. Until the camera has arrived a transparent shield stops clicks reaching the diary. */
    tok.shield = el('div', 'pt-zoom pt-shield'); doc.body.appendChild(tok.shield);
    const page = door.closest('.ed-page'), face = page && page.getAttribute('data-page');
    let z = null;
    const dived = !!(DS && DS.portalDive && face && DS.portalDive(readQuad(door), face, {
      dur: reduce ? .8 : 2.0,
      fill: () => tok.filled && tok.filled(), done: () => tok.arrived && tok.arrived()
    }));
    if (dived) {
      await new Promise(res => { tok.filled = res; setTimeout(res, 6000); });          // the picture fills the screen (a timer guards a stalled tab)
    } else {                                                       // fallback (camera not available): the earlier aligned overlay zoom
      z = tok.zoom = makeZoom(door, site); away(door, true); if (DS && DS.suspend) DS.suspend();
      if (reduce) { z.set(1); z.root.classList.add('pt-in'); await wait(240); } else await z.run(0, 1, 1000);
    }
    exitBtn.classList.add('on'); state = 'waiting';                  // the picture fills the screen: the back arrow works from now on, even while the website is still loading
    let ready = false; f.ready.then(() => { ready = true; }, () => {}); await Promise.resolve();
    const cover = () => { if (!z) { z = tok.zoom = makeZoom(door, site); z.set(1); z.root.classList.add('pt-in'); } };   // only when the website is NOT ready yet: its picture covers the wait
    if (!ready) cover();
    const slow = setTimeout(() => { cover(); z.root.classList.add('pt-wait'); }, 650);
    for (;;) {
      let err = null; try { await f.ready; } catch (e) { err = e; }
      if (tok.aborted) { clearTimeout(slow); return false; }
      if (!err) break;
      clearTimeout(slow); cover();
      const act = await errorPanel(z, site, err.message === 'offline' || err.message === 'missing' || err.message === 'timeout' ? err.message : 'timeout');
      if (act === 'abort' || tok.aborted) { if (!tok.aborted) close(); return false; }
      f = frameFor(site);
    }
    clearTimeout(slow); if (z) z.root.classList.remove('pt-wait');
    /* reveal: the live website dissolves in over the picture (the camera is still finishing its last few percent underneath), then nothing of the diary is painted any more */
    layer.style.background = site.background; layer.classList.add('open', 'pt-reveal'); layer.removeAttribute('aria-hidden'); f.iframe.classList.add('on');
    await raf2(); await wait(reduce ? 40 : 460);
    if (tok.aborted) return false;
    if (dived && !reduce) await new Promise(res => { if (DS.portalInfo().done) res(); else { tok.arrived = res; setTimeout(res, 1500); } });
    setDiaryHidden(true); layer.classList.remove('pt-reveal');
    if (z) z.remove(); if (tok.shield) { tok.shield.remove(); tok.shield = null; }
    if (DS && DS.suspend) DS.suspend();                            // now the 3D scene can stop: nothing of it is visible
    try { f.iframe.contentWindow.focus(); } catch (e) { /* cross-origin pages manage their own focus */ }
    if (f.shown) post(f, 'portal:resume'); f.shown = true;
    state = 'open'; fire('open', id);
    return true;
  }

  async function close() {
    if (state !== 'open' && state !== 'waiting') return false;
    const wasWaiting = state === 'waiting', tok = cur, site = tok.site, f = frames.get(site.id);
    state = 'closing'; tok.aborted = true; if (tok.wake) tok.wake('abort');
    exitBtn.classList.remove('on'); fire('closing', site.id);
    if (f && f.shown) post(f, 'portal:pause');
    const reduce = reduceQ.matches;
    let z = tok.zoom;
    if (!wasWaiting || !z || !z.root.isConnected) {                // cover the website with its picture, then uncover the diary behind it
      z = tok.zoom = makeZoom(tok.door.isConnected ? tok.door : (findDoor(site.id) || tok.door), site); z.set(1); z.root.classList.add('pt-in'); await wait(reduce ? 240 : 230);
    }
    z.root.classList.remove('pt-wait'); const pe = z.root.querySelector('.pt-err'); if (pe) pe.remove();
    if (tok.shield) { tok.shield.remove(); tok.shield = null; }
    layer.classList.remove('open'); layer.setAttribute('aria-hidden', 'true'); layer.style.background = ''; if (f) f.iframe.classList.remove('on');
    setDiaryHidden(false); doc.body.classList.remove('pt-diving');
    if (DS && DS.portalRelease) DS.portalRelease();                // the camera goes back to the settled book view (hidden: the picture still covers the screen)
    if (DS && DS.resume) { DS.resume(); if (audioWasOn && DS.audio) DS.audio(true); audioWasOn = false; }
    for (let i = 0; i < 3; i++) await new Promise(r => requestAnimationFrame(r));   // let the scene draw and the page overlays re-register before measuring
    let door = tok.door.isConnected && tok.door.closest('.ed-page:not([hidden])') ? tok.door : findDoor(site.id);
    if (door && !reduce) {
      z.q0 = readQuad(door); z.w0 = door.offsetWidth || z.w0; z.h0 = door.offsetHeight || z.h0;
      away(door, true);
      await z.run(1, 0, 900);                                      // reverse of the zoom, onto the picture's CURRENT place (the window may have been resized meanwhile)
    } else { z.root.classList.add('pt-out'); await wait(reduce ? 40 : 360); }
    away(tok.door, false); if (door) away(door, false); z.remove();
    if (tok.key && door) { try { door.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
    state = 'closed'; cur = null; fire('closed', site.id);
    return true;
  }
  exitBtn.addEventListener('click', e => { e.stopPropagation(); close(); });
  addEventListener('keydown', e => {                               // while a website is open the diary must not react to keys (page turning etc.); Escape leaves when the Diary itself has focus
    if (state === 'closed') return;
    if (e.target && e.target.closest && e.target.closest('.pt-exit,.pt-err')) { if (e.key === 'Escape') { e.preventDefault(); close(); } return; }
    if (e.key === 'Escape' && state === 'open') { e.preventDefault(); close(); }
    e.stopImmediatePropagation();
  }, true);

  /* =====================================================================================================================
     THE PICTURE ON A PAGE (Tiptap node view) + its edit tool bar
     ===================================================================================================================== */
  const SV = d => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
  const IC = { l: SV('<path d="M4 6h16M4 12h9M4 18h13"/>'), c: SV('<path d="M4 6h16M7.5 12h9M5.5 18h13"/>'), r: SV('<path d="M4 6h16M11 12h9M7 18h13"/>'),
    open: SV('<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>'), img: SV('<rect x="4" y="5" width="16" height="14" rx="2"/><circle cx="9" cy="10" r="1.4"/><path d="M5 17l5-5 4 4 2-2 3 3"/>'),
    undo: SV('<path d="M8.5 7.5l-4 4 4 4"/><path d="M5 11.5h9.5a4.5 4.5 0 0 1 0 9H11"/>'), del: SV('<path d="M6 6l12 12M18 6L6 18"/>') };
  const SIZES = [['S', 55], ['M', 80], ['L', 100]];
  let bar = null, barSel = null, barCap = null, barAligns = [], barSizes = [], barReset = null, active = null;
  function syncBar() {
    if (!active || !bar) return; const a = active.attrs();
    barAligns.forEach((b, k) => b.classList.toggle('on', a.align === ['left', 'center', 'right'][k]));
    barSizes.forEach((b, k) => b.classList.toggle('on', a.width === SIZES[k][1]));
    barReset.hidden = !a.assetId; if (barSel.value !== a.websiteId) barSel.value = a.websiteId; if (doc.activeElement !== barCap) barCap.value = a.caption || '';
  }
  function showBar(v) {
    if (!bar) {
      bar = el('div', 'ed-figbar pt-bar'); bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', 'Website tools');
      bar.addEventListener('mousedown', e => { if (e.target !== barCap && e.target !== barSel) e.preventDefault(); });          // keep the editor's focus and selection
      const btn = (cls, label, icon, fn, txt) => { const b = el('button', 'ed-figb ' + cls, txt || icon); b.type = 'button'; b.title = label; b.setAttribute('aria-label', label); b.addEventListener('click', e => { e.preventDefault(); if (active) fn(active); }); return b; };
      const row = el('div', 'ed-figrow');
      barAligns = ['left', 'center', 'right'].map((a, k) => btn('', 'Align ' + a, IC['lcr'[k]], w => w.set({ align: a })));
      barSizes = SIZES.map(([t, pct]) => btn('pt-sz', 'Size ' + t, '', w => w.set({ width: pct }), t));
      barReset = btn('', 'Use the website\u2019s own preview', IC.undo, w => w.resetPreview());
      row.append(btn('', 'Open the website', IC.open, w => w.openNow()), btn('', 'Choose a different preview picture', IC.img, w => w.pickPreview()), barReset, ...barAligns, ...barSizes, btn('', 'Remove', IC.del, w => w.remove()));
      const row2 = el('div', 'pt-row2'); barSel = el('select'); barSel.setAttribute('aria-label', 'Which website');
      list().forEach(s => { const o = el('option'); o.value = s.id; o.textContent = s.title; barSel.appendChild(o); });
      barSel.addEventListener('change', () => { if (active) active.set({ websiteId: barSel.value }); });
      barCap = el('input', 'ed-capin'); barCap.type = 'text'; barCap.maxLength = 160; barCap.placeholder = 'Add a caption\u2026'; barCap.setAttribute('aria-label', 'Caption');
      barCap.addEventListener('change', () => { if (active) active.set({ caption: barCap.value.trim() }); });
      barCap.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); barCap.blur(); } else if (e.key === 'Escape') { barCap.value = active ? active.attrs().caption || '' : ''; barCap.blur(); } });
      row2.appendChild(barSel); bar.append(row, row2, barCap); doc.body.appendChild(bar);
    }
    active = v; bar.hidden = false; syncBar();
  }
  const hideBar = v => { if (active === v) { active = null; if (bar) bar.hidden = true; } };

  function nodeView({ node, editor, getPos }) {
    let cur2 = node, shown = null, ac = new AbortController();
    const dom = el('figure', 'ed-fig ed-portal'), door = el('div', 'pt-door'), img = el('img', 'pt-img'), ph = el('div', 'pt-ph'), tag = el('span', 'pt-tag'), cap = el('figcaption', 'ed-cap');
    img.alt = ''; img.draggable = false; img.decoding = 'async';
    door.append(img, ph, tag); ['tl', 'tr', 'br', 'bl'].forEach(c => door.appendChild(el('i', 'pt-c ' + c))); dom.append(door, cap);
    ['tl', 'tr', 'br', 'bl'].forEach(c => { const s = door.querySelector('.pt-c.' + c).style; s.cssText = 'position:absolute;width:0;height:0;pointer-events:none;' + (c[0] === 't' ? 'top:0;' : 'bottom:0;') + (c[1] === 'l' ? 'left:0' : 'right:0'); });
    const set = attrs => {                                         // false when the page-full guard undid it (a bigger picture or caption no longer fits)
      const pos = getPos(); if (typeof pos !== 'number') return false;
      editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, Object.assign({}, cur2.attrs, attrs)));
      const now = editor.state.doc.nodeAt(pos), ok = !!now && now.type === cur2.type && Object.keys(attrs).every(k => now.attrs[k] === attrs[k]);
      if (!ok) notice('There is no room on this page for that change');
      requestAnimationFrame(paint); return ok;
    };
    const self = {
      attrs: () => cur2.attrs, set,
      remove() { const pos = getPos(); if (typeof pos === 'number') editor.view.dispatch(editor.state.tr.delete(pos, pos + cur2.nodeSize)); },
      openNow() { if (editor.isEditable && window.DiaryEditor) { DiaryEditor.exit(); } open(cur2.attrs.websiteId, door, false); },
      async pickPreview() {
        const r = window.DiaryImages && await DiaryImages.choose(); if (!r) return;
        if (!set({ assetId: r.id, nw: r.w, nh: r.h }) && window.DiaryStore && DiaryStore.deleteAsset) DiaryStore.deleteAsset(r.id);
      },
      resetPreview() { set({ assetId: null, nw: 0, nh: 0 }); }
    };
    let lastRo = null;
    function applyMode(force) {                                    // reading: a focusable link; editing: just a selectable picture. Re-applied whenever the editor switches mode
      const site = sites.get(cur2.attrs.websiteId), ro = !editor.isEditable;
      if (!force && lastRo === ro) return; lastRo = ro;
      const title = site ? site.title : 'Website';
      door.tabIndex = ro && site ? 0 : -1;
      if (ro && site) { door.setAttribute('role', 'link'); door.setAttribute('aria-label', 'Open website: ' + title); } else { door.removeAttribute('role'); door.setAttribute('aria-label', site ? title : 'Website not available'); }
    }
    const modeSync = () => applyMode(false);
    editor.on('transaction', modeSync); editor.on('update', modeSync);
    function paint() {
      const a = cur2.attrs, site = sites.get(a.websiteId);
      dom.dataset.align = a.align; dom.dataset.websiteId = a.websiteId; dom.style.setProperty('--fw', a.width + '%');
      dom.style.setProperty('--ar', a.assetId && a.nw && a.nh ? a.nw + '/' + a.nh : (site ? site.aspect : '16/10'));
      dom.classList.toggle('pt-unknown', !site); cap.textContent = a.caption || ''; dom.classList.toggle('ed-has-cap', !!a.caption);
      const title = site ? site.title : 'Website';
      ph.innerHTML = ''; ph.append(doc.createTextNode(title), Object.assign(el('small'), { textContent: site ? 'preview' : 'not available' }));
      tag.textContent = site ? '\u2197  Open \u00B7 ' + site.title : 'Website not available';
      applyMode(true);
      const key = a.assetId ? 'a:' + a.assetId : site && site.previewUrl ? 'u:' + site.previewUrl : 'none';
      if (key !== shown) {
        shown = key; dom.classList.remove('pt-noimg'); img.removeAttribute('src');
        if (a.assetId && window.DiaryStore) DiaryStore.assetURL(a.assetId).then(u => { if (shown !== key) return; if (u) img.src = u; else dom.classList.add('pt-noimg'); });
        else if (key.startsWith('u:')) img.src = site.previewUrl; else dom.classList.add('pt-noimg');
      }
      if (active === self) syncBar();
    }
    img.addEventListener('error', () => { if (img.getAttribute('src')) dom.classList.add('pt-noimg'); }, { signal: ac.signal });   // a missing picture shows the placeholder, never a broken icon
    img.addEventListener('load', () => dom.classList.remove('pt-noimg'), { signal: ac.signal });
    const activate = e => {
      const a = cur2.attrs;
      if (editor.isEditable) { const pos = getPos(); if (typeof pos === 'number') editor.commands.setNodeSelection(pos); return; }
      if (window.DiaryEditor && DiaryEditor.busy) return;
      if (!sites.has(a.websiteId)) { notice('That website is not available'); return; }
      open(a.websiteId, door, !!(e && e.detail === 0));
    };
    door.addEventListener('click', activate, { signal: ac.signal });
    door.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && !editor.isEditable) { e.preventDefault(); e.stopPropagation(); activate({ detail: 0 }); } }, { signal: ac.signal });
    paint();
    return {
      dom,
      update(n) { if (n.type !== cur2.type) return false; cur2 = n; paint(); if (active === self && !editor.isEditable) { hideBar(self); dom.classList.remove('ed-sel'); } return true; },
      selectNode() { if (editor.isEditable) { dom.classList.add('ed-sel'); showBar(self); } }, deselectNode() { dom.classList.remove('ed-sel'); hideBar(self); },
      destroy() { hideBar(self); ac.abort(); editor.off('transaction', modeSync); editor.off('update', modeSync); },
      stopEvent: () => !editor.isEditable,                         // reading mode: ProseMirror stays out of it, a click is only a click
      ignoreMutation: () => true
    };
  }

  /* Insert a portal at the caret (used by the toolbar's "Insert website"). Reports when the page has no room (the page-full guard undoes the insert). */
  function insert(editor, id) {
    if (!editor || !sites.has(id)) return false;
    const count = () => (JSON.stringify(editor.getJSON()).match(/"type":"websitePortal"/g) || []).length, before = count();
    editor.chain().focus().insertWebsitePortal({ websiteId: id, width: 80, nw: 0, nh: 0, align: 'center', caption: '' }).run();
    if (count() <= before) { notice('There is no room for this website on this page'); return false; }
    return true;
  }

  /* =====================================================================================================================
     SEEDING — registry `page`: put a portal on that diary page ONCE, only if the page is completely blank
     ===================================================================================================================== */
  const SEEDED = 'diary-of-portal-seeded';
  const seededGet = () => { try { return JSON.parse(localStorage.getItem(SEEDED) || '[]'); } catch (e) { return []; } };
  const seededAdd = id => { try { localStorage.setItem(SEEDED, JSON.stringify([...new Set(seededGet().concat(id))])); } catch (e) { /* storage blocked: it may be tried again next time */ } };
  const blank = d => !d || (d.type === 'text' ? !(d.text || '').trim() : d.type === 'paragraph' || d.type === 'doc' ? (d.content || []).every(blank) : false);
  function trySeed() {
    const Docs = window.DiaryDocs, E = window.DiaryEditor; if (!Docs) return;
    const done = seededGet(), mounted = new Set(E && E.pages ? ['left', 'right'].map(k => E.pages[k] && E.pages[k].pageId) : []);
    for (const s of sites.values()) {
      if (!s.page || done.includes(s.id)) continue;
      const pid = Docs.pageIds()[s.page - 1]; if (!pid || mounted.has(pid) || (E && E.busy)) continue;    // not there yet, or on screen right now: try again later
      seededAdd(s.id);                                             // handled once, whatever happens: a later deletion by the visitor is final
      if (!blank(Docs.get(pid))) continue;                          // the page already has something: never touch it
      Docs.set(pid, { type: 'doc', content: [{ type: 'websitePortal', attrs: { websiteId: s.id, assetId: null, nw: 0, nh: 0, width: 80, align: 'center', caption: '' } }, { type: 'paragraph' }] }, 'portal-seed');
    }
  }
  (function startSeeding() {
    if (![...sites.values()].some(s => s.page)) return;
    const go = () => { try { trySeed(); } catch (e) { console.warn('Portal seeding skipped', e); } };
    Promise.resolve(window.DiaryStore ? DiaryStore.ready : null).catch(() => {}).then(() => {
      go(); const hook = () => { if (window.DiaryEditor && DiaryEditor.on) DiaryEditor.on(e => { if (e.type === 'spread' || e.type === 'ready') go(); }); else setTimeout(hook, 400); }; hook();
    });
  })();

  window.DiaryPortal = {
    list, get, open: (id, door) => open(id, door || findDoor(id), false), close, reset, nodeView, insert, sessionId: SESSION,
    get state() { return state; }, get isOpen() { return state === 'open'; }, get busy() { return state !== 'closed'; }
  };
})();
