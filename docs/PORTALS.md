# Website portals

A diary page can hold a picture of an independent website. Clicking it zooms the picture from its exact place on the paper until it fills the
screen (the camera of the 3D scene flies into the picture), the real website appears, and only that website is visible, with a small back arrow (which belongs to the Diary) in the top-left corner.

## Files

| File | Role |
|---|---|
| `site-import.js` | The importer. From a ZIP, a folder or one `.html` file it finds the files, the entry page, the title and the preview picture by itself (details below). Pure parts are unit-tested in Node. |
| `portal.js` | Everything dynamic: the diary's website list, downloading a site's files, the kept-alive iframes (service-worker address, or blob: fallback), the zoom transition, the picture on the page and its edit bar, upload / delete. |
| `portal.css` | Styles for the picture, the three layers (iframes < zoom < back arrow) and the arrow. |
| `sw.js` | The virtual address `<app>/__diary_portal__/<diary id>/<site id>/<path>`, answered from IndexedDB with the right content type and Range support. |
| `diary-store.js` | IndexedDB: the `sites` store of each diary (metadata) and the shared database `diary-of-sites` (the files). |
| `cloud-store.js` | Uploads a site's files to the `diary-sites` bucket and registers it (`upsert_diary_website`), downloads missing files, deletes row + files. |
| `supabase-schema.sql` | `diary_websites`, `upsert_diary_website`, `delete_diary_website`, `unlock_diary` returns the list, the `diary-sites` bucket and its policies. |
| `tools/src/diary-tiptap.js` → `vendor/tiptap.js` | The `websitePortal` Tiptap block (rebuilt bundle; it only describes the block, `portal.js` draws it). |
| `index.html` | Small additions to the scene script: the camera dive (`DiaryScene.portalDive()/portalRelease()`), `suspend()/resume()` (stop/restart the 3D loop) and `audio()`. |
| `editor-toolbar.js` | The **Websites** menu (owner only): put a website on the page, delete one, upload a ZIP / folder / .html file. |

There is **no `Websites/` folder and no registry** any more: a website belongs to the diary it was uploaded into, never to the repository and never to another diary.

## Uploading a website (owner)

Edit mode → **Websites** (globe icon) → *A ZIP file…*, *A folder…* or *A single .html file…*. Nothing has to be configured:

1. **Files.** ZIPs are opened in the browser (`DecompressionStream`; stored and deflated entries, no password, no ZIP64). Junk (`__MACOSX`, `.DS_Store`, `.git`, `node_modules`, `Thumbs.db`) and unsafe paths (`..`) are dropped.
   If every file sits inside one wrapper folder (`my-site/index.html`) the wrapper is removed, so `index.html` ends up at the root. Limits: 800 files, 40 MB per file, 80 MB per site.
2. **Entry page.** Root `index.html` (or `index.htm`); else any root `.html` (e.g. `5-months.html`, or the single file picked); else the shallowest `.html` (an `index.html` wins a tie). No `.html` at all: *"No .html page was found…"* and nothing is added.
3. **Title.** The entry page's `<title>`; else the ZIP / folder / file name made readable.
4. **Preview picture.** `preview.(png|jpg|jpeg|webp)`, then `thumbnail.*`, then `cover.*` (any folder, shallowest first, case-insensitive), then the first usable image of the bundle (it must decode).
   A site with no usable picture gets a card drawn on a canvas: its title in the diary's script on warm paper. The picture's aspect ratio is stored, so the page layout is right before it loads.
5. **Keeping it.** The files go to IndexedDB (`diary-of-sites`), the record to the diary's `sites` store, and the owner's cloud sync uploads the files to `diary-sites/<diary id>/websites/<site id>/…` and registers the row (offline: it waits in the outbox).
   The portal block is placed on the page you are writing, and the website joins the diary's list (*Websites → Put on this page*).

**Deleting.** *Websites → ×* next to a website, or the bin in the block's edit bar: every portal block of it is removed from the pages, its files leave IndexedDB, and in the cloud the row, the preview and every file are removed (kept in the `pending_deletes` queue until it is done).
Deleting a **page** also deletes the websites that were uploaded on it, unless a block of theirs is still on another page. Removing only the block (*Remove from this page*) keeps the website in the list.

## How it works

