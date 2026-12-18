# Diary of — installable web app (PWA)

Everything in this folder is the whole site. It has no external dependencies (three.js, the two fonts and the Supabase client are included),
so after the first visit it also opens offline.

## Diaries, Diary Codes and cloud sync
Each diary has a Diary Code, a 4-digit lock combination and an Owner Key (owner = can write, everyone else = view only).
Diaries are kept in a free Supabase project and cached in the browser; with no credentials they stay in the browser only.
**Setup, usage and safety notes: [docs/CLOUD_SYNC.md](docs/CLOUD_SYNC.md)** (run `supabase-schema.sql`, then fill in `supabase-config.js`).
Tests for the cloud parts live in `tools/cloud-tests/`.

## Put it online (HTTPS is required for installing)

**GitHub Pages with GitHub Actions (recommended — publish by pushing)**
1. Create a repository and upload *all* files and folders from this folder to the `main` branch, including the hidden
   `.github` folder (it holds the deploy workflow). Keep `icons/` and `fonts/`.
2. Repository → **Settings → Pages → Build and deployment → Source: "GitHub Actions"** (one time).
3. Push. The **Actions** tab runs "Deploy to GitHub Pages": it first checks that the service worker, manifest, icons and every
   file the app needs are present (a broken publish never replaces your working site), then deploys.
4. Your site is at `https://YOUR-NAME.github.io/YOUR-REPO/`. Every later `git push` updates it, and installed apps update by themselves.
If your default branch is `master`, change `branches: [main]` in `.github/workflows/deploy.yml`.
If you keep these files inside a sub-folder of a bigger repo, change `path: .` to that folder (and the check path above it).

**Other hosts:** Netlify / Cloudflare Pages / Vercel — drag this folder in (or connect the repo). No build step.

**Test on your computer first**
```
python3 -m http.server 8080
```
then open http://localhost:8080 in Chrome or Edge (localhost counts as secure).

## Check it works
Chrome/Edge → F12 → **Application** tab → *Manifest* (name, icons, "Installable") and *Service workers* (activated).
Lighthouse → *Progressive Web App* should pass.

## First visit and installing
On a visitor's first visit a small welcome letter appears ("Welcome to Diary of"). **Explore Diary** closes it; clicking the
dimmed background does nothing, so the scene never starts by accident. It is remembered in `localStorage`, so it never
returns — not after a refresh, not after it was dismissed. **Install as an App** appears under it only when the browser
really supports installing (Chrome, Edge, Android Chrome); it opens the browser's own install dialog, and if the visitor
declines it is never offered again. There is no install button anywhere else on the page. Safari and Firefox can still
install from their own menus (iPhone: Share → Add to Home Screen; Safari on Mac: File → Add to Dock).

## Updates are automatic
Just publish your changed files — there is no version number to bump and nothing to rebuild.
- The app is versioned by a hash of its files. On every launch, when the app comes back to the foreground, when the device
  goes back online, and every 30 minutes, the service worker revalidates the site (bypassing the browser cache).
- If anything changed it downloads the **complete** new version into a separate cache. A failed or partial download is
  discarded and the current version keeps working. Pages, scripts, fonts and icons always come from one consistent version.
- The new version is applied at a safe moment, with no popup: immediately while the start screen is showing,
  silently when the app window has been in the background for about a minute, or on the next launch.
  It never reloads in the middle of someone using the diary.
- `sw.js`, `index.html` and every other file are always re-checked with the server, so GitHub Pages' own caching
  cannot keep old files alive. Installed users keep their icon and never reinstall.

**For Phase 3 (writing in the diary):** the page exposes two hooks so an update can never lose text.
`window.pwaUnsaved = () => hasUnsavedText;` makes the update wait; `window.pwaIsIdle` (already set) says when reloading is free.
`editor.js` already sets `window.pwaUnsaved` (true while any text has been typed), so an update never reloads typed text away.

**See it working:** open the site, DevTools → Application → *Cache Storage*, change a file on the server, wait or
reopen the app — a new `diary-of-…` cache appears, then replaces the old one.

