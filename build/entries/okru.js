const okru = require('../../src/okru');
const { parseId, toNuvioStream, runWithBudget } = require('../lib/runtime');

/**
 * OK.ru is matched by runtime, not by Spanish title, so it does not go through the
 * scrape() runtime. It runs on the viewer's device, which is the IP OK.ru binds each
 * link to, so the links are handed to the player as they are.
 */
async function getStreams(tmdbId, mediaType, season, episode) {
  const ids = parseId(tmdbId);
  const type = mediaType === 'movie' ? 'movie' : 'series';
  const base = ids.imdbId || (ids.tmdbId ? `tmdb:${ids.tmdbId}` : null);
  if (!base) return [];
  const s = parseInt(season, 10);
  const e = parseInt(episode, 10);
  const id = type === 'series' && Number.isFinite(s) && Number.isFinite(e) ? `${base}:${s}:${e}` : base;
  return runWithBudget('OK.ru', async () => {
    const { streams } = await okru.handleStream(type, id, '', true);
    return (streams || []).map((stream) => toNuvioStream(stream, 'OK.ru', { template: false })).filter(Boolean);
  });
}

module.exports = { getStreams };
