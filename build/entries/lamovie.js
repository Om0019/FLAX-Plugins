const { createProvider } = require('../lib/runtime');

module.exports = {
  getStreams: createProvider('LaMovie', [
    { label: 'LaMovie', scrape: require('../../src/scrapers/lamovie').scrape }
  ])
};
