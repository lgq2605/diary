/* Service worker for "Diary of" — automatic, atomic updates (no version number to bump).

   How it works
   - The app is versioned by a SHA-256 hash of its files. Whenever you publish different files, the hash changes.
   - Pages are always served from ONE complete, consistent cached version (so HTML, scripts and fonts never mix).
   - In the background the worker re-checks the site (conditional requests, bypassing the browser cache),
     downloads a changed version into a separate cache, and only offers it once EVERY file arrived intact.
   - The page then applies it at a safe moment (start screen, app window in the background, or next launch).
     Failed / partial downloads are discarded and the current version keeps working. Offline always works. */
const PREFIX = 'diary-of-';
const META = 'diary-of-meta';                       // tiny cache that records which version is active / staged
/* Website portals: the mini websites a diary's owner uploaded live in IndexedDB (database "diary-of-sites", store "files", key '<diary id>/<site id>/<path>'), not in the app.
   This worker serves them to the portal's iframe under the virtual address  <scope>/__diary_portal__/<diary id>/<site id>/<path>  (see portalFetch): relative addresses inside the
   site (href="love.css", src="image/1.jpg", fetch('data.json')) then work untouched. Nothing of them is ever in the app's own cache. */
const PORTAL_PATH = new URL('./__diary_portal__/', self.location.href).pathname;
const CORE = [
  './', 'index.html', 'manifest.webmanifest', 'pwa.js', 'portal.js', 'portal.css', 'site-import.js', 'desk-physics.js', 'editor.js', 'editor-doc.js', 'diary-store.js', 'supabase-config.js', 'vendor/supabase.js', 'cloud-store.js', 'entry.js', 'entry.css', 'dialog.js', 'editor-page.js', 'editor-toolbar.js', 'book3d.js', 'editor-nav.js', 'sections.js', 'tabs.js', 'editor.css', 'sections.css', 'fonts.css', 'vendor/tiptap.js', 'three.min.js',
  'fonts/cormorant-garamond-latin-600-italic.woff2', 'fonts/great-vibes-latin-400-normal.woff2',
  'fonts/cormorant-garamond-latin-wght-italic.woff2', 'fonts/cormorant-garamond-latin-wght-normal.woff2', 'fonts/cormorant-garamond-vietnamese-wght-italic.woff2', 'fonts/cormorant-garamond-vietnamese-wght-normal.woff2', 'fonts/dancing-script-latin-wght-normal.woff2', 'fonts/dancing-script-vietnamese-wght-normal.woff2', 'fonts/eb-garamond-latin-wght-italic.woff2', 'fonts/eb-garamond-latin-wght-normal.woff2', 'fonts/eb-garamond-vietnamese-wght-italic.woff2', 'fonts/eb-garamond-vietnamese-wght-normal.woff2', 'fonts/great-vibes-vietnamese-400-normal.woff2', 'fonts/nunito-latin-wght-normal.woff2', 'fonts/nunito-vietnamese-wght-normal.woff2', 'fonts/patrick-hand-latin-400-normal.woff2', 'fonts/patrick-hand-vietnamese-400-normal.woff2',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-192.png', 'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png', 'icons/favicon-32.png', 'icons/favicon-16.png'
];
const THROTTLE = 5 * 60 * 1000;                     // background checks at most every 5 min (explicit CHECK ignores this)
let lastCheck = 0, checking = null;

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const sha = async data => hex(await crypto.subtle.digest('SHA-256', data));
const META_URL = new URL('./__meta', self.location.href).href;

async function getMeta() {
  const r = await (await caches.open(META)).match(META_URL);
  return r ? r.json() : {};
}
async function setMeta(m) {
  await (await caches.open(META)).put(META_URL, new Response(JSON.stringify(m), { headers: { 'Content-Type': 'application/json' } }));
}
async function cleanup() {                          // keep only the active + staged versions
  const m = await getMeta(), keep = new Set([META, m.active && m.active.name, m.pending && m.pending.name]);
  for (const k of await caches.keys()) if (k.startsWith(PREFIX) && !keep.has(k)) await caches.delete(k);
}
async function broadcast(msg) {
  for (const c of await self.clients.matchAll({ includeUncontrolled: true, type: 'window' })) c.postMessage(msg);
}

/* Download every core file fresh (revalidating with the server). Throws if anything is missing -> nothing is staged. */
async function fetchAll() {
  const files = [];
  for (const u of CORE) {
    const res = await fetch(new Request(u, { cache: 'no-cache' }));
    if (!res || !res.ok) throw new Error('Could not fetch ' + u);
    files.push({ u, res, hash: await sha(await res.clone().arrayBuffer()) });
  }
  const hash = (await sha(new TextEncoder().encode(files.map(f => f.u + ':' + f.hash).join('|')))).slice(0, 16);
  return { files, hash };
}
async function stage({ files, hash }) {             // write a COMPLETE cache for this version, or leave nothing behind
  const name = PREFIX + hash;
  await caches.delete(name);
  try {
    const c = await caches.open(name);
    for (const f of files) await c.put(new Request(f.u), f.res.clone());
  } catch (e) { await caches.delete(name); throw e; }
  return { name, hash };
}

