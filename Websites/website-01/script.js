(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  /* transient, in-memory state */
  var stamps = 0;
  $('stamp').addEventListener('click', function () { $('stamps').textContent = ++stamps; });
  /* transient state kept in sessionStorage (key prefix "w1:" is listed in the registry, so the diary clears it on every fresh load) */
  var visits = +(sessionStorage.getItem('w1:pages') || 0) + 1; sessionStorage.setItem('w1:pages', visits);
  $('session').textContent = 'Pages opened in this session: ' + visits;
  /* the cards */
  var texts = ['Wish you were here.', 'The sea was louder than expected.', 'Found a bakery that opens at four a.m.', 'Rain all week; no regrets.', 'Climbed the hill. Waved at nobody.', 'Home soon. Keep the lamp on.'];
  $('list').innerHTML = texts.map(function (t, i) { return '<div class="card"><b>Card ' + (i + 1) + '</b><br>' + t + '</div>'; }).join('');
  /* permanent data: localStorage */
  var KEY = 'postcards.notes';
  function load() { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) { return []; } }
  function draw() { $('notes').innerHTML = load().map(function (n) { return '<li><b>' + esc(n.name) + ':</b> ' + esc(n.msg) + '</li>'; }).join(''); }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  $('form').addEventListener('submit', function (e) {
    e.preventDefault();
    var n = { name: $('name').value.trim() || 'Anonymous', msg: $('msg').value.trim() }; if (!n.msg) return;
    var all = load(); all.push(n); localStorage.setItem(KEY, JSON.stringify(all)); $('msg').value = ''; draw();
  });
  draw();
})();
