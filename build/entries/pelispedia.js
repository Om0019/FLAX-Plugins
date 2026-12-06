const { createProvider } = require('../lib/runtime');
module.exports = { getStreams: createProvider('PelisPedia', require('../../src/scrapers/pelispedia')) };
