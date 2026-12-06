<div align="center">
  <h1>🔌 FLAX-Plugins</h1>
  <p><strong>Spanish / Latino streams for <a href="https://github.com/NuvioMedia/NuvioMobile">Nuvio</a>, resolved on your device. No server.</strong></p>
</div>

## Install

Nuvio → **Settings → Plugins** → add this repository URL, then enable the sources you want:

```text
https://raw.githubusercontent.com/Om0019/FLAX-Plugins/main/manifest.json
```

Plugins are only available in Nuvio builds that ship them (sideloaded / non-store builds).

| Source | Notes |
|---|---|
| SoloLatino, Cinecalidad, LaMovie, Embed69, PelisPedia | Spanish-title search, then the host extractors |
| OK.ru | Matches uploads to the real runtime (±15%); clipped copies hidden |

## How this repo is organised

| Path | What it is |
|---|---|
| `manifest.json` | what Nuvio reads |
| `providers/` | **generated** bundles Nuvio downloads: commit them, don't edit by hand |
| `build/` | entry points, the TMDB-to-scraper glue, shims for Nuvio's runtime, and the esbuild script |
| `src/` | the scrapers and extractors, **copied from** [FLAX-Addons](https://github.com/Om0019/FLAX-Addons) (the Cloudflare Workers version, which this repo does not change) |
| `test/` | runs every bundle in a sandbox shaped like Nuvio's runtime |

```bash
npm install
npm test        # rebuilds providers/ and runs the sandbox tests
```

Always commit the rebuilt `providers/`: Nuvio serves those files, not the sources.

**Bump the version.** Nuvio only re-downloads a plugin when its `version` in `manifest.json` changes, so change the version of every plugin you touch. `npm test` fails (naming the plugin) if a bundle changed but its version did not.

### Keeping up with the Worker

`src/` is a copy, not a link. If a scraper is fixed in FLAX-Addons, copy the same files over (`src/okru.js`, `src/tmdb.js`, `src/http.js`, `src/unpacker.js`, `src/quality.js`, `src/stream-template.js`, `src/concurrency.js`, `src/ttl-cache.js`, `src/scrapers/{common,sololatino,cinecalidad,lamovie,embed69,pelispedia}.js`), then `npm test` and commit. Two small plugin-only differences to keep when copying: `okru.js` has a `direct` mode that returns device-bound links, and `sololatino.js` guards `getSetCookie`.

### Differences from the Worker

- Nuvio calls `getStreams(tmdbId, mediaType, season, episode)`; `build/lib/runtime.js` looks up Spanish titles on TMDB and calls each scraper.
- No server-side probing, ranking or `/proxy`: Nuvio plays the list and gets stream `headers` directly.
- Node's `crypto` is replaced by a crypto-js shim, `Buffer`/`process` are shimmed, and the bundle is Hermes-safe (async/await lowered).
- Each source stops after 15 s (`SCRAPER_SETTINGS.timeoutMs` to change) and refuses further requests after that, so one stuck source can't hold up the rest.
- AIOStreams and YouTube are not included.

Not run in the real Nuvio app from CI; try each source in-app after a change. Nuvio's cheerio is a smaller, jsoup-based version and its fetch limits page size.