function check(force) {
  const now = Date.now();
  if (checking) return checking;
  if (!force && now - lastCheck < THROTTLE) return Promise.resolve();
  lastCheck = now;
  checking = (async () => {
    try {
      const fresh = await fetchAll(), m = await getMeta();
      if (!m.active) { m.active = await stage(fresh); await setMeta(m); await cleanup(); return; }          // first install
      if (m.active.hash === fresh.hash) {                                                                 // nothing new
        if (m.pending) { m.pending = null; await setMeta(m); await cleanup(); }
        return;
      }
      if (m.pending && m.pending.hash === fresh.hash) { await broadcast({ type: 'UPDATE_READY' }); return; } // already staged
      m.pending = await stage(fresh); await setMeta(m); await cleanup();
      await broadcast({ type: 'UPDATE_READY' });
    } catch (e) { /* offline or partial download: keep the current version and try again later */ }
    finally { checking = null; }
  })();
  return checking;
}
async function apply() {                            // switch to the staged version (instant; it is already complete)
  const m = await getMeta();
  if (!m.pending) return false;
  m.active = m.pending; m.pending = null;
  await setMeta(m); await cleanup();
  return true;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    await check(true);
    const m = await getMeta();
    if (!m.active) throw new Error('Pre-cache incomplete');   // fail the install so the browser retries later
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', event => { event.waitUntil(Promise.all([self.clients.claim(), cleanup(), caches.delete('portal-websites')])); });   // (portal-websites: the runtime cache of the old static Websites/ folder)

self.addEventListener('message', event => {
  const type = event.data && event.data.type, src = event.source;
  event.waitUntil((async () => {
    if (type === 'HELLO') {
      const m = await getMeta();
      if (src) src.postMessage({ type: m.pending ? 'UPDATE_READY' : 'UP_TO_DATE' });
      await check(false);
    } else if (type === 'CHECK') await check(true);
    else if (type === 'APPLY') await broadcast({ type: (await apply()) ? 'APPLIED' : 'UP_TO_DATE' });
  })());
});

/* An uploaded website's file, straight from IndexedDB, with its own content type (and Range support for audio / video). The answer carries X-Diary-Portal so the page can tell
   this worker from a plain 404 of the host (an older worker, or none, would not answer like this). A missing file is a real 404: the page downloads a site's files BEFORE it opens it. */
function openFilesDb() {
  return new Promise((ok, no) => {
    const r = indexedDB.open('diary-of-sites', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('files', { keyPath: 'key' }); };
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
}
const getFile = (db, key) => new Promise((ok, no) => { const q = db.transaction('files').objectStore('files').get(key); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
const PORTAL_HEADERS = { 'X-Diary-Portal': '1', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
async function portalFetch(req, url) {
  const parts = url.pathname.slice(PORTAL_PATH.length).split('/'), d = parts[0], s = parts[1];
  let path; try { path = parts.slice(2).map(decodeURIComponent).join('/'); } catch (e) { return new Response('Bad address', { status: 400, headers: PORTAL_HEADERS }); }
  if (!d || !s) return new Response('Not found', { status: 404, headers: PORTAL_HEADERS });
  let rec;
  try { const db = await openFilesDb(); rec = await getFile(db, d + '/' + s + '/' + path); if (!rec && (path === '' || path.endsWith('/'))) rec = await getFile(db, d + '/' + s + '/' + path + 'index.html'); db.close(); }
  catch (e) { return new Response('Storage unavailable', { status: 503, headers: PORTAL_HEADERS }); }
  if (!rec) return new Response('Not found', { status: 404, headers: PORTAL_HEADERS });
  const type = rec.type || 'application/octet-stream', size = rec.blob.size, range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
  if (range && size) {
    let a = range[1] === '' ? Math.max(0, size - +range[2]) : +range[1], z = range[1] === '' || range[2] === '' ? size - 1 : Math.min(+range[2], size - 1);
    if (a > z || a >= size) return new Response(null, { status: 416, headers: Object.assign({ 'Content-Range': 'bytes */' + size }, PORTAL_HEADERS) });
    return new Response(rec.blob.slice(a, z + 1, type), { status: 206, headers: Object.assign({ 'Content-Type': type, 'Content-Range': 'bytes ' + a + '-' + z + '/' + size, 'Accept-Ranges': 'bytes' }, PORTAL_HEADERS) });
  }
  return new Response(rec.blob, { status: 200, headers: Object.assign({ 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' }, PORTAL_HEADERS) });
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;                // never touch other sites
  if (url.pathname.startsWith(PORTAL_PATH)) { event.respondWith(portalFetch(req, url)); return; }     // an uploaded website's file (also its navigations: they must never get the diary's index.html)
  const nav = req.mode === 'navigate';
  if (nav) event.waitUntil(check(false));                         // every launch quietly looks for a new version
  event.respondWith((async () => {
    let m = await getMeta();
    if (nav && m.pending && (await self.clients.matchAll({ type: 'window' })).length === 0) { await apply(); m = await getMeta(); }   // fresh launch: adopt the staged update first
    const cache = m.active ? await caches.open(m.active.name) : null;
    const hit = cache && await cache.match(nav ? './index.html' : req, { ignoreSearch: true });
    return hit || fetch(req);
  })());
});
