/**
 * Glue between Nuvio's `getStreams(tmdbId, mediaType, season, episode)` contract and the
 * `scrape(title, originalTitle, year, type, season, episode, opts)` scrapers the Worker
 * already uses.
 *
 * ONE provider runs every source. Nuvio only runs a handful of plugins at a time, and a
 * plugin whose site is slow or blocked holds its slot until it times out, so a source that
 * finds nothing would otherwise delay the ones that did. Here all sources share a slot and
 * race each other: the call answers as soon as there are streams (after a short grace for
 * the rest), and whatever has not finished by then is cancelled and dropped.
 *
 * Deliberately NOT repeated from the Worker's orchestrator: probing every URL for
 * playability, ranking by host health, and the /proxy relay. Nuvio ranks and plays the list
 * itself and sends `headers` straight to the player.
 */
const tmdb = require('../../src/tmdb');
const { setResultSink } = require('../../src/scrapers/common');
const { claimedQuality, formatQuality, qualityRank } = require('../../src/quality');
const { extractContainer } = require('../../src/stream-template');

// Nuvio hard-kills a plugin at 60s and discards everything, and a source that has not answered
// in ~10s is skipped for auto-play on TV. With nothing found there is little point waiting.
const BUDGET_MS = 12000;
// Once one stream exists, how long the other sources get to add theirs.
const GRACE_MS = 2500;
// ...unless this many are already in hand.
const ENOUGH_STREAMS = 8;
// Each source gets its own cap, so one that hangs is cut off by itself instead of holding the rest.
const SOURCE_MS = 6000;
// Other Spanish titles are a nice-to-have; TMDB normally answers in well under this.
const ALTERNATIVE_TITLES_MAX_WAIT_MS = 1000;

/** Accepts "550", "tmdb:550", "movie:550", "tt0137523" (and "tt…:1:2"). */
function parseId(raw) {
  const value = String(raw == null ? '' : raw).trim();
  const imdb = value.match(/^(tt\d+)/);
  if (imdb) return { imdbId: imdb[1], tmdbId: null };
  const numeric = value.match(/(\d+)(?::\d+:\d+)?$/);
  return { imdbId: null, tmdbId: numeric ? numeric[1] : null };
}

const normalizeType = (mediaType) => (mediaType === 'movie' ? 'movie' : 'series');

function toInt(value) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : null;
}

