(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); }, view = $('#view');
  var KEY = 'board.tasks';                                           /* permanent: localStorage */
  var filter = 'all';                                                /* transient: memory only */
  function load() { try { return JSON.parse(localStorage.getItem(KEY) || 'null') || [{ id: 1, t: 'Water the plants', d: false }, { id: 2, t: 'Write one page in the diary', d: false }]; } catch (e) { return []; } }
  function save(a) { localStorage.setItem(KEY, JSON.stringify(a)); }
  var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };

  function list() {
    var a = load().filter(function (x) { return filter === 'all' || (filter === 'open') === !x.d; });
    view.innerHTML = '<div class="row"><span class="pulse" id="pulse"></span><span id="sess">session …</span></div>' +
      '<form id="f" class="row"><input type="text" id="n" placeholder="New task" autocomplete="off"><button>Add</button></form>' +
      '<div class="row"><button class="ghost" data-f="all">All</button><button class="ghost" data-f="open">Open</button><button class="ghost" data-f="done">Done</button><span>filter: <b>' + filter + '</b></span></div>' +
      a.map(function (x) { return '<div class="row' + (x.d ? ' done' : '') + '"><input type="checkbox" data-id="' + x.id + '"' + (x.d ? ' checked' : '') + '><a href="#/task/' + x.id + '">' + esc(x.t) + '</a></div>'; }).join('') +
      '<div class="pad">scroll space</div>';
    $('#f').onsubmit = function (e) { e.preventDefault(); var v = $('#n').value.trim(); if (!v) return; var all = load(); all.push({ id: Date.now(), t: v, d: false }); save(all); list(); };
    view.querySelectorAll('[data-f]').forEach(function (b) { b.onclick = function () { filter = b.getAttribute('data-f'); list(); }; });
    view.querySelectorAll('input[type=checkbox]').forEach(function (c) { c.onchange = function () { var all = load(); all.forEach(function (x) { if (String(x.id) === c.getAttribute('data-id')) x.d = c.checked; }); save(all); list(); }; });
    paintSession();
  }
  function detail(id) { var x = load().filter(function (t) { return String(t.id) === id; })[0]; view.innerHTML = '<p><a href="#/" style="color:#9db4ff">← back</a></p><h2>' + (x ? esc(x.t) : 'Not found') + '</h2><p>Status: ' + (x && x.d ? 'done' : 'open') + '</p>'; }
  function about() { view.innerHTML = '<h2>About</h2><img class="logo" src="images/logo.svg" alt=""><p>A second independent website with a different folder layout (<code>css/</code>, <code>js/</code>, <code>images/</code>) and hash routing.</p>'; }
  function route() {
    var h = location.hash.replace(/^#/, '') || '/', m = h.match(/^\/task\/(.+)$/);
    $('#t-list').className = h === '/' || m ? 'on' : ''; $('#t-about').className = h === '/about' ? 'on' : '';
    if (m) detail(m[1]); else if (h === '/about') about(); else list();
  }
  var info = 'session …';
  function paintSession() { var s = $('#sess'); if (s) s.textContent = info; }
  addEventListener('hashchange', route); route();

  /* optional integration with the Diary (js/diary-portal-client.js): pause the pulse while the diary is showing, and show the session id */
  if (window.DiaryPortalClient) {
    DiaryPortalClient.onSession(function (s) { info = 'diary session ' + String(s.sessionId).slice(-5) + (s.fresh ? ' (fresh)' : ''); paintSession(); });
    DiaryPortalClient.onPause(function () { document.body.classList.add('paused'); });
    DiaryPortalClient.onResume(function () { document.body.classList.remove('paused'); });
  }
})();
