# Physical navigation tabs and sections

The book continues after the diary's own pages with five chapters: Calendar (2 spreads), Memories, Bookmarks, Mood (1 spread each) and Settings (2 spreads: appearance and the diary, then Sharing and the Owner key).

- **Data** (`editor-doc.js`): section pages have ids `sec:<section>:<n>`; a blank leaf `sec:pad` fills the right side of the diary's last spread when the diary has an even number of pages. Chapters are derived from the page count and never stored. Page records gain optional `date`, `mood`, `fav`; `extras` ({dailyMood, bookmarks, memories}) lives in the existing `meta` record. Backups include all of it; older backups still import.
- **Paper** (`book3d.js`): `setPaper(fn)` picks unruled paper for slots after the diary; `leftTopCorners` gives the tabs their place on the left stack.
- **Surfaces** (`editor.js`): a section page is drawn on the same page surfaces as writing pages (`.ed-sec`), also on turning sheets. `openSection`, `closeSection`, `openPage` move between chapters with the normal page turning.
- **Content** (`sections.js`), **tabs and page tools** (`tabs.js`), **styling** (`sections.css`).
- Memories are only ever added by hand (date popover in the dock, or the heart in the photo toolbar).
- Export / import of backups moved from the dock to Settings; music and sound preferences are stored in localStorage (`diary-audio`).

## Bookmarks in the book (Task 1)

Page bookmarks are drawn as real ribbons (see `docs/EDITING.md`, "Task 1"), not as a mark on the page: one per bookmark, lying on its page and hanging out of the bottom edge of the right stack (page still ahead) or the left stack (page already turned), riding on the sheet while it turns. They never use the far-left outer edge, which belongs to the five chapter tabs. The tabs appear with the left page, as the cover lands, but only react once the camera has settled (`DiaryEditor.ready`). Returning from a chapter restores the exact writing page and its unsaved text without any open/close animation (verified).
