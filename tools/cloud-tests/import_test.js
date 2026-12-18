// Unit tests for site-import.js (no browser): node tools/cloud-tests/import_test.js   (needs Node 18+: Blob and DecompressionStream)
const assert = require('assert'), path = require('path'), { execFileSync } = require('child_process'), fs = require('fs'), os = require('os');
const I = require(path.join(__dirname, '..', '..', 'site-import.js'));
let n = 0; const t = async (name, fn) => { await fn(); n++; console.log('  ok   ' + name); };
const B = (s, type) => new Blob([s], { type: type || '' }), E = (p, s) => ({ path: p, blob: B(s == null ? 'x' : s) });
const page = title => '<!doctype html><html><head><title>' + title + '</title><link rel="stylesheet" href="love.css"></head><body><img src="image/1.jpg"></body></html>';
(async () => {
  await t('cleanPath: relative only, no traversal', () => {
    assert.strictEqual(I.cleanPath('a\\b//c/./d.txt'), 'a/b/c/d.txt'); assert.strictEqual(I.cleanPath('/abs/x'), 'abs/x'); assert.strictEqual(I.cleanPath('../x'), null); assert.strictEqual(I.cleanPath('a/../../x'), null); assert.strictEqual(I.cleanPath(''), null);
  });
  await t('a single wrapper folder is stripped, index.html ends up at the root', async () => {
    const d = await I.detect([E('my-site/index.html', page('Hi')), E('my-site/style.css'), E('my-site/image/1.jpg')], 'my-site');
    assert.deepStrictEqual(d.files.map(f => f.path).sort(), ['image/1.jpg', 'index.html', 'style.css']); assert.strictEqual(d.entry.path, 'index.html');
  });
  await t('two nested wrappers are both stripped; a site with several top folders is left alone', async () => {
    const a = await I.detect([E('a/b/index.html', page('x')), E('a/b/s.css')], 'z'); assert.strictEqual(a.entry.path, 'index.html');
    const b = await I.detect([E('css/a.css'), E('js/a.js'), E('index.html', page('x'))], 'z'); assert.deepStrictEqual(b.files.map(f => f.path).sort(), ['css/a.css', 'index.html', 'js/a.js']);
  });
  await t('junk is dropped (__MACOSX, .DS_Store, .git)', async () => {
    const d = await I.detect([E('index.html', page('x')), E('__MACOSX/._index.html'), E('.DS_Store'), E('.git/config'), E('a/.DS_Store')], 'z');
    assert.deepStrictEqual(d.files.map(f => f.path), ['index.html']); assert.strictEqual(d.dropped, 4);
  });
  await t('entry: root index.html first, then any root .html, then the shallowest', async () => {
    assert.strictEqual((await I.detect([E('5-months.html', page('a')), E('index.html', page('b')), E('z.html', page('c'))], 's')).entry.path, 'index.html');
    assert.strictEqual((await I.detect([E('5-months.html', page('five')), E('x.css')], 's')).entry.path, '5-months.html');
    assert.strictEqual((await I.detect([E('pages/b.html', page('b')), E('pages/sub/index.html', page('c')), E('x.css')], 's')).entry.path, 'pages/b.html');
  });
  await t('no .html: a clear message', async () => {
    await assert.rejects(I.detect([E('a.css'), E('b.js')], 's'), e => e.code === 'no_html' && /No \.html page/.test(e.message));
  });
  await t('title: <title> of the entry (entities decoded), else the source name, else the file name', async () => {
    assert.strictEqual((await I.detect([E('index.html', page('  Our  &amp; Story \n 2026 '))], 'zzz')).title, 'Our & Story 2026');
    assert.strictEqual((await I.detect([E('index.html', '<html><body>no title</body></html>')], 'my-love_site.zip')).title, 'my love site');
    assert.strictEqual((await I.detect([E('5-months.html', '<p>hi')], '')).title, '5 months');
    assert.strictEqual((await I.detect([E('index.html', '<title></title>')], 'folder-name')).title, 'folder name');
  });
  await t('preview: preview.* beats thumbnail.* beats cover.* beats the first image (case-insensitive)', async () => {
    const c = files => I.previewCandidates(files.map(p => ({ path: p }))).map(f => f.path);
    assert.deepStrictEqual(c(['image/a.png', 'Cover.JPG', 'img/Thumbnail.webp', 'PREVIEW.jpeg']).slice(0, 4), ['PREVIEW.jpeg', 'img/Thumbnail.webp', 'Cover.JPG', 'image/a.png']);
    assert.deepStrictEqual(c(['b/z.png', 'a.png', 'x/y/z.jpg', 'icon.svg', 'a.gif']), ['a.png', 'b/z.png', 'x/y/z.jpg']);
    assert.deepStrictEqual(c(['index.html', 'a.css']), []);
    assert.strictEqual(c(['deep/dir/preview.png', 'preview.jpg'])[0], 'preview.jpg');
  });
  await t('limits: too many files / a file that is too large', async () => {
    await assert.rejects(I.detect(Array.from({ length: 801 }, (_, i) => E('f' + i + '.txt')).concat([E('index.html', page('x'))]), 's'), e => e.code === 'too_many');
    await assert.rejects(I.detect([{ path: 'index.html', blob: { size: 41 * 1024 * 1024, slice() { return B(''); } } }], 's'), e => e.code === 'too_big');
  });
  await t('ZIP: stored and deflated entries, folders skipped, wrapper stripped (made by the system zip tool)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-')); fs.mkdirSync(path.join(dir, 'site', 'image'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'site', 'index.html'), page('Zipped ' + 'x'.repeat(2000))); fs.writeFileSync(path.join(dir, 'site', 'love.css'), 'body{color:red}'.repeat(500)); fs.writeFileSync(path.join(dir, 'site', 'image', '1.jpg'), Buffer.from([1, 2, 3, 4]));
    execFileSync('python3', ['-c', `import zipfile,os,sys
z=zipfile.ZipFile(sys.argv[1],'w')
for r,_,fs_ in os.walk(sys.argv[2]):
    for f in fs_:
        p=os.path.join(r,f); z.write(p, os.path.relpath(p,sys.argv[3]), zipfile.ZIP_STORED if f.endswith('.jpg') else zipfile.ZIP_DEFLATED)
z.close()`, path.join(dir, 'a.zip'), path.join(dir, 'site'), dir]);
    const buf = fs.readFileSync(path.join(dir, 'a.zip')), file = new Blob([buf]); file.name = 'a.zip';
    const { entries, sourceName } = await I.entriesFromSelection([Object.assign(file, { name: 'a.zip' })]); const d = await I.detect(entries, sourceName);
    assert.deepStrictEqual(d.files.map(f => f.path).sort(), ['image/1.jpg', 'index.html', 'love.css']); assert.ok(d.title.startsWith('Zipped'));
    assert.strictEqual(Buffer.from(await d.files.find(f => f.path === 'love.css').blob.arrayBuffer()).toString(), 'body{color:red}'.repeat(500));
    assert.deepStrictEqual([...Buffer.from(await d.files.find(f => f.path === 'image/1.jpg').blob.arrayBuffer())], [1, 2, 3, 4]);
  });
  await t('ZIP: garbage / truncated files give a friendly error', async () => {
    await assert.rejects(I.readZip(B('this is not a zip')), e => e.code === 'zip_bad');
  });
  await t('folder picks (webkitRelativePath) and a lone .html file', async () => {
    const f = (name, rel, s) => Object.assign(new Blob([s || 'x']), { name, webkitRelativePath: rel });
    const a = await I.entriesFromSelection([f('index.html', 'cool-site/index.html', page('Cool')), f('a.css', 'cool-site/css/a.css')]);
    assert.strictEqual(a.sourceName, 'cool-site'); const d = await I.detect(a.entries, a.sourceName); assert.deepStrictEqual(d.files.map(x => x.path).sort(), ['css/a.css', 'index.html']);
    const h = await I.entriesFromSelection([Object.assign(B(page('Solo')), { name: '5-months.html' })]); assert.strictEqual((await I.detect(h.entries, h.sourceName)).entry.path, '5-months.html');
  });
  await t('aspect ratio from the picture size', () => { assert.strictEqual(I.aspectOf(960, 600), '8/5'); assert.strictEqual(I.aspectOf(100, 100), '1/1'); assert.strictEqual(I.aspectOf(5000, 100), '3/1'); });
  console.log('\n' + n + ' import tests passed');
})().catch(e => { console.error(e); process.exit(1); });
