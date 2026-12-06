const okru = require('../../src/okru');
const { createProvider } = require('../lib/runtime');

/**
 * OK.ru is matched by runtime, not by Spanish title, so it has its own lookup. It runs on the
 * viewer's device, which is the IP OK.ru binds each link to, so the links go to the player as is.
 */
async function runOkru({ type, season, episode, info }) {
  const base = info.imdbId || `tmdb:${info.tmdbId}`;
  const id = type === 'series' && season != null && episode != null ? `${base}:${season}:${episode}` : base;
  const { streams } = await okru.handleStream(type, id, '', true);
  return streams;
}

module.exports = {
  getStreams: createProvider('OK.ru', [{ label: 'OK.ru', run: runOkru, template: false }])
};
