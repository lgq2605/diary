/* Diary of — page navigation controls (UI + input). Talks only to window.DiaryEditor and DiaryDocs; owns no content and no 3D.
   - Dock (bottom): previous | current pages (opens a jump menu) | next | add page | page numbers on/off | (tabs.js: this page's date, mood, favourite, bookmark) | Edit.
     Backup export / import moved to the Settings section of the book (same DiaryBackup code, nothing duplicated).
     Page turning is by chapter: inside the diary these controls stay in the diary; inside a section they stay in that section (the tabs change chapter).
   - Edge zones: a click on a page's outer edge turns it (the zones themselves are drawn by editor.js).
   - Keys: Left/Right turn pages whenever the editor does not need them (reading mode, focus outside the text, or the caret already at the very
     end/start of the page's text); PageUp/PageDown always turn.  Touch: a horizontal swipe turns (in edit mode only when it does not start in the text). */
(() => {
  'use strict';
  const E = window.DiaryEditor, Docs = window.DiaryDocs;
  if (!E || !Docs) return;
  const doc = document, h = (t, c, html) => { const e = doc.createElement(t); if (c) e.className = c; if (html != null) e.innerHTML = html; return e; };
  const svg = p => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';
  const ICON = { prev: svg('<path d="M14.5 6l-6 6 6 6"/>'), next: svg('<path d="M9.5 6l6 6-6 6"/>'), add: svg('<path d="M12 5v14M5 12h14"/>'),
                 nums: svg('<path d="M9 4.5L7.5 19.5M16.5 4.5L15 19.5M4.5 9h15M4 15h15"/>'),
                 exp: svg('<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14"/>'), imp: svg('<path d="M12 15V4M7.5 8.5L12 4l4.5 4.5M5 19.5h14"/>') };
  const IS_MAC = /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '');

  const nav = h('div', 'ed-nav'); nav.setAttribute('role', 'group'); nav.setAttribute('aria-label', 'Pages');
  const mk = (cls, html, label, onClick) => { const b = h('button', 'ed-b ed-nb ' + cls, html); b.type = 'button'; b.dataset.tip = label; b.setAttribute('aria-label', label); b.addEventListener('click', onClick); return b; };
  const bPrev = mk('ed-prevb', ICON.prev, 'Previous page  \u00B7  \u2190', () => E.prev());
  const bNext = mk('ed-nextb', ICON.next, 'Next page  \u00B7  \u2192', () => E.next());
  const bInd = h('button', 'ed-b ed-pgind'); bInd.type = 'button'; bInd.dataset.tip = 'Go to a page'; bInd.setAttribute('aria-haspopup', 'listbox'); bInd.setAttribute('aria-expanded', 'false');
  const bAdd = mk('ed-addb', ICON.add, 'Add a new page', async () => { if (!Docs.canEdit()) return; const id = await E.addPage(); if (id) announce('Page ' + Docs.pageNumber(id) + ' added'); });
  const bNums = mk('ed-numsb', ICON.nums, 'Page numbers', () => Docs.canEdit() && Docs.setSetting('pageNumbers', !Docs.getSetting('pageNumbers')));
  nav.append(bPrev, bInd, bNext, h('i', 'ed-sep'), bAdd, bNums);
  const live = h('div', 'ed-sr'); live.setAttribute('aria-live', 'polite');
  E.dock.insertBefore(nav, E.button); doc.body.appendChild(live);
  function announce(t) { live.textContent = ''; setTimeout(() => { live.textContent = t; }, 30); }

  /* ----- indicator ----- */
  const SEC_LABEL = id => { const d = Docs.SECTIONS.find(x => x.id === id); return d ? d.label : ''; };
  function labelOf(s) {
    const ch = Docs.chapterOf(s);
    if (ch && ch !== 'diary') { const r = Docs.chapterRange(ch); return SEC_LABEL(ch) + (r.last > r.first ? ' ' + (s - r.first + 1) + '/' + (r.last - r.first + 1) : ''); }
    const sp = Docs.spread(s), n = id => (id ? Docs.pageNumber(id) : null), l = n(sp.left), r = n(sp.right);
    if (sp.left === Docs.COVER_ID) return r ? 'Cover \u2013 ' + r : 'Cover';
    return l && r ? l + ' \u2013 ' + r : String(l || r);
  }
  function refresh() {
    const s = E.spread, r = E.range, busy = E.busy, ready = E.ready, sec = !!E.section;
    bInd.innerHTML = sec ? '<b>' + labelOf(s) + '</b>' : '<b>' + labelOf(s) + '</b><span> / ' + Docs.pageCount + '</span>';
    bInd.setAttribute('aria-label', sec ? labelOf(s) : 'Pages ' + labelOf(s) + ' of ' + Docs.pageCount + '. Open the page list');
    bPrev.disabled = !ready || busy || s <= r.first; bNext.disabled = !ready || busy || s >= r.last; bAdd.disabled = !ready || busy || sec; bInd.disabled = !ready || busy || sec;
    const on = !!Docs.getSetting('pageNumbers'); bNums.setAttribute('aria-pressed', on); bNums.classList.toggle('is-on', on);
    bNums.dataset.tip = on ? 'Hide page numbers' : 'Show page numbers'; bNums.setAttribute('aria-label', bNums.dataset.tip);
    if (!busy && ready) announce(sec ? labelOf(s) : 'Pages ' + labelOf(s) + ' of ' + Docs.pageCount);
  }
  E.on(ev => { if (ev.type === 'ready') nav.classList.add('on'); if (ev.type !== 'mode') refresh(); if (menu && !menu.hidden && (ev.type === 'pages' || ev.type === 'spread')) buildMenu(); });
  refresh();

  /* ----- jump menu ----- */
  let menu = null;
  function buildMenu() {
    menu.textContent = '';
    for (let s = 0; s <= E.range.last; s++) {                                      // the diary's spreads (the sections have their own tabs)
      const sp = Docs.spread(s), used = (sp.left && Docs.hasText(sp.left)) || (sp.right && Docs.hasText(sp.right));
      const b = h('button', 'ed-o' + (s === E.spread ? ' is-on' : ''), '<span class="ed-o-l"></span>' + (used ? '<i class="ed-dot" title="has writing"></i>' : '')); b.type = 'button'; b.setAttribute('role', 'option'); b.setAttribute('aria-selected', s === E.spread);
      b.firstChild.textContent = labelOf(s); b.addEventListener('click', () => { closeMenu(); E.goTo(s); }); menu.appendChild(b);
    }
  }
  function openMenu() {
    if (!menu) { menu = h('div', 'ed-pop ed-jump'); menu.setAttribute('role', 'listbox'); menu.setAttribute('aria-label', 'Go to a page'); menu.addEventListener('mousedown', e => e.preventDefault()); doc.body.appendChild(menu);
      menu.addEventListener('keydown', ev => { const it = [...menu.querySelectorAll('.ed-o')], i = it.indexOf(doc.activeElement);
        if (ev.key === 'ArrowDown') { ev.preventDefault(); (it[i + 1] || it[0]).focus(); } else if (ev.key === 'ArrowUp') { ev.preventDefault(); (it[i - 1] || it[it.length - 1]).focus(); }
        else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeMenu(); bInd.focus(); } }); }
    buildMenu(); menu.hidden = false; bInd.setAttribute('aria-expanded', 'true');
    const r = bInd.getBoundingClientRect(), mw = menu.offsetWidth, mh = menu.offsetHeight;
    menu.style.left = Math.max(8, Math.min(innerWidth - mw - 8, r.left + r.width / 2 - mw / 2)) + 'px'; menu.style.top = Math.max(8, r.top - mh - 10) + 'px';
    const cur = menu.querySelector('.is-on'); if (cur) cur.scrollIntoView({ block: 'center' });
  }
  function closeMenu() { if (menu) menu.hidden = true; bInd.setAttribute('aria-expanded', 'false'); }
  bInd.addEventListener('click', () => (menu && !menu.hidden ? closeMenu() : openMenu()));
  doc.addEventListener('mousedown', e => { if (menu && !menu.hidden && !menu.contains(e.target) && !bInd.contains(e.target)) closeMenu(); }, true);
  addEventListener('resize', closeMenu);

  /* ----- edge zones ----- */
  doc.getElementById('ed-root').addEventListener('click', e => {
    const z = e.target.closest && e.target.closest('.ed-edge'); if (!z || E.busy) return;
    if (z.classList.contains('next')) E.next(); else E.prev();
  });

  /* ----- keyboard ----- */
  const inField = t => t && t.closest && t.closest('input,select,textarea,[contenteditable="true"],[contenteditable="plaintext-only"]');
  doc.addEventListener('keydown', e => {
    if (!E.ready || e.isComposing || e.defaultPrevented || E.busy || (menu && !menu.hidden) || E.toolbar.popOpen || (window.PWA && window.PWA.welcomeOpen)) return;
    const k = e.key, plain = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    if (k === 'PageDown' || k === 'PageUp') { e.preventDefault(); const fwd = k === 'PageDown'; (fwd ? E.next() : E.prev()).then(() => { if (E.editing && matchMedia('(pointer: fine)').matches) E.focusPage(fwd ? (E.pages.left.pageId ? 'left' : 'right') : (E.pages.right.pageId ? 'right' : 'left'), fwd ? 'start' : 'end'); }); return; }
    if ((k !== 'ArrowLeft' && k !== 'ArrowRight') || !plain || e.repeat) return;
    const fwd = k === 'ArrowRight';
    if (inField(e.target)) {                                                    // the editor needs the arrows, except when the caret cannot move any further
      const c = E.caretEdge(); if (!c || !(fwd ? c.atEnd : c.atStart)) return;
      if (fwd ? E.spread >= E.spreadCount - 1 : E.spread <= 0) return;
      e.preventDefault(); e.stopPropagation();
      (fwd ? E.next() : E.prev()).then(() => { if (E.editing && matchMedia('(pointer: fine)').matches) E.focusPage(fwd ? (E.pages.left.pageId ? 'left' : 'right') : (E.pages.right.pageId ? 'right' : 'left'), fwd ? 'start' : 'end'); });
      return;
    }
    if (e.target && e.target.closest && e.target.closest('.ed-pop,.ed-jump')) return;
    e.preventDefault(); fwd ? E.next() : E.prev();
  }, true);

  /* ----- touch swipe ----- */
  let sw = null;
  doc.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch' || !e.isPrimary || !E.ready || E.busy) { sw = null; return; }
    const t = e.target; if (t.closest && t.closest('.ed-dock,.ed-tb,.ed-pop,.ed-jump,#welcome')) { sw = null; return; }
    if (E.editing && t.closest && t.closest('.ed-write')) { sw = null; return; }          // inside the text a drag is a text selection
    sw = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId };
  }, true);
  doc.addEventListener('pointercancel', () => { sw = null; }, true);
  doc.addEventListener('pointerup', e => {
    if (!sw || e.pointerId !== sw.id) return; const dx = e.clientX - sw.x, dy = e.clientY - sw.y, dt = performance.now() - sw.t; sw = null;
    if (Math.abs(dx) < 56 || Math.abs(dx) < 1.6 * Math.abs(dy) || dt > 800) return;
    if (dx < 0) E.next(); else E.prev();
  }, true);
})();
