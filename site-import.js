/* Diary of — turn "a website the owner picked" into a bundle the diary can keep: a ZIP file, a folder, or one .html file.

   Nothing has to be configured by hand. From the files themselves it works out:
     * the files, with unsafe or junk entries dropped, and ONE wrapper folder removed (my-site/index.html -> index.html);
     * the entry page: root index.html, else another root .html, else the shallowest index.html / .html; no .html at all -> a clear message;
     * the title: the entry page's <title>, else the ZIP / folder / file name;
     * the preview picture: preview.* , then thumbnail.* , then cover.* (png jpg jpeg webp), then the first image in the bundle;
       a site with no usable picture gets a card drawn on a canvas (its title on warm diary paper);
     * the aspect ratio of that picture (so the page layout is known before the picture loads).
   Used by portal.js ("Upload website"). The pure parts (paths, ZIP, detection) have no DOM dependency and are unit-tested in Node (tools/cloud-tests/import_test.js). */
(() => {
  'use strict';
  const LIMITS = { files: 800, file: 40 * 1024 * 1024, total: 80 * 1024 * 1024 };
  const MIME = {
    html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', map: 'application/json', webmanifest: 'application/manifest+json',
    txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', xml: 'application/xml', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
    avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
    woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject', wasm: 'application/wasm', pdf: 'application/pdf', glb: 'model/gltf-binary', gltf: 'model/gltf+json'
  };
  const extOf = p => { const m = /\.([A-Za-z0-9]+)$/.exec(p); return m ? m[1].toLowerCase() : ''; };
  const mimeOf = p => MIME[extOf(p)] || 'application/octet-stream';
  const JUNK = /(^|\/)(__MACOSX|\.git|\.svn|\.hg|node_modules|\.idea|\.vscode)(\/|$)|(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/i;
  const IMG = /\.(png|jpe?g|webp)$/i;
  const fail = (code, message) => Object.assign(new Error(message), { code });

  /* "a\\b/../c" and friends: only plain relative paths survive (null = unsafe) */
  function cleanPath(p) {
    const out = [];
    for (const seg of String(p == null ? '' : p).replace(/\\/g, '/').split('/')) {
      if (seg === '' || seg === '.') continue;
      if (seg === '..' || /[\u0000-\u001f]/.test(seg)) return null;
      out.push(seg);
    }
    return out.length ? out.join('/') : null;
  }

  /* ---------- ZIP (stored or deflated entries; no encryption, no ZIP64) ---------- */
  async function inflate(raw) {
    if (typeof DecompressionStream === 'undefined') throw fail('zip_unsupported', 'This browser cannot open ZIP files. Pick the website\u2019s folder instead.');
    return new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
  }
  async function readZip(blob) {
    const buf = new Uint8Array(await blob.arrayBuffer()), dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw fail('zip_bad', 'This does not look like a ZIP file.');
    const count = dv.getUint16(eocd + 10, true), cdOff = dv.getUint32(eocd + 16, true);
    if (count === 0xffff || cdOff === 0xffffffff) throw fail('zip_big', 'This ZIP is too large for the browser (ZIP64). Pick the website\u2019s folder instead.');
    const out = []; let p = cdOff, total = 0; const utf8 = new TextDecoder('utf-8'), latin = new TextDecoder('latin1');
    for (let n = 0; n < count; n++) {
      if (p + 46 > buf.length || dv.getUint32(p, true) !== 0x02014b50) throw fail('zip_bad', 'This ZIP file is damaged.');
      const flags = dv.getUint16(p + 8, true), method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
      const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true);
      const nameBytes = buf.subarray(p + 46, p + 46 + nl), name = (flags & 0x800 ? utf8 : latin).decode(nameBytes); p += 46 + nl + el + cl;
      if (name.endsWith('/')) continue;                                                       // a folder entry
      if (flags & 1) throw fail('zip_encrypted', 'This ZIP is password-protected. Remove the password and try again.');
      if (usize > LIMITS.file) throw fail('too_big', '\u201c' + name + '\u201d is larger than ' + (LIMITS.file >> 20) + ' MB.');
      total += usize; if (total > LIMITS.total) throw fail('too_big', 'The website is larger than ' + (LIMITS.total >> 20) + ' MB.');
      if (lo + 30 > buf.length || dv.getUint32(lo, true) !== 0x04034b50) throw fail('zip_bad', 'This ZIP file is damaged.');
      const start = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true), raw = buf.subarray(start, start + csize);
      let bytes;
      if (method === 0) bytes = raw; else if (method === 8) bytes = await inflate(raw); else throw fail('zip_method', 'This ZIP uses a compression the browser cannot read. Re-zip it with the normal setting.');
      if (bytes.length > LIMITS.file) throw fail('too_big', '\u201c' + name + '\u201d is larger than ' + (LIMITS.file >> 20) + ' MB.');
      out.push({ path: name, blob: new Blob([bytes], { type: mimeOf(name) }) });
    }
    return out;
  }

  /* ---------- detection (pure: entries are { path, blob }) ---------- */
  const depth = p => p.split('/').length;
  const bySimple = (a, b) => depth(a.path) - depth(b.path) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  function normalize(entries) {                                                              // -> { files, dropped } with clean paths, no junk, one wrapper folder removed
    let dropped = 0; const seen = new Set(), files = [];
    for (const e of entries) {
      const p = cleanPath(e.path); if (!p || JUNK.test(p)) { dropped++; continue; }
      const key = p.toLowerCase(); if (seen.has(key)) { dropped++; continue; } seen.add(key);
      files.push({ path: p, blob: e.blob });
    }
    while (files.length && files.every(f => f.path.includes('/')) && new Set(files.map(f => f.path.split('/')[0])).size === 1) files.forEach(f => { f.path = f.path.slice(f.path.indexOf('/') + 1); });
    return { files, dropped };
  }
  function pickEntry(files) {
    const html = files.filter(f => /\.html?$/i.test(f.path)).sort(bySimple);
    if (!html.length) return null;
    const root = html.filter(f => depth(f.path) === 1);
    const idx = f => (/(^|\/)index\.html?$/i.test(f.path) ? 0 : 1);
    return root.find(f => /^index\.html$/i.test(f.path)) || root.find(f => /^index\.htm$/i.test(f.path)) || root[0] || html.slice().sort((a, b) => depth(a.path) - depth(b.path) || idx(a) - idx(b))[0];
  }
  const decodeEntities = s => s.replace(/&(amp|lt|gt|quot|apos|nbsp|#39|#x27);/gi, (m, k) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", '#x27': "'" }[k.toLowerCase()])).replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n));
  async function titleOf(entry) {
    const text = new TextDecoder('utf-8').decode(new Uint8Array(await entry.blob.slice(0, 96 * 1024).arrayBuffer()));
    const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text), t = m ? decodeEntities(m[1]).replace(/\s+/g, ' ').trim() : '';
    return t.slice(0, 80);
  }
  const prettyName = n => String(n || '').replace(/\.(zip|html?)$/i, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  /* candidates for the preview picture, best first: preview.* , thumbnail.* , cover.* (any folder, shallowest first), then every other image */
  function previewCandidates(files) {
    const imgs = files.filter(f => IMG.test(f.path)).sort(bySimple), base = f => f.path.split('/').pop().toLowerCase(), out = [];
    for (const name of ['preview', 'thumbnail', 'cover']) imgs.filter(f => base(f).replace(/\.[^.]+$/, '') === name).forEach(f => out.push(f));
    imgs.forEach(f => { if (!out.includes(f)) out.push(f); });
    return out;
  }
  async function detect(entries, sourceName) {                                              // -> { files, entry, title, candidates, dropped } or throws with a user-facing message
    if (!entries.length) throw fail('empty', 'Nothing was selected.');
    const { files, dropped } = normalize(entries);
    if (!files.length) throw fail('empty', 'There are no usable files in that selection.');
    if (files.length > LIMITS.files) throw fail('too_many', 'That website has ' + files.length + ' files; the limit is ' + LIMITS.files + '.');
    let total = 0; for (const f of files) { if (f.blob.size > LIMITS.file) throw fail('too_big', '\u201c' + f.path + '\u201d is larger than ' + (LIMITS.file >> 20) + ' MB.'); total += f.blob.size; }
    if (total > LIMITS.total) throw fail('too_big', 'The website is larger than ' + (LIMITS.total >> 20) + ' MB.');
    const entry = pickEntry(files); if (!entry) throw fail('no_html', 'No .html page was found in that selection, so there is nothing to open. Pick a website folder, a ZIP or an .html file.');
    const title = (await titleOf(entry)) || prettyName(sourceName) || prettyName(entry.path.split('/').pop()) || 'Website';
    return { files, entry, title, candidates: previewCandidates(files), dropped };
  }

  /* ---------- from what the visitor picked ---------- */
  async function entriesFromSelection(list) {                                               // list: FileList / array of File -> { entries, sourceName }
    const files = [...list]; if (!files.length) throw fail('empty', 'Nothing was selected.');
    if (files.length === 1 && /\.zip$/i.test(files[0].name)) return { entries: await readZip(files[0]), sourceName: files[0].name };
    if (files.length === 1 && /\.html?$/i.test(files[0].name) && !files[0].webkitRelativePath) return { entries: [{ path: files[0].name, blob: files[0] }], sourceName: files[0].name };
    const rel = files.map(f => f.webkitRelativePath || f.name), top = rel[0].includes('/') ? rel[0].split('/')[0] : '';
    return { entries: files.map((f, i) => ({ path: rel[i], blob: f })), sourceName: top || files[0].name };
  }

  /* ---------- browser-only: look at the pictures, draw a card when there is none ---------- */
  async function decodeSize(blob) {
    try { const b = await createImageBitmap(blob); const s = { w: b.width, h: b.height }; if (b.close) b.close(); return s.w > 0 && s.h > 0 ? s : null; } catch (e) { return null; }
  }
  const aspectOf = (w, h) => { const r = Math.min(3, Math.max(0.4, w / h)); const g = (a, b) => (b ? g(b, a % b) : a), n = Math.round(r * 100), d = 100, k = g(n, d); return (n / k) + '/' + (d / k); };
  async function makePreviewBlob(title, W, H) {
    W = W || 960; H = H || 600;
    const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d');
    try { await Promise.all([document.fonts.load('italic 600 40px "Cormorant Garamond"'), document.fonts.load('64px "Great Vibes"')]); } catch (e) { /* the fallback fonts are fine */ }
    const g = x.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#fdf7e8'); g.addColorStop(.7, '#f4e7ca'); g.addColorStop(1, '#efdcb8'); x.fillStyle = g; x.fillRect(0, 0, W, H);
    x.strokeStyle = 'rgba(139,107,66,.55)'; x.lineWidth = 3; x.strokeRect(14, 14, W - 28, H - 28); x.strokeStyle = 'rgba(142,42,67,.35)'; x.lineWidth = 1.5; x.strokeRect(30, 30, W - 60, H - 60);
    x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = '#7a3340';
    let size = 96; const maxW = W - 150, words = String(title || 'Website').split(' '); let lines;
    for (;;) {
      x.font = size + 'px "Great Vibes", "Brush Script MT", cursive'; lines = []; let line = '';
      for (const w of words) { const t = line ? line + ' ' + w : w; if (x.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t; }
      lines.push(line);
      if ((lines.length * size * 1.15 <= H * .5 && lines.every(l => x.measureText(l).width <= maxW)) || size <= 34) break; size -= 6;
    }
    const top = H / 2 - ((lines.length - 1) * size * 1.15) / 2 - 18; lines.forEach((l, i) => x.fillText(l, W / 2, top + i * size * 1.15));
    x.font = 'italic 600 30px "Cormorant Garamond", Georgia, serif'; x.fillStyle = '#8b6b42'; x.fillText('a website', W / 2, H - 78);
    return new Promise(ok => c.toBlob(b => ok(b), 'image/png'));
  }
  const newId = () => 'ws_' + Array.from(crypto.getRandomValues(new Uint8Array(12)), b => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');

  /* The whole intake. progress(text) is optional. -> a bundle:
     { id, title, entryPath, previewPath, files:[{ path, type, size, blob }], config:{ aspect, background }, sourceName } */
  async function fromSelection(list, progress) {
    const say = progress || (() => {});
    say('Reading the files\u2026');
    const { entries, sourceName } = await entriesFromSelection(list);
    const d = await detect(entries, sourceName);
    say('Choosing a preview picture\u2026');
    let previewPath = null, size = null;
    for (const c of d.candidates.slice(0, 8)) { size = await decodeSize(c.blob); if (size) { previewPath = c.path; break; } }
    const files = d.files.map(f => ({ path: f.path, type: mimeOf(f.path), size: f.blob.size, blob: f.blob.type === mimeOf(f.path) ? f.blob : new Blob([f.blob], { type: mimeOf(f.path) }) }));
    if (!previewPath) {
      const blob = await makePreviewBlob(d.title); let name = '__diary_preview__.png'; while (files.some(f => f.path === name)) name = '_' + name;
      files.push({ path: name, type: 'image/png', size: blob.size, blob }); previewPath = name; size = { w: 960, h: 600 };
    }
    return { id: newId(), title: d.title, entryPath: d.entry.path, previewPath, files, sourceName, dropped: d.dropped, config: { aspect: aspectOf(size.w, size.h), background: '#fff' } };
  }

  const api = { fromSelection, detect, normalize, pickEntry, previewCandidates, readZip, cleanPath, mimeOf, titleOf, aspectOf, makePreviewBlob, entriesFromSelection, LIMITS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else window.DiarySiteImport = api;
})();
