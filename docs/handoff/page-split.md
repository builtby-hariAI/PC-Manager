# Page split: handoff

Built by Hari - MIT License.

## What changed (installer/payload/Tools, installer/payload/StartHere)

- `build-gift-page.py` now treats 13 plain page modules as **lazy**: brain, clips, codestats, coding, energy, fans, inbox, iphone,
  library, netstats, settings, stats, storage (list in `make-lazy-manifest.js`, output `gift-lazy-manifest.json`).
  Everything else (charts, customize, askai, tour, greeting, jarvis, aichat, ready, life, care and the home widgets) stays eager.
- The shell gets a tiny loader (`gift-lazy-loader.js`) with a stub per lazy page (menu title + icon). The page's CSS and code load
  the first time its hash route is opened (`HGLazy.load`). Hash routes, nav, sub-tabs and the `HGViews` contract are unchanged.
- The glossary is JSON (`#data-glossary`); the info tooltips read it directly and the rows are drawn when `#gloss` is first opened.
- All `<style>` blocks are comment-stripped and whitespace-collapsed. CSS variables (Hari Signature theme hooks) are untouched.
- Re-generate the manifest after adding or changing a module's views: `node make-lazy-manifest.js` (dev machine only).

## Two output modes

1. **One file (default, and the committed prebuilt `index.html`)**: lazy code sits in inert `<script type="text/plain" data-lazy>`
   blocks, parsed and run only when needed and dropped after. Works with the current `electron/page.js` and `electron/main.js`
   unchanged, and with the installer's PowerShell `@@TOKEN@@` fallback (still one file).
2. **`--split`**: writes `StartHere/app/lazy/<module>.js|css` and a ~1.0 MB shell. Not allowed with `--prebuilt`.
   It needs one static route in `electron/main.js` (not edited here). In `registerProtocol`, before the `/` route:

```js
if (/^\/app\/lazy\/[a-z-]+\.(js|css)$/.test(u.pathname)) {
  try { return new Response(fs.readFileSync(path.join(payloadDir(), 'StartHere', u.pathname)), { status: 200, headers: {
    'content-type': u.pathname.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8',
    'cache-control': 'max-age=3600', 'x-content-type-options': 'nosniff' } }); }
  catch { return json(404, { ok: false, message: 'Not found' }); }
}
```

CSP already allows it (`script-src 'self'`, `style-src 'self'`). `electron/page.js` needs **no change**: its rewrites (placeholders,
token, `https?:` check, footer, `</head>`/`</body>` injection) all still match. If the route is missing, a lazy page shows
"This page could not load" with a Try again button; the rest of the app works.