**The block.** A portal is a page-document node `websitePortal {websiteId, width, align, caption, assetId?}`. It lives in the same Tiptap document as the text and
photos, so it is saved in IndexedDB, included in backups and works on any page, any number of times. A custom preview picture is stored as an ordinary photo asset
(`assetId`); without one, the website's own preview file is shown. If the website id is not in the diary's list, or the preview file is missing, the block shows a
neutral placeholder and keeps your content.

**Serving the files.** Before the iframe is created every file of the site is on this device (downloaded from the public bucket if needed). The iframe then loads
`<app>/__diary_portal__/<diary id>/<site id>/<entry>`; `sw.js` answers it (and every sub-resource: `href="love.css"`, `src="image/1.jpg"`, `fetch('data.json')`, fonts, audio with Range) from IndexedDB with the file's own content type.
The answer carries `X-Diary-Portal: 1`, which is how the page knows the service worker (and not a plain 404) answered. **Without an active service worker** (first visit before it took control, or a browser that has none) the entry page
is rebuilt from `blob:` URLs: relative `src`/`href`/`srcset`/`poster`, `<style>` and linked CSS (`url()`, `@import`) are rewritten, and `fetch` / `XMLHttpRequest` of a relative file are patched.
In that fallback only the entry page can be shown (links to other pages of the site, and files assigned from script such as `img.src = 'image/2.jpg'`, are not rewritten).

**Entering = the camera moves.** Clicking the picture starts a dive of the *real scene camera* (`portalDive` in `index.html`), built on the same principles as the
diary-opening zoom: the camera is placed from an aim point and a distance, the aim glides from where the camera looks now to the picture's centre, the distance shrinks
geometrically, progress uses the same in-out cubic, the field of view is never touched (2.0 s; 0.8 s with "reduce motion"). The picture's 3D place and orientation come from
ray-casting its four on-screen corners onto the page plane (the page corners come from `DiaryScene.corners`). **The picture is never moved, scaled or transformed:** it is
an element of the page, which the editor already keeps glued to the 3D paper every frame, so it simply grows through perspective as the camera approaches. The view turns
gradually (same eased progress, about 18 degrees in total, at most about 17 degrees/s) from the book's oblique angle to straight above the picture, so that it ends as an exact
rectangle matching the website; the camera stops about 10% closer than the distance at which the picture exactly fills the screen. While the camera moves the dock and the sun
button fade out and a transparent shield stops clicks reaching the diary. The website loads in an iframe at the same time; when the picture fills the screen and the website
is ready, the live site **dissolves in** (about 0.44 s) over the picture while the camera finishes its last few percent, then the 3D loop is suspended. If the site is not
ready yet, the picture covers the screen with a spinner; if the page is missing, offline or times out there is a clear message with *Try again* / *Back to the diary*.
If the camera cannot be driven (should not happen), the earlier aligned overlay zoom is used as a fallback.

**Being inside.** Nothing of the diary is painted (`visibility`), reachable (`inert`) or drawn (3D loop and music stopped). The iframe has no toolbar and its own scrolling, forms, history, storage and scripts;
it is sandboxed only so that it cannot navigate the diary away (`allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads allow-pointer-lock`). The arrow is a Diary element above the iframe's layer, so the site cannot cover it.
Keys are not passed to the diary while a site is open; **Esc** leaves when the Diary itself has focus.

**Leaving.** The arrow covers the website with its picture, hides the website (not destroys it), puts the camera back on the settled book view (`portalRelease`, hidden behind
the picture), restarts the 3D scene, waits for it to lay the pages out again, and shrinks the picture onto its *current* place (it is re-measured, so rotating the phone while inside is fine). The diary never moved, so it is on the same
spread; nothing is navigated.

## Sessions: preserved vs fresh

- **Leave and come back (same visit):** the iframe is created on first open and afterwards only hidden (`visibility:hidden`, never `display:none`, never removed),
  so its JavaScript, scroll position, current page/route and form text are exactly as left.
- **Refresh, or reopen the Diary:** iframes exist only for the life of the diary page, so a reload starts every website fresh and loads it again on first open.
  A website's own `sessionStorage` / `localStorage` / IndexedDB are the browser's, not erased by the Diary.
