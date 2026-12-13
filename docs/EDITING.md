# Diary editing system — architecture, Phase 1 (surfaces), zoom, Phase 2 (traditional writing editor)

## 1. What the project actually is (verified from source)
- **3D engine:** Three.js **r128**, bundled as `three.min.js`. No React/Vue/framework. Everything is in `index.html` (one inline script) + `pwa.js` + `sw.js`.
- **No build system.** Static files, deployed by GitHub Pages Actions (`.github/workflows/deploy.yml`) after `check-pwa.js`; `sw.js` precaches a fixed `CORE` list and versions the app by a hash of those files.
- **Persistence:** none for diary content. Only `localStorage` flags (`diary-of-welcomed`, install state) and `sessionStorage` (reload guard). No IndexedDB.
- **The "open diary":** a group `diary` containing the page block `pgBlk` (right) and the front cover `covG` (hinged at the spine, rotated by `π − 0.01` when opened). States: `idle → anim → ready → toLock → lock → unlocking → toHome → opening → done`.
- **(Original state, before the multi-page work) there were no separate page meshes and no page turning.**
  - Right "page" = top face of `pgBlk` (3.95 × 5.4 units, pre-painted title page with ten printed rules).
  - Left "page" = inside face of the open cover board `covG.children[0]` (4.2 × 5.6 units, dotted endpaper). It is tilted ~0.6° and upside down, so its writable face is the board's other big face.
- **Camera (before the zoom was added):** perspective, ~72° pitch, FOV 56°, `fit()` re-frames on resize (portrait phones pull the camera back ×3.5), plus an idle sway of ±0.05 units (~±4 px at 1440 px wide). Since the open-book zoom (section 4b) the camera settles on the open book and holds still. Perspective is strong: the far edge of a page is ~16% narrower than the near edge, so an affine fit is not enough.
- Music is synthesized WebAudio started by the first click; the lock/hint/camera logic only listens to `#app` clicks and `pointermove`.

## 2. Architecture
**Layers**
1. *3D diary* (unchanged).
2. *Bridge* (`window.DiaryScene`, appended to the scene script): read-only — camera, `isOpen()`, per-page world-space face corners, page sizes, printed-rule data. The only line added to the render loop is a call to `DiaryScene.frame()` after `R.render`.
3. *Editing layer* (`editor.js`/`editor.css`): every frame projects each face's 4 corners through the live camera and applies an exact 3×3 homography as CSS `matrix3d` to an HTML surface. The surface's CSS size equals the page's on-screen size (re-laid-out only on >1% change), so text is crisp and the matrix only adds perspective. Works for any camera pose and any viewport.
4. *Content + storage* (next phases): below.

**Shared content model** (one source of truth for both modes)
```
Page   { id, spread, side, paper, blocks: Block[], frames: { [blockId]: Frame }, updatedAt }
Block  = { id, type:'text',  doc: <ProseMirror JSON> }
       | { id, type:'image', assetId, caption, alt }
       | { id, type:'deco',  kind, assetId? }
Frame  = { x, y, w, h, rot, z }      // page-relative units; kept even while in flow mode
```
- **Traditional mode** = one Tiptap editor per page whose document is *derived* from `blocks` (a `textBlock` container node and a `figure` node, both carrying `blockId`); edits are mapped back to `blocks` on change.
- **Scrapbook mode** = each block rendered as a positioned box from `frames` (one small Tiptap instance per text box, `<img>` for photos). Blocks with no frame get an auto-placed one.
- Switching modes only changes the *view*; `blocks` and `frames` persist in both, so no text, formatting or photo is lost. Reading order = `blocks` order.
- No Tiptap Pages extension: pagination is our own (see open issues).

**Storage (IndexedDB, no library):** DB `diary-of`; stores `meta`, `pages` (index `bySpread`), `assets` (`Blob`, mime, size, downscaled to ≤2000 px). Debounced autosave (~400 ms) + flush on `visibilitychange/pagehide`; `window.pwaUnsaved` then means "a write is pending". Service-worker updates never touch IndexedDB. Request `navigator.storage.persist()` and offer JSON+images export.

**Tiptap without a build step (done in Phase 2):** bundled once with esbuild into `vendor/tiptap.js` (401 KB / 126 KB gzip with all Phase 2 extensions), source and pinned versions in `tools/`, listed in `sw.js` `CORE`, `node_modules` ignored by `.gitignore`.