## Open-book zoom
When the opening animation has finished (`PS==='done'`), the camera dollies in along its normal viewing direction (same angle, same lens)
until the whole open book is centred with a small margin, then holds still. The framing is solved from the real meshes in `frameBook()`
and recomputed on every resize. Tuning knobs live in `frameBook()` (margins `padX`/`padY`) and `OZ.dur` (2.6 s).

## Diary editing
Once the diary has opened and the camera has settled, a small **Edit** pill appears at the bottom. **Edit** opens the writing tools: click either
page and write, format with the toolbar (fonts, size, colours, highlight, bold/italic/underline/strike, super/subscript, alignment, headings,
lists, indent, undo/redo, select all, clear formatting). **Done** or **Esc** returns to reading mode, which shows the same text on the pages.
The diary is a real, expandable book: it starts as a blank book of 20 pages (10 sheets) and **Add page** (+) appends more. Turn pages by clicking a
page's outer edge, with the left/right arrow keys (when the editor doesn't need them) or PageUp/PageDown, by swiping on a touch screen, or with the
dock's previous/next buttons; the page indicator opens a list to jump anywhere. Pages turn as real, bending sheets with shadows. Page numbers
(small, bottom outer corner) can be switched on or off from the dock. Each page holds its own text, cannot overflow (a quiet "page full" note
appears), and is kept in memory only until the saving phase, so a reload clears it. Add `?editdebug` to the address to draw the page outlines.

The editor is made of small plain scripts (no build step for the site): `vendor/tiptap.js` (Tiptap bundle), `editor-doc.js` (pages, order, settings), `book3d.js` (the physical sheets), `editor-nav.js` (page controls),
`editor-page.js` (one editor per page), `editor-toolbar.js`, `editor.js` (placing the pages on the 3D paper), `fonts.css` + `fonts/` (local fonts).
**Rebuilding `vendor/tiptap.js`** is only needed to change Tiptap extensions: `cd tools && npm install && npm run build`, then commit the new
`vendor/tiptap.js` (and keep it listed in `sw.js`). Design notes, measurements and the plan for the next phases are in [`docs/EDITING.md`](docs/EDITING.md).

## Website portals
A diary page can hold a picture of a **mini website that belongs to that diary**. The owner uploads it (**Websites → Upload** in the edit tool bar: a ZIP, a folder or a single `.html` file);
the entry page, title and preview picture are found automatically. In reading mode clicking the picture flies the camera into it and opens the real website full-screen, with a small back
arrow to return to the same page. Websites are private to their diary (kept in the browser and in that diary's own cloud storage, never in this repository) — see
[`docs/PORTALS.md`](docs/PORTALS.md). Files: `portal.js`, `portal.css`, `site-import.js`.

## Day / Night
A small sun/moon button (bottom-left) switches the 3D scene between the sunrise and a moonlit night: sky, moon, light colours, exposure, backdrop, lamp glow and the diary paper all change; no light or shadow is added. The choice is saved in `localStorage` (`diary-theme`) and applied before the first paint. Switching never restarts the entrance or the lock; it fades over about 1.7 s. The writing controls (`html[data-theme=night]` rules in `index.html`) switch to warm charcoal while the paper stays ivory.

## Files
`index.html` the site · `manifest.webmanifest` app name, icons, colours, standalone mode · `sw.js` offline cache + automatic updates ·
`portal.js` + `portal.css` + `site-import.js` website portals · `pwa.js` welcome letter, native install, service worker and updates · `desk-physics.js` the rigid-body physics for the things the diary pushes on its entrance (see [`docs/PHYSICS.md`](docs/PHYSICS.md); tests in `tools/physics-tests/`) · `editor*.js`, `editor.css`, `fonts.css`, `fonts/`, `vendor/tiptap.js` diary writing editor · `tools/` build tooling for the Tiptap bundle (not used by the site) · `.github/` Pages deploy workflow + safety check · `icons/` 192/512 (+ maskable), Apple and favicon icons ·
`_headers` optional (Netlify/Cloudflare) · `three.min.js`, `fonts/` bundled libraries