- **Never erased:** `localStorage`, IndexedDB, cookies and the visitor's diary content. Nothing in the Diary deletes them to get a fresh session.
- **Optional integration:** a website can listen for `portal:session` (new `sessionId` per Diary load), `portal:pause` and `portal:resume` messages (`window.addEventListener('message', …)`, `event.data.source === 'diary-of'`),
  e.g. to pause video or timers while the site is hidden. Developers can call `DiaryPortal.reset(id)` to forget a session.

## Offline

A website opens offline once its files are on the device (they are downloaded the first time it is opened, or at once for the diary's owner who uploaded it). The previews on the pages are downloaded when the page is shown.
A site never opened on this device, with no connection, shows the "could not be opened" screen. The app's own cache never contains website files.

## Limits and decisions

- The camera does **not** literally pass through the picture's plane: it stops about 10% closer than the "exactly fills the screen" distance and the website dissolves in there.
  Going all the way through would make the page overlay (an HTML surface the size of the projected page) tens of thousands of pixels wide.
- The view turns by about 18 degrees during the dive (from the book's oblique angle to straight above the picture). Keeping the oblique angle would leave the picture as a
  skewed quad that cannot match the flat website.
- During the dive the page re-lays itself out at each size (editor behaviour), which shifts the picture by up to about 2% of its width on the paper; it tracks its place to
  under 1% every frame, and the shift is invisible once the picture fills the screen.
- Exit still shrinks a picture overlay onto the page (the camera is restored first, hidden behind it); only the entry is a camera move.
- **Security: an uploaded website runs with the diary page's own rights** (it has to: its files are served from this origin and its own storage must work), so its script could read this browser's diary data,
  including an Owner Key kept on this device. The owner uploads their own sites; anyone else is asked once per website and per visit (*"Open this website? … only if you trust the person who shared this diary"*).
  Only upload code you trust, and only open websites from diaries you trust. The sandbox attribute prevents navigating the diary away; it does not isolate storage.
- The website files are in a public bucket under unguessable paths (`<diary id>/websites/<site id>/…`) and the list is only returned after code + passcode are verified; whoever is given a file's link can fetch that file.
  Supabase serves HTML from storage as plain text; that is why the app downloads the files and serves them itself with the right content types.
- The browser Back button / Android back gesture is not tied to the arrow (it would go back inside the website or leave the app).
- A hidden website keeps running its timers; use the pause message to quiet it. Site files cached for offline are not size-limited.
- The Diary's piano is paused while a site is open and resumes on exit.
- Tests ran in headless Chromium with software WebGL (about 3 fps), so animation *smoothness* was measured by geometry, not by eye. Safari/Firefox are untested.

## Test report (headless Chromium, automated; software WebGL, so smoothness is verified by geometry, not by eye)

| Area | Result |
|---|---|
| **Camera dive:** camera distance to the picture shrinks every frame (6.49 -> 1.19 units); picture tracks its place on the paper to 0.76% of its width; no transform on the picture or the iframe; no overlay card while the camera moves | pass (19/19) |
| Apparent width grows 149 -> 711 px by perspective; keystone 0.93 -> 1.00; camera ends looking straight at the picture (0.0 degrees); view turn 18 degrees, never above 45 degrees/s | pass |
| Picture covers the whole viewport when the website is revealed; live website dissolves in; 3D loop suspended only after the camera arrived | pass |
| Exit restores the exact camera pose (0.0 units, 0.0 degrees) and the picture lands at 0.00 px from where it was; re-entering works | pass |
| Main flow: insert via toolbar, real click through the 3D page, full-screen site, interactions, exit, same spread, Scenario A (same iframe, scroll, counter, unsent text), second site, existing features | pass (30/30) |
| Scenario B (refresh) and C (new tab): fresh transient session, saved data and portal blocks intact | pass (11/11) |
| Failures: missing site -> message with retry/back (and the arrow), invalid/escaping entry rejected, missing preview and unknown id -> placeholder, registry `page` placed once | pass (14/14) |
| Edit bar (size, align, caption, custom preview, switch website, remove/undo), keyboard Tab/Enter and focus return | pass (16/16) |
| Phone viewport: tap to enter, 46 px arrow, no horizontal overflow, rotation while open | pass (10/10) |
| Service worker: iframe gets the website (not the diary) from IndexedDB, blob: fallback, offline | see `tools/cloud-tests/e2e_site_test.py` |
| Not tested: real-GPU smoothness, Safari/Firefox, a website with its own service worker, cross-origin entries | open |