## 3. Compatibility concerns
1. **Pages on small screens** (right page, on screen). Before the zoom → after: 1440×900: 338×447 → 553×714 px; 1024×768: 237×312 → 397×514; iPad portrait: 173×226 → 296×384; phone landscape 844×390: 149×197 → 243×314; phone portrait 390×844: 87×113 → 149×193. Both pages stay visible, so portrait phones are still small; a dedicated single-page edit pose (a later camera change) would be needed for comfortable typing there.
2. **Fonts (done in Phase 2):** 15 woff2 files, 355 KB, latin + vietnamese subsets, all precached. `@fontsource-variable` packages name their families `'<Name> Variable'`; `fonts.css` renames them to the plain names the editor uses (otherwise everything silently falls back to system fonts). The site's original italic 600 title faces stay declared in `index.html`.
3. **iOS Safari** deletes script-written storage (IndexedDB included) after ~7 days without interaction for sites *not* installed to the Home Screen: persistence request, export, and an install nudge are needed.
4. **WebKit/Firefox untested:** only Chromium was available. Risk: `contenteditable` caret/selection inside a perspective `matrix3d` on Safari. Fallback if it misbehaves: an edit pose that is nearly top-down, using a 2-D `matrix()`.
5. **Virtual keyboard:** on Android Chrome the layout viewport shrinks, `resize` fires and `fit()` re-frames the whole scene while typing. Consider `interactive-widget=resizes-visual` in the viewport meta (untested on devices).
6. **Updates:** `pwaUnsaved` is wired now. With autosave it must return true only while a write is pending.
7. **Camera sway** is faded out by the zoom so pages hold still while writing (restore by removing the `(1-zs)` factor in the camera block of the render loop). Tracking was verified for both cases.
7b. **Perspective:** the zoomed camera is ~40% closer with the same FOV and angle, so convergence is stronger (right page far/near edge width 0.84 → 0.76). If that is too strong, blend in a slightly narrower FOV during the zoom.
8. **Multiple pages and page turning (done, section 4d).** The book is now a stack of sheets with a real turning sheet.

## 4b. Open-book zoom (camera)
- Starts when the scene reaches `PS==='done'` (≈3.0 s after the cover starts opening, i.e. just after it lands), lasts 2.6 s (0.8 s with `prefers-reduced-motion`), ease-in-out cubic like the site's other camera moves. Nothing moves before that.
- Same view direction as the home view (`dv`), same FOV. Aim point lerps from `tgt` to the book; distance interpolates geometrically, so zoom speed feels even. No rotation at any moment.
- `frameBook()` projects the real corners of the back cover, page block, spine and open cover through a scratch camera, shifts the aim until the *book* is centred and scales the distance until it fits inside the margins (`padX = max(16px, 4.5%)`, `padY = clamp(6.5%, 30, 60px)`). The brass clasp is not used for centring but must stay on screen. The ribbon is ignored. It runs on zoom start and on every `resize`.
- `DiaryScene.isSettled()` tells the editor when the zoom is over; the Edit pill appears then. On screens shorter than 520 px the pill moves to the bottom-right corner so it does not cover the pages.
- Verified (Chromium): zoom starts 3.0 s after the cover starts; speed 0 → peak → 0, no overshoot, no jumps (160 frames); final direction identical to home; book centred within 0.15 px and not cropped in 9 viewports from 360×640 to 2560×1080; editing surfaces within 0.11 px of the paper after the zoom, a further big camera move and every resize.

## 4c. Phase 2 — the traditional writing editor
**Modules** (plain scripts, loaded in this order by `index.html`; no build step for the site itself):
| File | Role |
|---|---|
| `vendor/tiptap.js` | Tiptap 3.35.0 + extensions as one static file (401 KB, 126 KB gzip). Built from `tools/src/diary-tiptap.js` with `cd tools && npm install && npm run build`; the output is committed, like `three.min.js`. Exposes `window.DiaryTiptap`. |
| `editor-doc.js` | **Data only** (`window.DiaryDocs`, schema 2 since the multi-page work): page records with stable ids, the page *order*, derived spreads, settings, `onChange`, `export()/import()` in plain JSON (see 4d). In memory only: no localStorage, nothing that can clash with the IndexedDB phase. |
| `book3d.js` | The physical pages: stacks, endpaper and the bendable turning sheet (see 4d). |
| `editor-nav.js` | Page controls: dock, jump menu, add page, numbering toggle, arrow/PageUp/PageDown keys, swipes. |
| `editor-page.js` | One Tiptap editor per page + the **page-full guard** (`window.DiaryPage`). No toolbar, camera or storage. |
| `editor-toolbar.js` | The toolbar UI (`window.DiaryToolbar`), driven by data tables for fonts, sizes and colours. Talks to whichever page editor is active. |
| `editor.js` | Page surfaces registered to the 3D paper (Phase 1 camera maths), reading/editing modes, glue. |
| `fonts.css`, `fonts/*.woff2` | Local writing fonts (latin + vietnamese subsets). |

