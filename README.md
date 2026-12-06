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

## About this repository

Everything under `providers/` is **generated** — please don't edit it by hand. The source lives in
[FLAX-Addons](https://github.com/Om0019/FLAX-Addons) (`nuvio/` and `src/`), which also hosts the
Cloudflare Workers (Stremio) version. To update this repo, run in FLAX-Addons:

```bash
npm run publish:nuvio -- ../FLAX-Plugins
```

See [`nuvio/README.md`](https://github.com/Om0019/FLAX-Addons/blob/main/nuvio/README.md) there for how the plugin differs from the Worker and its known limits.
