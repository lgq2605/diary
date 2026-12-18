/* Diary of — a small confirmation card in the diary's own style (cream paper, burgundy ink), instead of the browser's confirm().
   DiaryDialog.confirm({ title, body, ok, cancel }) -> Promise<boolean>. Escape, a click outside the card or "Cancel" answer false; the focus starts on the safe button. */
(() => {
  'use strict';
  const doc = document;
  let open = null;
  function confirm(o) {
    if (open) open.finish(false);
    return new Promise(done => {
      const prev = doc.activeElement, wrap = doc.createElement('div');
      wrap.className = 'dd'; wrap.setAttribute('role', 'alertdialog'); wrap.setAttribute('aria-modal', 'true'); wrap.setAttribute('aria-labelledby', 'dd-t'); wrap.setAttribute('aria-describedby', 'dd-b');
      wrap.innerHTML = '<div class="dd-card"><h2 class="dd-t" id="dd-t"></h2><p class="dd-b" id="dd-b"></p><div class="dd-btns"><button type="button" class="dd-no"></button><button type="button" class="dd-yes"></button></div></div>';
      const $ = s => wrap.querySelector(s), no = $('.dd-no'), yes = $('.dd-yes');
      $('.dd-t').textContent = o.title || 'Are you sure?'; $('.dd-b').textContent = o.body || ''; no.textContent = o.cancel || 'Cancel'; yes.textContent = o.ok || 'OK';
      if (o.danger !== false) yes.classList.add('is-danger');
      const finish = v => {
        if (!open || open.wrap !== wrap) return; open = null; doc.removeEventListener('keydown', key, true);
        wrap.classList.remove('on'); setTimeout(() => wrap.remove(), 350); if (prev && prev.focus && doc.contains(prev)) prev.focus({ preventScroll: true }); done(v);
      };
      const key = e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
        else if (e.key === 'Tab') { e.preventDefault(); (doc.activeElement === no ? yes : no).focus(); }
        else if (e.key === 'Enter' && doc.activeElement === yes) { e.preventDefault(); e.stopPropagation(); finish(true); }
        else e.stopPropagation();                                                // nothing underneath (page turning, editor shortcuts) may react while the card is up
      };
      no.addEventListener('click', () => finish(false)); yes.addEventListener('click', () => finish(true));
      wrap.addEventListener('pointerdown', e => { if (e.target === wrap) finish(false); });
      open = { wrap, finish }; doc.body.appendChild(wrap); doc.addEventListener('keydown', key, true);
      requestAnimationFrame(() => { wrap.classList.add('on'); no.focus({ preventScroll: true }); });
    });
  }
  window.DiaryDialog = { confirm, get isOpen() { return !!open; } };
})();