**Tiptap extensions** (all 3.35.0, checked for duplicates): StarterKit (already includes Underline and undo/redo, so no separate packages; switched off: blockquote, code, codeBlock, horizontalRule, link, trailingNode, dropcursor, gapcursor and why, see the header of `tools/src/diary-tiptap.js`), `TextStyle` + `FontFamily` + `FontSize` + `Color` (all from `@tiptap/extension-text-style` in v3; do **not** also install `extension-color`/`extension-font-family`), `Highlight` (multicolor), `TextAlign`, `Subscript` + `Superscript` (made mutually exclusive: they are not by default), `Placeholder` (from `@tiptap/extensions`), and one small custom `Indent` extension (paragraph/heading `indent` 0–6, list items sink/lift). New dependencies, all build-time only: the eight `@tiptap/*` packages and `esbuild` in `tools/package.json`. Nothing is installed by the site or the deploy.

**Behaviour**
- Reading mode keeps the same editors, non-editable, drawn on the paper (no outlines, toolbar, pointer capture); edit mode makes them editable and shows the toolbar. Switching never touches the documents; undo history survives the round trip.
- **Page-full guard:** after each change the real rendered text height is compared with the writing area; a change that would overflow (typing, Enter, a size change, a paste) is undone as a whole (state incl. history) and the page flashes its "page full" note; an already-full page can still be edited down. Nothing is reverted mid-IME-composition (Vietnamese Telex/VNI); the check runs when it ends. Writing areas keep >8% margins and stay clear of the spine. Capacity: 16 lines on the left page, 10 on the right (the 10 printed rules of the title page).
- **Line grid:** every line sits on the page's line pitch (the printed rules on the right page; first baseline within 0.5 px of the rule at every tested size). Paragraph spacing is therefore 0: Enter twice for a blank line. `--para-gap` in `editor.css` opens paragraphs up if you prefer.
- **Sizes are stored in `em`** relative to the page's own text size (not px), so documents look the same on every screen; labels are nominal points (Normal = 14).
- **Paste:** text from elsewhere keeps its structure (bold, lists, headings) but loses foreign fonts/px sizes/colours; text copied from a diary page keeps everything.
- **Content model for later phases:** one JSON document per page keyed by page id; photos/captions/scrapbook add fields to `PageRecord` (e.g. `blocks`, `frames`) without changing `doc`. `DiaryEditor.showSpread(i)` is a developer hook (no UI) that proves per-page association; the 3D page-turning animation does not exist yet.

**Toolbar:** font family (Serif: Cormorant Garamond, EB Garamond, Georgia; Handwriting: Dancing Script, Patrick Hand, Great Vibes; Sans-serif: Nunito, system sans), size, text colour, highlight, bold/italic/underline/strike, superscript/subscript, paragraph style (text/title/heading/subheading), left/centre/right/justify, bullets, numbers, indent/outdent, undo/redo, select all, clear formatting. State is read back from the editor after every transaction. Desktop: one row; tablet: wraps to two; phone (<720 px wide or <520 px tall): essentials + a "more" button.

