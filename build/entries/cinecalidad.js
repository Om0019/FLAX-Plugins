const { createProvider } = require('../lib/runtime');
module.exports = { getStreams: createProvider('Cinecalidad', require('../../src/scrapers/cinecalidad')) };
