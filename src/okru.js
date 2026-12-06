/**
 * OK.ru (Odnoklassniki) Stremio addon — serverless port of the CloudStream
 * "OKRU" plugin's search and its shared OkRu extractor (Kraptor123/cs-Karma).
 *
 * Streams only, no catalogs: for an IMDb/TMDB id (tt… / tmdb:…) it searches OK.ru and
 * matches uploads by runtime. OK.ru hosts many clipped copies (e.g. a 50 min episode
 * uploaded as 8.6 min), so uploads whose duration is within RUNTIME_TOLERANCE of the
 * title's real TMDB runtime are listed first. When nothing is that close, the
 * title-matching uploads are shown anyway, with a warning.
 */
const cheerio = require('cheerio');
const { fetchTextWithTimeout } = require('./http');
const { createTtlCache } = require('./ttl-cache');
const tmdb = require('./tmdb');

const MAIN_URL = 'https://ok.ru';
const RUNTIME_TOLERANCE = 0.15;
const FETCH_TIMEOUT_MS = 8000;
const MAX_QUERIES = 4;
const MAX_RESOLVE = 3;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:135.0) Gecko/20100101 Firefox/135.0';
const GWT_REQUESTED = '9579ea2eT1774883610506';

const MANIFEST = {
  id: 'com.flax.okru',
  version: '1.1.0',
  name: 'OK.ru 🎞️',
  description: '[Serverless] Streams from OK.ru for any IMDb/TMDB title, filtered to uploads within 15% of the real runtime. No catalogs. Portado de la extensión CloudStream OKRU.',
  logo: 'https://t1.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://ok.ru&size=128',
  types: ['movie', 'series'],
  resources: [
    { name: 'stream', types: ['movie', 'series'], idPrefixes: ['tt', 'tmdb'] }
  ],
  catalogs: [],
  behaviorHints: { configurable: false }
};

const searchCache = createTtlCache({ maxEntries: 100 });
const embedCache = createTtlCache({ maxEntries: 200 });

const BASE_HEADERS = { 'User-Agent': USER_AGENT, 'Accept-Language': 'en-US,en;q=0.8', Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' };

async function getHtml(url) {
  const { res, text } = await fetchTextWithTimeout(url, { headers: BASE_HEADERS }, FETCH_TIMEOUT_MS);
  if (!res.ok) throw new Error(`OK.ru ${url} failed: HTTP ${res.status}`);
  return text;
}

// ---------------------------------------------------------------- search

/** First page of OK.ru's video search (about 20 results: id, title, duration in ms). */
async function searchVideos(query) {
  const key = query.toLowerCase();
  const cached = searchCache.get(key);
  if (cached) return cached;

  const url = `${MAIN_URL}/video/search?st.cmd=video&st.psft=showcase&st.m=SEARCH&st.ft=search&st.fuvh=on&st.furl=%2Fvideo%2Fshowcase&cmd=VideoContentBlock`;
  const { res, text } = await fetchTextWithTimeout(url, {
    method: 'POST',
    headers: { ...BASE_HEADERS, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ 'st.v.sq': query, 'gwt.requested': GWT_REQUESTED }).toString()
  }, FETCH_TIMEOUT_MS);
  if (!res.ok) throw new Error(`OK.ru search failed: HTTP ${res.status}`);
  const props = cheerio.load(text)('video-search-result').attr('data-props');
  const list = props ? (JSON.parse(props).videos || {}).list || [] : [];

  const items = list.map((it) => {
    const m = it.movie || {};
    if (!m.id) return null;
    return { id: String(m.id), title: String(m.title || it.name || '').trim(), durationMs: Number(m.duration) || 0 }; // OK.ru reports milliseconds
  }).filter((x) => x && x.title);
  if (items.length) searchCache.set(key, items, 10 * 60 * 1000);
  return items;
}

const minutes = (ms) => Math.round(ms / 60000);
const durationLabel = (ms) => (ms >= 3600000 ? `${Math.floor(ms / 3600000)}h ${String(minutes(ms % 3600000)).padStart(2, '0')}m` : `${minutes(ms)} min`);

// --------------------------------------------------------------- streams

const QUALITY = { mobile: [144, '144p'], lowest: [240, '240p'], low: [360, '360p'], sd: [480, '480p'], hd: [720, '720p'], full: [1080, '1080p'], quad: [1440, '1440p'], ultra: [2160, '2160p'] };