## 4d. Phase 2 extension — a diary with many pages, and real page turning
**Data model (`editor-doc.js`, schema 2).** Pages have unique, stable ids (`pg_<time><counter><random>`, never derived from position). The diary's *order* is a separate id list; page number = index + 1, so inserting or removing a page renumbers everything by itself and each page keeps its document. The inside of the front cover is one extra fixed, unnumbered page (`cover-inside`). Spreads are **derived**, not stored: slot 0 = cover, slot *j* = `order[j-1]`; spread *s* = slots 2s (left) and 2s+1 (right); `p` pages give `floor(p/2)+1` spreads and `ceil(p/2)` sheets. A missing slot is `null`: with an even page count the book ends on the back cover (no right page); with an odd count the last sheet has no back yet and cannot be turned. Settings (`pageNumbers`, default on) are kept apart from content; navigation state (current spread, turning) lives only in `editor.js`. `export()/import()` produce `{schema:2, coverId, order, settings, pages:[{id,kind,doc,updatedAt}]}`, the shape the IndexedDB phase will store. A new diary is a blank book of **10 sheets (20 pages)**: that is what the original 0.34-thick page block physically is (one sheet = 0.034), so turning a page moves one sheet, not a slab. "Add page" appends (the book grows; thickness caps at ~0.5).

**3D (`book3d.js`, added to the existing diary; nothing replaced).** The right stack is `pgBlk` scaled to the sheets still on the right; a left stack (child of the open cover, so it follows the cover's 0.57° tilt) grows with each turned sheet; the back cover gets endpaper that appears once the right stack is empty. One **turning sheet** is a closed, thick mesh (front, back, edges; 24 segments) bent along a curve that pivots about the spine: the outer edge leads, but no part may rotate past the orientation the sheet lands in (otherwise the edge curls down through the stack). It casts and receives shadows and uses the scene's materials and lights. Measured: it starts and lands flush to 0.00000 units, never dips below either stack in 101 sampled poses, thicknesses are exact at every spread, and the camera never moves. Ruled generic pages use the same ruling the writing layer snaps text to.

**Overlay while turning (`editor.js`).** HTML text cannot bend, so during a turn the sheet's two sides are drawn as 24 narrow **strips of the real page DOM** (clones), each warped onto its segment of the bent sheet by a perspective transform, showing the front or back depending on which way that segment faces. The pages underneath get a `clip-path` hole cut to the sheet's exact projected outline, so text vanishes only where paper covers it. The turn is driven from a pre-render hook (`DiaryScene.pre`) so the canvas and the overlay always use the same frame. Jumps of several spreads (menu, add page) flick up to 5 sheets quickly, each standing for several, with text hidden meanwhile, ending exactly on the target.

**Navigation (`editor-nav.js` + edge zones in `editor.js`).** Click the outer right/left edge of a page; Left/Right arrows when the editor doesn't need them (reading mode, focus outside the text, or the caret already at the very end/start of the page's text, which then continues on the next page); PageUp/PageDown always; touch swipes (in edit mode only when the swipe does not start inside the text); a dock with previous / current pages (opens a jump menu listing every spread, with a dot on pages that have writing) / next / add page / page-number toggle. Navigation is refused at the ends (`next()`/`prev()` answer `false`; edges and buttons disable). The caret is remembered per page and restored when returning.

**Page numbers** are drawn from the page's position (small Cormorant, muted brown, bottom outer corner, also on the turning sheet) and are never part of the document. The cover is unnumbered.

**Two bugs worth knowing about (both Tiptap behaviours):** its `focus()` and `blur()` commands defer the real DOM focus/blur to a later animation frame, so a deferred call could land after a later click or turn and steal focus. `DiaryPage.focus()/setEditable()` therefore set the selection and focus/blur synchronously.

## 4. Phase 1 — what was added
`editor.js`, `editor.css`, `docs/EDITING.md`; in `index.html`: a `<link>`, a deferred `<script>`, one call in the render loop, the read-only bridge at the end of the scene script, and (zoom) `OZ`, `frameBook()`, `zoomS()` plus a branch in the camera block; `sw.js`: two names added to `CORE`; `check-pwa.js`: syntax-checks `editor.js`; `README.md`.
Editor details: a click anywhere on a page (even its margin) starts writing there; the first text baseline is measured in the browser, so lines sit on the printed rules to <0.1 px. Debug aid: open the site with `?editdebug` (page outlines, corner dots, writing areas). Console: `DiaryEditor.enter() / exit() / text()`.

## 5. Verified in Chromium (software WebGL)
- Surface corners vs projected paper corners (browser-measured): ≤ 0.09 px across idle sway, a large camera move, and 1440×900, 1920×1080, 1024×768, 768×1024, 390×844, 844×390.
- Rendered texture rules vs prediction ≤ 0.16 px; independent 3D markers ≤ 0.18 px; text baselines on the printed rules to 0.04 px.
- Per-frame hook: ~0.03 ms while editing, ~0 while reading. Crisp at DPR 2.
- Edit button hidden until `done`; Esc and Done both exit; focus returns to the button; text survives re-entering; scene objects, sun, FOV and audio state unchanged; no console errors.

