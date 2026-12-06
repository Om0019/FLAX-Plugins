const { createProvider } = require('../lib/runtime');

module.exports = {
  getStreams: createProvider('Embed69', [
    { label: 'Embed69', scrape: require('../../src/scrapers/embed69').scrape }
  ])
};
