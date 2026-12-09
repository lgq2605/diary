/* Diary of — registry of the independent websites that can be opened from a diary page ("website portals").

   One entry per website. To add a website: copy its whole folder into Websites/, then add one entry below. Nothing else needs to change.
   (Full instructions: Websites/README.md and docs/PORTALS.md.)

   id                   unique, stable, letters/digits/-/_ ; a diary page's portal block refers to the website by this id, so never rename it once used
   title                shown in the "Insert website" list, as the picture's tooltip and for screen readers
   entry                the website's own start page, relative to the Diary's index.html (any folder layout inside the website is fine)
   preview              the picture shown on the diary page (any image; it is NOT the website, just the door to it). Visitors can override it per portal.
   aspect               optional, e.g. '16/10' (default). The preview's width/height ratio, so the page layout is known before the image loads
   background           optional CSS colour shown behind the website while it loads (default '#fff')
   page                 optional diary page NUMBER (1, 2, 3 ...). If that page is still completely blank, a portal for this website is placed on it ONCE
                        (never again, even if the visitor deletes it). Leave it out to place portals only by hand (edit mode -> "Insert website").
   sessionStorageKeys   optional list of sessionStorage key PREFIXES that belong to this website. They are cleared each time the Diary is loaded so the
                        website starts with a fresh transient session. localStorage and IndexedDB are NEVER touched. See docs/PORTALS.md ("Fresh sessions").

   This file is plain JavaScript on purpose (works from any static host, and the service worker reads it too to keep the previews available offline). */
(function (g) {
  g.DiaryWebsiteRegistry = [
    {
      id: 'website-01',
      title: 'Postcards',
      entry: 'Websites/website-01/index.html',
      preview: 'Websites/website-01/preview.jpg',
      aspect: '16/10',
      background: '#f6efe2',
      sessionStorageKeys: ['w1:']
    },
    {
      id: 'website-02',
      title: 'Task board',
      entry: 'Websites/website-02/index.html',
      preview: 'Websites/website-02/preview.jpg',
      aspect: '16/10',
      background: '#14171f',
      sessionStorageKeys: ['w2:']
    }
  ];
})(typeof window !== 'undefined' ? window : self);
