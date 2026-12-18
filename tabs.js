/* Diary of — the navigation tabs and the page tools (UI only; the data lives in DiaryDocs, the page turning in editor.js / book3d.js).

   TABS. Five paper dividers (Calendar, Memories, Bookmarks, Mood, Settings) stick out of the far-left edge of the open book, like the index tabs of a real notebook.
   editor.js draws a container (E.tabsBox) warped onto the top of the left stack, exactly like a page, so the tabs share the book's perspective and follow the left
   stack as it grows; this file only fills it and sizes the tabs in the page's own pixels (they are therefore as thick and as long as the paper in front of them).
   A tab asks for a chapter with E.openSection(id): the sheets turn there with the same physical page turning as everywhere else. Pressing the tab of the
   section being read closes it again and turns back to the exact diary page (and caret) the reader left.

   PAGE TOOLS. A small bar beside the page controls acts on the page last touched (its number is shown): the entry's date and photos (keep one as a memory),
   its mood, its favourite star and a bookmark ribbon. Daily moods are chosen in the Mood section, never here.

   MEMORY BUTTON. The floating photo bar (made by the editor) gets one more button, a small heart: keep the selected photo as a memory, or let it go. */
(() => {
  'use strict';
  const E = window.DiaryEditor, Docs = window.DiaryDocs, S = window.DiarySections;
  if (!E || !Docs || !E.tabsBox) return;
  const doc = document, h = (t, c, html) => { const e = doc.createElement(t); if (c) e.className = c; if (html != null) e.innerHTML = html; return e; };
  const svg = p => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';

  /* ======================= TABS ======================= */
  const SHORT = { calendar: 'Cal', memories: 'Mem', bookmarks: 'Mark', mood: 'Mood', settings: 'Set' };         // only used where the page is too small for the full word
  const box = E.tabsBox, tabs = {};
  Docs.SECTIONS.forEach((d, i) => {
    const b = h('button', 'ed-tab t-' + d.id); b.type = 'button'; b.dataset.sec = d.id; b.setAttribute('aria-label', d.label); b.title = d.label;
    b.innerHTML = '<span class="lb"></span>'; b.firstChild.textContent = d.label;
    b.addEventListener('click', () => { if (E.busy) return; if (E.section === d.id) E.closeSection(); else E.openSection(d.id); });
    box.appendChild(b); tabs[d.id] = { el: b, lb: b.firstChild, label: d.label, short: SHORT[d.id] || d.label.slice(0, 3), i };
  });
  let size = { w: 0, h: 0 };
  function place() {
    const { w, h: hh } = size; if (!(w > 8 && hh > 8)) return;
    const n = Docs.SECTIONS.length, small = hh < 330;                          // a phone: the page is tiny, so the tabs use nearly the whole edge to stay tappable
    const gap = hh * (small ? .012 : .02), th = small ? (hh * .95 - gap * (n - 1)) / n : Math.min(hh * .155, (hh * .86 - gap * (n - 1)) / n), y0 = hh * (small ? .025 : .07);
    const tw = Math.max(small ? 22 : 17, Math.min(36, w * .056));              // how far a tab sticks out, in page pixels
    box.style.setProperty('--tw', tw.toFixed(1) + 'px');
    Docs.SECTIONS.forEach(d => {
      const t = tabs[d.id], on = E.section === d.id, grow = on ? tw * .16 : 0;
      const s = t.el.style; s.top = (y0 + t.i * (th + gap)).toFixed(1) + 'px'; s.height = th.toFixed(1) + 'px'; s.width = (tw + grow).toFixed(1) + 'px'; s.left = (-tw - grow + 2).toFixed(1) + 'px';
      let f = Math.min(tw * .5, th * .3, 17), text = t.label;                                           // the label runs along the tab: shrink it, then shorten it, so it never leaves the tab
      const fits = (str, fs) => str.length * fs * .53 <= th - 12;
      if (!fits(text, f)) { const f2 = (th - 12) / (text.length * .53); if (f2 >= 9) f = f2; else { text = t.short; if (!fits(text, f)) f = Math.max(7, (th - 10) / (text.length * .53)); } }
      s.fontSize = f.toFixed(1) + 'px'; if (t.lb.textContent !== text) t.lb.textContent = text; t.el.classList.toggle('compact', text !== t.label);
    });
  }
  function select() { Docs.SECTIONS.forEach(d => { const on = E.section === d.id, el = tabs[d.id].el; el.classList.toggle('is-on', on); el.setAttribute('aria-current', on ? 'true' : 'false'); el.setAttribute('aria-pressed', on ? 'true' : 'false'); el.title = on ? d.label + ' \u2014 press to go back to my writing' : d.label; }); place(); }

  /* ======================= PAGE TOOLS ======================= */
  const IC = {
    date: svg('<rect x="4.5" y="5.5" width="15" height="14" rx="1.6"/><path d="M4.5 9.5h15M8.5 3.8v3.4M15.5 3.8v3.4"/>'),
    mood: svg('<circle cx="12" cy="12" r="7.6"/><path d="M8.8 14.1c1.9 2 4.5 2 6.4 0M9.2 9.8h.01M14.8 9.8h.01" stroke-width="2"/>'),
    star: on => '<svg viewBox="0 0 24 24" fill="' + (on ? 'currentColor' : 'none') + '" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.8l2.5 5.2 5.6.8-4.1 3.9 1 5.6L12 16.6l-5 2.7 1-5.6L3.9 9.8l5.6-.8z"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 7h14M10 7V5h4v2M7 7l.8 12h8.4L17 7M10 11v5M14 11v5"/></svg>',
    mark: on => '<svg viewBox="0 0 24 24" fill="' + (on ? 'currentColor' : 'none') + '" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M7 3.8h10v16.4l-5-3.9-5 3.9z"/></svg>',
    heart: on => '<svg viewBox="0 0 24 24" fill="' + (on ? 'currentColor' : 'none') + '" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19.4s-6.9-4.2-6.9-9.2a3.8 3.8 0 0 1 6.9-2.2 3.8 3.8 0 0 1 6.9 2.2c0 5-6.9 9.2-6.9 9.2z"/></svg>'
  };
  const pt = h('div', 'ed-nav ed-pt'); pt.setAttribute('role', 'group'); pt.setAttribute('aria-label', 'This page');
  const lab = h('span', 'pt-l');
  const mk = (cls, html, tip, fn) => { const b = h('button', 'ed-b ed-nb ' + cls, html); b.type = 'button'; b.dataset.tip = tip; b.setAttribute('aria-label', tip); b.addEventListener('click', fn); return b; };
  const bDate = mk('pt-date', IC.date, 'Date and photos of this page', () => openPop('date'));
  const bMood = mk('pt-mood', IC.mood, 'How this entry felt', () => openPop('mood'));
  const bFav = mk('pt-fav', IC.star(false), 'Favourite entry', () => { const id = E.targetPage(); if (id && Docs.canEdit()) Docs.setMeta(id, { fav: !Docs.meta(id).fav }); });
  const bMark = mk('pt-mark', IC.mark(false), 'Bookmark this page', () => { const id = E.targetPage(); if (id && Docs.canEdit()) Docs.toggleBookmark(id); });
  const bDel = mk('pt-del', IC.trash, 'Delete this page', () => { const id = E.targetPage(); if (id && Docs.canEdit()) E.deletePage(id); });
  pt.append(lab, bDate, bMood, bFav, bMark, bDel);
  pt.addEventListener('mousedown', e => { if (!(e.target.closest && e.target.closest('input'))) e.preventDefault(); });      // keep the caret where it is
  E.dock.insertBefore(pt, E.button);

  function refreshTools() {
    const id = E.targetPage(), m = id ? Docs.meta(id) : null, n = id ? Docs.pageNumber(id) : null, bm = id ? Docs.isBookmarked(id) : false;
    lab.textContent = n ? 'p.\u2009' + n : '';
    [bDate, bMood, bFav, bMark].forEach(b => { b.disabled = !id || E.busy; });
    const last = Docs.pageCount <= 1; bDel.disabled = !id || E.busy || !Docs.canEdit() || last; bDel.style.display = last || !Docs.canEdit() ? 'none' : ''; bDel.dataset.tip = last ? 'The diary keeps at least one page' : 'Delete this page';
    bMood.innerHTML = m && m.mood && S ? S.glyph(m.mood, 'pt') : IC.mood; bMood.classList.toggle('is-on', !!(m && m.mood));
    bMood.dataset.tip = m && m.mood && S ? 'Entry mood: ' + S.moodLabel(m.mood) : 'How this entry felt';
    bFav.innerHTML = IC.star(!!(m && m.fav)); bFav.setAttribute('aria-pressed', !!(m && m.fav)); bFav.classList.toggle('is-on', !!(m && m.fav)); bFav.dataset.tip = m && m.fav ? 'Remove from favourites' : 'Favourite entry';
    bMark.innerHTML = IC.mark(bm); bMark.setAttribute('aria-pressed', bm); bMark.classList.toggle('is-on', bm); bMark.dataset.tip = bm ? 'Remove bookmark' : 'Bookmark this page';
    if (pop && !pop.hidden && !id) closePop();
  }

  /* popovers (the same quiet paper style as the writing tools' menus) */
  let pop = null, popKind = null;
  function closePop() { if (pop) pop.hidden = true; popKind = null; [bDate, bMood].forEach(b => b.setAttribute('aria-expanded', 'false')); }
  function buildPop() {
    const id = E.targetPage(); if (!id) { closePop(); return; }
    const m = Docs.meta(id); pop.textContent = '';
    if (popKind === 'mood') {
      pop.appendChild(h('div', 'ed-ph', 'How this entry felt')); const g = h('div', 'pt-moods');
      (S ? S.moods : []).forEach(o => { const b = h('button', 'pt-mo' + (m.mood === o.id ? ' on' : ''), S.glyph(o.id) + '<span>' + o.label + '</span>'); b.type = 'button'; b.setAttribute('aria-pressed', m.mood === o.id);
        b.addEventListener('click', () => { Docs.setMeta(id, { mood: m.mood === o.id ? null : o.id }); closePop(); }); g.appendChild(b); });
      pop.appendChild(g);
      const r = h('div', 'ed-sr'), none = h('button', 'ed-sl', 'No mood'); none.type = 'button'; none.addEventListener('click', () => { Docs.setMeta(id, { mood: null }); closePop(); }); r.appendChild(none); pop.appendChild(r);
    } else {
      pop.appendChild(h('div', 'ed-ph', 'Date of this entry'));
      const inp = h('input', 'pt-in'); inp.type = 'date'; inp.value = m.date || Docs.today(); inp.setAttribute('aria-label', 'Date of this entry');
      inp.addEventListener('change', () => { if (/^\d{4}-\d{2}-\d{2}$/.test(inp.value)) Docs.setMeta(id, { date: inp.value }); });
      pop.appendChild(inp);
      const ph = Docs.photosOf(id);
      if (ph.length) {
        pop.appendChild(h('div', 'ed-ph', 'Photos \u2014 keep as a memory')); const row = h('div', 'pt-ph');
        const seen = new Set(); ph.forEach(a => { if (seen.has(a.assetId)) return; seen.add(a.assetId);
          const on = !!Docs.memoryFor(a.assetId, id), b = h('button', 'pt-p' + (on ? ' on' : ''), '<span class="im"></span>' + IC.heart(on)); b.type = 'button'; b.setAttribute('aria-pressed', on); b.title = on ? 'Remove from Memories' : 'Keep as a memory'; b.setAttribute('aria-label', b.title + (a.caption ? ': ' + a.caption : ''));
          if (window.DiaryStore) DiaryStore.assetURL(a.assetId).then(u => { if (u) b.firstChild.style.backgroundImage = 'url("' + u + '")'; });
          b.addEventListener('click', () => { Docs.toggleMemory(a.assetId, id); buildPop(); }); row.appendChild(b); });
        pop.appendChild(row);
      }
    }
  }
  function openPop(kind) {
    if (!Docs.canEdit()) return;
    if (!pop) { pop = h('div', 'ed-pop pt-pop'); pop.addEventListener('mousedown', e => { if (!(e.target.closest && e.target.closest('input'))) e.preventDefault(); });
      pop.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePop(); } }); doc.body.appendChild(pop); }
    if (popKind === kind && !pop.hidden) { closePop(); return; }
    popKind = kind; buildPop(); pop.hidden = false;
    const b = kind === 'mood' ? bMood : bDate; b.setAttribute('aria-expanded', 'true');
    const r = b.getBoundingClientRect(), mw = pop.offsetWidth, mh = pop.offsetHeight;
    pop.style.left = Math.max(8, Math.min(innerWidth - mw - 8, r.left + r.width / 2 - mw / 2)) + 'px'; pop.style.top = Math.max(8, r.top - mh - 10) + 'px';
  }
  doc.addEventListener('mousedown', e => { if (pop && !pop.hidden && !pop.contains(e.target) && !pt.contains(e.target)) closePop(); }, true);
  addEventListener('resize', closePop);

  /* ======================= MEMORY BUTTON (in the editor's photo bar) ======================= */
  function chosenPhoto() {                                                    // the photo selected in whichever page editor has one selected
    const order = [E.active, E.active === 'left' ? 'right' : 'left'];
    for (const side of order) {
      const p = E.pages[side], ed = p && p.ctl.editor, n = ed && ed.state.selection && ed.state.selection.node;
      if (n && n.type && n.type.name === 'diaryImage' && p.pageId) return { assetId: n.attrs.assetId, pageId: p.pageId };
    }
    return null;
  }
  let memB = null;
  function syncMem() {
    if (!memB) return; const c = chosenPhoto(), on = !!(c && Docs.memoryFor(c.assetId, c.pageId));
    memB.classList.toggle('on', on); memB.innerHTML = IC.heart(on); memB.title = on ? 'Remove from Memories' : 'Keep as a memory'; memB.setAttribute('aria-label', memB.title); memB.setAttribute('aria-pressed', on);
  }
  function hookBar() {
    const bar = doc.querySelector('.ed-figbar'), row = bar && bar.querySelector('.ed-figrow'); if (!row || row.querySelector('.ed-mem')) return;
    memB = h('button', 'ed-figb ed-mem'); memB.type = 'button';
    memB.addEventListener('click', e => { e.preventDefault(); const c = chosenPhoto(); if (c) Docs.toggleMemory(c.assetId, c.pageId); syncMem(); });
    row.insertBefore(memB, row.lastChild); syncMem();
    new MutationObserver(syncMem).observe(bar, { attributes: true, attributeFilter: ['hidden'] });
  }
  new MutationObserver(() => { if (!memB) hookBar(); }).observe(doc.body, { childList: true });
  hookBar();

  /* ======================= wiring ======================= */
  E.on(ev => {
    if (ev.type === 'ready') pt.classList.add('on');
    if (ev.type === 'tabs') { size = { w: ev.w, h: ev.h }; place(); }
    else if (ev.type === 'spread' || ev.type === 'ready' || ev.type === 'return') select();
    if (['spread', 'ready', 'active', 'meta', 'extras', 'pages', 'turning', 'return', 'open'].includes(ev.type)) { refreshTools(); syncMem(); }
    if (ev.type === 'turning') closePop();
    if ((ev.type === 'meta' || ev.type === 'extras') && pop && !pop.hidden) buildPop();
  });
  if (E.ready) pt.classList.add('on');
  select(); refreshTools();
})();
