const { createProvider } = require('../lib/runtime');
module.exports = { getStreams: createProvider('SoloLatino', require('../../src/scrapers/sololatino')) };
