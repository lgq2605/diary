# Website portals

A diary page can hold a picture of an independent website. Clicking it zooms the picture from its exact place on the paper until it fills the
screen, the real website appears, and only that website is visible, with a small back arrow (which belongs to the Diary) in the top-left corner.

## Files

| File | Role |
|---|---|
| `Websites/registry.js` | The list of websites (id, title, entry, preview, aspect, background, page, sessionStorageKeys). The only thing to edit to add a site. |
| `Websites/<folder>/` | One independent website each. Never merged into the Diary. |
| `portal.js` | Everything dynamic: registry validation, kept-alive iframes, the zoom transition, the picture on the page and its edit bar, one-time placement. |
| `portal.css` | Styles for the picture, the three layers (iframes < zoom < back arrow) and the arrow. |
| `tools/src/diary-tiptap.js` → `vendor/tiptap.js` | The `websitePortal` Tiptap block (rebuilt bundle; it only describes the block, `portal.js` draws it). |
| `index.html` | Two small hooks in the scene script: `DiaryScene.suspend()/resume()` (stop/restart the 3D loop) and `audio()`. |
| `editor-toolbar.js` | The **Insert website** menu (hidden when the registry is empty). |
| `sw.js` | A `Websites/` branch (see "Offline"). |
| `.github/scripts/check-pwa.js` | Fails the deploy if a registered entry or preview file is missing. |

## How it works

**The block.** A portal is a page-document node `websitePortal {websiteId, width, align, caption, assetId?}`. It lives in the same Tiptap document as the text and
photos, so it is saved in IndexedDB, included in backups and works on any page, any number of times. A custom preview picture is stored as an ordinary photo asset
(`assetId`), so it survives the photo clean-up and backup/restore. If the website id is not in the registry, or the preview file is missing, the block shows a
neutral placeholder and keeps your content.

**Entering.** The picture carries four invisible corner markers; the browser reports where they really are on screen (the page is warped onto the 3D paper by a
`matrix3d`), so the zoom overlay starts exactly on the picture, perspective included, then flattens and grows to the viewport (about 1 s, same ease as the
camera moves). At the start of the zoom the 3D loop is suspended, so the whole machine works on the transition and on loading. The website loads in an iframe
*underneath* the overlay; when both are ready the overlay dissolves. With "reduce motion" the zoom is replaced by a short fade. If loading is slow a spinner
appears; if the page is missing, offline or times out there is a clear message with *Try again* / *Back to the diary*.

**Being inside.** Nothing of the diary is painted (`visibility`), reachable (`inert`) or drawn (3D loop and music stopped). The iframe has no toolbar, no sandbox
restrictions and its own scrolling, forms, history, storage and scripts. The arrow is a Diary element above the iframe's layer, so the site cannot cover it.
Keys are not passed to the diary while a site is open; **Esc** leaves when the Diary itself has focus.

**Leaving.** The arrow covers the website with its picture, hides the website (not destroys it), restarts the 3D scene, waits for it to lay the pages out again, and
reverses the zoom onto the picture's *current* place (it is re-measured, so rotating the phone while inside is fine). The diary never moved, so it is on the same
spread; nothing is navigated.

## Sessions: preserved vs fresh

- **Leave and come back (same visit):** the iframe is created on first open and afterwards only hidden (`visibility:hidden`, never `display:none`, never removed),
  so its JavaScript, scroll position, current page/route and form text are exactly as left.
- **Refresh, or reopen the Diary:** iframes exist only for the life of the diary page, so a reload starts every website fresh and loads it again on first open.
  `sessionStorage` is the one browser store that survives a refresh, so a website may declare `sessionStorageKeys: ['w1:']` in the registry: keys with those prefixes
  (and only those) are cleared every time the Diary loads. Every other key (the Diary's own, other websites') is left alone.
- **Never erased:** `localStorage`, IndexedDB, cookies and the visitor's diary content. Nothing in the Diary deletes them to get a fresh session.
- **Optional integration:** copy `Websites/website-02/js/diary-portal-client.js` into a website to receive `portal:session` (new `sessionId` per Diary load),
  `portal:pause` and `portal:resume` messages, e.g. to pause video or timers while the site is hidden. Developers can call `DiaryPortal.reset(id)` to forget a session.

## Offline

`sw.js` pre-caches the registry and every registered preview picture with the app. Website files are cached as they are visited (network first, copy kept in the
separate `portal-websites` cache, never touched by the app-update clean-up). A visited website therefore opens offline; one never visited shows the "could not be
opened" screen. **A website with no `Websites/` branch would receive the diary's own `index.html`** — keep websites inside `Websites/`.

## Limits and decisions

- The transition is an aligned overlay, not a camera move (the pages are HTML surfaces, so a camera move would not match; the overlay is exact).
- The sites are trusted: same origin, no sandbox, so a site can technically reach the Diary's storage. Only register your own projects. An entry outside
  `Websites/` is rejected (it could load the diary inside itself); absolute https URLs are allowed but cannot be inspected for errors.
- The browser Back button / Android back gesture is not tied to the arrow (it would go back inside the website or leave the app).
- A hidden website keeps running its timers; use the pause message to quiet it. Site files cached for offline are not size-limited.
- The Diary's piano is paused while a site is open and resumes on exit.
- Tests ran in headless Chromium with software WebGL (about 3 fps), so animation *smoothness* was measured by geometry, not by eye. Safari/Firefox are untested.

## Test report (headless Chromium, automated)

| Area | Result |
|---|---|
| Insert via toolbar, two sites, previews rendered, saved in page documents | pass |
| Zoom starts exactly on the picture (≤1 px, measured 0.01 px); grows monotonically to the full viewport; real click through the 3D-warped page | pass |
| Site is full-screen, diary hidden/inert, 3D loop not running (0 frames), arrow above the iframe | pass |
| Scroll, click, forms, internal links, localStorage inside the site | pass |
| Exit: reverse zoom lands on the picture (≤1.5 px), same spread, loop running, no leftovers | pass |
| Scenario A: same iframe, scroll, counter and unsent text preserved; second site keeps its route | pass |
| Scenario B (refresh) and C (reopen in a new tab): fresh transient session, saved note and portal blocks intact, unrelated sessionStorage untouched | pass |
| Existing features: typing, page turning, persistence | pass |
| Failures: missing site → message with retry/back; invalid or escaping entry rejected; missing preview → placeholder; unknown id → placeholder | pass |
| Edit bar: size, align, caption, custom preview upload/reset, switch website, remove/undo; keyboard Tab/Enter and focus return | pass |
| Registry `page`: placed once on a blank page, not on others | pass |
| Service worker: iframe gets the website (not the diary), precache, runtime cache, offline | pass |
| Phone viewport (touch, 46 px arrow, no horizontal overflow, rotation while open) | pass |
| Not tested: real GPU smoothness, Safari/Firefox, a website that sets its own service worker, cross-origin entries | open |
