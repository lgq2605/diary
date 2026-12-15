/* Diary of — the pages of the diary's sections: Calendar, Memories, Bookmarks, Mood and Settings (CONTENT only).
   Each section is a small group of real pages in the same book (editor-doc.js: ids 'sec:<section>:<n>'). editor.js puts one of these pages on a paper face
   with Sections.mount(el, 'calendar:0') and takes it away again with Sections.unmount(el); pages being turned are drawn once, without events, with
   Sections.renderInto(el, key). Nothing here touches the 3D scene or the page-turning: the buttons only ask DiaryEditor to open an entry / a section.
   All data comes from, and goes back to, DiaryDocs (so saving, backup and restore need nothing new); the only thing kept elsewhere is the
   music / sound preference, in localStorage like the Day / Night choice.

   Keys:  calendar:0 month · calendar:1 the selected day · calendar:2/3 timeline · memories:0 gallery · memories:1 the selected memory ·
          bookmarks:0 saved pages · bookmarks:1 favourites · mood:0 daily mood · mood:1 entry moods · settings:0 appearance & sound · settings:1 the diary & backup. */
(() => {
  'use strict';
  const Docs = window.DiaryDocs; if (!Docs) return;
  const doc = document, E = () => window.DiaryEditor, CL = () => window.DiaryCloud, can = () => Docs.canEdit();     // can(): false for a view-only visitor (the data layer refuses too)

  /* ---------- small helpers ---------- */
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const two = n => String(n).padStart(2, '0');
  const parse = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
  const ymd = d => d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
  const fmtLong = s => { const d = parse(s); return d ? DAYS[d.getDay()] + ', ' + d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear() : ''; };
  const fmtShort = s => { const d = parse(s); return d ? d.getDate() + ' ' + MONTHS[d.getMonth()].slice(0, 3) + ' ' + d.getFullYear() : ''; };
  const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };

  /* ---------- moods: small ink symbols, muted colours (never emoji) ---------- */
  const MOODS = [
    { id: 'happy', label: 'Happy', path: '<circle cx="12" cy="12" r="3.4"/><path d="M12 3.6v2.3M12 18.1v2.3M3.6 12h2.3M18.1 12h2.3M6.1 6.1l1.6 1.6M16.3 16.3l1.6 1.6M6.1 17.9l1.6-1.6M16.3 7.7l1.6-1.6"/>' },
    { id: 'loved', label: 'Loved', path: '<path d="M12 19.4s-6.9-4.2-6.9-9.2a3.8 3.8 0 0 1 6.9-2.2 3.8 3.8 0 0 1 6.9 2.2c0 5-6.9 9.2-6.9 9.2z"/>' },
    { id: 'calm', label: 'Calm', path: '<path d="M3.5 8.6c2-1.9 3.5-1.9 5.5 0s3.5 1.9 5.5 0 3.5-1.9 5.5 0M3.5 12.8c2-1.9 3.5-1.9 5.5 0s3.5 1.9 5.5 0 3.5-1.9 5.5 0M3.5 17c2-1.9 3.5-1.9 5.5 0s3.5 1.9 5.5 0 3.5-1.9 5.5 0"/>' },
    { id: 'sad', label: 'Sad', path: '<path d="M12 4.2c3.1 3.7 5.1 6.4 5.1 9.2a5.1 5.1 0 0 1-10.2 0c0-2.8 2-5.5 5.1-9.2z"/><path d="M9.6 14.2a2.6 2.6 0 0 0 1.7 2.3"/>' },
    { id: 'lonely', label: 'Lonely', path: '<path d="M17.6 15A6.7 6.7 0 0 1 9 6.4a6.7 6.7 0 1 0 8.6 8.6z"/><path d="M17.6 4.6v3M16.1 6.1h3"/>' },
    { id: 'frustrated', label: 'Frustrated', path: '<path d="M13.6 3.6L6.6 13.3h5.3l-1.5 7.1 7-9.7h-5.3z"/>' },
    { id: 'anxious', label: 'Anxious', path: '<path d="M12 12.2c-.9 0-1.2-1.2-.4-1.7.9-.6 2.2.1 2.3 1.3.1 1.5-1.3 2.5-2.8 2.3-2-.3-3-2.4-2.4-4.2.7-2.1 3.1-3.1 5.2-2.4 2.6.9 3.8 3.8 2.8 6.3"/>' },
    { id: 'excited', label: 'Excited', path: '<path d="M11 3.6c.6 4.3 1.9 5.6 6.2 6.2-4.3.6-5.6 1.9-6.2 6.2-.6-4.3-1.9-5.6-6.2-6.2 4.3-.6 5.6-1.9 6.2-6.2z"/><path d="M18 15.6v4M16 17.6h4"/>' },
    { id: 'mixed', label: 'Mixed', path: '<circle cx="12" cy="12" r="7.2"/><path d="M12 4.8a7.2 7.2 0 0 1 0 14.4z" fill="currentColor" fill-opacity=".5"/>' }
  ];
  const MOOD = Object.fromEntries(MOODS.map(m => [m.id, m]));
  const glyph = (id, cls) => (MOOD[id] ? '<svg class="mg mg-' + id + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + MOOD[id].path + '</svg>' : '');
  const star = on => '<svg class="ic-star' + (on ? ' on' : '') + '" viewBox="0 0 24 24" fill="' + (on ? 'currentColor' : 'none') + '" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.8l2.5 5.2 5.6.8-4.1 3.9 1 5.6L12 16.6l-5 2.7 1-5.6L3.9 9.8l5.6-.8z"/></svg>';

  /* ---------- state that belongs to the pages (not to the diary): which month / day / memory is open ---------- */
  const S = { sel: Docs.today(), ym: null, mem: null, copied: '', showKey: false, keyDraft: '', keyMsg: '', keyBusy: false };
  const syncMonth = () => { const d = parse(S.sel) || new Date(); S.ym = { y: d.getFullYear(), m: d.getMonth() }; };
  syncMonth();

  /* ---------- photos for the gallery: object URLs are cached so a page can be drawn at once (and copied onto a turning sheet) ---------- */
  const urls = new Map(), asked = new Set();
  const photo = id => {
    if (urls.has(id)) return urls.get(id);
    if (!asked.has(id) && window.DiaryStore) { asked.add(id); DiaryStore.assetURL(id).then(u => { if (u) urls.set(id, u); else asked.delete(id); refreshAll(); }); }
    return null;
  };
  const warm = () => Docs.memories().forEach(m => photo(m.assetId));

  /* ---------- shared pieces ---------- */
  const head = (title, sub) => '<header class="sc-h"><h2>' + title + '</h2>' + (sub ? '<p>' + sub + '</p>' : '') + '</header>';
  const back = '<footer class="sc-f"><button type="button" data-a="back">\u2190 back to my writing</button></footer>';
  const pn = id => { const n = Docs.pageNumber(id); return n ? 'p.\u2009' + n : ''; };
  const icons = e => (e.mood ? '<span class="ic">' + glyph(e.mood) + '</span>' : '') + (e.fav ? '<span class="ic">' + star(true) + '</span>' : '');
  const empty = t => '<p class="sc-empty">' + t + '</p>';
  const moodTitle = id => (MOOD[id] ? MOOD[id].label : '');

  function entriesByDate() { const m = {}; Docs.entries().forEach(e => { (m[e.date] = m[e.date] || []).push(e); }); return m; }

  /* ---------- CALENDAR ---------- */
  function calMonth() {
    const { y, m } = S.ym, by = entriesByDate(), dm = Docs.dailyMoods(), today = Docs.today();
    const first = new Date(y, m, 1), lead = (first.getDay() + 6) % 7, dim = new Date(y, m + 1, 0).getDate();     // weeks start on Monday
    let cells = '';
    for (let i = 0; i < 42; i++) {
      const dn = i - lead + 1;
      if (dn < 1 || dn > dim) { cells += '<span class="cd out"></span>'; continue; }
      const ds = y + '-' + two(m + 1) + '-' + two(dn), list = by[ds] || [], mood = dm[ds] || (list.find(e => e.mood) || {}).mood, n = list.length;
      const cls = 'cd' + (n ? ' has' : '') + (ds === today ? ' today' : '') + (ds === S.sel ? ' sel' : '');
      cells += '<button type="button" class="' + cls + '" data-a="pick" data-d="' + ds + '" aria-label="' + esc(fmtLong(ds) + (n ? ', ' + n + (n > 1 ? ' entries' : ' entry') : '') + (dm[ds] ? ', day felt ' + moodTitle(dm[ds]) : '')) + '"' + (ds === S.sel ? ' aria-current="date"' : '') + '>' +
        '<span class="n">' + dn + '</span><span class="dots">' + '<i></i>'.repeat(Math.min(n, 3)) + (n > 3 ? '<b>+</b>' : '') + '</span>' + (mood ? '<span class="cm' + (dm[ds] ? '' : ' faint') + '">' + glyph(mood) + '</span>' : '') + '</button>';
    }
    return head('Calendar', 'every day I wrote') +
      '<div class="cal-nav"><button type="button" data-a="cal-prev" aria-label="Previous month">\u2039</button><span>' + MONTHS[m] + ' ' + y + '</span><button type="button" data-a="cal-next" aria-label="Next month">\u203A</button></div>' +
      '<div class="cal-wk" aria-hidden="true"><span>Mo</span><span>Tu</span><span>We</span><span>Th</span><span>Fr</span><span>Sa</span><span>Su</span></div><div class="cal-g">' + cells + '</div>' +
      '<p class="sc-note">A dot for each entry. The small symbol is how the day felt.</p><button type="button" class="sc-link today" data-a="today">today</button>' + back;
  }
  function calDay() {
    const list = entriesByDate()[S.sel] || [], dm = Docs.daily(S.sel);
    const rows = list.map(e => '<button type="button" class="er" data-a="open" data-p="' + e.id + '"><span class="pn">' + pn(e.id) + '</span><span class="tt">' + esc(e.title) + (e.photos ? '<small>' + e.photos + (e.photos > 1 ? ' photos' : ' photo') + '</small>' : '') + '</span>' + icons(e) + '</button>').join('');
    return head(fmtLong(S.sel), list.length ? list.length + (list.length > 1 ? ' entries' : ' entry') : 'a quiet day') +
      '<p class="dm">' + (dm ? 'The day felt ' + glyph(dm, 'sm') + ' <em>' + moodTitle(dm).toLowerCase() + '</em>' : 'No mood noted for this day') + (can() ? ' <button type="button" class="sc-link" data-a="goto-mood">' + (dm ? 'change' : 'add') + '</button>' : '') + '</p>' +
      '<div class="sc-scroll">' + (rows || empty('Nothing written on this day yet.')) + '</div>' +
      (can() ? '<button type="button" class="sc-btn" data-a="write-day">Write on this day</button>' : '');
  }
  function timeline(part) {
    const all = Docs.entries().reverse(), PER = 8, mine = part === 0 ? all.slice(0, PER) : all.slice(PER);
    let last = '', rows = '';
    mine.forEach(e => {
      const d = parse(e.date), mk = d ? MONTHS[d.getMonth()] + ' ' + d.getFullYear() : '';
      if (mk !== last) { rows += '<h3>' + mk + '</h3>'; last = mk; }
      rows += '<button type="button" class="tl" data-a="open" data-p="' + e.id + '"><span class="td"><b>' + (d ? d.getDate() : '') + '</b><i>' + (d ? DAYS[d.getDay()].slice(0, 3) : '') + '</i></span><span class="tt">' + esc(e.title) + '<small>' + pn(e.id) + '</small></span>' + icons(e) + '</button>';
    });
    return head('Timeline', part === 0 ? 'newest first' : 'earlier entries') + '<div class="sc-scroll">' + (rows || empty(part === 0 ? 'Entries will gather here as you write.' : 'That is everything so far.')) + '</div>' + (part === 0 ? back : '');
  }

  /* ---------- MEMORIES ---------- */
  function memList() {
    return Docs.memories().map(m => { const meta = Docs.isDiaryPage(m.pageId) ? Docs.meta(m.pageId) : null; return Object.assign({}, m, { when: (meta && meta.date) || m.date || '' }); })
      .sort((a, b) => (a.when < b.when ? -1 : a.when > b.when ? 1 : a.createdAt - b.createdAt));
  }
  function memSel(list) { return list.find(m => m.id === S.mem) || list[list.length - 1] || null; }
  function memGallery() {
    const list = memList(), cur = memSel(list); let last = '', g = '';
    list.forEach(m => {
      const d = parse(m.when), mk = d ? MONTHS[d.getMonth()] + ' ' + d.getFullYear() : 'Undated', u = photo(m.assetId);
      if (mk !== last) { g += '<h3>' + mk + '</h3>'; last = mk; }
      g += '<button type="button" class="mt' + (cur && cur.id === m.id ? ' sel' : '') + '" data-a="mem" data-id="' + m.id + '" aria-label="Memory from ' + esc(fmtShort(m.when) || 'an undated page') + '"><span class="ph">' + (u ? '<img alt="" src="' + u + '">' : '') + '</span><small>' + esc(fmtShort(m.when)) + '</small></button>';
    });
    return head('Memories', 'photos I chose to keep') + '<div class="sc-scroll mt-g">' + (g || empty(can() ? 'Nothing here yet. In edit mode, select a photo and press the little heart to keep it as a memory.' : 'No photos have been kept as memories yet.')) + '</div>' + back;
  }
  function memDetail() {
    const list = memList(), cur = memSel(list); if (!cur) return head('', '') + '<div class="mt-empty">' + glyph('loved', 'xl') + '</div>';
    const i = list.indexOf(cur), live = Docs.isDiaryPage(cur.pageId), u = photo(cur.assetId);
    const att = live ? Docs.photosOf(cur.pageId).find(a => a.assetId === cur.assetId) : null;
    return head(esc(fmtLong(cur.when) || 'A memory'), live ? 'from \u201C' + esc(Docs.titleOf(cur.pageId)) + '\u201D ' + pn(cur.pageId) : 'its diary page is no longer in the book') +
      '<figure class="mt-big">' + (u ? '<img alt="' + esc((att && att.caption) || 'Memory photo') + '" src="' + u + '">' : '<div class="ph"></div>') + (att && att.caption ? '<figcaption>' + esc(att.caption) + '</figcaption>' : '') + '</figure>' +
      '<div class="mt-nav"><button type="button" class="sc-link" data-a="mem-prev"' + (i <= 0 ? ' disabled' : '') + '>\u2039 earlier</button><span>' + (i + 1) + ' of ' + list.length + '</span><button type="button" class="sc-link" data-a="mem-next"' + (i >= list.length - 1 ? ' disabled' : '') + '>later \u203A</button></div>' +
      '<div class="sc-btns"><button type="button" class="sc-btn" data-a="open" data-p="' + esc(cur.pageId) + '"' + (live ? '' : ' disabled') + '>Open the entry</button>' + (can() ? '<button type="button" class="sc-btn quiet" data-a="mem-del" data-id="' + cur.id + '">Remove from Memories</button>' : '') + '</div>';
  }

  /* ---------- BOOKMARKS & FAVOURITES ---------- */
  function bookmarks() {
    const rows = Docs.bookmarks().sort((a, b) => Docs.slotOf(a.pageId) - Docs.slotOf(b.pageId)).map(b => {
      const m = Docs.meta(b.pageId), has = Docs.hasContent(b.pageId);
      return '<div class="row"><button type="button" class="er" data-a="open" data-p="' + b.pageId + '"><span class="pn">' + pn(b.pageId) + '</span><span class="tt">' + (has ? esc(Docs.titleOf(b.pageId)) : '<em>a blank page</em>') + (m.date ? '<small>' + esc(fmtShort(m.date)) + '</small>' : '') + '</span></button>' + (can() ? '<button type="button" class="x" data-a="bm-del" data-id="' + b.id + '" aria-label="Remove bookmark">\u00D7</button>' : '') + '</div>';
    }).join('');
    return head('Bookmarks', 'pages I want to find again') + '<div class="sc-scroll">' + (rows || empty(can() ? 'No bookmarks yet. Use the ribbon in the bar below while you are on a page.' : 'No pages have been bookmarked yet.')) + '</div>' + back;
  }
  function favourites() {
    const rows = Docs.entries().filter(e => e.fav).map(e => '<div class="row"><button type="button" class="er" data-a="open" data-p="' + e.id + '"><span class="pn">' + pn(e.id) + '</span><span class="tt">' + esc(e.title) + '<small>' + esc(fmtShort(e.date)) + '</small></span>' + (e.mood ? '<span class="ic">' + glyph(e.mood) + '</span>' : '') + '</button>' + (can() ? '<button type="button" class="x" data-a="fav-del" data-p="' + e.id + '" aria-label="Remove from favourites">\u00D7</button>' : '') + '</div>').join('');
    return head('Favourites', 'entries I love most') + '<div class="sc-scroll">' + (rows || empty(can() ? 'No favourites yet. Use the star in the bar below to mark an entry.' : 'No entries have been marked as favourites yet.')) + '</div>';
  }

  /* ---------- MOOD ---------- */
  function moodDay() {
    const cur = Docs.daily(S.sel), dm = Docs.dailyMoods();
    const opts = MOODS.map(m => '<button type="button" class="mo' + (cur === m.id ? ' on' : '') + '" data-a="daily" data-m="' + m.id + '" aria-pressed="' + (cur === m.id) + '"' + (can() ? '' : ' disabled') + '>' + glyph(m.id) + '<span>' + m.label + '</span></button>').join('');
    let strip = ''; for (let k = 6; k >= 0; k--) { const d = addDays(S.sel, -k), pm = dm[d]; strip += '<button type="button" class="sd' + (d === S.sel ? ' sel' : '') + '" data-a="pick-day" data-d="' + d + '" aria-label="' + esc(fmtLong(d) + (pm ? ', ' + moodTitle(pm) : '')) + '"><i>' + DAYS[parse(d).getDay()].slice(0, 2) + '</i>' + (pm ? glyph(pm) : '<u></u>') + '</button>'; }
    return head('How the day felt', 'one mood for the whole day') +
      '<div class="cal-nav"><button type="button" data-a="day-prev" aria-label="Previous day">\u2039</button><span>' + esc(fmtLong(S.sel)) + '</span><button type="button" data-a="day-next" aria-label="Next day">\u203A</button></div>' +
      '<div class="mo-g">' + opts + '</div><div class="mo-cl">' + (!can() ? '<span>' + (cur ? 'how this day felt' : 'no mood noted for this day') + '</span>' : cur ? '<button type="button" class="sc-link" data-a="daily" data-m="">clear this day\u2019s mood</button>' : '<span>optional \u2014 choose only if you want to</span>') + '</div>' +
      '<div class="sd-strip" role="group" aria-label="The days around">' + strip + '</div>' + back;
  }
  function moodEntries() {
    const list = entriesByDate()[S.sel] || [];
    const rows = list.map(e => '<div class="me"><div class="mh"><span class="pn">' + pn(e.id) + '</span><span class="tt">' + esc(e.title) + '</span></div><div class="mrow" role="group" aria-label="Mood of this entry">' +
      MOODS.map(m => '<button type="button" class="ms' + (e.mood === m.id ? ' on' : '') + '" data-a="entry-mood" data-p="' + e.id + '" data-m="' + m.id + '" aria-pressed="' + (e.mood === m.id) + '" aria-label="' + m.label + '" title="' + m.label + '"' + (can() ? '' : ' disabled') + '>' + glyph(m.id) + '</button>').join('') + '</div><p class="mn">' + (e.mood ? moodTitle(e.mood) + (can() ? ' \u00B7 <button type="button" class="sc-link" data-a="entry-mood" data-p="' + e.id + '" data-m="">clear</button>' : '') : 'no mood chosen') + '</p></div>').join('');
    return head('How each entry felt', esc(fmtShort(S.sel))) + '<div class="sc-scroll">' + (rows || empty('No entries on this day. Each entry can have its own mood, even when the day has several.')) + '</div>';
  }

  /* ---------- SETTINGS ---------- */
  const AUDIO_KEY = 'diary-audio';
  const AP = (() => { let o = {}; try { o = JSON.parse(localStorage.getItem(AUDIO_KEY)) || {}; } catch (e) { /* no storage */ } return { music: o.music !== false, volume: typeof o.volume === 'number' ? Math.max(0, Math.min(1, o.volume)) : 1, sfx: o.sfx !== false }; })();
  const saveAudio = () => { try { localStorage.setItem(AUDIO_KEY, JSON.stringify(AP)); } catch (e) { /* ignore */ } };
  window.diaryAudioMusic = () => (AP.music ? AP.volume : 0);                       // read by the page's own audio code (index.html)
  window.diaryAudioSfx = () => (AP.sfx ? 1 : 0);
  function applyMusic() { try { const n = window.DiaryAudioNode; if (n && n.context) n.gain.setTargetAtTime(.5 * window.diaryAudioMusic(), n.context.currentTime, .25); } catch (e) { /* audio not started yet: it will pick the preference up when it starts */ } }
  const night = () => !!(window.DiaryTheme && DiaryTheme.night);
  const sw = (a, on, label, off) => '<button type="button" class="tg' + (on ? ' on' : '') + '" role="switch" aria-checked="' + !!on + '" data-a="' + a + '"' + (off ? ' disabled' : '') + '><i></i><span>' + label + '</span></button>';
  function setAppearance() {
    return head('Settings', 'the light, the music') +
      '<h3>Light</h3><div class="seg" role="group" aria-label="Day or night"><button type="button" class="' + (night() ? '' : 'on') + '" data-a="theme" data-v="day" aria-pressed="' + !night() + '">Day</button><button type="button" class="' + (night() ? 'on' : '') + '" data-a="theme" data-v="night" aria-pressed="' + night() + '">Night</button></div>' +
      '<h3>Sound</h3>' + sw('music', AP.music, 'Piano music') +
      '<label class="vol"><span>Volume</span><input type="range" min="0" max="100" step="5" value="' + Math.round(AP.volume * 100) + '" data-a="vol" aria-label="Music volume"' + (AP.music ? '' : ' disabled') + '></label>' +
      sw('sfx', AP.sfx, 'Paper &amp; lock sounds') + '<p class="sc-note">These choices stay on this device.</p>' + back;
  }
  const syncLine = () => {
    const C = CL(), i = C ? C.info() : null, st = window.DiaryStore ? DiaryStore.status() : { saved: false, available: false };
    if (!i || i.mode === 'local') return st.available ? (st.saved ? 'everything is saved on this device' : 'saving\u2026') : 'saving is not available in this browser';
    if (i.role !== 'owner') return 'view only \u00B7 read from the cloud when you opened the diary';
    return { saved: 'saved on this device and in the cloud', syncing: 'syncing\u2026', offline: 'offline \u00B7 saved on this device, it will upload by itself', error: 'sync problem \u00B7 ' + (i.stateTitle || 'will retry'), idle: 'everything is saved' }[i.state] || 'everything is saved';
  };
  function setDiary() {
    const nums = !!Docs.getSetting('pageNumbers'), n = Docs.entries().length;
    return head('The diary', 'how it is kept') +
      '<h3>Pages</h3>' + sw('nums', nums, 'Show page numbers', !can()) +
      '<h3>Backup &amp; recovery</h3><p class="sc-p">' + (can() ? 'Every entry, photo, mood, bookmark and memory goes into one file you can keep. Restoring a file replaces what is in the diary now.' : 'Every entry, photo, mood, bookmark and memory goes into one file you can keep.') + '</p>' +
      '<div class="sc-btns"><button type="button" class="sc-btn" data-a="export">Save a backup</button>' + (can() ? '<button type="button" class="sc-btn quiet" data-a="import">Restore a backup\u2026</button>' : '') + '</div>' +
      '<p class="sc-note">' + n + (n === 1 ? ' entry' : ' entries') + ' \u00B7 ' + syncLine() + '</p>';
  }
  /* sharing: the Diary Code, the link, and whether this device may write */
  const copyBox = (what, text, cls) => '<div class="cp' + (cls ? ' ' + cls : '') + '"><code>' + esc(text) + '</code><button type="button" class="sc-link" data-a="copy" data-v="' + what + '">' + (S.copied === what ? 'copied' : 'copy') + '</button></div>';
  function setShare() {
    const C = CL(), i = C ? C.info() : null; if (!i || !i.code) return head('Sharing', 'the code and the link') + empty('Open a diary to see its code.');
    const local = i.mode === 'local';
    return head('Sharing', 'the code and the link') +
      '<h3>Diary code</h3>' + copyBox('code', i.code) +
      '<h3>Link</h3>' + copyBox('link', C.shareLink(), 'sm') +
      '<p class="sc-note">Whoever has the link still needs the four digits of the lock. They can read the diary, never change it.' + (local ? ' This diary lives only in this browser, so the link works only here.' : '') + '</p>' +
      '<h3>This device</h3><p class="sc-p">' + (i.role === 'owner' ? '<b>You can write.</b> ' + (local ? 'Nothing leaves this device.' : 'This device holds the Owner Key.') : '<b>View only.</b> You can read, turn the pages and look around, but not change anything.') + '</p>' +
      '<p class="sc-note">' + syncLine() + '</p>';
  }
  /* the Owner Key: the owner can show / copy it; a reader can enter it to start writing from this device */
  function setKey() {
    const C = CL(), i = C ? C.info() : null; if (!i || !i.code) return head('Owner key', 'to write from another device') + empty('Open a diary to see its key.');
    if (i.role === 'owner') {
      const k = C.ownerKey() || '', shown = S.showKey ? k : k.replace(/[A-Z0-9]/g, '\u2022');
      return head('Owner key', 'to write from another device') +
        '<p class="sc-p">This key lets another phone or computer write in this diary. On that device open the diary with its code and digits, then enter the key on this page.</p>' +
        (k ? '<div class="cp"><code>' + esc(shown) + '</code><span class="cp-b"><button type="button" class="sc-link" data-a="key-show">' + (S.showKey ? 'hide' : 'show') + '</button><button type="button" class="sc-link" data-a="copy" data-v="key">' + (S.copied === 'key' ? 'copied' : 'copy') + '</button></span></div>' : empty('The key is not stored on this device.')) +
        '<p class="sc-note">Keep it private and keep a copy somewhere safe. Without it, no other device can ever edit this diary.</p>';
    }
    return head('Owner key', 'to write from this device') +
      '<p class="sc-p">You are reading this diary. If you are its owner, enter the Owner Key shown in its Settings on your own device, and this device can write too.</p>' +
      '<label class="ok-in"><span>Owner key</span><input type="text" data-a="key-in" value="' + esc(S.keyDraft) + '" placeholder="XXXX-XXXX-XXXX-\u2026" autocomplete="off" autocapitalize="characters" spellcheck="false"' + (S.keyBusy ? ' disabled' : '') + '></label>' +
      '<div class="sc-btns"><button type="button" class="sc-btn" data-a="key-go"' + (S.keyBusy ? ' disabled' : '') + '>' + (S.keyBusy ? 'Checking\u2026' : 'Unlock writing') + '</button></div>' +
      '<p class="sc-note ok-msg" role="status">' + esc(S.keyMsg || '') + '</p>';
  }

  const R = { 'calendar:0': calMonth, 'calendar:1': calDay, 'calendar:2': () => timeline(0), 'calendar:3': () => timeline(1), 'memories:0': memGallery, 'memories:1': memDetail,
              'bookmarks:0': bookmarks, 'bookmarks:1': favourites, 'mood:0': moodDay, 'mood:1': moodEntries, 'settings:0': setAppearance, 'settings:1': setDiary, 'settings:2': setShare, 'settings:3': setKey };

  /* ---------- mounting, refreshing, events ---------- */
  const mounted = new Map(), wired = new WeakSet();
  function draw(el, key) {
    const sc = [...el.querySelectorAll('.sc-scroll')].map(n => n.scrollTop), f = R[key];
    el.dataset.key = key; el.innerHTML = f ? f() : '';
    el.querySelectorAll('.sc-scroll').forEach((n, i) => { if (sc[i]) n.scrollTop = sc[i]; });
  }
  let raf = 0;
  function refreshAll() { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; mounted.forEach((key, el) => draw(el, key)); }); }

  const WRITES = ['write-day', 'mem-del', 'bm-del', 'fav-del', 'daily', 'entry-mood', 'nums', 'import', 'goto-mood'];
  function copyText(v) {
    const C = CL(); if (!C) return; const t = v === 'code' ? C.code() : v === 'link' ? C.shareLink() : C.ownerKey(); if (!t) return;
    const done = () => { S.copied = v; refreshAll(); setTimeout(() => { if (S.copied === v) { S.copied = ''; refreshAll(); } }, 1600); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(done, () => {}); else { const a = doc.createElement('textarea'); a.value = t; a.style.cssText = 'position:fixed;left:-9999px'; doc.body.appendChild(a); a.select(); try { doc.execCommand('copy'); done(); } catch (e) { /* no */ } a.remove(); }
  }
  async function tryKey() {
    const C = CL(); if (!C || S.keyBusy) return; S.keyBusy = true; S.keyMsg = ''; refreshAll();
    const r = await C.enterOwnerKey(S.keyDraft); S.keyBusy = false;
    S.keyMsg = r.ok ? 'This device can write now.' : ({ format: 'That does not look like an Owner Key.', wrong: 'That key does not belong to this diary.', locked: 'Too many tries. Wait a few minutes.', offline: 'No connection. Try again when you are online.' }[r.error] || 'The key could not be checked. Try again.');
    if (r.ok) S.keyDraft = ''; refreshAll();
  }
  function act(a, t) {
    const ed = E(), d = t.dataset;
    if (WRITES.includes(a) && !can()) return;                                       // view-only: the buttons are gone, and this refuses as well
    switch (a) {
      case 'copy': copyText(d.v); return;
      case 'key-show': S.showKey = !S.showKey; break;
      case 'key-go': tryKey(); return;
      case 'back': if (ed) ed.closeSection(); return;
      case 'open': if (ed && d.p) ed.openPage(d.p); return;
      case 'cal-prev': S.ym = { y: S.ym.m ? S.ym.y : S.ym.y - 1, m: (S.ym.m + 11) % 12 }; break;
      case 'cal-next': S.ym = { y: S.ym.m < 11 ? S.ym.y : S.ym.y + 1, m: (S.ym.m + 1) % 12 }; break;
      case 'today': S.sel = Docs.today(); syncMonth(); break;
      case 'pick': case 'pick-day': S.sel = d.d; syncMonth(); break;
      case 'day-prev': S.sel = addDays(S.sel, -1); syncMonth(); break;
      case 'day-next': S.sel = addDays(S.sel, 1); syncMonth(); break;
      case 'goto-mood': if (ed) ed.openSection('mood'); return;
      case 'write-day': {
        if (!ed) return; let id = Docs.firstBlankPage(); if (!id) { ed.addPage().then(n => { if (n) { Docs.setMeta(n, { date: S.sel }); ed.openPage(n, { edit: true }); } }); return; }
        Docs.setMeta(id, { date: S.sel }); ed.openPage(id, { edit: true }); return;
      }
      case 'mem': S.mem = d.id; break;
      case 'mem-prev': case 'mem-next': { const l = memList(), c = memSel(l), i = l.indexOf(c) + (a === 'mem-next' ? 1 : -1); if (l[i]) S.mem = l[i].id; break; }
      case 'mem-del': { const l = memList(), c = memSel(l), i = l.indexOf(c); S.mem = (l[i + 1] || l[i - 1] || {}).id || null; Docs.removeMemory(d.id); break; }
      case 'bm-del': Docs.removeBookmark(d.id); return;
      case 'fav-del': Docs.setMeta(d.p, { fav: false }); return;
      case 'daily': Docs.setDaily(S.sel, d.m || null); return;
      case 'entry-mood': { const cur = Docs.meta(d.p).mood; Docs.setMeta(d.p, { mood: !d.m || cur === d.m ? null : d.m }); return; }
      case 'theme': { const m = doc.getElementById('mode'); if (m && (d.v === 'night') !== night()) m.click(); return; }
      case 'music': AP.music = !AP.music; saveAudio(); applyMusic(); break;
      case 'sfx': AP.sfx = !AP.sfx; saveAudio(); break;
      case 'nums': Docs.setSetting('pageNumbers', !Docs.getSetting('pageNumbers')); return;
      case 'export': if (window.DiaryBackup) DiaryBackup.exportFile(); return;
      case 'import': if (window.DiaryBackup) DiaryBackup.importFile(); return;
      default: return;
    }
    refreshAll();
  }
  function wire(el) {
    if (wired.has(el)) return; wired.add(el);
    el.addEventListener('click', e => { const t = e.target.closest && e.target.closest('[data-a]'); if (!t || t.disabled || t.dataset.a === 'vol') return; e.preventDefault(); act(t.dataset.a, t); });
    el.addEventListener('input', e => { const t = e.target; if (t && t.dataset && t.dataset.a === 'vol') { AP.volume = +t.value / 100; applyMusic(); } else if (t && t.dataset && t.dataset.a === 'key-in') S.keyDraft = t.value; });
    el.addEventListener('keydown', e => { const t = e.target; if (t && t.dataset && t.dataset.a === 'key-in') { if (e.key === 'Enter') { e.preventDefault(); S.keyDraft = t.value; tryKey(); } e.stopPropagation(); } });
    el.addEventListener('change', e => { const t = e.target; if (t && t.dataset && t.dataset.a === 'vol') { AP.volume = +t.value / 100; saveAudio(); applyMusic(); } });
  }
  const Sections = {
    mount(el, key) { wire(el); mounted.set(el, key); draw(el, key); },
    unmount(el) { mounted.delete(el); el.textContent = ''; delete el.dataset.key; },
    renderInto(el, key) { draw(el, key); },                        // static copy (no events): used for pages that are only being carried on a turning sheet
    refresh: refreshAll, warm, state: S,
    select(date) { if (parse(date)) { S.sel = date; syncMonth(); refreshAll(); } },
    moods: MOODS, glyph, star, moodLabel: moodTitle, fmtShort, fmtLong
  };
  window.DiarySections = Sections;

  Docs.onChange(e => { if (e.type === 'extras' || e.type === 'import') warm(); if (e.type === 'access' || e.type !== 'settings' || e.key === 'pageNumbers') if (mounted.size) refreshAll(); });
  if (CL() && CL().onState) CL().onState(() => { if (mounted.size) refreshAll(); });
  try { new MutationObserver(refreshAll).observe(doc.documentElement, { attributes: true, attributeFilter: ['data-theme'] }); } catch (e) { /* no observer: the Settings page just shows the old state until the next refresh */ }
  if (window.DiaryStore && DiaryStore.ready) DiaryStore.ready.then(() => { warm(); refreshAll(); }); else warm();
})();
