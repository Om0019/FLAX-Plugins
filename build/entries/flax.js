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
  getStreams: createProvider('FLAX Latino', [
    { label: 'SoloLatino', scrape: require('../../src/scrapers/sololatino').scrape },
    { label: 'Cinecalidad', scrape: require('../../src/scrapers/cinecalidad').scrape },
    { label: 'LaMovie', scrape: require('../../src/scrapers/lamovie').scrape },
    { label: 'Embed69', scrape: require('../../src/scrapers/embed69').scrape },
    { label: 'PelisPedia', scrape: require('../../src/scrapers/pelispedia').scrape },
    { label: 'OK.ru', run: runOkru, template: false }
  ])
};
