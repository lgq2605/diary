# Website portals

A diary page can hold a picture of an independent website. Clicking it zooms the picture from its exact place on the paper until it fills the
screen (the camera of the 3D scene flies into the picture), the real website appears, and only that website is visible, with a small back arrow (which belongs to the Diary) in the top-left corner.

## Files

| File | Role |
|---|---|
| `Websites/registry.js` | The list of websites (id, title, entry, preview, aspect, background, page, sessionStorageKeys). The only thing to edit to add a site. |
| `Websites/<folder>/` | One independent website each. Never merged into the Diary. |
| `portal.js` | Everything dynamic: registry validation, kept-alive iframes, the zoom transition, the picture on the page and its edit bar, one-time placement. |
| `portal.css` | Styles for the picture, the three layers (iframes < zoom < back arrow) and the arrow. |
| `tools/src/diary-tiptap.js` → `vendor/tiptap.js` | The `websitePortal` Tiptap block (rebuilt bundle; it only describes the block, `portal.js` draws it). |
| `index.html` | Small additions to the scene script: the camera dive (`DiaryScene.portalDive()/portalRelease()`, a new camera branch next to the opening zoom), `suspend()/resume()` (stop/restart the 3D loop) and `audio()`. |
| `editor-toolbar.js` | The **Insert website** menu (hidden when the registry is empty). |
| `sw.js` | A `Websites/` branch (see "Offline"). |
| `.github/scripts/check-pwa.js` | Fails the deploy if a registered entry or preview file is missing. |

## How it works

**The block.** A portal is a page-document node `websitePortal {websiteId, width, align, caption, assetId?}`. It lives in the same Tiptap document as the text and
photos, so it is saved in IndexedDB, included in backups and works on any page, any number of times. A custom preview picture is stored as an ordinary photo asset
(`assetId`), so it survives the photo clean-up and backup/restore. If the website id is not in the registry, or the preview file is missing, the block shows a
neutral placeholder and keeps your content.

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

**Being inside.** Nothing of the diary is painted (`visibility`), reachable (`inert`) or drawn (3D loop and music stopped). The iframe has no toolbar, no sandbox
restrictions and its own scrolling, forms, history, storage and scripts. The arrow is a Diary element above the iframe's layer, so the site cannot cover it.
Keys are not passed to the diary while a site is open; **Esc** leaves when the Diary itself has focus.

**Leaving.** The arrow covers the website with its picture, hides the website (not destroys it), puts the camera back on the settled book view (`portalRelease`, hidden behind
the picture), restarts the 3D scene, waits for it to lay the pages out again, and shrinks the picture onto its *current* place (it is re-measured, so rotating the phone while inside is fine). The diary never moved, so it is on the same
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

- The camera does **not** literally pass through the picture's plane: it stops about 10% closer than the "exactly fills the screen" distance and the website dissolves in there.
  Going all the way through would make the page overlay (an HTML surface the size of the projected page) tens of thousands of pixels wide.
- The view turns by about 18 degrees during the dive (from the book's oblique angle to straight above the picture). Keeping the oblique angle would leave the picture as a
  skewed quad that cannot match the flat website.
- During the dive the page re-lays itself out at each size (editor behaviour), which shifts the picture by up to about 2% of its width on the paper; it tracks its place to
  under 1% every frame, and the shift is invisible once the picture fills the screen.
- Exit still shrinks a picture overlay onto the page (the camera is restored first, hidden behind it); only the entry is a camera move.
- The sites are trusted: same origin, no sandbox, so a site can technically reach the Diary's storage. Only register your own projects. An entry outside
  `Websites/` is rejected (it could load the diary inside itself); absolute https URLs are allowed but cannot be inspected for errors.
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
| Service worker: iframe gets the website (not the diary), precache, runtime cache, offline | pass |
| Not tested: real-GPU smoothness, Safari/Firefox, a website with its own service worker, cross-origin entries | open |
