# Cloud sync, Diary Codes and roles

Every diary has a **Diary Code** (its name), a **4-digit combination** for the physical lock, and an **Owner Key**.

| | what it is | what it allows |
|---|---|---|
| Diary Code + 4 digits | typed on the start slip, then dialled on the lock | **read** the diary (turn pages, scrapbook layouts, website portals, Calendar, Memories, Bookmarks, Mood) |
| Owner Key | made once when the diary is created, kept in the creator's browser | **write**: edit text, add/delete pages, photos, memories, bookmarks, favourites, moods, settings |

Reading and writing are different roles: someone who knows the code and the four digits is a *viewer*; only a browser that holds the Owner Key is an *owner*.
Viewers can still change purely local, per-device things: Day/Night mode and the music/sound volume.

The diary is stored in your own free [Supabase](https://supabase.com) project (Postgres + Storage). The website stays a pure static site (GitHub Pages is fine): there is
no server of yours to run. Every browser also keeps a copy in IndexedDB, so the diary opens and can be written offline; changes upload when the connection returns.

If you do nothing, the diary still works: with no credentials it is kept **only in the browser** (Diary Codes, lock and Owner Key behave the same, nothing is uploaded).

---

## 1. Set up Supabase (about 10 minutes, free)

1. Go to <https://supabase.com> → **Start your project** → sign in → **New project**. Pick any name and region and a database password (you will not need it for the app). Wait until the project is ready.
2. Open **SQL Editor** → **New query**. Open `supabase-schema.sql` from this repository, copy **all** of it, paste it, press **Run**.
   You should see *Success. No rows returned.* It is safe to run again after an update. This creates:
   - the tables `diaries`, `diary_pages`, `diary_photos`, `diary_daily_moods` (+ a private counter for wrong passcodes),
   - Row-Level Security with **no** public policies (nobody can list or read the tables directly), and the functions the website calls
     (`create_diary`, `check_diary_exists`, `unlock_diary`, `upsert_diary_page`, `delete_diary_page`, `upsert_diary_photo`, `delete_diary_photo`, `upsert_daily_mood`, `update_diary_settings`, plus `upsert_diary_pages` and `reorder_diary_pages`),
   - the public storage bucket **`diary-media`** and its two narrow policies.
3. **Storage bucket** — the script already creates `diary-media`. Check it: **Storage** (left menu) → you should see `diary-media` marked *Public*.
   If it is missing (some projects restrict SQL access to the storage schema), create it by hand: **New bucket** → name `diary-media` → switch **Public bucket** on → *Save*. Then run `supabase-schema.sql` again so the storage policies are added.
4. **Get the two values**: **Project Settings** (gear) → **API** (or **API Keys**):
   - **Project URL**, like `https://abcdefghijkl.supabase.co`
   - the **anon / public** key (a long text starting with `eyJ…`, or `sb_publishable_…` on newer projects).
   Never use the `service_role` / secret key in this site.
5. Open **`supabase-config.js`** and paste them:
   ```js
   const SUPABASE_URL = 'https://abcdefghijkl.supabase.co';
   const SUPABASE_ANON_KEY = 'eyJ…your anon key…';
   ```
   The anon key is meant to be public (it ships to every browser). By itself it can do nothing: the database answers only the functions above.
6. Commit and push (GitHub Pages redeploys), or reload your local test site. Done: the start slip now talks to the cloud.

## 2. Using it

**Create a diary (once).** On the start screen choose **Create a new diary** on the brass slip → type a Diary Code (it is checked live) → set the 4 digits → *Create diary*.
You are shown the **Owner Key** once. Save it, tick the box, continue. The key is also kept in **Settings → Owner key** on that device.
If an earlier diary already exists in this browser (from before Diary Codes), you are offered to bring it in.

**Open a diary.** Type the Diary Code on the slip (it says *Found it*), press anywhere, then turn the lock's wheels to the four digits. A link `https://your-site/?code=MY-DIARY` (or `#code=MY-DIARY`) fills the code in for you.
The lock checks the combination a moment after the last wheel stops; a wrong one rattles the lock and says so, and nothing restarts.

**Share for reading.** Send the link from **Settings → Sharing** and tell the person the four digits. They can read, never change.

**Write from a second device.** Open the diary there (code + digits → it opens *view only*) → **Settings → Owner key** (last Settings page) → type the Owner Key → **Unlock writing**. The device becomes an owner right away and keeps the key.

**Sync status** (bottom right while writing): *Syncing…* → *Saved*; *Offline – saved on this device* when there is no connection. Nothing is lost: the changes wait in a queue and upload by themselves.

**Upload a website (owner).** In edit mode choose **Websites** in the tool bar, then *A ZIP file…*, *A folder…* or *A single .html file…*. The start page, title and preview picture are found automatically and a clickable picture of the website is placed on the page you are writing. Websites belong to that diary only: they are stored in the `diary-sites` bucket under `<diary id>/websites/<site id>/` and listed by `unlock_diary` after the code and digits are accepted. Details and limits: [PORTALS.md](PORTALS.md). Delete one with the cross next to it in the same menu.

**Delete a page (owner).** In the page-tools bar under the book, press the bin. An empty page goes at once. A page with words, a photo, a website portal, a mood, a favourite, a bookmark or a memory first asks in a paper card. The diary always keeps one page (the bin is hidden when only one is left). Deleting a page also removes its photos, bookmark, favourite, memories and entry mood, here and in the cloud, and the pages after it are renumbered.

**Delete a photo.** Removing a picture from a page (the photo's *Remove* button, Backspace, replacing it, or deleting its page) deletes it for good: from this browser, the `diary_photos` row and the file in `diary-media`. Ctrl+Z right after still brings it back. Deletions made offline wait in a queue (`pending_deletes`, kept in this browser) and are sent when the connection is back or at the next unlock, so a deleted item never reappears.

> **After updating the app, run `supabase-schema.sql` again.** The photo-deletion fix needs its storage policy (Storage looks a file up before deleting it) and the `delete_daily_mood` function; uploaded websites need the `diary_websites` table, its two functions, the updated `unlock_diary` and the `diary-sites` bucket. Symptom of the old schema: pictures deleted in the diary stay in the bucket, and the app reports *"A deleted photo is still in the cloud storage"*.

## 3. How safe is it? (honest summary)

- Tables are closed to the public API. Passcode and Owner Key are never sent as typed: the browser sends a SHA-256 hash salted with the Diary Code, and the database hashes it again before storing or comparing.
- Every write function checks the Owner Key hash on the server. The browser also refuses to write as a viewer (`DiaryDocs.setReadOnly`, `cloud-store.js`), but that is only a convenience: the server is the real lock.
- A 4-digit passcode has only 10,000 possibilities, so the database throttles guesses: **12 wrong tries on a diary → it is locked for 5 minutes** (the owner key is a 160-bit secret and is not guessable).
  Someone who knows only the code could lock a diary out for a few minutes by guessing badly; they still cannot read it.
- Photos are served from a *public* bucket under unguessable paths (`<diary id>/<random photo id>`); the bucket cannot be listed. Anyone who is *shown* a photo (a viewer) could pass its link on.
  Storage cannot see the Owner Key, so its policies are narrow: files can only be **added** inside an existing diary's folder and **removed** once no photo row points at them; they can never be overwritten.
  A viewer who knows a diary's id could therefore upload stray files (wasted quota) but never replace or delete a real photo.
- Keep the Owner Key private. If it is lost *and* every browser that had it is cleared, the diary can still be read but nobody can edit it again (take **Save a backup** from time to time in *Settings → The diary*).
- This is a personal diary service, not a bank: anyone who gets both the code and the four digits can read.

## 4. Things to know

- **Last write wins per page.** If you edit the same page on two devices while one is offline, the newer edit replaces the other page's text on the cloud (the older one stays in that device's backup). Edits to different pages never clash.
- A viewer sees the diary as it was when they opened it; reload to see newer entries. An owner's other device picks up changes the next time the diary is opened.
- The whole diary is downloaded when it is opened (photos load lazily and are then cached). Very large diaries open more slowly.
- A diary made while Supabase was not configured stays in that browser only. To move it to the cloud: *Settings → Save a backup*, create a cloud diary, then *Restore a backup* inside it (owner).
- The first diary created on a device that already had the old single diary offers to keep it ("Bring in the … pages already written on this device").
- `?code=` links also work in the installed app. Delete the `diary-of--CODE` database in the browser's storage settings to forget a diary on a device (the cloud copy stays).
- Scrapbook mode: the database already has `mode` and `scrapbook_layout` columns and they are carried through sync, so that feature can be added later without another migration. (There is no scrapbook editor in the code yet.)

## 5. Troubleshooting

| message | meaning |
|---|---|
| "The cloud database is not set up yet" | `supabase-schema.sql` has not been run in this project (step 2) |
| "Can't reach the cloud" on the slip | no connection, wrong `SUPABASE_URL`, or the project is paused (free projects pause after a week of no use — open the dashboard and *Restore*) |
| "Sync problem – will retry" | open the browser console (F12); the first line says why. Most often: the Owner Key is not accepted (enter it again in Settings) |
| the slip never says *Found it* | the code was typed with other characters; use letters, digits, `-` or `_` (3–32). Spaces become dashes and accents are dropped |
| photo does not show for a viewer | the bucket `diary-media` is not *Public* |
| a website will not open for a viewer, or "files could not be found" | the bucket `diary-sites` is not *Public* (the schema creates it as public), or the schema was not run again after updating |
| "A deleted photo is still in the cloud storage" | run `supabase-schema.sql` again (it adds the storage policy that lets the app remove files) |

## 6. Testing the SQL and the app without Supabase

`tools/cloud-tests/` has a SQL test suite, a unit test for the merge logic and a browser test that run against a scratch Postgres. See `tools/cloud-tests/README.md`. These files are not used by the website.