## 6. Next phase
Persistence (IndexedDB + autosave; `DiaryDocs` already exports/imports plain JSON) · **single-page edit view for phones** (see limits) · page turning (3D) · automatic continuation of text between pages · photos and captions · scrapbook mode · real-device tests (iOS Safari, Android Chrome) · keyboard-roving and screen-reader polish for the toolbar.

## 7. Phase 2 verification (Chromium, software WebGL) and known limits
Test suites (all pass): main editing 48/48, page-full guard + paste + per-page content + resize 38/38, touch/tablet/phone 20/20, fonts 9/9, camera-zoom regression 16/16.
Measured text size (normal text, CSS px): 1440×900 25.3 · 1366×768 23.5 · 1024×768 19 · iPad portrait 14.2 · phone landscape 11.6 · **phone portrait 7.1** (right page 149×193 px, line pitch 9.7 px).
- **Phone portrait is not comfortable.** Typing and every tool work, but both pages share a 390 px-wide screen. The fix is a single-page edit camera view (zoom to the page being written), not built because the brief keeps both pages visible.
- **Page turning** was added afterwards (section 4d); in Phase 2 itself test 9 was done at the data level.
- Only Chromium was available: iOS Safari / Firefox behaviour (caret inside the perspective transform, virtual keyboard resizing the viewport, focus after tapping toolbar buttons) is untested.
- Text is clipped at the page edge, never scrolled; when the page is full the user must delete or continue elsewhere (continuation is a later phase).
- Content is in memory only; a reload loses it (as specified). `pwaUnsaved()` stops automatic updates from reloading while text exists.
- Fonts download on demand when first used (precached by the service worker after install); text widths can change slightly when a font arrives, which re-checks the page-full state.

## Phase 3 — persistence, photos, backup

**Files.** `diary-store.js` (new: IndexedDB, photos, backup, save indicator), `tools/src/diary-tiptap.js` → `vendor/tiptap.js` (the `diaryImage` node and its editing view; rebuild with `npm run build` in `tools/`), `editor-page.js` (paste/drop of image files), `editor-toolbar.js` ("Insert photo", always visible), `editor-nav.js` (Export / Import backup buttons), `editor.css`, `index.html`, `sw.js`.

**Database `diary-of`, version 1** (`onupgradeneeded` runs each step from `oldVersion`, so a later version only adds its own step):
- `meta` (out-of-line key `'diary'`): `{ schema, coverId, order:[pageId], settings, savedAt }`
- `pages` (keyPath `id`): `{ id, kind:'text', doc:<Tiptap JSON>, updatedAt }`
- `assets` (keyPath `id`): `{ id, blob, type, name, w, h, bytes, createdAt }`

**Saving.** Each `DiaryDocs` change marks its page dirty; writes are debounced (700 ms) and flushed on page turn, mode change, `visibilitychange`, `pagehide` and `beforeunload`. A failed write keeps the pages dirty, shows "Save failed" and retries every 5 s and on the next change. Short notices (for example "no room") are not overwritten by Saving…/Saved. Photos no page refers to (older than 10 minutes) are deleted a few seconds after load.

**Photos.** Blobs in `assets`; the document holds `{ type:'diaryImage', attrs:{ assetId, nw, nh, width (% of the writing width), align, caption } }`. JPG, PNG, WebP, GIF, AVIF, BMP up to 25 MB; images over 1600 px or 900 KB are re-encoded (the optimised copy is what is kept). Insert by toolbar button, drag-and-drop or paste. New photos start at most ~42% of the page tall.
- Selecting a photo (click or tap) shows four corner handles (aspect ratio kept, 12-100 %; left handles grow when dragged left; a centred photo grows on both sides) and one floating tool bar above the dock: align left/centre/right, replace, remove, caption. The bar is outside the 3D page because the page is only ~150 px wide on a phone.
- Anything that would overflow the page (a bigger photo, a caption, a replacement, a new photo) is undone by the page-full guard and the visitor sees "There is no room on this page for that change" / "...for this photo"; the unused file is deleted.
- A missing asset shows "Photo unavailable".

