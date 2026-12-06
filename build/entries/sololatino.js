const { createProvider } = require('../lib/runtime');

module.exports = {
  getStreams: createProvider('SoloLatino', [
    { label: 'SoloLatino', scrape: require('../../src/scrapers/sololatino').scrape }
  ])
};
