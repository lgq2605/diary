// Unit tests for the merge / row mapping in cloud-store.js (no browser, no server):  node tools/cloud-tests/merge_test.js
const fs = require('fs'), vm = require('vm'), path = require('path'), assert = require('assert');
const COVER = 'cover-inside';
const eq = (a, b) => assert.strictEqual(JSON.stringify(a), JSON.stringify(b));      // (objects made inside the vm sandbox have other prototypes)
const Docs = { COVER_ID: COVER, SCHEMA: 2, emptyDoc: () => ({ type: 'doc', content: [{ type: 'paragraph' }] }), setReadOnly() {}, onChange() {}, dailyMoods: () => ({}), bookmarks: () => [], memories: () => [] };
const ls = { getItem: () => null, setItem() {}, removeItem() {} };
const ctx = { window: { DiaryDocs: Docs, crypto: globalThis.crypto, localStorage: ls, DIARY_SUPABASE: {}, addEventListener() {} }, document: { documentElement: { dataset: {} }, addEventListener() {} }, navigator: { onLine: true }, localStorage: ls, crypto: globalThis.crypto, TextEncoder, console, setTimeout, clearTimeout, addEventListener() {} };
vm.createContext(ctx); vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'cloud-store.js'), 'utf8'), ctx);
const { merge, rowsToData, newOutbox, readOutbox, addDel, isDel } = ctx.window.DiaryCloud._t;
const doc = t => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] });
const row = (id, order, text, at, extra) => Object.assign({ id, page_order: order, title: text || '', content: text ? doc(text) : null, mode: 'traditional', scrapbook_layout: null, entry_date: null, entry_mood: null, is_favorited: false, is_bookmarked: false, updated_at: at }, extra || {});
const P = (pages, extra) => Object.assign({ role: 'owner', settings: { pageNumbers: true }, pages, photos: [], daily_moods: [] }, extra || {});
const rec = (id, text, at, extra) => Object.assign({ id, kind: 'text', doc: doc(text), updatedAt: at }, extra || {});
const loc = (order, recs, extras, settings) => ({ schema: 2, order, settings: settings || {}, pages: recs, extras: Object.assign({ dailyMood: {}, bookmarks: [], memories: [] }, extras || {}) });
let n = 0; const t = (name, fn) => { fn(); n++; console.log('  ok   ' + name); };
const textOf = (data, id) => { const r = data.pages.find(p => p.id === id); return r ? r.doc.content[0].content[0].text : null; };

