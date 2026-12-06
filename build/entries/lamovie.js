const { createProvider } = require('../lib/runtime');
module.exports = { getStreams: createProvider('LaMovie', require('../../src/scrapers/lamovie')) };