function cleanTitle(value) {
  return String(value || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
}

/**
 * What a stream says about itself: the scraper's own text (language, host such as "VOE" or
 * "StreamWish", "[HLS]"), then the quality and the file type when the text doesn't already say so.
 */
function describeStream(stream, quality) {
  const own = String(stream.title || '').replace(/\s+/g, ' ').trim() || 'Latino';
  const parts = [own];
  if (quality && !own.toLowerCase().includes(quality.toLowerCase())) parts.push(quality);
  const container = extractContainer(stream.url);
  if (container && !own.toLowerCase().includes(container)) parts.push(container);
  return parts.join(' • ');
}

/** Worker stream -> Nuvio stream. Returns null for anything a player cannot open. */
function toNuvioStream(stream, label) {
  if (!stream || typeof stream.url !== 'string' || !/^https?:\/\//i.test(stream.url)) return null;

  const claimed = claimedQuality(stream);
  const quality = formatQuality(claimed) || stream.quality || '';
  const headers = stream.headers || stream.behaviorHints?.proxyHeaders?.request;
  const out = {
    name: label,
    title: describeStream(stream, typeof quality === 'string' ? quality : ''),
    url: stream.url,
    quality: typeof quality === 'string' ? quality : '',
    provider: String(label).toLowerCase()
  };
  if (headers && Object.keys(headers).length > 0) out.headers = { ...headers };
  Object.defineProperty(out, '_rank', { value: qualityRank(claimed), enumerable: false });
  return out;
}

/** Best quality first (ties keep the order they arrived in), then "Source · Opción N". */
function numberStreams(streams, label) {
  return streams
    .map((stream, index) => ({ stream, index }))
    .sort((a, b) => (b.stream._rank - a.stream._rank) || (a.index - b.index))
    .map(({ stream }, i) => ({ ...stream, name: `${label} · Opción ${i + 1}` }));
}

function numberSetting(name, fallback, min, max) {
  const configured = Number(globalThis.SCRAPER_SETTINGS && globalThis.SCRAPER_SETTINGS[name]);
  return Number.isFinite(configured) && configured >= min ? Math.min(configured, max) : fallback;
}

/**
 * Runs `work(signal, add)` and answers as soon as it makes sense:
 *   - work finished, or
 *   - ENOUGH_STREAMS are in hand, or
 *   - GRACE_MS have passed since the first stream, or
 *   - BUDGET_MS have passed (returns whatever was found, not nothing).
 * Then aborts what is left, refuses any further request (see polyfills.js) and stops timers.
 * `add(rawStream, opts)` records a stream; the scrapers also feed it through the result sink.
 */
async function runWithBudget(label, work, options = {}) {
  const budgetMs = options.budgetMs || numberSetting('timeoutMs', BUDGET_MS, 200, 50000);
  const graceMs = options.graceMs != null ? options.graceMs : numberSetting('graceMs', GRACE_MS, 0, 30000);
  const enough = options.enough || ENOUGH_STREAMS;
  const controller = new AbortController();
  const flax = globalThis.__flax;
  const found = [];
  const seen = new Set();
  const timers = [];
  let openGate = () => {};
  const gate = new Promise((resolve) => { openGate = resolve; });
  let reason = 'done';

  const wait = (ms, why) => new Promise((resolve) => {
    timers.push(setTimeout(() => { reason = why; resolve(); }, ms));
  });

  const add = (raw, opts) => {
    const stream = toNuvioStream(raw, label);
    if (!stream || seen.has(stream.url)) return;
    seen.add(stream.url);
    found.push(stream);
    if (found.length === 1) timers.push(setTimeout(() => { reason = 'grace'; openGate(); }, graceMs));
    if (found.length >= enough) { reason = 'enough'; openGate(); }
  };

  if (flax) flax.deadline = Date.now() + budgetMs;
  setResultSink((raw) => add(raw));
  try {
    const finished = Promise.resolve().then(() => work(controller.signal, add)).then(() => {}, (error) => {
      console.error(`[${label}] failed:`, error && error.message);
    });
    await Promise.race([finished, gate, wait(budgetMs, 'budget')]);
  } finally {
    setResultSink(null);
    timers.forEach(clearTimeout);
    controller.abort();
    if (flax) { flax.deadline = 1; flax.stopTimers(); } // 1 = long past: anything still in flight is refused
  }
  console.log(`[${label}] ${found.length} stream(s) (${reason})`);
  return numberStreams(found, label);
}

function withDeadline(promise, ms) {
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function resolveTitle(type, ids) {
  let tmdbId = ids.tmdbId;
  let imdbId = ids.imdbId;
  let title = '';
  let originalTitle = '';
  let year = null;

  if (!tmdbId && imdbId) {
    const found = await tmdb.findByImdbId(imdbId);
    if (found) {
      tmdbId = String(found.id);
      title = found.title;
      originalTitle = found.originalTitle;
      year = found.year;
    }
  }
  if (!tmdbId) return null;

  if (!title) {
    const meta = await tmdb.getMetaDetails(type, tmdbId, { includeEpisodes: false });
    if (!meta) return null;
    title = meta.name;
    originalTitle = meta.originalTitle;
    year = meta.releaseInfo ? parseInt(meta.releaseInfo, 10) : null;
    imdbId = imdbId || meta.imdb_id || null;
  }
  return title ? { tmdbId, imdbId, title, originalTitle, year } : null;
}

async function resolveExtraTitles(type, info, pending) {
  try {
    const alternatives = await withDeadline(pending || tmdb.getAlternativeTitles(type, info.tmdbId), ALTERNATIVE_TITLES_MAX_WAIT_MS);
    const known = new Set([cleanTitle(info.title), cleanTitle(info.originalTitle)]);
    return (alternatives || []).filter((candidate) => {
      const clean = cleanTitle(candidate);
      if (!clean || known.has(clean)) return false;
      known.add(clean);
      return true;
    });
  } catch {
    return [];
  }
}

/**
 * @param {string} label
 * @param {Array<{label: string, scrape?: Function, run?: Function, template?: boolean}>} sources
 *   `scrape` is a Worker scraper (title-based); `run(ctx)` is for a source with its own lookup.
 */
function createProvider(label, sources) {
  return function getStreams(rawTmdbId, mediaType, season, episode) {
    const type = normalizeType(mediaType);
    const seasonNum = type === 'series' ? toInt(season) : null;
    const episodeNum = type === 'series' ? toInt(episode) : null;

    return runWithBudget(label, async (signal, add) => {
      const ids = parseId(rawTmdbId);
      // With a TMDB id in hand, the translations lookup runs alongside the title lookup.
      const pendingAlternatives = ids.tmdbId ? tmdb.getAlternativeTitles(type, ids.tmdbId).catch(() => []) : null;
      const info = await resolveTitle(type, ids);
      if (!info) {
        console.log(`[${label}] could not resolve ${rawTmdbId} on TMDB`);
        return;
      }
      const extraTitles = await resolveExtraTitles(type, info, pendingAlternatives);
      console.log(`[${label}] "${info.title}" (${info.year}) ${type} S${seasonNum} E${episodeNum}, ${sources.length} sources`);

      // Every source starts at once; each one's result lands via `add` the moment it exists.
      await Promise.all(sources.map(async (source) => {
        const own = new AbortController();
        const stop = () => own.abort();
        if (signal) { if (signal.aborted) stop(); else signal.addEventListener('abort', stop); }
        try {
          const job = source.run
            ? source.run({ info, type, season: seasonNum, episode: episodeNum, signal: own.signal })
            : source.scrape(info.title, info.originalTitle, info.year, type, seasonNum, episodeNum, {
              signal: own.signal, extraTitles, tmdbId: info.tmdbId, imdbId: info.imdbId
            });
          job.catch(() => {}); // a late failure after the cap must not surface
          const sourceMs = numberSetting('sourceTimeoutMs', SOURCE_MS, 100, 50000);
          const raw = await withDeadline(job, sourceMs);
          if (raw === null) console.log(`[${source.label}] gave up after ${sourceMs}ms`);
          for (const stream of raw || []) add(stream, { template: source.template !== false });
        } catch (error) {
          console.warn(`[${source.label}] failed:`, error && error.message);
        } finally {
          own.abort(); // cancels whatever that source still has in flight
        }
      }));
    });
  };
}

module.exports = { createProvider, runWithBudget, toNuvioStream, numberStreams, parseId, BUDGET_MS, GRACE_MS, ENOUGH_STREAMS };
