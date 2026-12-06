/**
 * Glue between Nuvio's `getStreams(tmdbId, mediaType, season, episode)` contract and the
 * `scrape(title, originalTitle, year, type, season, episode, opts)` scrapers the Worker
 * already uses. One provider is built per source so Nuvio can toggle them individually.
 *
 * What the Worker's orchestrator did that is deliberately NOT repeated here: probing
 * every URL for playability, ranking by host health, and the /proxy relay. Nuvio ranks
 * and plays the list itself and sends `headers` straight to the player.
 */
const tmdb = require('../../src/tmdb');
const { claimedQuality, formatQuality } = require('../../src/quality');
const { applyStreamTemplate } = require('../../src/stream-template');

// Nuvio hard-kills a plugin at 60s and throws away everything it had, and on TV a source that
// has not answered after ~10s is skipped for auto-play. A slow source should give up early
// rather than hold the others (or the viewer) up.
const PROVIDER_BUDGET_MS = 15000;
const ALTERNATIVE_TITLES_MAX_WAIT_MS = 2500;

/** Accepts "550", "tmdb:550", "movie:550", "tt0137523" (and "tt…:1:2"). */
function parseId(raw) {
  const value = String(raw == null ? '' : raw).trim();
  const imdb = value.match(/^(tt\d+)/);
  if (imdb) return { imdbId: imdb[1], tmdbId: null };
  const numeric = value.match(/(\d+)(?::\d+:\d+)?$/);
  return { imdbId: null, tmdbId: numeric ? numeric[1] : null };
}

function normalizeType(mediaType) {
  return mediaType === 'movie' ? 'movie' : 'series';
}

function toInt(value) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : null;
}

function cleanTitle(value) {
  return String(value || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
}

/** Worker stream -> Nuvio stream. Returns null for anything a player cannot open. */
function toNuvioStream(stream, label, { template = true } = {}) {
  if (!stream || typeof stream.url !== 'string' || !/^https?:\/\//i.test(stream.url)) return null;

  // The "Latino" description only fits the Spanish-dub sources; OK.ru keeps its own.
  const shown = template ? applyStreamTemplate(stream, label) : stream;
  const quality = formatQuality(claimedQuality(stream)) || stream.quality || '';
  const headers = stream.headers || stream.behaviorHints?.proxyHeaders?.request;
  const out = {
    name: shown.name,
    title: shown.title,
    url: stream.url,
    quality: typeof quality === 'string' ? quality : '',
    provider: label.toLowerCase()
  };
  if (headers && Object.keys(headers).length > 0) out.headers = { ...headers };
  return out;
}

function dedupe(streams) {
  const seen = new Set();
  return streams.filter((stream) => {
    if (seen.has(stream.url)) return false;
    seen.add(stream.url);
    return true;
  });
}

/**
 * Runs `work(signal)` under the provider budget. When the budget runs out the result is []
 * at once, the signal is aborted, and any request still to be made is refused (see
 * polyfills.js), so a stuck source cannot drag on. Always leaves the runtime tidy.
 */
function budgetFromSettings() {
  // Nuvio injects SCRAPER_SETTINGS; a `timeoutMs` there lets a user trade speed for reach.
  const configured = Number(globalThis.SCRAPER_SETTINGS && globalThis.SCRAPER_SETTINGS.timeoutMs);
  return Number.isFinite(configured) && configured >= 200 ? Math.min(configured, 50000) : PROVIDER_BUDGET_MS;
}

async function runWithBudget(label, work, budgetMs = budgetFromSettings()) {
  const controller = new AbortController();
  const flax = globalThis.__flax;
  if (flax) flax.deadline = Date.now() + budgetMs;
  try {
    const streams = await withDeadline(work(controller.signal), budgetMs, () => {
      console.warn(`[${label}] gave up after ${budgetMs}ms`);
      controller.abort();
    });
    console.log(`[${label}] ${streams ? streams.length : 0} stream(s)`);
    return streams || [];
  } catch (error) {
    console.error(`[${label}] failed:`, error && error.message);
    return [];
  } finally {
    if (flax) { flax.deadline = 1; flax.stopTimers(); } // 1 = long past: whatever is still in flight gets refused
  }
}

function withDeadline(promise, ms, onTimeout) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => { onTimeout(); resolve(null); }, ms);
  });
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

/**
 * @param {string} label    shown to the user, e.g. "SoloLatino"
 * @param {{scrape: Function}} scraper
 */
function createProvider(label, scraper) {
  return async function getStreams(rawTmdbId, mediaType, season, episode) {
    const type = normalizeType(mediaType);
    const seasonNum = type === 'series' ? toInt(season) : null;
    const episodeNum = type === 'series' ? toInt(episode) : null;
    const run = async (signal) => {
      const info = await resolveTitle(type, parseId(rawTmdbId));
      if (!info) {
        console.log(`[${label}] could not resolve ${rawTmdbId} on TMDB`);
        return [];
      }

      // Other Spanish dub names TMDB knows; sites do not agree on which one they use.
      let extraTitles = [];
      try {
        const alternatives = await withDeadline(tmdb.getAlternativeTitles(type, info.tmdbId), ALTERNATIVE_TITLES_MAX_WAIT_MS, () => {});
        const known = new Set([cleanTitle(info.title), cleanTitle(info.originalTitle)]);
        extraTitles = (alternatives || []).filter((candidate) => {
          const clean = cleanTitle(candidate);
          if (!clean || known.has(clean)) return false;
          known.add(clean);
          return true;
        });
      } catch { /* optional */ }

      console.log(`[${label}] "${info.title}" (${info.year}) ${type} S${seasonNum} E${episodeNum}`);
      const raw = await scraper.scrape(info.title, info.originalTitle, info.year, type, seasonNum, episodeNum, {
        signal,
        extraTitles,
        tmdbId: info.tmdbId,
        imdbId: info.imdbId
      });
      return dedupe((raw || []).map((stream) => toNuvioStream(stream, label)).filter(Boolean));
    };

    return runWithBudget(label, run);
  };
}

module.exports = { createProvider, runWithBudget, toNuvioStream, parseId, PROVIDER_BUDGET_MS };
