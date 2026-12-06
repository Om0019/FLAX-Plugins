const { createProvider } = require('../lib/runtime');

module.exports = {
  getStreams: createProvider('PelisPedia', [
    { label: 'PelisPedia', scrape: require('../../src/scrapers/pelispedia').scrape }
  ])
};
