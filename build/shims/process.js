// Nuvio has no `process`. The scrapers only read process.env.*, which the app does
// not set either, so they fall back to their built-in defaults.
const env = {};
if (typeof globalThis !== 'undefined' && globalThis.TMDB_API_KEY) env.TMDB_API_KEY = globalThis.TMDB_API_KEY;
export const process = { env };