t('rowsToData: order, cover, blank pages, flags', () => {
  const d = rowsToData(P([row(COVER, 0, 'inside', 5), row('a', 1, 'one', 10, { is_bookmarked: true, entry_mood: 'calm', is_favorited: true, entry_date: '2026-12-01' }), row('b', 2, null, 0)], { photos: [{ asset_id: 'im1', page_id: 'a', is_memory: true, created_at: 7 }], daily_moods: [{ mood_date: '2026-12-02', mood: 'happy' }] }));
  eq(d.order, ['a', 'b']); assert.ok(d.recs.has(COVER) && d.recs.has('a') && !d.recs.has('b'));
  assert.strictEqual(d.recs.get('a').mood, 'calm'); assert.strictEqual(d.recs.get('a').fav, true); assert.ok(d.bm.has('a'));
  eq(d.daily, { '2026-12-02': 'happy' }); assert.strictEqual(d.memories[0].assetId, 'im1'); assert.strictEqual(d.memories[0].date, '2026-12-01');
});
t('viewer takes the cloud copy whole', () => {
  const r = merge(loc(['x'], [rec('x', 'stale local', 99)]), P([row('a', 1, 'cloud', 10)]), newOutbox(), false);
  eq(r.data.order, ['a']); assert.strictEqual(textOf(r.data, 'a'), 'cloud'); assert.strictEqual(textOf(r.data, 'x'), null);
});
t('owner, first time on this device: cloud wins', () => {
  const ob = newOutbox(), r = merge(null, P([row('a', 1, 'cloud', 10)]), ob, true);
  assert.strictEqual(textOf(r.data, 'a'), 'cloud'); assert.strictEqual(ob.seed, false);
});
t('owner, brand-new diary (empty cloud) with a local book: everything is queued', () => {
  const ob = newOutbox(), r = merge(loc(['a', 'b'], [rec('a', 'mine', 5)]), P([]), ob, true);
  assert.strictEqual(r, null); assert.strictEqual(ob.seed, true); assert.strictEqual(ob.order, true);
});
t('owner, brand-new diary and nothing local yet: keep the book the app made, queue everything', () => {
  const ob = newOutbox(); assert.strictEqual(merge(null, P([]), ob, true), null); assert.strictEqual(ob.seed, true);
});
t('owner: a pending local edit beats an older cloud copy', () => {
  const ob = newOutbox(); ob.pages.a = 50;
  const r = merge(loc(['a'], [rec('a', 'local edit', 40)]), P([row('a', 1, 'cloud', 30)]), ob, true);
  assert.strictEqual(textOf(r.data, 'a'), 'local edit'); assert.strictEqual(ob.pages.a, 50);
});
t('owner: a newer cloud copy beats a pending local edit (other device wrote later) and drops the stale mark', () => {
  const ob = newOutbox(); ob.pages.a = 20;
  const r = merge(loc(['a'], [rec('a', 'old local', 20)]), P([row('a', 1, 'cloud newer', 90)]), ob, true);
  assert.strictEqual(textOf(r.data, 'a'), 'cloud newer'); assert.strictEqual(ob.pages.a, undefined);
});
t('owner: local page newer than the cloud with no mark (crash before the outbox was saved) is queued', () => {
  const ob = newOutbox(), r = merge(loc(['a'], [rec('a', 'unsaved', 80)]), P([row('a', 1, 'cloud', 30)]), ob, true);
  assert.strictEqual(textOf(r.data, 'a'), 'unsaved'); assert.strictEqual(ob.pages.a, 80);
});
t('owner: a page removed offline does not come back', () => {
  const ob = newOutbox(); addDel(ob, 'page', 'b'); ob.order = true;
  const r = merge(loc(['a'], [rec('a', 'x', 5)]), P([row('a', 1, 'x', 5), row('b', 2, 'gone', 5)]), ob, true);
  eq(r.data.order, ['a']); assert.strictEqual(textOf(r.data, 'b'), null); assert.ok(isDel(ob, 'page', 'b'));
});
t('owner: a page added offline is kept, ordered, and gets a row queued', () => {
  const ob = newOutbox(); ob.order = true; ob.pages.n = 60;
  const r = merge(loc(['a', 'n'], [rec('a', 'x', 5), rec('n', 'new', 60)]), P([row('a', 1, 'x', 5)]), ob, true);
  eq(r.data.order, ['a', 'n']); assert.strictEqual(textOf(r.data, 'n'), 'new'); assert.ok(ob.pages.n);
});
t('owner: a page added on another device appears', () => {
  const r = merge(loc(['a'], [rec('a', 'x', 5)]), P([row('a', 1, 'x', 5), row('z', 2, 'from phone', 70)]), newOutbox(), true);
  eq(r.data.order, ['a', 'z']); assert.strictEqual(textOf(r.data, 'z'), 'from phone');
});
t('owner: bookmarks and daily moods follow the cloud, pending local changes win', () => {
  const ob = newOutbox(); ob.daily['2026-12-05'] = 'sad';
  const r = merge(loc(['a', 'b'], [rec('a', 'x', 5), rec('b', 'y', 5)], { dailyMood: { '2026-12-05': 'sad', '2026-12-01': 'calm' }, bookmarks: [] }),
                  P([row('a', 1, 'x', 5, { is_bookmarked: true }), row('b', 2, 'y', 5)], { daily_moods: [{ mood_date: '2026-12-01', mood: 'happy' }] }), ob, true);
  eq(r.data.extras.bookmarks.map(b => b.pageId), ['a']);
  eq(r.data.extras.dailyMood, { '2026-12-01': 'happy', '2026-12-05': 'sad' });
});
t('owner: a memory made offline survives, one removed elsewhere is gone', () => {
  const ob = newOutbox(); ob.photos.im2 = 5;
  const r = merge(loc(['a'], [rec('a', 'x', 5)], { memories: [{ id: 'm1', assetId: 'im1', pageId: 'a' }, { id: 'm2', assetId: 'im2', pageId: 'a' }] }),
                  P([row('a', 1, 'x', 5)], { photos: [{ asset_id: 'im1', page_id: 'a', is_memory: false, created_at: 1 }] }), ob, true);
  eq(r.data.extras.memories.map(m => m.assetId), ['im2']);
});
t('settings: cloud unless a local change is pending', () => {
  const a = merge(loc(['a'], [rec('a', 'x', 5)], {}, { pageNumbers: false }), P([row('a', 1, 'x', 5)], { settings: { pageNumbers: true } }), newOutbox(), true);
  assert.strictEqual(a.data.settings.pageNumbers, true);
  const ob = newOutbox(); ob.settings = true;
  const b = merge(loc(['a'], [rec('a', 'x', 5)], {}, { pageNumbers: false }), P([row('a', 1, 'x', 5)], { settings: { pageNumbers: true } }), ob, true);
  assert.strictEqual(b.data.settings.pageNumbers, false);
});
t('outbox v1 is upgraded: removed pages, photo deletes and cleared moods become pending_deletes', () => {
  const ob = readOutbox({ v: 1, pages: { a: 5 }, removed: ['p1'], daily: { '2026-12-01': null, '2026-12-02': 'calm' }, photos: {}, photoDeletes: { im9: 1 }, settings: false, order: true, seed: false });
  assert.ok(isDel(ob, 'page', 'p1') && isDel(ob, 'photo', 'im9') && isDel(ob, 'daily_mood', '2026-12-01')); assert.strictEqual(ob.daily['2026-12-02'], 'calm'); assert.strictEqual(ob.daily['2026-12-01'], undefined); assert.strictEqual(ob.v, 2);
});
t('a mood deleted offline stays deleted after the next unlock (cloud still has it)', () => {
  const ob = newOutbox(); addDel(ob, 'daily_mood', '2026-12-05');
  const r = merge(loc(['a'], [rec('a', 'x', 5)], { dailyMood: {} }), P([row('a', 1, 'x', 5)], { daily_moods: [{ mood_date: '2026-12-05', mood: 'sad' }, { mood_date: '2026-12-06', mood: 'calm' }] }), ob, true);
  eq(r.data.extras.dailyMood, { '2026-12-06': 'calm' });
});
t('a photo deleted offline does not come back as a memory', () => {
  const ob = newOutbox(); addDel(ob, 'photo', 'im1');
  const r = merge(loc(['a'], [rec('a', 'x', 5)]), P([row('a', 1, 'x', 5)], { photos: [{ asset_id: 'im1', page_id: 'a', is_memory: true, created_at: 1 }] }), ob, true);
  eq(r.data.extras.memories, []);
});
t('pending deletes are not duplicated', () => { const ob = newOutbox(); assert.ok(addDel(ob, 'photo', 'x')); assert.ok(!addDel(ob, 'photo', 'x')); assert.strictEqual(ob.pending_deletes.length, 1); });
console.log('\n' + n + ' merge tests passed');