function findVideos(node) {
  if (Array.isArray(node)) {
    if (node.length && node.every((v) => v && typeof v === 'object' && typeof v.url === 'string' && typeof v.name === 'string')) return node;
    for (const item of node) { const found = findVideos(item); if (found) return found; }
  } else if (node && typeof node === 'object') {
    for (const v of Object.values(node)) { const found = findVideos(v); if (found) return found; }
  }
  return null;
}

/**
 * Reads the embed player's options the way the CloudStream extractor does.
 * Returns { videos: [{ quality, label, url }], ytId } or { error } (e.g. region block).
 */
async function resolveEmbed(videoId, { fresh = false } = {}) {
  const cached = fresh ? null : embedCache.get(videoId);
  if (cached) return cached;
  const html = await getHtml(`${MAIN_URL}/videoembed/${videoId}`);
  const $ = cheerio.load(html);
  const raw = $('[data-module=OKVideo]').attr('data-options');
  let result;
  if (!raw) {
    result = { error: /недоступно для региона|unavailable for the region/i.test(html) ? 'region' : 'no-player' };
  } else {
    let options = null;
    try { options = JSON.parse(raw); } catch { options = null; }
    let metadata = options && options.flashvars && options.flashvars.metadata;
    if (typeof metadata === 'string') { try { metadata = JSON.parse(metadata); } catch { metadata = null; } }
    const tree = metadata || options || {};
    const original = JSON.stringify(tree).match(/"originalUrl":"([^"]+)"/);
    const yt = original && original[1].replace(/\\\//g, '/').match(/(?:youtube\.com\/watch\?v=|youtu\.be\/)([\w-]{11})/);
    const videos = (findVideos(tree) || [])
      .filter((v) => !/youtube\.com|youtu\.be/.test(v.url))
      .map((v) => ({ quality: (QUALITY[v.name.toLowerCase()] || [0])[0], label: (QUALITY[v.name.toLowerCase()] || [0, v.name])[1], url: v.url.replace(/\\u0026/g, '&').replace(/\\\//g, '/') }))
      .sort((a, b) => b.quality - a.quality);
    result = yt ? { ytId: yt[1], videos: [] } : videos.length ? { videos } : { error: 'no-links' };
  }
  if (!result.error && !fresh) embedCache.set(videoId, result, 20 * 60 * 1000);
  return result;
}

/**
 * OK.ru ties each stream link to the IP that requested it (`srcIp=` in the URL), so a
 * link resolved by the Worker is useless to the player. Streams therefore point at
 * /okru/play/<id>?q=<quality>, which resolves a fresh link and relays the bytes within
 * one request, so both steps come from the same IP.
 */
function playUrl(origin, videoId, quality) {
  return `${origin}/okru/play/${videoId}.mp4?q=${encodeURIComponent(quality)}`;
}

async function videoStreams(videoId, origin, label = '', direct = false) {
  let resolved;
  try { resolved = await resolveEmbed(videoId); } catch (e) { resolved = { error: e.message }; }
  const prefix = label ? `${label} · ` : '';
  // direct = running on the viewer's device (Nuvio plugin): the link OK.ru hands out is
  // bound to this very IP, so the player can use it as is and nothing needs relaying.
  // A bare YouTube id or "open on ok.ru" link is no use to a plugin, so those are dropped.
  if (direct) {
    if (resolved.error || !resolved.videos) return [];
    return resolved.videos.map((v) => ({
      name: `OK.ru ${v.label}`,
      title: `${prefix}${v.label}`,
      url: v.url,
      quality: v.label,
      headers: { 'User-Agent': USER_AGENT, Referer: `${MAIN_URL}/`, Origin: MAIN_URL }
    }));
  }
  if (resolved.ytId) return [{ name: 'OK.ru → YouTube', title: `${prefix}YouTube`, ytId: resolved.ytId }];
  if (resolved.error) {
    // Region-blocked from the Worker, or OK.ru changed its player: let the user's own browser try.
    return [{ name: 'OK.ru', title: `${prefix}Open on ok.ru (${resolved.error})`, externalUrl: `${MAIN_URL}/video/${videoId}` }];
  }
  return resolved.videos.map((v) => ({
    name: `OK.ru ${v.label}`,
    title: `${prefix}${v.label}`,
    url: playUrl(origin || '', videoId, v.label),
    behaviorHints: { notWebReady: true }
  }));
}

const CDN_HOST = /(^|\.)(okcdn\.ru|mycdn\.me|ok\.ru|odnoklassniki\.ru|vkuser\.net)$/i;

/** Relays one OK.ru video: resolves a link bound to this request's IP, then streams it with Range support. */
async function play(request, videoId, quality) {
  if (!/^\d{5,20}$/.test(videoId)) return new Response('Bad video id', { status: 400 });
  const resolved = await resolveEmbed(videoId, { fresh: true });
  if (resolved.error || !resolved.videos.length) return new Response(`OK.ru video unavailable (${resolved.error || 'no links'})`, { status: 502 });
  const pick = resolved.videos.find((v) => v.label === quality) || resolved.videos[0];
  let target;
  try { target = new URL(pick.url); } catch { return new Response('Bad upstream url', { status: 502 }); }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') return new Response('Bad upstream url', { status: 502 });
  if (!CDN_HOST.test(target.hostname)) return new Response('Unexpected upstream host', { status: 502 });

  const headers = new Headers({ 'User-Agent': USER_AGENT, Referer: `${MAIN_URL}/`, Origin: MAIN_URL, 'Accept-Encoding': 'identity' });
  const range = request.headers.get('range');
  if (range) headers.set('Range', range);
  const upstream = await fetch(target.toString(), { method: request.method === 'HEAD' ? 'HEAD' : 'GET', headers, redirect: 'follow' });

  const out = new Headers({ 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
  for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag']) {
    const v = upstream.headers.get(h);
    if (v) out.set(h, v);
  }
  if (!out.has('content-type')) out.set('content-type', 'video/mp4');
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

// ------------------------------------------- runtime matching (IMDb / TMDB)

const normalize = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const JUNK = /\b(trailer|teaser|clip|review|reaction|promo|sneak peek|recap|behind the scenes)\b/;
const PART = /\b(part|pt|cd|disc)\s*[1-9]\b|\bчасть\s*[1-9]\b|\b[1-9]\s*(of|из)\s*[1-9]\b|\b[1-9]\s*\/\s*[1-9]\b/;

function episodeMarker(title) {
  const n = normalize(title);
  let m = n.match(/\bs\s?(\d{1,2})\s?e\s?(\d{1,3})\b/) || n.match(/\b(\d{1,2})x(\d{2,3})\b/);
  return m ? { season: parseInt(m[1], 10), episode: parseInt(m[2], 10) } : null;
}

function titleMatches(candidate, titles) {
  const hay = ` ${normalize(candidate)} `;
  return titles.some((t) => {
    const words = normalize(t).split(' ').filter(Boolean);
    return words.length && words.every((w) => hay.includes(` ${w} `) || (w.length > 3 && hay.includes(w)));
  });
}

/**
 * Splits candidates into those whose duration is within `tolerance` of the real
 * runtime and the rest. With no known runtime everything lands in `rest`,
 * longest first, so a short clip never outranks a full upload.
 */
function rankByRuntime(candidates, runtimeMin, tolerance = RUNTIME_TOLERANCE) {
  if (!runtimeMin) return { matched: [], rest: candidates.slice().sort((a, b) => b.durationMs - a.durationMs) };
  const scored = candidates.map((c) => ({ ...c, diff: Math.abs(c.durationMs / 60000 - runtimeMin) / runtimeMin }));
  scored.sort((a, b) => a.diff - b.diff);
  return { matched: scored.filter((c) => c.diff <= tolerance && !PART.test(normalize(c.title))), rest: scored.filter((c) => c.diff > tolerance || PART.test(normalize(c.title))) };
}

/** "The Rotten Files with Stephanie Soo" -> also "The Rotten Files" (uploads rarely repeat the host's name). Series only. */
function shortTitles(titles) {
  const out = [];
  for (const t of titles) {
    const head = t.split(/\s+(?:with|-|–|—)\s+|:\s+/i)[0].trim();
    if (head && head !== t && normalize(head).split(' ').length >= 2) out.push(head);
  }
  return out;
}

async function lookupTitle(type, rawId) {
  let m = rawId.match(/^(tt\d+)(?::(\d+):(\d+))?$/);
  let tmdbId = null;
  let kind = type === 'movie' ? 'movie' : 'tv';
  let season = null;
  let episode = null;
  if (m) {
    const found = await tmdb.findByImdbId(m[1]);
    if (!found) return null;
    tmdbId = found.id;
    kind = found.type === 'movie' ? 'movie' : 'tv';
    season = m[2] ? parseInt(m[2], 10) : null;
    episode = m[3] ? parseInt(m[3], 10) : null;
  } else if ((m = rawId.match(/^tmdb:(\d+)(?::(\d+):(\d+))?$/))) {
    tmdbId = m[1];
    season = m[2] ? parseInt(m[2], 10) : null;
    episode = m[3] ? parseInt(m[3], 10) : null;
  } else {
    return null;
  }

  const details = await tmdb.fetchFromTMDB(`/${kind}/${tmdbId}`, { language: 'en-US' });
  if (!details) return null;
  const titles = [details.title || details.name, details.original_title || details.original_name].filter(Boolean);
  const year = parseInt((details.release_date || details.first_air_date || '').slice(0, 4), 10) || null;
  let runtime = kind === 'movie' ? details.runtime : (details.episode_run_time || [])[0];
  if (kind === 'tv' && season != null && episode != null) {
    try {
      const ep = await tmdb.fetchFromTMDB(`/tv/${tmdbId}/season/${season}/episode/${episode}`, { language: 'en-US' });
      if (ep && ep.runtime) runtime = ep.runtime;
    } catch { /* fall back to the show's typical episode runtime */ }
  }
  const all = [...new Set(titles)];
  const matchTitles = kind === 'tv' ? [...new Set([...all, ...shortTitles(all)])] : all;
  return { kind, titles: all, matchTitles, year, runtime: runtime || null, season, episode };
}

async function handleExternalStream(type, rawId, origin, direct = false) {
  const info = await lookupTitle(type, rawId);
  if (!info) return { streams: [] };

  const pad = (n) => String(n).padStart(2, '0');
  const queries = [];
  for (const title of info.matchTitles) {
    if (info.kind === 'tv' && info.season != null) queries.push(`${title} S${pad(info.season)}E${pad(info.episode)}`);
    else queries.push(info.year ? `${title} ${info.year}` : title);
  }
  if (info.kind === 'movie') queries.push(info.titles[0]);

  const results = await Promise.all([...new Set(queries)].slice(0, MAX_QUERIES).map((q) => searchVideos(q).catch(() => [])));
  const seen = new Set();
  const candidates = [];
  for (const item of results.flat()) {
    if (seen.has(item.id) || !item.durationMs) continue;
    seen.add(item.id);
    if (JUNK.test(normalize(item.title)) || !titleMatches(item.title, info.matchTitles)) continue;
    if (info.kind === 'tv' && info.season != null) {
      const marker = episodeMarker(item.title);
      if (marker && (marker.season !== info.season || marker.episode !== info.episode)) continue;
    }
    candidates.push(item);
  }

  const { matched, rest } = rankByRuntime(candidates, info.runtime);
  const warn = matched.length === 0;
  const chosen = (warn ? rest : matched).slice(0, MAX_RESOLVE);
  console.log(`OKRU ${rawId}: runtime ${info.runtime || '?'} min, ${candidates.length} title matches, ${matched.length} within ±${RUNTIME_TOLERANCE * 100}%`);

  const lists = await Promise.all(chosen.map((c) => {
    const label = `${warn ? '⚠️ ' : ''}${durationLabel(c.durationMs)}${warn && info.runtime ? ` (expected ~${info.runtime} min)` : ''}`;
    return videoStreams(c.id, origin, label, direct);
  }));
  return { streams: lists.flat() };
}

async function handleStream(type, id, origin, direct = false) {
  if (/^(tt\d|tmdb:)/.test(id)) return handleExternalStream(type, id, origin, direct);
  return { streams: [] };
}

/** Routes /okru/* requests. Returns { status, body } or null. */
async function route(pathname, origin) {
  const path = pathname.replace(/^\/okru/, '') || '/';
  if (path === '/manifest.json') return { status: 200, body: MANIFEST };

  const stream = path.match(/^\/stream\/(movie|series)\/(.+)\.json$/);
  if (stream) return { status: 200, body: await handleStream(stream[1], decodeURIComponent(stream[2]), origin) };

  return null;
}

module.exports = {
  MANIFEST,
  handleStream,
  route,
  play,
  __test: { shortTitles, rankByRuntime, titleMatches, episodeMarker, normalize, resolveEmbed, searchVideos, handleExternalStream, searchCache, embedCache }
};