**Backup.** Dock buttons export `diary-of-backup-YYYY-MM-DD.json` (`{ format:'diary-of-backup', version:1, diary:<export()>, assets:[{ id, type, w, h, data:<Base64> }] }`) and import one. Import validates the whole file first, asks before overwriting, then replaces assets and pages in one go.

**Tests run (Chromium with software WebGL, emulated devices).** Persistence/photos 17/17; photo editing and backup 33/33; Phase 2 multi-page 26/26; swipe logic 9/9; touch (phone portrait, phone landscape, tablet) 37/37; no-room cases 3/3. (The multi-page, swipe and touch runs were made one change before the last small notice fix.)

**Limits.** Not tested in Safari, Firefox or on real devices. The 10-minute photo clean-up has no automated test. A photo is only ~60 px wide on a phone in portrait because the book is small. Photos are stored as the optimised copy, not the original file; backups hold that copy. Clearing the site's data deletes the diary, so export backups regularly.

## Task 1 — reveal during the zoom, idle rendering, data safety, real bookmarks

**Writing layer during the opening and the zoom (`editor.js`).** The text layer is no longer created when the camera has settled. `DS.frame` mounts it as soon as the opening cover frees the pages (`DiaryScene.coverAngle >= SHOW_RIGHT`, ~95°) and fades it in (`.ed-root` opacity). The left page and the chapter tabs ride on the *inside of the cover*, which is seen edge-on while it swings, so they appear at `SHOW_LEFT` (~146°). A page that cannot be placed (degenerate quad) gets `.is-away` (`visibility:hidden`) and is never drawn where it was. `shown` = text visible; `live` = the camera has settled and the controls work (Edit, tabs, page turning, dock, `DiaryEditor.ready`). While the camera moves, a page is re-laid-out only when its on-screen size has changed by 7% (1% once settled); in between the homography simply scales the text. `layout()` does nothing on frames where the camera and the page surfaces have not moved (`sceneMoved()`).
`Book3D.init` used to thicken the page block from 0.34 to ~0.5 in one frame at that moment; the thickness now eases in over ~1 s (`grow` / `tEff()` in `book3d.js`), so text registered on the page never jumps.

**Idle rendering (`index.html`).** `busyNow()` decides each display frame. Busy (entrance, lock, opening/zoom, camera move, page turn, portal dive, Day/Night change, rattling plant/organizer, or `DiaryScene.wake(ms)`) = draw every frame. Otherwise (only leaves, dust, clock) = ~30 fps. `R.shadowMap.autoUpdate` is off: the shadow map is rebuilt on busy frames and on every 4th idle frame. A hidden tab or an open portal still stops the loop (`suspend`). Dust drift is per second (frame-rate independent). After the entrance (`t - t0 > 12.8 s`) the per-item physics sync is skipped. Modules that animate something outside those states must call `DiaryScene.wake(ms)`.

**Saving (`diary-store.js`, `editor-page.js`).** Dirty marks are versioned (`Marks`): a save clears only the versions it wrote, so text typed *while a save is in flight* is saved by the next flush (before, it was dropped and the store still said "saved"). `ctl.commit()` takes the editor's current content into `DiaryDocs` before the editor is destroyed or the pages turn (`commitAll()` in `goTo`, `exit`, `flickTo`), so a syllable still being composed (Telex / VNI / IME) is never lost. Photos replaced or removed during a visit are swept (after the 10-minute undo window) as well as at the next start.

**Bookmarks (`book3d.js`, `editor.js`).** Each bookmark is a satin ribbon in the 3D scene (`Book3D.setBookmarks`). It lies on the page it marks and hangs out of the bottom edge of the stack that page is in: a page still ahead → the right stack; a page already turned → the left stack; the page on view → on top of its stack. Its height comes from the sheet index (`BASE + (L − i − face)·t` on the right, `COVER_REST + (i + face)·t` above the cover on the left). While its sheet turns the ribbon follows the sheet's own surface and lands in the other stack; new ribbons slide out of the book, removed ones slide back. Clicking the hanging end turns to the page (`Book3D.pickBookmark`, screen-space, finger-sized on touch). The old flat `.ed-rib` and the permanent decorative strip of the closed diary (`DiaryScene.legacyRibbon`) are retired. Ribbons sit toward the outer corners (`RB_D`) so the centred dock does not hide them, use deep satin colours (the scene's light brightens them) and are never paper-coloured like the chapter tabs.
