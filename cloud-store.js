/* Diary of — Diary Codes, roles (owner / viewer) and cloud sync. Nothing here draws anything and nothing here touches the 3D scene.

   WHO USES WHAT
     entry.js        asks DiaryCloud to check a code, create a diary and verify the combination that was spun on the lock.
     index.html      calls DiaryEntry (entry.js) from the lock; once the lock opens it waits for DiaryCloud.hydrate() before the cover opens.
     diary-store.js  the IndexedDB cache of one diary (this file hands it the merged data through DiaryStore.attach()).
     editor-doc.js   DiaryDocs.setReadOnly(): the one switch that makes the whole diary view-only for a viewer.

   MODES
     cloud  Supabase is configured (supabase-config.js): Postgres + Storage, reached only through the RPC functions of supabase-schema.sql.
     local  nothing configured (or the library did not load): the same Diary Code / passcode / Owner Key flow, kept in this browser only. The diary then
            lives in IndexedDB exactly as before and nothing is ever sent anywhere.

   SECRETS. The passcode and the Owner Key are never sent. The browser sends SHA-256 hashes salted with the Diary Code (so equal passcodes of two diaries
   look different); the server hashes them once more before storing or comparing (supabase-schema.sql).
     passcode hash   sha256('diary-of:pass:'  + CODE + ':' + 4 digits)
     owner key hash  sha256('diary-of:owner:' + CODE + ':' + KEY without dashes)
   The Owner Key is kept in this browser (localStorage 'diary-owner:<CODE>'): its presence is what makes a browser an owner.

   SYNC (owner only). Every change is first saved to IndexedDB (diary-store.js, as before). Cloud-store keeps an OUTBOX of what still has to reach the cloud
   (also stored in IndexedDB, so a closed tab or being offline loses nothing), and uploads it in the background: pages (last write wins per page, by the time of
   the edit), photos (file to the Storage bucket, then its row), moods, settings, page order and removals. A viewer never writes: DiaryDocs refuses, and every
   write helper below refuses as well (assertOwner), before the server's own check ever runs. */
