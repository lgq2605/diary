/* Diary of — the way in: the Diary Code slip on the study-room screen, the first-time setup card, and the bridge between the physical lock and DiaryCloud.

   THE SLIP. Under "Press to Start" a small paper slip in a brass plate (like a nameplate screwed to the desk) asks for the Diary Code. The code is checked as it is typed
   (DiaryCloud.checkExists) and the scene only starts once the diary is known: index.html asks canStart() / nudge() before it starts the entrance. A link such as
   https://…/?code=MY-DIARY or …/#code=MY-DIARY fills the slip in. "Create a new diary" opens the setup card.
   THE SETUP CARD. Same paper as the welcome letter: choose a Diary Code (checked live), set the four digits that will open the lock, then the Owner Key is shown once.
   THE LOCK. index.html calls submit(digits) a moment after the wheels stop turning; it resolves { ok } or { ok:false, locked, retryAfter }. After a success the page
   awaits hydrate() (DiaryCloud puts the diary into the book) before the cover opens.
   The slip and the card sit outside #app, so a click on them never starts the scene. */
(() => {
  'use strict';
  const Cloud = window.DiaryCloud; if (!Cloud) return;
  const doc = document, $ = (s, r) => (r || doc).querySelector(s);
  const h = (tag, cls, html) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const SCREW = '<svg class="es-screw" viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4.6"/><path d="M3.4 8.4 8.6 3.6"/></svg>';

  /* ---------- the slip ---------- */
  const slip = h('div', 'es'); slip.id = 'entry';
  slip.innerHTML = '<div class="es-plate">' + SCREW + SCREW + '<form class="es-paper" autocomplete="off" novalidate>' +
    '<label class="es-l" for="es-code">Diary code</label>' +
    '<input id="es-code" class="es-in" type="text" inputmode="text" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="40" placeholder="your diary\u2019s name" aria-describedby="es-msg">' +
    '<p id="es-msg" class="es-msg" role="status" aria-live="polite"></p>' +
    '<button type="button" class="es-new">Create a new diary</button></form></div>';
  doc.body.appendChild(slip);
  const input = $('#es-code', slip), msg = $('#es-msg', slip), btnNew = $('.es-new', slip), form = $('form', slip);

  let known = null, seq = 0, timer = 0, chosen = '', started = false, lastCode = '';           // known: true | false | null (unknown) | 'wait' | 'setup'
  const say = (text, tone) => { msg.textContent = text || ''; msg.dataset.tone = tone || ''; };
  const fix = () => { const c = Cloud.normCode(input.value); return c; };
  async function look() {
    const code = fix();
    if (code && code === lastCode && (known === true || known === false || known === 'wait')) return;     // already looked: leaving the field must not undo a good answer (the press that follows would be ignored)
    const my = ++seq; known = null; lastCode = code;
    if (!code) { say(''); return; }
    if (!Cloud.validCode(code)) { known = false; say(code.length < 3 ? 'At least 3 letters or numbers.' : 'Use letters, numbers, \u2013 or _ only.', 'warn'); return; }
    known = 'wait'; say('Looking for your diary\u2026', 'soft');
    let ok = null, err = null;
    try { ok = await Cloud.checkExists(code); } catch (e) { err = e; }
    if (my !== seq) return;
    if (err && err.setup) { known = 'setup'; say('The cloud database is not set up yet. See docs/CLOUD_SYNC.md.', 'warn'); return; }
    known = ok;
    if (ok === true) say('Found it. Press anywhere to begin.', 'good');
    else if (ok === false) say('No diary has this code yet.', 'warn');
    else say('Can\u2019t reach the cloud right now. Check your connection.', 'warn');
  }
  input.addEventListener('input', () => { clearTimeout(timer); known = null; lastCode = ''; timer = setTimeout(look, 380); if (!fix()) say(''); });
  input.addEventListener('blur', () => { clearTimeout(timer); look(); });
  form.addEventListener('submit', e => { e.preventDefault(); clearTimeout(timer); look().then(() => { if (known === true) { const app = $('#app'); if (app) app.click(); } else nudge(); }); });

  /* ---------- starting ---------- */
  function nudge() {
    if (known === 'wait') { say('One moment\u2026', 'soft'); return; }
    if (!fix()) say('Type your diary code first, or create a new diary.', 'warn');
    else if (known === null) { look(); }
    slip.classList.remove('nudge'); void slip.offsetWidth; slip.classList.add('nudge'); input.focus();
  }
  const canStart = () => !started && known === true && Cloud.validCode(fix());
  function begin() {                                                              // the visitor pressed to start: the diary to open is the one on the slip
    started = true; chosen = fix(); slip.classList.add('gone'); slip.inert = true; if (doc.activeElement === input) input.blur();
  }

  /* ---------- the lock ---------- */
  let hydrating = null;
  async function submit(digits) {
    const r = await Cloud.unlock(chosen, digits);
    if (r.ok) hydrating = null;
    return r;
  }
  const hydrate = () => (hydrating = hydrating || Cloud.hydrate());

  /* ---------- link prefill ---------- */
  (function prefill() {
    let c = '';
    try { const q = new URLSearchParams(location.search).get('code'); if (q) c = q; } catch (e) { /* none */ }
    if (!c) { const m = /[#&]code=([^&]+)/.exec(location.hash || ''); if (m) { try { c = decodeURIComponent(m[1]); } catch (e) { c = m[1]; } } }
    if (!c) c = Cloud.lastCode();
    if (c) { input.value = Cloud.normCode(c); look(); }
  })();

  /* ---------- the setup card ---------- */
  const card = h('div', 'su'); card.id = 'setup'; card.hidden = true; card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true'); card.setAttribute('aria-labelledby', 'su-title');
  card.innerHTML = '<div class="su-card">' +
    '<div class="su-pane" data-pane="form">' +
      '<h2 id="su-title" class="su-title">A new diary</h2>' +
      '<p class="su-sub">Choose a name for it, and four numbers for its lock.</p>' +
      '<div class="su-field"><label for="su-code">Diary code</label><input id="su-code" class="es-in" type="text" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="40" placeholder="e.g. MY-DIARY" aria-describedby="su-codemsg"><p id="su-codemsg" class="es-msg" role="status" aria-live="polite"></p></div>' +
      '<fieldset class="su-field su-dials"><legend>The lock combination</legend><div class="su-tiles"></div><p class="es-msg su-hint">Four digits, 0 to 9. You will turn the lock\u2019s wheels to these.</p></fieldset>' +
      '<label class="su-check" hidden><input type="checkbox" id="su-keep" checked><span></span></label>' +
      '<p class="su-note" id="su-local" hidden>The cloud is not set up here, so this diary stays on this device.</p>' +
      '<p class="es-msg su-err" id="su-err" role="alert"></p>' +
      '<button type="button" class="w-primary" id="su-create">Create diary</button><button type="button" class="w-secondary" id="su-cancel">Not now</button>' +
    '</div>' +
    '<div class="su-pane" data-pane="key" hidden>' +
      '<h2 class="su-title" id="su-title2">Your Owner Key</h2>' +
      '<p class="su-sub">This key lets you write in the diary from another phone or computer. Anyone with the code and the four digits can read it, but only this key can change it.</p>' +
      '<div class="su-key"><code id="su-keytxt"></code><button type="button" class="su-copy" data-copy="key">Copy</button></div>' +
      '<div class="su-share"><span>Link to share for reading</span><div class="su-key sm"><code id="su-link"></code><button type="button" class="su-copy" data-copy="link">Copy</button></div></div>' +
      '<p class="su-note">It is also kept in Settings, on this device. Write it down or save it somewhere safe: if this browser is cleared and the key is lost, the diary can still be read but never edited again.</p>' +
      '<label class="su-check on"><input type="checkbox" id="su-saved"><span>I have saved my Owner Key</span></label>' +
      '<button type="button" class="w-primary" id="su-done" disabled>Continue to the diary</button>' +
    '</div></div>';
  doc.body.appendChild(card);
  const sc = $('#su-code', card), scMsg = $('#su-codemsg', card), tilesBox = $('.su-tiles', card), errBox = $('#su-err', card), createBtn = $('#su-create', card), keepRow = $('.su-check', card), keep = $('#su-keep', card);
  const tiles = [0, 1, 2, 3].map(i => {
    const t = h('input', 'su-tile'); t.type = 'text'; t.inputMode = 'numeric'; t.maxLength = 1; t.pattern = '[0-9]'; t.autocomplete = 'off'; t.setAttribute('aria-label', 'Digit ' + (i + 1) + ' of 4'); tilesBox.appendChild(t); return t;
  });
  const digits = () => tiles.map(t => t.value).join('');
  tiles.forEach((t, i) => {
    t.addEventListener('input', () => { t.value = t.value.replace(/\D/g, '').slice(-1); if (t.value && tiles[i + 1]) tiles[i + 1].focus(); gate(); });
    t.addEventListener('keydown', e => {
      if (e.key === 'Backspace' && !t.value && tiles[i - 1]) { tiles[i - 1].focus(); tiles[i - 1].value = ''; gate(); }
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); const n = t.value === '' ? 0 : +t.value; t.value = String((n + (e.key === 'ArrowUp' ? 1 : 9)) % 10); gate(); }
      else if (e.key === 'ArrowLeft' && tiles[i - 1]) { e.preventDefault(); tiles[i - 1].focus(); } else if (e.key === 'ArrowRight' && tiles[i + 1]) { e.preventDefault(); tiles[i + 1].focus(); }
    });
    t.addEventListener('paste', e => { const d = (e.clipboardData && e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, 4); if (d.length > 1) { e.preventDefault(); tiles.forEach((x, k) => { x.value = d[k] || ''; }); (tiles[Math.min(d.length, 3)]).focus(); gate(); } });
    t.addEventListener('focus', () => t.select());
  });

  let free = null, fseq = 0, ftimer = 0, busy = false, opener = null;
  const setErr = t => { errBox.textContent = t || ''; };
  function gate() { createBtn.disabled = busy || free !== true || !/^\d{4}$/.test(digits()); }
  async function checkFree() {
    const code = Cloud.normCode(sc.value), my = ++fseq; free = null; gate(); setErr('');
    if (!code) { scMsg.textContent = ''; scMsg.dataset.tone = ''; return; }
    if (!Cloud.validCode(code)) { scMsg.textContent = code.length < 3 ? 'At least 3 letters or numbers.' : 'Use letters, numbers, \u2013 or _ only.'; scMsg.dataset.tone = 'warn'; return; }
    scMsg.textContent = 'Checking\u2026'; scMsg.dataset.tone = 'soft';
    let ex = null, err = null; try { ex = await Cloud.checkExists(code); } catch (e) { err = e; }
    if (my !== fseq) return;
    if (err && err.setup) { scMsg.textContent = 'The cloud database is not set up yet. See docs/CLOUD_SYNC.md.'; scMsg.dataset.tone = 'warn'; return; }
    if (ex === true) { scMsg.textContent = 'That code is taken. Try another.'; scMsg.dataset.tone = 'warn'; }
    else if (ex === false) { free = true; scMsg.textContent = 'Available: ' + code; scMsg.dataset.tone = 'good'; }
    else { scMsg.textContent = 'Can\u2019t reach the cloud to check. Try again in a moment.'; scMsg.dataset.tone = 'warn'; }
    gate();
  }
  sc.addEventListener('input', () => { clearTimeout(ftimer); free = null; gate(); ftimer = setTimeout(checkFree, 380); });
  sc.addEventListener('blur', () => { clearTimeout(ftimer); checkFree(); });

  const pane = n => card.querySelectorAll('.su-pane').forEach(p => { p.hidden = p.dataset.pane !== n; });
  async function openSetup() {
    opener = doc.activeElement; sc.value = ''; tiles.forEach(t => { t.value = ''; }); free = null; busy = false; setErr(''); scMsg.textContent = ''; scMsg.dataset.tone = ''; pane('form'); gate();
    $('#su-local', card).hidden = Cloud.configured;
    keepRow.hidden = true; Cloud.legacyInfo().then(i => { if (i) { keepRow.hidden = false; keep.checked = true; $('span', keepRow).textContent = 'Bring in the ' + i.pages + (i.pages === 1 ? ' page' : ' pages') + ' already written on this device'; } });
    card.hidden = false; slip.inert = true; requestAnimationFrame(() => { card.classList.add('on'); sc.focus(); });
  }
  function closeSetup() { card.classList.remove('on'); setTimeout(() => { card.hidden = true; }, 500); if (!started) slip.inert = false; if (opener && opener.focus) opener.focus(); }
  btnNew.addEventListener('click', openSetup);
  $('#su-cancel', card).addEventListener('click', closeSetup);
  doc.addEventListener('keydown', e => { if (e.key === 'Escape' && !card.hidden && $('[data-pane=form]', card).hidden === false && !busy) { e.preventDefault(); closeSetup(); } });

  createBtn.addEventListener('click', async () => {
    if (createBtn.disabled) return;
    busy = true; gate(); setErr(''); createBtn.textContent = 'Creating\u2026';
    const r = await Cloud.create({ code: sc.value, passcode: digits(), keepEarlier: !keepRow.hidden && keep.checked });
    busy = false; createBtn.textContent = 'Create diary';
    if (!r.ok) {
      setErr(r.error === 'taken' ? 'That code was just taken. Try another.' : r.error === 'offline' ? 'No connection. Try again when you are online.' : r.error === 'setup' ? 'The cloud database is not set up yet. See docs/CLOUD_SYNC.md.' : r.error === 'invalid_code' ? 'That code is not valid.' : 'The diary could not be created. ' + (r.message || ''));
      if (r.error === 'taken') { free = false; checkFree(); } gate(); return;
    }
    $('#su-keytxt', card).textContent = r.ownerKey; $('#su-link', card).textContent = new URL('?code=' + encodeURIComponent(r.code), location.href.split('#')[0].split('?')[0]).toString();
    $('#su-saved', card).checked = false; $('#su-done', card).disabled = true; card.dataset.code = r.code; pane('key'); $('#su-title2', card).focus();
  });
  card.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('[data-copy]'); if (!b) return;
    const txt = $(b.dataset.copy === 'key' ? '#su-keytxt' : '#su-link', card).textContent;
    const ok = () => { b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1600); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(ok, () => legacyCopy(txt) && ok()); else if (legacyCopy(txt)) ok();
  });
  function legacyCopy(t) { const a = h('textarea'); a.value = t; a.style.cssText = 'position:fixed;left:-9999px'; doc.body.appendChild(a); a.select(); let ok = false; try { ok = doc.execCommand('copy'); } catch (e) { /* no */ } a.remove(); return ok; }
  $('#su-saved', card).addEventListener('change', e => { $('#su-done', card).disabled = !e.target.checked; });
  $('#su-done', card).addEventListener('click', () => {
    input.value = card.dataset.code; closeSetup(); look().then(() => { if (known === true) say('Your diary is ready. Press anywhere to begin.', 'good'); });
  });

  window.DiaryEntry = { canStart, nudge, begin, submit, hydrate, get code() { return chosen; }, open: openSetup };
})();
