const { createProvider } = require('../lib/runtime');

module.exports = {
  getStreams: createProvider('Cinecalidad', [
    { label: 'Cinecalidad', scrape: require('../../src/scrapers/cinecalidad').scrape }
  ])
};