(() => {
  'use strict';
  const Docs = window.DiaryDocs; if (!Docs) return;
  const CFG = window.DIARY_SUPABASE || {}, BUCKET = 'diary-media', SITES_BUCKET = 'diary-sites', COVER = Docs.COVER_ID;
  const CODE_RE = /^[A-Z0-9][A-Z0-9_-]{2,31}$/;

  /* ---------- small helpers ---------- */
  const LS = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } },
    json(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }
  };
  const bytes = s => new TextEncoder().encode(s);
  const hex = u8 => [...u8].map(b => b.toString(16).padStart(2, '0')).join('');
  /* SHA-256: the browser's own (needs https or localhost); a small plain implementation when it is not available (e.g. a phone opening http://192.168.x.x) */
  function sha256Fallback(msg) {
    const K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
    const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19], len = msg.length, n = ((len + 9 + 63) >> 6) << 6, m = new Uint8Array(n);
    m.set(msg); m[len] = 0x80; const dv = new DataView(m.buffer); dv.setUint32(n - 8, Math.floor(len / 0x20000000)); dv.setUint32(n - 4, (len << 3) >>> 0);
    const w = new Uint32Array(64), rr = (x, k) => (x >>> k) | (x << (32 - k));
    for (let o = 0; o < n; o += 64) {
      for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + i * 4);
      for (let i = 16; i < 64; i++) { const a = rr(w[i - 15], 7) ^ rr(w[i - 15], 18) ^ (w[i - 15] >>> 3), b = rr(w[i - 2], 17) ^ rr(w[i - 2], 19) ^ (w[i - 2] >>> 10); w[i] = (w[i - 16] + a + w[i - 7] + b) | 0; }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const t1 = (h + (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0, t2 = ((rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0; H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }
    return H.map(x => (x >>> 0).toString(16).padStart(8, '0')).join('');
  }
  async function sha256(str) {
    if (window.crypto && crypto.subtle && crypto.subtle.digest) return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes(str))));
    return sha256Fallback(bytes(str));
  }
  /* Diary Codes: ASCII letters, digits, - and _ (3 to 32 characters). Typed spaces become dashes and accents are dropped, so "Gia Quân" -> GIA-QUAN. */
  function normCode(s) {
    let t = String(s == null ? '' : s).trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toUpperCase().replace(/\s+/g, '-').replace(/-{2,}/g, '-');
    return t;
  }
  const validCode = c => CODE_RE.test(c);
  const normKey = s => String(s == null ? '' : s).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';                           // 32 letters and digits without the look-alikes 0 O 1 I
  function newOwnerKey() {                                                    // 160 random bits, shown as XXXX-XXXX-... (8 groups of 4)
    const b = new Uint8Array(32); crypto.getRandomValues(b);
    const s = [...b].map(x => ALPHA[x & 31]).join(''); return s.match(/.{4}/g).join('-');
  }
  const passHashOf = (code, digits) => sha256('diary-of:pass:' + code + ':' + digits);
  const ownerHashOf = (code, key) => sha256('diary-of:owner:' + code + ':' + normKey(key));
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3) | 8).toString(16); }));
  const OWNER_K = c => 'diary-owner:' + c, KNOWN_K = c => 'diary-known:' + c, LOCAL_K = c => 'diary-local:' + c, LAST_K = 'diary-last-code';
  const clone = o => JSON.parse(JSON.stringify(o));

  /* ---------- the two backends ---------- */
  let sb = null;
  if (CFG.url && CFG.anonKey && window.supabase && window.supabase.createClient) {
    try { sb = window.supabase.createClient(CFG.url, CFG.anonKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }); }
    catch (e) { console.warn('Diary cloud: Supabase could not start, the diary stays on this device.', e); }
  } else if (CFG.url && CFG.anonKey) console.warn('Diary cloud: vendor/supabase.js did not load, the diary stays on this device.');
  const configured = !!sb;

  function wrapErr(error) {
    const e = new Error(error.message || 'Request failed'); e.code = error.code || ''; e.status = error.status; e.details = error.details; e.net = !error.code && /fetch|network|load failed|timed? ?out/i.test(error.message || '');
    if (/PGRST20[0-9]|Could not find the function|schema cache/i.test((error.code || '') + ' ' + (error.message || ''))) { e.setup = true; e.message = 'The cloud database is not set up yet (run supabase-schema.sql).'; }
    if (e.code === '42501' || /not_owner/.test(error.message || '')) e.notOwner = true;
    return e;
  }
  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(Object.assign(new Error('Request timed out'), { net: true })), ms))]);
  async function rpc(fn, args, ms) {
    let r; try { r = await withTimeout(sb.rpc(fn, args), ms || 20000); } catch (e) { if (e && e.net) throw e; const w = new Error(e && e.message || 'Network error'); w.net = true; throw w; }
    if (r.error) throw wrapErr(r.error);
    return r.data;
  }
  const Remote = {
    kind: 'cloud',
    async exists(code) { return !!(await rpc('check_diary_exists', { p_code: code })).exists; },
    create: (code, pHash, oHash) => rpc('create_diary', { p_code: code, p_passcode_hash: pHash, p_owner_token_hash: oHash }),
    unlock: (code, pHash, oHash) => rpc('unlock_diary', { p_code: code, p_passcode_hash: pHash, p_owner_token_hash: oHash || null }, 60000)
  };
  const Local = {                                                             // the same contract, kept in this browser: for a device with no cloud configured
    kind: 'local',
    async exists(code) { return !!LS.json(LOCAL_K(code)); },
    async create(code, pHash, oHash) {
      if (LS.json(LOCAL_K(code))) return { created: false, error: 'taken' };
      const id = uuid(); if (!LS.set(LOCAL_K(code), JSON.stringify({ id, p: pHash, o: oHash }))) return { created: false, error: 'storage' };
      return { created: true, diary_id: id, diary_code: code };
    },
    async unlock(code, pHash, oHash) {
      const r = LS.json(LOCAL_K(code)); if (!r || r.p !== pHash) return { unlocked: false };
      return { unlocked: true, role: oHash && oHash === r.o ? 'owner' : 'viewer', diary_id: r.id, diary_code: code, settings: null, pages: null, photos: null, daily_moods: null };
    }
  };
  const B = configured ? Remote : Local;

  /* ---------- session ---------- */
  let S = null;                                                               // the diary that was unlocked in this page load
  const roleSubs = new Set();
  function setRole(role) {
    S.role = role; Docs.setReadOnly(role !== 'owner');
    document.documentElement.dataset.role = role; roleSubs.forEach(fn => { try { fn(role); } catch (e) { console.error(e); } });
  }
  const isOwner = () => !!S && S.role === 'owner';
  function assertOwner() { if (!isOwner()) { const e = new Error('This diary is view-only'); e.viewOnly = true; throw e; } }

  /* ---------- public flow: check / create / unlock ---------- */
  async function checkExists(raw) {                                           // true | false | null (null = could not find out: offline)
    const code = normCode(raw); if (!validCode(code)) return false;
    try { return await B.exists(code); }
    catch (e) { if (e.setup) throw e; return LS.json(KNOWN_K(code)) ? true : null; }
  }
  async function create(o) {
    const code = normCode(o.code), pass = String(o.passcode || '');
    if (!validCode(code)) return { ok: false, error: 'invalid_code' };
    if (!/^\d{4}$/.test(pass)) return { ok: false, error: 'invalid_passcode' };
    const key = newOwnerKey(), [ph, oh] = await Promise.all([passHashOf(code, pass), ownerHashOf(code, key)]);
    let r; try { r = await B.create(code, ph, oh); } catch (e) { return { ok: false, error: e.setup ? 'setup' : e.net ? 'offline' : 'failed', message: e.message }; }
    if (!r || !r.created) return { ok: false, error: (r && r.error) || 'failed' };
    LS.set(OWNER_K(code), key); LS.set(LAST_K, code);
    if (o.keepEarlier) LS.set('diary-seed-legacy:' + code, '1');
    return { ok: true, code, ownerKey: key, diaryId: r.diary_id };
  }
  /* verify the combination spun on the lock. Does not touch the book yet: hydrate() does, once the lock has opened. */
  async function unlock(raw, digits) {
    const code = normCode(raw); if (!validCode(code) || !/^\d{4}$/.test(digits)) return { ok: false };
    const ph = await passHashOf(code, digits), key = LS.get(OWNER_K(code)), oh = key ? await ownerHashOf(code, key) : null;
    let r;
    try { r = await B.unlock(code, ph, oh); }
    catch (e) {
      const known = LS.json(KNOWN_K(code));                                    // offline: a diary this device has opened before can be opened again from its cache
      if (e.net && known && known.p === await sha256('diary-of:offline:' + ph)) {
        S = { code, passHash: ph, ownerKey: key || null, ownerHash: oh, diaryId: known.id, backend: B.kind, payload: null, offline: true, role: null };
        return { ok: true, role: key ? 'owner' : 'viewer', offline: true };
      }
      return { ok: false, error: e.setup ? 'setup' : e.net ? 'offline' : 'failed', message: e.message };
    }
    if (!r || !r.unlocked) return { ok: false, locked: !!(r && r.locked), retryAfter: (r && r.retry_after) || 0 };
    LS.set(KNOWN_K(code), JSON.stringify({ id: r.diary_id, p: await sha256('diary-of:offline:' + ph) })); LS.set(LAST_K, code);
    S = { code, passHash: ph, ownerKey: key || null, ownerHash: oh, diaryId: r.diary_id, backend: B.kind, payload: B.kind === 'cloud' ? r : null, offline: false, role: null };
    return { ok: true, role: r.role };
  }
  const roleAfterUnlock = async () => S.payload ? S.payload.role : (S.ownerKey ? 'owner' : 'viewer');

  /* ---------- cloud rows <-> the diary's own data ---------- */
  const SETTING_KEYS = ['pageNumbers'];
  function rowsToData(P) {
    const recs = new Map(), order = [], bm = new Set();
    (P.pages || []).slice().sort((a, b) => a.page_order - b.page_order).forEach(r => {
      const id = r.id; if (id !== COVER) { order.push(id); if (r.is_bookmarked) bm.add(id); }
      const hasDoc = r.content && typeof r.content === 'object', hasMeta = r.entry_date || r.entry_mood || r.is_favorited;
      if (!hasDoc && !hasMeta) return;
      const rec = { id, kind: 'text', doc: hasDoc ? r.content : Docs.emptyDoc(), updatedAt: +r.updated_at || 0 };
      if (r.entry_date) rec.date = String(r.entry_date).slice(0, 10);
      if (r.entry_mood) rec.mood = r.entry_mood;
      if (r.is_favorited) rec.fav = true;
      if (r.mode && r.mode !== 'traditional') rec.mode = r.mode;
      if (r.scrapbook_layout) rec.scrapbookLayout = r.scrapbook_layout;
      recs.set(id, rec);
    });
    const daily = {}; (P.daily_moods || []).forEach(m => { daily[String(m.mood_date).slice(0, 10)] = m.mood; });
    const photos = new Map((P.photos || []).map(f => [f.asset_id, f]));
    const memories = (P.photos || []).filter(f => f.is_memory && f.page_id).map(f => ({ id: 'mem_' + f.asset_id, assetId: f.asset_id, pageId: f.page_id, date: (recs.get(f.page_id) || {}).date || null, createdAt: +f.created_at || 0 }));
    const settings = {}; SETTING_KEYS.forEach(k => { if (P.settings && k in P.settings) settings[k] = P.settings[k]; });
    return { recs, order, bm, daily, photos, memories, settings, ids: new Set((P.pages || []).map(r => r.id)) };
  }
  /* The outbox. `pending_deletes` is the queue of things that were deleted here and still have to be deleted in the cloud:
       { entity_type: 'page' | 'photo' | 'daily_mood' | 'website', entity_id, storage_path, diary_id, at }   (a website also carries storage_paths: every file to remove from the bucket)
     It is saved with the rest of the outbox in IndexedDB, so a delete made offline (or one that failed) is retried on reconnect and at the next unlock, and the item can not come back. */
  const newOutbox = () => ({ v: 2, pages: {}, daily: {}, photos: {}, websites: {}, pending_deletes: [], settings: false, order: false, seed: false });
  const isDel = (ob, type, id) => ob.pending_deletes.some(d => d.entity_type === type && d.entity_id === id);
  const delIds = (ob, type) => ob.pending_deletes.filter(d => d.entity_type === type).map(d => d.entity_id);
  function addDel(ob, type, id, path) { if (isDel(ob, type, id)) return false; ob.pending_deletes.push({ entity_type: type, entity_id: id, storage_path: path || null, diary_id: S ? S.diaryId : null, at: Date.now() }); return true; }
  const dropDel = (ob, type, id) => { ob.pending_deletes = ob.pending_deletes.filter(d => !(d.entity_type === type && d.entity_id === id)); };
  function readOutbox(o) {
    const b = newOutbox(); if (!o || (o.v !== 1 && o.v !== 2)) return b;
    Object.keys(b).forEach(k => { if (o[k] !== undefined && k !== 'v') b[k] = o[k]; });
    if (o.v === 1) {                                                                       // the first version kept three separate lists
      (o.removed || []).forEach(id => addDel(b, 'page', id)); Object.keys(o.photoDeletes || {}).forEach(id => addDel(b, 'photo', id));
      Object.keys(b.daily).forEach(d => { if (!b.daily[d]) { delete b.daily[d]; addDel(b, 'daily_mood', d); } });
    }
    return b;
  }

  /* The merge. A viewer simply takes the cloud copy. An owner keeps what is still waiting in the outbox (it is newer than the cloud by definition),
     takes the cloud copy of everything else, and queues local pages the cloud does not know (made offline, or an earlier diary moved in). */
  function merge(local, P, ob, owner) {
    const C = rowsToData(P);
    const take = () => ({
      data: { schema: Docs.SCHEMA, order: C.order, settings: C.settings, pages: [...C.recs.values()],
              extras: { dailyMood: C.daily, bookmarks: C.order.filter(id => C.bm.has(id)).map(id => ({ id: 'bm_' + id, pageId: id, createdAt: (C.recs.get(id) || {}).updatedAt || 0 })), memories: C.memories } },
      persist: true
    });
    if (owner && !P.pages.length) { ob.seed = true; ob.order = true; return null; }   // a brand-new diary: this device's own (blank or moved-in) book is the first copy, everything goes up
    if (!owner || !local) return take();
    const L = new Map((local.pages || []).map(r => [r.id, r])), removed = new Set(delIds(ob, 'page')), pages = [], keptPending = new Set();
    const ids = new Set([...C.recs.keys(), ...L.keys()]);
    for (const id of ids) {
      if (removed.has(id)) continue;
      const c = C.recs.get(id), l = L.get(id), at = ob.pages[id];
      if (c && !l) { if (id === COVER || C.ids.has(id)) pages.push(c); continue; }
      if (!c && l) { if (id === COVER || local.order.includes(id)) { pages.push(l); keptPending.add(id); if (at === undefined) ob.pages[id] = l.updatedAt || Date.now(); } continue; }
      if (at !== undefined && at >= c.updatedAt) { pages.push(l); keptPending.add(id); }
      else if ((l.updatedAt || 0) > c.updatedAt) { pages.push(l); keptPending.add(id); ob.pages[id] = l.updatedAt; }
      else { pages.push(c); delete ob.pages[id]; }
    }
    let order;
    if (ob.order || ob.seed) order = local.order.filter(id => !removed.has(id)).concat(C.order.filter(id => !local.order.includes(id) && !removed.has(id)));
    else order = C.order.filter(id => !removed.has(id)).concat(local.order.filter(id => !C.ids.has(id) && !removed.has(id)));
    order.forEach(id => { if (!C.ids.has(id) && !ob.pages[id]) ob.pages[id] = Date.now(); });         // a blank page made offline still needs a row
    if (order.some(id => !C.ids.has(id))) ob.order = true;
    const lx = local.extras || {}, ldm = lx.dailyMood || {}, daily = Object.assign({}, C.daily);
    Object.keys(ob.daily).forEach(d => { daily[d] = ldm[d] || ob.daily[d]; });
    delIds(ob, 'daily_mood').forEach(d => { delete daily[d]; });                       // a mood deleted here stays deleted
    const lbm = new Set((lx.bookmarks || []).map(b => b.pageId)), lbmObj = new Map((lx.bookmarks || []).map(b => [b.pageId, b]));
    const bookmarks = order.filter(id => (keptPending.has(id) && ob.pages[id] !== undefined ? lbm.has(id) : C.bm.has(id))).map(id => lbmObj.get(id) || { id: 'bm_' + id, pageId: id, createdAt: Date.now() });
    const mem = [], seen = new Set(), key = m => m.assetId + '|' + m.pageId;
    C.memories.forEach(m => { if (!ob.photos[m.assetId] && !isDel(ob, 'photo', m.assetId) && !seen.has(key(m))) { seen.add(key(m)); mem.push(m); } });
    (lx.memories || []).forEach(m => { if ((ob.photos[m.assetId] || !C.photos.has(m.assetId)) && !seen.has(key(m))) { seen.add(key(m)); mem.push(m); if (!C.photos.has(m.assetId)) ob.photos[m.assetId] = ob.photos[m.assetId] || Date.now(); } });
    const settings = Object.assign({}, C.settings, ob.settings ? local.settings : {});
    return { data: { schema: Docs.SCHEMA, order, settings, pages, extras: { dailyMood: daily, bookmarks, memories: mem } }, persist: true };
  }

  /* ---------- hydrate: put the diary into the book (after the lock has opened) ---------- */
  let hydrating = null, engine = null;
  function hydrate() {
    if (!S) return Promise.reject(new Error('Not unlocked'));
    if (hydrating) return hydrating;
    hydrating = (async () => {
      const role = await roleAfterUnlock(); setRole(role);
      const seed = !!LS.get('diary-seed-legacy:' + S.code);
      S.ob = newOutbox();
      await DiaryStore.attach({
        dbName: DiaryStore.dbNameFor(S.code), seed,
        merge: async (local, io) => {
          S.ob = readOutbox(role === 'owner' ? await io.get('outbox') : null);
          if (!S.payload) return null;                                                  // offline / local-only: the cache is the diary
          const r = merge(local, S.payload, S.ob, role === 'owner');
          S.synced = true; return r;
        }
      });
      if (seed) LS.del('diary-seed-legacy:' + S.code);
      if (S.payload) registerPayload(S.payload);
      await loadSites();
      if (role === 'owner' && S.backend === 'cloud') startEngine();
      if (role === 'owner' && S.backend === 'local') DiaryStore.setSweepHook(null);
    })();
    return hydrating;
  }
  /* The diary's uploaded websites: the cloud's list (this diary only: it came with the unlock) wins, except what is still waiting in the outbox here. Handed to the portals. */
  const siteFromRow = w => ({ id: w.site_id, title: w.title, entryPath: w.entry_path, pageId: w.page_id, createdAt: +w.created_at || 0, manifest: w.manifest || [], config: w.config || {},
    previewPath: ((w.manifest || []).find(m => m.storage_path === w.preview_storage_path) || {}).path || null });
  const siteToRow = r => ({ site_id: r.id, page_id: r.pageId || null, title: r.title, entry_path: r.entryPath, preview_storage_path: ((r.manifest || []).find(m => m.path === r.previewPath) || {}).storage_path || null,
    manifest: r.manifest, config: r.config || {}, created_at: r.createdAt || Date.now() });
  async function loadSites() {
    let local = []; try { local = await DiaryStore.sites.list(); } catch (e) { /* none */ }
    let list = local;
    if (S.payload && S.payload.websites) {
      const gone = new Set(delIds(S.ob, 'website')), pend = S.ob.websites || {}, byId = new Map((S.payload.websites || []).map(siteFromRow).filter(x => !gone.has(x.id)).map(x => [x.id, x]));
      local.forEach(l => { if (pend[l.id] !== undefined && !gone.has(l.id)) byId.set(l.id, l); });      // an upload that has not reached the cloud yet
      list = [...byId.values()];
      await DiaryStore.sites.replaceAll(list);
      for (const l of local) if (!byId.has(l.id)) { try { await DiaryStore.siteFiles.removeSite(S.diaryId, l.id); } catch (e) { /* the files of a site deleted elsewhere */ } }
      S.siteDone = new Set(); (S.payload.websites || []).forEach(w => (w.manifest || []).forEach(m => S.siteDone.add(m.storage_path)));
    }
    if (window.DiaryPortal && DiaryPortal.setSites) DiaryPortal.setSites(list, S.diaryId);
  }
  /* one file of an uploaded website, from the public bucket (the page stores it in IndexedDB; the service worker then serves it) */
  async function fetchSiteFile(m) {
    if (!sb || !m || !m.storage_path) throw new Error('missing');
    let res; try { res = await fetch(sb.storage.from(SITES_BUCKET).getPublicUrl(m.storage_path).data.publicUrl, { cache: 'no-store' }); } catch (e) { throw new Error('offline'); }
    if (!res.ok) throw new Error('missing');
    const b = await res.blob(); return new Blob([b], { type: m.type || b.type });
  }
  function registerPayload(P) {
    S.photoRows = new Map(); S.photoSig = new Map(); S.cloudIds = new Set((P.pages || []).map(r => r.id));
    const list = (P.photos || []).filter(f => !(S.ob && isDel(S.ob, 'photo', f.asset_id))).map(f => {
      S.photoRows.set(f.asset_id, { path: f.storage_path, created: +f.created_at || 0 });
      S.photoSig.set(f.asset_id, JSON.stringify([f.page_id || null, f.caption || '', pickMeta(f.meta), !!f.is_memory]));
      return { id: f.asset_id, url: sb.storage.from(BUCKET).getPublicUrl(f.storage_path).data.publicUrl, type: (f.meta || {}).type, name: (f.meta || {}).name, w: (f.meta || {}).nw, h: (f.meta || {}).nh, createdAt: +f.created_at || 0 };
    });
    (P.photos || []).forEach(f => { if (S.ob && isDel(S.ob, 'photo', f.asset_id)) S.photoRows.set(f.asset_id, { path: f.storage_path, created: +f.created_at || 0 }); });
    DiaryStore.registerRemote(list);
  }
  const pickMeta = m => { m = m || {}; return { nw: m.nw || 0, nh: m.nh || 0, width: m.width || 0, align: m.align || '', type: m.type || '', name: m.name || '', bytes: m.bytes || 0 }; };

  /* ---------- the engine: outbox -> cloud (owner only) ---------- */
  let state = 'idle', retry = 0, flushing = false, again = false, saveT = 0, runT = 0, retryT = 0, lastDaily = {}, lastBm = new Set(), lastMem = new Set();
  const pendingCount = () => { const o = S && S.ob; return o ? Object.keys(o.pages).length + o.pending_deletes.length + Object.keys(o.daily).length + Object.keys(o.photos).length + Object.keys(o.websites || {}).length + (o.settings ? 1 : 0) + (o.order ? 1 : 0) + (o.seed ? 1 : 0) : 0; };
  const online = () => navigator.onLine !== false;
  function setState(st, title) {
    state = st; stateTitle = title || '';
    if (!window.DiaryStore || !DiaryStore.sync || !isOwner()) return;
    if (st === 'syncing') DiaryStore.sync('busy', 'Syncing\u2026');
    else if (st === 'saved') DiaryStore.sync('ok', 'Saved', 'Saved on this device and in the cloud', 1800);
    else if (st === 'offline') DiaryStore.sync('warn', 'Offline \u2013 saved on this device', 'It will upload by itself when you are back online.', 0);
    else if (st === 'error') DiaryStore.sync('err', 'Sync problem \u2013 will retry', title || '', 0);
    subsState.forEach(fn => { try { fn(st); } catch (e) { /* ignore */ } });
  }
  let stateTitle = ''; const subsState = new Set();
  const persistOb = () => { clearTimeout(saveT); saveT = setTimeout(saveNow, 250); };
  const saveNow = () => { clearTimeout(saveT); if (S && S.ob && isOwner()) DiaryStore.kv.put('outbox', S.ob); };
  function schedule(ms) { clearTimeout(runT); runT = setTimeout(flush, ms == null ? 1500 : ms); }

  function startEngine() {
    if (engine) return; engine = true;
    lastDaily = Docs.dailyMoods(); lastBm = new Set(Docs.bookmarks().map(b => b.pageId)); lastMem = new Set(Docs.memories().map(m => m.assetId + '|' + m.pageId));
    Docs.onChange(onDocs);
    addEventListener('online', () => { clearTimeout(retryT); if (pendingCount()) schedule(300); });
    addEventListener('offline', () => { if (pendingCount()) setState('offline'); });
    addEventListener('pagehide', saveNow); document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveNow(); });
    DiaryStore.setSweepHook(sweepCloud);
    if (S.offline) setState('offline');                                              // opened from the cache without a connection
    else if (pendingCount()) { setState('syncing'); schedule(800); }
    else state = 'saved';                                                            // (quietly: nothing to say just because the diary was opened)
  }
  function onDocs(e) {
    if (!engine || !isOwner()) return;
    const ob = S.ob, now = Date.now();
    switch (e.type) {
      case 'change': case 'meta': ob.pages[e.id] = now; break;
      case 'pages': if (e.action === 'add') { ob.pages[e.id] = now; ob.order = true; } else if (e.action === 'remove') { delete ob.pages[e.id]; addDel(ob, 'page', e.id); ob.order = true; } break;
      case 'settings': ob.settings = true; break;
      case 'import': {                                                                // a restored backup: everything goes up, and pages the cloud has but the backup does not are deleted
        ob.seed = true; ob.order = true; const keep = new Set(Docs.pageIds()); keep.forEach(id => dropDel(ob, 'page', id));
        (S.cloudIds || new Set()).forEach(id => { if (id !== COVER && !keep.has(id)) addDel(ob, 'page', id); }); break;
      }
      case 'extras': {
        if (e.what === 'daily') { const cur = Docs.dailyMoods(); new Set([...Object.keys(cur), ...Object.keys(lastDaily)]).forEach(d => { if ((cur[d] || null) !== (lastDaily[d] || null)) { if (cur[d]) { ob.daily[d] = cur[d]; dropDel(ob, 'daily_mood', d); } else { delete ob.daily[d]; addDel(ob, 'daily_mood', d); } } }); lastDaily = cur; }
        else if (e.what === 'bookmarks') { const cur = new Set(Docs.bookmarks().map(b => b.pageId)); new Set([...cur, ...lastBm]).forEach(id => { if (cur.has(id) !== lastBm.has(id)) ob.pages[id] = now; }); lastBm = cur; }
        else if (e.what === 'memories') { const cur = new Set(Docs.memories().map(m => m.assetId + '|' + m.pageId)); new Set([...cur, ...lastMem]).forEach(k => { if (cur.has(k) !== lastMem.has(k)) ob.photos[k.split('|')[0]] = now; }); lastMem = cur; }
        break;
      }
      default: return;
    }
    persistOb(); setState('syncing'); schedule();
  }

  /* what a page looks like in the cloud */
  function assetsIn(n, out) { if (n && n.attrs && n.attrs.assetId) out.push(n); (n && n.content || []).forEach(c => assetsIn(c, out)); return out; }
  function pageRow(id, rec, idx, at) {
    const meta = rec ? Docs.meta(id) : { date: null, mood: null, fav: false }, has = rec && Docs.hasContent(id);
    return { id, page_order: id === COVER ? 0 : idx + 1, title: has ? Docs.titleOf(id).slice(0, 200) : '', content: rec && rec.doc ? rec.doc : null, mode: (rec && rec.mode) || 'traditional',
             scrapbook_layout: (rec && rec.scrapbookLayout) || null, entry_date: rec && rec.date ? rec.date : (meta.date && rec ? meta.date : null), entry_mood: meta.mood, is_favorited: !!meta.fav,
             is_bookmarked: id === COVER ? false : Docs.isBookmarked(id), updated_at: Math.round(at) };
  }
  const extOf = t => ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'image/bmp': 'bmp' }[t] || 'jpg');
  async function pushPhoto(assetId, where) {
    assertOwner();
    const mem = Docs.memories().find(m => m.assetId === assetId), node = where.get(assetId), isMem = !!mem;
    const pageId = (node && node.pageId) || (mem && mem.pageId) || null;
    const a = (node && node.attrs) || {}, local = await DiaryStore.assetBlob(assetId);
    const meta = pickMeta({ nw: a.nw || (local && local.w), nh: a.nh || (local && local.h), width: a.width, align: a.align, type: local && local.type, name: local && local.name, bytes: local && local.bytes });
    const sig = JSON.stringify([pageId, a.caption || '', meta, isMem]);
    if (S.photoSig.get(assetId) === sig) return;
    let row = S.photoRows.get(assetId);
    if (!row) {
      if (!local) return;                                                              // the file is not on this device (and not in the cloud): nothing to upload
      const path = S.diaryId + '/' + assetId + '.' + extOf(local.type);
      const up = await withTimeout(sb.storage.from(BUCKET).upload(path, local.blob, { contentType: local.type || 'image/jpeg', upsert: false, cacheControl: '31536000' }), 120000).catch(e => { throw Object.assign(new Error(e.message), { net: true }); });
      if (up.error && !/exists|duplicate/i.test(up.error.message || '')) throw wrapErr(Object.assign({}, up.error, { message: up.error.message || 'Upload failed', code: up.error.statusCode || up.error.code }));
      row = { path, created: Date.now() };
    }
    await rpc('upsert_diary_photo', { p_diary_id: S.diaryId, p_owner_token_hash: S.ownerHash, p_photo: { asset_id: assetId, page_id: pageId, storage_path: row.path, caption: a.caption || '', is_memory: isMem, meta, created_at: row.created } });
    S.photoRows.set(assetId, row); S.photoSig.set(assetId, sig);
  }
  const wr = (fn, args) => { assertOwner(); return rpc(fn, Object.assign({ p_diary_id: S.diaryId, p_owner_token_hash: S.ownerHash }, args)); };

  async function flush() {
    clearTimeout(runT);
    if (!engine || !isOwner() || !S.diaryId) return;
    if (flushing) { again = true; return; }
    if (!pendingCount()) { if (state !== 'saved') setState('saved'); return; }
    if (!online()) { setState('offline'); return; }
    flushing = true; setState('syncing');
    const ob = S.ob, snap = clone(ob);
    try {
      const exp = Docs.export(), recs = new Map(exp.pages.map(p => [p.id, p])), order = exp.order, nowMs = Date.now();
      const everything = snap.seed, dels = type => snap.pending_deletes.filter(d => d.entity_type === type);
      const settle = d => { ob.pending_deletes = ob.pending_deletes.filter(x => !(x.entity_type === d.entity_type && x.entity_id === d.entity_id && x.at === d.at)); persistOb(); };
      const usedNow = new Set(); exp.pages.forEach(p => assetsIn(p.doc, []).forEach(n => usedNow.add(n.attrs.assetId)));
      dels('photo').forEach(d => { if (usedNow.has(d.entity_id)) settle(d); });                  // the photo is on a page again (an undo): it must not be deleted
      for (const d of dels('page')) { await wr('delete_diary_page', { p_page_id: d.entity_id }); S.cloudIds.delete(d.entity_id); settle(d); }
      const ids = everything ? [COVER].concat(order) : Object.keys(snap.pages).filter(id => id === COVER || order.includes(id));
      /* photos first (a page must never point at a file that is not there), then the pages that use them */
      const where = new Map();
      for (const id of new Set([...ids, ...order])) { const r = recs.get(id); if (r) assetsIn(r.doc, []).forEach(n => { if (!where.has(n.attrs.assetId)) where.set(n.attrs.assetId, { pageId: id, attrs: n.attrs }); }); }
      const want = new Set(Object.keys(snap.photos).filter(a => !isDel(ob, 'photo', a))); ids.forEach(id => { const r = recs.get(id); if (r) assetsIn(r.doc, []).forEach(n => want.add(n.attrs.assetId)); });
      if (everything) Docs.memories().forEach(m => want.add(m.assetId));
      for (const aid of want) await pushPhoto(aid, where);
      const rows = ids.map(id => pageRow(id, recs.get(id), order.indexOf(id), (snap.pages[id] || nowMs)));
      for (let i = 0; i < rows.length; i += 25) {
        const chunk = rows.slice(i, i + 25), r = chunk.length === 1 ? await wr('upsert_diary_page', { p_page: chunk[0] }) : await wr('upsert_diary_pages', { p_pages: chunk });
        const skipped = chunk.length === 1 ? (r.applied ? 0 : 1) : r.skipped;
        if (skipped) S.stale = true;                                                      // the cloud has a newer copy of some page: pick it up at the next unlock
        chunk.forEach(c => S.cloudIds.add(c.id));
      }
      if (snap.order || snap.seed || dels('page').length) await wr('reorder_diary_pages', { p_order: order });
      for (const sid of Object.keys(snap.websites || {})) await pushWebsite(sid);
      for (const d of Object.keys(snap.daily)) await wr('upsert_daily_mood', { p_date: d, p_mood: snap.daily[d] });
      if (snap.settings || snap.seed) await wr('update_diary_settings', { p_settings: { pageNumbers: !!Docs.getSetting('pageNumbers') } });
      for (const d of dels('daily_mood')) { await wr('delete_daily_mood', { p_date: d.entity_id }); settle(d); }
      for (const d of dels('website')) {                                                 // the row first (the server lists the files), then every file of the site, then check
        const r = await wr('delete_diary_website', { p_site_id: d.entity_id }), paths = [...new Set([...((r && r.storage_paths) || []), ...(d.storage_paths || [])])];
        const live = ob.pending_deletes.find(x => x.entity_type === 'website' && x.entity_id === d.entity_id); if (live) { live.storage_paths = paths; persistOb(); }
        await removeFiles(SITES_BUCKET, paths); settle(d);
      }
      for (const d of dels('photo')) {                                                  // 1. the database row (the server says where the file is), 2. the file in the bucket, 3. verify it is gone
        if (!isDel(ob, 'photo', d.entity_id)) continue;
        const r = await wr('delete_diary_photo', { p_asset_id: d.entity_id }), known = S.photoRows.get(d.entity_id), path = (r && r.storage_path) || d.storage_path || (known && known.path) || null;
        const live = ob.pending_deletes.find(x => x.entity_type === 'photo' && x.entity_id === d.entity_id); if (live && path) { live.storage_path = path; persistOb(); }   // (kept in the queue: the file may still be there if the next step fails)
        if (path) await removeFile(path);
        S.photoRows.delete(d.entity_id); S.photoSig.delete(d.entity_id); settle(d);
      }
      /* only what was sent is now done: an item changed again during the upload keeps its newer mark */
      ids.forEach(id => { if (ob.pages[id] === snap.pages[id]) delete ob.pages[id]; else if (everything && ob.pages[id] === undefined) { /* nothing to clear */ } });
      Object.keys(snap.daily).forEach(d => { if (ob.daily[d] === snap.daily[d]) delete ob.daily[d]; });
      Object.keys(snap.photos).forEach(a => { if (ob.photos[a] === snap.photos[a]) delete ob.photos[a]; });
      Object.keys(snap.websites || {}).forEach(a => { if (ob.websites[a] === snap.websites[a]) delete ob.websites[a]; });
      if (snap.settings && !wasChanged(ob.settings, snap.settings)) ob.settings = false;
      if (snap.order) ob.order = false;
      if (snap.seed) ob.seed = false;
      saveNow(); retry = 0;
    } catch (e) {
      flushing = false;
      if (e.viewOnly) { setState('idle'); return; }
      if (e.net || !online()) { setState('offline'); clearTimeout(retryT); retryT = setTimeout(() => schedule(0), 15000); return; }   // the 'online' event may never come (a server that is down while the network is up)
      console.error('Diary sync failed', e);
      if (e.notOwner) { setState('error', 'The Owner Key was not accepted by the cloud. Enter it again in Settings.'); return; }
      if (e.storage) { setState('error', e.message); return; }                                    // retried at the next unlock: nothing here will fix the policy by waiting
      setState('error', e.message); retry = Math.min(retry + 1, 5); clearTimeout(retryT); retryT = setTimeout(() => schedule(0), Math.min(60000, 4000 * 2 ** retry)); return;
    }
    flushing = false;
    if (again || pendingCount()) { again = false; schedule(pendingCount() ? 400 : 0); } else setState('saved');
  }
  const wasChanged = (a, b) => a !== b;
  /* Remove a photo's file from the bucket and check that it really went. Storage answers "ok" with an empty list when a policy hides the object, so the answer alone proves nothing:
     the public address is asked as well (with a fresh query string, so no cached copy answers). */
  async function removeFile(path, bucket) {
    bucket = bucket || BUCKET;
    let res; try { res = await withTimeout(sb.storage.from(bucket).remove([path]), 30000); } catch (e) { throw Object.assign(new Error('Network error'), { net: true }); }
    if (res.error) throw Object.assign(new Error(res.error.message || 'The photo file could not be removed'), { net: /fetch|network|load failed/i.test(res.error.message || '') });
    let there; try { there = (await fetch(sb.storage.from(bucket).getPublicUrl(path).data.publicUrl + '?gone=' + Date.now(), { method: 'HEAD', cache: 'no-store' })).ok; } catch (e) { throw Object.assign(new Error('Network error'), { net: true }); }
    if (there) throw Object.assign(new Error('A deleted photo is still in the cloud storage. Run supabase-schema.sql again: it adds the storage policy that lets the app remove files.'), { storage: true });
  }
  async function removeFiles(bucket, paths) {                                           // many files (a website): in chunks, each chunk verified through its first file
    for (let i = 0; i < paths.length; i += 40) { const chunk = paths.slice(i, i + 40); await removeFile(chunk[0], bucket); if (chunk.length > 1) { const res = await withTimeout(sb.storage.from(bucket).remove(chunk.slice(1)), 60000).catch(() => { throw Object.assign(new Error('Network error'), { net: true }); }); if (res.error) throw Object.assign(new Error(res.error.message || 'The website files could not be removed'), { net: /fetch|network/i.test(res.error.message || '') }); } }
  }
  /* an uploaded website goes up: every file into the diary-sites bucket (under <diary id>/websites/<site id>/), then the row that lists them */
  async function pushWebsite(id) {
    assertOwner();
    const rec = (await DiaryStore.sites.list()).find(x => x.id === id); if (!rec) return;           // deleted in the meantime
    if (!S.siteDone) S.siteDone = new Set();
    let i = 0; const todo = rec.manifest;
    const up = async () => {
      for (;;) {
        const m = todo[i++]; if (!m) return; if (S.siteDone.has(m.storage_path)) continue;
        const r = await DiaryStore.siteFiles.get(S.diaryId, id, m.path); if (!r) continue;               // not on this device: it must already be in the cloud
        const res = await withTimeout(sb.storage.from(SITES_BUCKET).upload(m.storage_path, r.blob, { contentType: m.type || 'application/octet-stream', upsert: false, cacheControl: '31536000' }), 180000).catch(e => { throw Object.assign(new Error(e.message), { net: true }); });
        if (res.error && !/exists|duplicate/i.test(res.error.message || '')) throw wrapErr(Object.assign({}, res.error, { message: res.error.message || 'Upload failed', code: res.error.statusCode || res.error.code }));
        S.siteDone.add(m.storage_path);
      }
    };
    await Promise.all([up(), up(), up()]);
    await wr('upsert_diary_website', { p_site: siteToRow(rec) });
  }
  function sweepCloud(used) {                                                           // called by diary-store.js after it removed the unused local photos
    if (!engine || !isOwner() || !S.synced || !S.photoRows) return;
    const cutoff = Date.now() - 600000; let any = false;
    S.photoRows.forEach((row, id) => { if (!used.has(id) && row.created < cutoff && addDel(S.ob, 'photo', id, row.path)) any = true; });
    if (any) { persistOb(); schedule(3000); }
  }

  /* ---------- the Owner Key on another device ---------- */
  async function enterOwnerKey(raw) {
    if (!S) return { ok: false, error: 'locked' };
    const key = String(raw || '').trim(); if (normKey(key).length < 16) return { ok: false, error: 'format' };
    const oh = await ownerHashOf(S.code, key);
    try {
      const r = await B.unlock(S.code, S.passHash, oh);
      if (!r || !r.unlocked) return { ok: false, error: r && r.locked ? 'locked' : 'failed' };
      if (r.role !== 'owner') return { ok: false, error: 'wrong' };
      const pretty = normKey(key).match(/.{1,4}/g).join('-');
      LS.set(OWNER_K(S.code), pretty); S.ownerKey = pretty; S.ownerHash = oh; S.diaryId = r.diary_id;
      if (r.pages && S.backend === 'cloud') {                                            // bring the book up to the very latest before the first edit
        S.payload = r; S.ob = newOutbox(); const m = merge(null, r, S.ob, false);
        setRole('owner'); registerPayload(r); S.synced = true;
        if (m) Docs.import(m.data);
        await loadSites();
        startEngine();
      } else setRole('owner');
      return { ok: true };
    } catch (e) { return { ok: false, error: e.net ? 'offline' : 'failed' }; }
  }

  /* ---------- what the interface may ask ---------- */
  const shareLink = () => { if (!S) return ''; const u = new URL(location.href); u.search = ''; u.hash = ''; return u.toString() + '?code=' + encodeURIComponent(S.code); };
  window.DiaryCloud = {
    configured, mode: configured ? 'cloud' : 'local',
    normCode, validCode, normKey, checkExists, create, unlock, hydrate,
    legacyInfo: () => (window.DiaryStore && DiaryStore.legacyInfo ? DiaryStore.legacyInfo() : Promise.resolve(null)),
    get role() { return S ? S.role : null; }, canEdit: () => isOwner(), code: () => (S ? S.code : null),
    ownerKey: () => (isOwner() && S ? S.ownerKey : null), shareLink, enterOwnerKey,
    lastCode: () => LS.get(LAST_K) || '', pending: () => pendingCount(), syncing: () => engine && isOwner() && (flushing || (pendingCount() > 0 && online())),
    info: () => ({ code: S ? S.code : null, role: S ? S.role : null, mode: S ? S.backend : (configured ? 'cloud' : 'local'), state, stateTitle, pending: pendingCount(), offline: !!(S && S.offline), synced: !!(S && S.synced) }),
    flush: () => { saveNow(); return flush(); },
    /* something was deleted here: delete it in the cloud as well (photos: row + file). Kept in the outbox until it is done, so offline deletes are not lost. */
    queueWebsite(id) { if (!engine || !isOwner() || !id) return false; S.ob.websites[id] = Date.now(); persistOb(); setState('syncing'); schedule(); return true; },
    fetchSiteFile, diaryId: () => (S ? S.diaryId : null),
    queueDelete(d) {
      if (!engine || !isOwner() || !d || !d.entity_id) return false;
      if (d.entity_type === 'website') { delete S.ob.websites[d.entity_id]; addDel(S.ob, 'website', d.entity_id); const e = S.ob.pending_deletes.find(x => x.entity_type === 'website' && x.entity_id === d.entity_id); if (e) e.storage_paths = (d.storage_paths || []).slice(0, 1600); persistOb(); setState('syncing'); schedule(); return true; }
      if (d.entity_type === 'photo') { delete S.ob.photos[d.entity_id]; const row = S.photoRows && S.photoRows.get(d.entity_id); addDel(S.ob, 'photo', d.entity_id, d.storage_path || (row && row.path) || null); }
      else addDel(S.ob, d.entity_type, d.entity_id, d.storage_path);
      persistOb(); setState('syncing'); schedule(); return true;
    },
    cancelDelete(type, id) { if (S && S.ob && isDel(S.ob, type, id)) { dropDel(S.ob, type, id); persistOb(); } },
    onRole: fn => { roleSubs.add(fn); return () => roleSubs.delete(fn); }, onState: fn => { subsState.add(fn); return () => subsState.delete(fn); },
    _t: { merge, rowsToData, sha256, sha256Fallback, newOutbox, readOutbox, addDel, isDel, dropDel, newOwnerKey, pageRow, assetsIn, passHashOf, ownerHashOf }
  };

  /* an update must never reload the page while something has not reached the cloud yet (pwa.js asks) */
  setTimeout(() => { const prev = window.pwaUnsaved; window.pwaUnsaved = () => !!((typeof prev === 'function' && prev()) || pendingCount()); }, 0);
})();
