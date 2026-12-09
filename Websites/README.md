# Websites

Each folder here is an **independent website** (its own HTML, CSS, JavaScript, images, any internal layout). The Diary never merges their code:
it shows a picture of the site on a diary page and, when the visitor clicks it, opens the real site full-screen in an iframe.
`website-01` and `website-02` are small samples with different layouts — replace or delete them.

## Add a website

1. Copy the whole site into a new folder here, e.g. `Websites/my-site/` (any structure; use relative paths inside it).
2. Add a preview picture, e.g. `Websites/my-site/preview.jpg` (16:10 works best; a screenshot of the site's first screen is typical).
3. Add one entry to [`registry.js`](registry.js):

```js
{ id: 'my-site', title: 'My site', entry: 'Websites/my-site/index.html', preview: 'Websites/my-site/preview.jpg' }
```

4. Put it on a page: open the diary → **Edit** → click on a page → toolbar **Insert website** → choose it. Or add `page: 3` to the registry entry to have it
   placed once on diary page 3 (only if that page is still blank).

That is all: no build, no npm, no server. Run `node .github/scripts/check-pwa.js .` to catch typos (missing entry or preview file) before publishing.

Details, session behaviour and limits: [`../docs/PORTALS.md`](../docs/PORTALS.md).
