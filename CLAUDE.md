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

- Keep ONE provider (`flax`). Nuvio runs only a few plugins at a time and an empty source holds its slot until timeout; separate per-source providers bring that problem back (and manifest-disabled plugins can't be toggled on in the app).
- Don't wait for slow sources: the provider answers as soon as there are streams (see `build/lib/runtime.js`).

- The Cloudflare Workers version lives in FLAX-Addons and must not be changed from here; `src/`
  here is a copy of its scrapers (plus the small plugin-only differences listed in README.md).
- Never put credentials (AIOStreams, API keys) in this repo: it is public.
