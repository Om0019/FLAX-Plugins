const { createProvider } = require('../lib/runtime');
module.exports = { getStreams: createProvider('Embed69', require('../../src/scrapers/embed69')) };
