# FLAX-Plugins

Nuvio plugin repo. `providers/` is generated; see README.md for layout.

## Version rule (always)

Nuvio only re-downloads a plugin when its `version` in `manifest.json` changes. **Whenever a
plugin's behaviour changes, bump that plugin's own `version` in `manifest.json`** (patch for
fixes, minor for features), and bump the manifest's top-level `version` too. A change to shared
code (`build/`, `src/`) changes every plugin that bundles it, so bump each affected one.

`npm test` enforces this: `build/build.js` records each bundle's hash in `build/versions.json`
and fails if a bundle changed under an unchanged version. Commit `providers/`,
`manifest.json` and `build/versions.json` together.

## Other rules

- Streams are named `<Source> · Opción N` (best quality first, numbered after sorting) with the scraper's own text (language, host, [HLS]) plus quality and file type in the description. `src/stream-template.js` is not used for display; only its `extractContainer` is.

- Bump the repo version and every plugin's version together whenever anything in `manifest.json` changes (icons, names, code). Nuvio showed the repo at a new version while the plugins stayed on old details when only some were bumped.

- Plugin icons are the sites' own favicons in `logos/<id>.png`, referenced from `manifest.json` as raw GitHub URLs. Embed69's site serves no icon, so its logo is a supplied image.

- Never leave a long timer pending. Nuvio can hold a plugin until every timer it scheduled has come due, even cleared ones, so a 12 s budget timer made every plugin take 12 s. `build/shims/polyfills.js` turns every `setTimeout` into a chain of 150 ms timers; keep it, and keep `testNoLongTimerOutlivesThePlugin` passing.

- One plugin per source (sololatino, cinecalidad, lamovie, embed69, pelispedia). Each must exit at once when it has nothing, never wait out a timeout: keep the parallel searches, and don't add a serial step to a source. Manifest-disabled plugins can't be toggled on in the app, so keep `enabled: true`.
- Don't wait for slow sources: a plugin answers as soon as it has streams (see `build/lib/runtime.js`).

- The Cloudflare Workers version lives in FLAX-Addons and must not be changed from here; `src/`
  here is a copy of its scrapers (plus the small plugin-only differences listed in README.md).
- Never put credentials (AIOStreams, API keys) in this repo: it is public.
