/**
 * The Nuvio plugin bundles (nuvio/providers/*.js) run in a sandbox that has none of
 * Node: no process, Buffer, require() beyond cheerio/crypto-js, no timers on TV, a
 * partial URL, and a fetch whose responses only carry headers.get/text/json.
 * These tests load every built bundle into a vm context shaped like that.
 *
 * Run `node build/build.js` first (npm test does).
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const providersDir = path.join(__dirname, '..', 'providers');
const manifest = require('../manifest.json');
const cryptoShim = require('../build/shims/crypto');

/** Response shaped like NuvioTV's bridge: no body, clone() or headers.entries(). */
function nuvioResponse(status, body, headers = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    url: '',
    headers: { get: (name) => lower[String(name).toLowerCase()] ?? null },
    text: () => Promise.resolve(text),
    json: () => { try { return Promise.resolve(JSON.parse(text)); } catch { return Promise.resolve(null); } }
  };
}

/** Results built inside the vm have that realm's Array.prototype; compare plain copies. */
const plain = (value) => JSON.parse(JSON.stringify(value));

function loadProvider(id, fetchImpl, { withTimers = false, hostTimers = null } = {}) {
  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    fetch: fetchImpl,
    AbortController,
    Date, Math, JSON, Promise
  };
  if (withTimers) { sandbox.setTimeout = setTimeout; sandbox.clearTimeout = clearTimeout; }
  if (hostTimers) { sandbox.setTimeout = hostTimers.set; sandbox.clearTimeout = hostTimers.clear; }
  sandbox.globalThis = sandbox;
  const context = vm.createContext(sandbox);
  const requireStub = (name) => {
    if (name === 'cheerio') return require('cheerio');
    if (name === 'crypto-js') return require('crypto-js');
    throw new Error(`Module '${name}' is not available`);
  };
  const module = { exports: {} };
  const wrapper = vm.runInContext(`(function (module, exports, require) {\n${fs.readFileSync(path.join(providersDir, `${id}.js`), 'utf8')}\n})`, context);
  wrapper(module, module.exports, requireStub);
  return { exports: module.exports, sandbox };
}

async function testCryptoShim() {
  const key = crypto.randomBytes(32);
  const iv = crypto.randomBytes(16);
  const plain = Buffer.from('{"hello":"wörld","n":[1,2,3]} padded to odd length!!');

  for (const alg of ['sha1', 'sha256', 'sha512', 'md5']) {
    assert.strictEqual(cryptoShim.createHash(alg).update('abc').update('déf').digest('hex'), crypto.createHash(alg).update('abc').update('déf').digest('hex'), alg);
  }
  assert.ok(cryptoShim.createHash('sha256').update('x').digest().equals(crypto.createHash('sha256').update('x').digest()));
  assert.ok(cryptoShim.createHash('sha256').update(Buffer.from([1, 2, 3])).update('a').digest().equals(crypto.createHash('sha256').update(Buffer.from([1, 2, 3])).update('a').digest()));

  // CBC with padding: the way embed69/pelispedia call it
  const enc = crypto.createCipheriv('aes-256-cbc', key, iv);
  const ct = Buffer.concat([enc.update(plain), enc.final()]);
  const dec = cryptoShim.createDecipheriv('aes-256-cbc', key, iv);
  assert.ok(Buffer.concat([dec.update(ct), dec.final()]).equals(plain));
  // ...and the unpacker's string form
  const dec2 = cryptoShim.createDecipheriv('aes-256-cbc', key, iv);
  assert.strictEqual(dec2.update(ct, undefined, 'utf8') + dec2.final('utf8'), plain.toString());
  // wrong key must throw like Node does, not return garbage
  assert.throws(() => { const d = cryptoShim.createDecipheriv('aes-256-cbc', crypto.randomBytes(32), iv); d.update(ct); d.final(); }, /bad decrypt/);
  // no padding
  const blocks = crypto.randomBytes(48);
  const raw = crypto.createCipheriv('aes-128-cbc', key.subarray(0, 16), iv); raw.setAutoPadding(false);
  const rawCt = Buffer.concat([raw.update(blocks), raw.final()]);
  const rawDec = cryptoShim.createDecipheriv('aes-128-cbc', key.subarray(0, 16), iv); rawDec.setAutoPadding(false);
  assert.ok(Buffer.concat([rawDec.update(rawCt), rawDec.final()]).equals(blocks));

  // GCM (filemoon): payload || tag, 12-byte IV, sizes that are not block multiples
  for (const size of [1, 15, 16, 17, 100, 333]) {
    const gkey = crypto.randomBytes(16);
    const giv = crypto.randomBytes(12);
    const data = crypto.randomBytes(size);
    const g = crypto.createCipheriv('aes-128-gcm', gkey, giv);
    const gct = Buffer.concat([g.update(data), g.final()]);
    const d = cryptoShim.createDecipheriv('aes-128-gcm', gkey, giv);
    d.setAuthTag(g.getAuthTag());
    assert.ok(Buffer.concat([d.update(gct), d.final()]).equals(data), `gcm ${size}`);
  }

  for (const digest of ['sha1', 'sha256', 'sha512']) {
    assert.ok(cryptoShim.pbkdf2Sync(Buffer.from('pw'), Buffer.from('salt'), 50, 32, digest).equals(crypto.pbkdf2Sync(Buffer.from('pw'), Buffer.from('salt'), 50, 32, digest)), digest);
  }
  assert.strictEqual(cryptoShim.randomBytes(16).length, 16);
  assert.match(cryptoShim.randomUUID(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
}

async function testPolyfills() {
  const { sandbox } = loadProvider('lamovie', () => Promise.reject(new Error('offline')));
  const run = (code) => vm.runInContext(code, vm.createContext(sandbox));
  // sandbox has no URL/timers, so the bundle's banner had to supply them
  assert.strictEqual(run(`(function(){ var u = new URL('https://Host.test:443/a/b?x=1#h'); u.searchParams.set('y', 'a b'); u.searchParams.append('x', '2'); return u.toString(); })()`), 'https://host.test/a/b?x=1&y=a+b&x=2#h');
  assert.strictEqual(run(`new URL('../z?q=1', 'https://a.test/b/c/d').href`), 'https://a.test/b/z?q=1');
  assert.strictEqual(run(`new URL('/abs', 'https://a.test/b/c').href`), 'https://a.test/abs');
  assert.strictEqual(run(`new URL('//cdn.test/x.m3u8', 'https://a.test/b').href`), 'https://cdn.test/x.m3u8');
  assert.strictEqual(run(`new URL('p.ts?k=1', 'https://a.test/b/c.m3u8').href`), 'https://a.test/b/p.ts?k=1');
  assert.strictEqual(run(`new URL('https://a.test:8080/x').origin`), 'https://a.test:8080');
  assert.strictEqual(run(`new URLSearchParams({ a: '1', b: 'x y' }).toString()`), 'a=1&b=x+y');
  assert.strictEqual(run(`new URLSearchParams('?q=a%20b&q=c').getAll('q').join('|')`), 'a b|c');
  assert.throws(() => run(`new URL('not a url')`), /Invalid URL/);

  // the TV timer stand-in honours the delay and clearTimeout
  const t0 = Date.now();
  await run(`new Promise(function (r) { setTimeout(r, 80); })`);
  assert.ok(Date.now() - t0 >= 75, 'setTimeout fired early');
  assert.strictEqual(await run(`new Promise(function (r) { var id = setTimeout(function () { r('fired'); }, 20); clearTimeout(id); setTimeout(function () { r('cleared'); }, 60); })`), 'cleared');
}

function testManifestShape() {
  // Mirrors what Nuvio's PluginManifestParser reads (checked against the Nuvio-maintained repo).
  assert.strictEqual(typeof manifest.name, 'string');
  assert.strictEqual(typeof manifest.version, 'string');
  assert.ok(Array.isArray(manifest.scrapers) && manifest.scrapers.length > 0);
  const ids = new Set();
  for (const s of manifest.scrapers) {
    for (const key of ['id', 'name', 'version', 'filename']) assert.strictEqual(typeof s[key], 'string', `${s.id}.${key}`);
    assert.ok(!ids.has(s.id), `duplicate id ${s.id}`); ids.add(s.id);
    assert.ok(/^[a-z0-9]+$/i.test(s.id), `${s.id}: ids are alphanumeric`);
    assert.ok(!/^https?:|^\//.test(s.filename) && s.filename.endsWith('.js'), `${s.id}: filename is relative to the manifest`);
    assert.ok(Array.isArray(s.supportedTypes) && s.supportedTypes.length, `${s.id}.supportedTypes`);
    assert.strictEqual(typeof s.enabled, 'boolean', `${s.id}.enabled`);
    assert.ok((s.formats || []).every((f) => ['mp4', 'mkv', 'm3u8', 'mpd'].includes(f)), `${s.id}: formats use m3u8, not hls`);
    assert.ok((s.contentLanguage || []).every((l) => /^[a-z]{2,3}$/.test(l)), `${s.id}.contentLanguage`);
  }
}

async function testBundlesAreSandboxSafe() {
  const declared = manifest.scrapers.map((s) => s.id).sort();
  assert.deepStrictEqual(fs.readdirSync(providersDir).map((f) => f.replace(/\.js$/, '')).sort(), declared);
  for (const scraper of manifest.scrapers) {
    assert.ok(fs.existsSync(path.join(__dirname, '..', scraper.filename)), scraper.filename);
    assert.ok(scraper.supportedTypes.every((t) => ['movie', 'tv'].includes(t)));
    const code = fs.readFileSync(path.join(providersDir, `${scraper.id}.js`), 'utf8');
    assert.ok(!/\basync\s+function\b|\bawait\s/.test(code.replace(/\/\/.*$/gm, '')), `${scraper.id}: async/await must be lowered for Hermes`);
    assert.ok(!/\?\?|\?\.[a-zA-Z_(\[]/.test(code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""')), `${scraper.id}: ?? / ?. must be lowered`);
    const secrets = ['Jason001', '4b990cd7-9058'];
    assert.ok(secrets.every((s) => !code.includes(s)), `${scraper.id}: AIOStreams credentials must not ship in a plugin`);

    // loads with only cheerio/crypto-js available and exposes the Nuvio contract
    const { exports } = loadProvider(scraper.id, () => Promise.resolve(nuvioResponse(404, '')));
    assert.strictEqual(typeof exports.getStreams, 'function', scraper.id);
    // unresolvable TMDB id and dead network both end as [], never as a throw
    assert.deepStrictEqual(plain(await exports.getStreams('999', 'movie', null, null)), [], scraper.id);
    assert.deepStrictEqual(plain(await loadProvider(scraper.id, () => Promise.reject(new Error('offline'))).exports.getStreams('999', 'tv', 1, 2)), [], scraper.id);
  }
}

async function testOkruEndToEndInSandbox() {
  const MIN = 60000;
  const esc = (o) => JSON.stringify(o).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const searchPage = (list) => `<video-search-result data-props="${esc({ videos: { list: list.map(([id, title, ms]) => ({ movie: { id, title, duration: ms, thumbnail: { big: 'https://i.test/p.jpg' } } })) } })}"></video-search-result>`;
  const embedPage = (videos) => `<div data-module="OKVideo" data-options="${esc({ flashvars: { metadata: JSON.stringify({ movie: { title: 'x' }, videos }) } })}"></div>`;
  const bodies = [];

  const fetchImpl = (url, init = {}) => {
    const u = String(url);
    if (u.includes('api.themoviedb.org/3/movie/7?')) return Promise.resolve(nuvioResponse(200, { title: 'A Film', original_title: 'A Film', runtime: 100, release_date: '2020-01-01' }));
    if (u.includes('/video/search')) {
      bodies.push(init.body);
      return Promise.resolve(nuvioResponse(200, searchPage([['1', 'A Film 2020', 100 * MIN], ['2', 'A Film 2020 (cut)', 9 * MIN], ['3', 'A Film trailer', 100 * MIN]])));
    }
    if (u.includes('/videoembed/1')) return Promise.resolve(nuvioResponse(200, embedPage([{ name: 'hd', url: 'https://vd1.okcdn.ru/?srcIp=1.2.3.4&id=9' }, { name: 'sd', url: 'https://vd1.okcdn.ru/?srcIp=1.2.3.4&id=8' }])));
    return Promise.resolve(nuvioResponse(404, ''));
  };

  const { exports } = loadProvider('okru', fetchImpl);
  const streams = plain(await exports.getStreams('7', 'movie', null, null));
  assert.deepStrictEqual(streams.map((s) => s.name).sort(), ['OK.ru 480p', 'OK.ru 720p']);
  assert.ok(streams.every((s) => s.url.startsWith('https://vd1.okcdn.ru/') && s.url.includes('srcIp=')), 'direct, device-bound links');
  assert.ok(streams.every((s) => s.title.startsWith('1h 40m') && s.headers.Referer === 'https://ok.ru/'));
  assert.deepStrictEqual(streams.map((s) => s.quality).sort(), ['480p', '720p']);
  assert.ok(bodies.length && bodies.every((b) => typeof b === 'string' && b.includes('st.v.sq=')), 'form body must reach the bridge as a string');
}

async function testAnswersEarlyAndKeepsPartialResults() {
  const never = new Promise(() => {});
  const lamovieHit = (u) => {
    if (u.includes('api.themoviedb.org/3/movie/550?')) return nuvioResponse(200, { title: 'El club de la pelea', original_title: 'Fight Club', release_date: '1999-10-15' });
    if (u.includes('/translations')) return nuvioResponse(200, { translations: [] });
    if (u.includes('/wp-api/v1/search')) return nuvioResponse(200, { data: { posts: [{ _id: 77, type: 'movies', title: 'El club de la pelea', original_title: 'Fight Club', slug: 'el-club-de-la-pelea' }] } });
    if (u.includes('/wp-api/v1/player')) return nuvioResponse(200, { data: { embeds: [{ url: 'https://player.example.net/e/abc123', server: 'Vimeos', lang: 'Latino', quality: '1080p' }] } });
    if (u.startsWith('https://player.example.net/')) return nuvioResponse(200, '<script>var p = {sources: [{file: "https://cdn.example.net/v/master.m3u8"}]};</script>', { 'content-type': 'text/html' });
    return null;
  };
  const fetchImpl = (url) => { const hit = lamovieHit(String(url)); return hit ? Promise.resolve(hit) : never; };

  // 1. answers as soon as the stream exists, not after the whole budget
  let { exports, sandbox } = loadProvider('lamovie', fetchImpl);
  sandbox.SCRAPER_SETTINGS = { timeoutMs: 8000, graceMs: 300 };
  let t0 = Date.now();
  let streams = plain(await exports.getStreams('550', 'movie', null, null));
  let took = Date.now() - t0;
  assert.strictEqual(streams.length, 1, JSON.stringify(streams));
  assert.strictEqual(streams[0].url, 'https://cdn.example.net/v/master.m3u8');
  assert.ok(took < 2000, `waited ${took}ms for sources that were never going to answer`);

  // 2. nothing found -> [] at the limit
  ({ exports, sandbox } = loadProvider('lamovie', () => never));
  sandbox.SCRAPER_SETTINGS = { timeoutMs: 400 };
  t0 = Date.now();
  assert.strictEqual(JSON.stringify(await exports.getStreams('550', 'movie', null, null)), '[]');
  assert.ok(Date.now() - t0 < 1500);
}

async function testNoResultsFinishInOneOrTwoRoundTrips() {
  // A title the site simply does not have: every request answers 200 with an empty page.
  // Titles and guessed addresses are tried at once, so the cost is a couple of round trips,
  // not one per title (that used to eat the whole time limit on a slow site).
  const LATENCY = 300;
  const real = global.fetch;
  const hits = [];
  global.fetch = async (url) => {
    hits.push(String(url));
    await new Promise((r) => setTimeout(r, LATENCY));
    const json = /wp-api|themoviedb/.test(String(url));
    return new Response(json ? JSON.stringify({ data: { posts: [] } }) : '<html><body>Sin resultados</body></html>', { status: 200, headers: { 'content-type': json ? 'application/json' : 'text/html' } });
  };
  const quiet = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = () => {};
  try {
    for (const [name, maxRoundTrips] of [['sololatino', 2], ['cinecalidad', 1], ['lamovie', 1]]) {
      const scraper = require(`../src/scrapers/${name}`);
      for (const [type, season, episode] of [['movie', null, null], ['series', 1, 1]]) {
        hits.length = 0;
        const t0 = Date.now();
        const out = await scraper.scrape('La Casa Imaginaria', 'The Imaginary House', 2021, type, season, episode, { tmdbId: '999999', extraTitles: ['Casa Fantasma', 'Otra Casa', 'Tercera Casa'] });
        const took = Date.now() - t0;
        assert.strictEqual(out.length, 0);
        assert.ok(took < LATENCY * (maxRoundTrips + 0.8), `${name} ${type}: ${took}ms for a title that does not exist (${hits.length} requests)`);
      }
    }
  } finally {
    global.fetch = real;
    Object.assign(console, quiet);
  }
}

async function testResultSink() {
  const { mapWithConcurrency, setResultSink } = require('../src/scrapers/common');
  const seen = [];
  setResultSink((r) => seen.push(r.url));
  const out = await mapWithConcurrency([1, 2, 3, 4], 2, async (n) => (n === 3 ? null : n === 4 ? [{ url: 'https://d' }, { nope: 1 }] : { url: `https://${n}` }));
  setResultSink(null);
  assert.strictEqual(out.length, 3);
  assert.deepStrictEqual(seen.sort(), ['https://1', 'https://2', 'https://d']);
  // no sink: behaves exactly as before, and a throwing sink can't break a scraper
  assert.strictEqual((await mapWithConcurrency([1], 1, async () => ({ url: 'https://x' }))).length, 1);
  setResultSink(() => { throw new Error('boom'); });
  assert.strictEqual((await mapWithConcurrency([1], 1, async () => ({ url: 'https://x' }))).length, 1);
  setResultSink(null);
}

async function testHungSourceIsCutOffOnItsOwn() {
  // Every site answers "nothing" at once, except Cinecalidad's, which never answers.
  const never = new Promise(() => {});
  const { exports, sandbox } = loadProvider('cinecalidad', (url) => {
    const u = String(url);
    if (u.includes('api.themoviedb.org/3/movie/550?')) return Promise.resolve(nuvioResponse(200, { title: 'El club de la pelea', original_title: 'Fight Club', release_date: '1999-10-15' }));
    if (u.includes('translations')) return Promise.resolve(nuvioResponse(200, { translations: [] }));
    if (u.includes('cinecalidad')) return never;
    return Promise.resolve(nuvioResponse(404, {}));
  });
  sandbox.SCRAPER_SETTINGS = { sourceTimeoutMs: 400 }; // overall budget stays at its 12s default
  const t0 = Date.now();
  assert.strictEqual(JSON.stringify(await exports.getStreams('550', 'movie', null, null)), '[]');
  const took = Date.now() - t0;
  assert.ok(took >= 380 && took < 3000, `hung source held the provider for ${took}ms, expected ~400`);
}

async function testNoLongTimerOutlivesThePlugin() {
  // Some hosts keep a plugin "running" until every timer it ever scheduled has come due, even
  // a cleared one. A single 12 s budget timer then holds every plugin for 12 s. Model that host.
  let latestDue = 0;
  const hostTimers = {
    set: (fn, ms, ...rest) => { latestDue = Math.max(latestDue, Date.now() + (Number(ms) || 0)); return setTimeout(fn, ms, ...rest); },
    clear: (id) => clearTimeout(id)
  };
  const hit = (u) => {
    if (u.includes('api.themoviedb.org/3/movie/550?')) return nuvioResponse(200, { title: 'El club de la pelea', original_title: 'Fight Club', release_date: '1999-10-15' });
    if (u.includes('/translations')) return nuvioResponse(200, { translations: [] });
    if (u.includes('/wp-api/v1/search')) return nuvioResponse(200, { data: { posts: [{ _id: 77, type: 'movies', title: 'El club de la pelea', original_title: 'Fight Club', slug: 'el-club-de-la-pelea' }] } });
    if (u.includes('/wp-api/v1/player')) return nuvioResponse(200, { data: { embeds: [{ url: 'https://player.example.net/e/abc123', server: 'Vimeos', lang: 'Latino', quality: '1080p' }] } });
    if (u.startsWith('https://player.example.net/')) return nuvioResponse(200, '<script>var p = {sources: [{file: "https://cdn.example.net/v/master.m3u8"}]};</script>', { 'content-type': 'text/html' });
    return nuvioResponse(404, '');
  };
  for (const [name, fetchImpl] of [['finds streams', (u) => Promise.resolve(hit(String(u)))], ['finds nothing', (u) => Promise.resolve(String(u).includes('themoviedb') ? hit(String(u)) : nuvioResponse(404, ''))]]) {
    latestDue = 0;
    const { exports } = loadProvider('lamovie', fetchImpl, { hostTimers });
    const t0 = Date.now();
    await exports.getStreams('550', 'movie', null, null);
    const done = Date.now();
    assert.ok(latestDue - done < 400, `${name}: a timer is still due ${latestDue - done}ms after the plugin returned (took ${done - t0}ms)`);
  }
}

async function testStuckSourceGivesUpOnTime() {
  const never = new Promise(() => {});
  const tmdbOk = (u) => u.includes('api.themoviedb.org/3/movie/550?')
    ? nuvioResponse(200, { title: 'El club de la pelea', original_title: 'Fight Club', release_date: '1999-10-15' })
    : u.includes('translations') ? nuvioResponse(200, { translations: [] }) : null;

  // 1. the source's search never answers -> [] shortly after the budget, not after 15s
  let { exports, sandbox } = loadProvider('lamovie', (url) => tmdbOk(String(url)) ? Promise.resolve(tmdbOk(String(url))) : never);
  sandbox.SCRAPER_SETTINGS = { timeoutMs: 300 };
  let t0 = Date.now();
  assert.strictEqual(JSON.stringify(await exports.getStreams('550', 'movie', null, null)), '[]');
  let took = Date.now() - t0;
  assert.ok(took >= 280 && took < 1500, `gave up after ${took}ms, expected ~300`);

  // 2. a request that is slow to answer must not be followed by more requests once the budget is gone
  const calls = [];
  ({ exports, sandbox } = loadProvider('lamovie', (url) => {
    const u = String(url);
    calls.push({ u, at: Date.now() });
    const ok = tmdbOk(u);
    if (ok) return Promise.resolve(ok);
    return new Promise((resolve) => setTimeout(() => resolve(nuvioResponse(200, { data: { posts: [] } })), 500));
  }));
  sandbox.SCRAPER_SETTINGS = { timeoutMs: 300 };
  t0 = Date.now();
  await exports.getStreams('550', 'movie', null, null);
  const afterBudget = calls.filter((c) => c.at - t0 > 320 && !c.u.includes('themoviedb'));
  await new Promise((r) => setTimeout(r, 700)); // let the slow answers land and any follow-ups fire
  assert.strictEqual(calls.filter((c) => c.at - t0 > 320 && !c.u.includes('themoviedb')).length, afterBudget.length);
  assert.strictEqual(afterBudget.length, 0, `requests started after the deadline: ${JSON.stringify(afterBudget)}`);

  // 3. nothing keeps spinning once the result is out (TV timer stand-in): a timer left over from
  //    an abandoned request must not fire afterwards
  ({ exports, sandbox } = loadProvider('lamovie', (url) => {
    const u = String(url);
    if (tmdbOk(u)) return Promise.resolve(tmdbOk(u));
    vm.runInContext('setTimeout(function () { globalThis.leftover = true; }, 500)', sandbox);
    return never;
  }));
  sandbox.SCRAPER_SETTINGS = { timeoutMs: 200 };
  await exports.getStreams('550', 'movie', null, null);
  await new Promise((r) => setTimeout(r, 800));
  assert.ok(!sandbox.leftover, 'timer stand-in kept running after the provider finished');
}

async function testLatinoSourceEndToEndInSandbox() {
  // LaMovie: search -> player -> embed page -> m3u8, all through the real bundle, with TMDB
  // alternative titles, URL building (searchParams.set), and header hand-over to the player.
  const seen = [];
  const fetchImpl = (url) => {
    const u = String(url);
    seen.push(u);
    if (u.includes('api.themoviedb.org/3/movie/550?')) return Promise.resolve(nuvioResponse(200, { title: 'El club de la pelea', original_title: 'Fight Club', release_date: '1999-10-15', external_ids: { imdb_id: 'tt0137523' } }));
    if (u.includes('/translations')) return Promise.resolve(nuvioResponse(200, { translations: [] }));
    if (u.includes('/wp-api/v1/search')) {
      assert.ok(/[?&]q=/.test(u) && /postType=any/.test(u), `search url lost its params: ${u}`);
      return Promise.resolve(nuvioResponse(200, { data: { posts: [{ _id: 77, type: 'movies', title: 'El club de la pelea', original_title: 'Fight Club', slug: 'el-club-de-la-pelea' }] } }));
    }
    if (u.includes('/wp-api/v1/player')) {
      assert.ok(/postId=77/.test(u) && /demo=0/.test(u), u);
      return Promise.resolve(nuvioResponse(200, { data: { embeds: [{ url: 'https://player.example.net/e/abc123', server: 'Vimeos', lang: 'Latino', quality: '1080p' }] } }));
    }
    if (u.startsWith('https://player.example.net/')) return Promise.resolve(nuvioResponse(200, '<html><script>var player = {sources: [{file: "https://cdn.example.net/v/master.m3u8"}]};</script></html>', { 'content-type': 'text/html' }));
    return Promise.resolve(nuvioResponse(404, ''));
  };
  const { exports } = loadProvider('lamovie', fetchImpl);
  const streams = plain(await exports.getStreams('550', 'movie', null, null));
  assert.strictEqual(streams.length, 1, JSON.stringify({ streams, seen }));
  assert.strictEqual(streams[0].url, 'https://cdn.example.net/v/master.m3u8');
  assert.strictEqual(streams[0].name, 'LaMovie');
  assert.ok(streams[0].headers && streams[0].headers['User-Agent'] && streams[0].headers.Referer, 'player headers must travel with the stream');
}

function testRuntimeMapping() {
  const { toNuvioStream, parseId } = require('../build/lib/runtime');
  assert.deepStrictEqual(parseId('550'), { imdbId: null, tmdbId: '550' });
  assert.deepStrictEqual(parseId('tmdb:550'), { imdbId: null, tmdbId: '550' });
  assert.deepStrictEqual(parseId('movie:550'), { imdbId: null, tmdbId: '550' });
  assert.deepStrictEqual(parseId('tt0137523'), { imdbId: 'tt0137523', tmdbId: null });
  assert.deepStrictEqual(parseId('tmdb:1399:1:2'), { imdbId: null, tmdbId: '1399' });
  assert.deepStrictEqual(parseId(null), { imdbId: null, tmdbId: null });

  const mapped = toNuvioStream({ name: 'Embed69', title: '🇲🇽 Latino 1080p', url: 'https://cdn.test/v/master.m3u8', behaviorHints: { notWebReady: true, proxyHeaders: { request: { Referer: 'https://x.test/' } } } }, 'Embed69');
  assert.strictEqual(mapped.url, 'https://cdn.test/v/master.m3u8');
  assert.deepStrictEqual(mapped.headers, { Referer: 'https://x.test/' });
  assert.strictEqual(mapped.name, 'Embed69');
  assert.ok(/Latino/.test(mapped.title) && /m3u8/.test(mapped.title));
  assert.strictEqual(toNuvioStream({ name: 'x', ytId: 'abc' }, 'x'), null);
  assert.strictEqual(toNuvioStream({ name: 'x', externalUrl: 'https://ok.ru/video/1' }, 'x'), null);
  assert.strictEqual(toNuvioStream({ name: 'x', url: 'javascript:alert(1)' }, 'x'), null);
  assert.strictEqual(toNuvioStream({ name: 'x', url: 'https://a.test/v.mp4' }, 'x').headers, undefined);
}

(async () => {
  await testCryptoShim();
  await testPolyfills();
  testRuntimeMapping();
  testManifestShape();
  await testBundlesAreSandboxSafe();
  await testOkruEndToEndInSandbox();
  await testLatinoSourceEndToEndInSandbox();
  await testHungSourceIsCutOffOnItsOwn();
  await testNoLongTimerOutlivesThePlugin();
  await testStuckSourceGivesUpOnTime();
  await testAnswersEarlyAndKeepsPartialResults();
  await testResultSink();
  await testNoResultsFinishInOneOrTwoRoundTrips();
  console.log('nuvio plugin tests passed');
})().catch((error) => { console.error(error); process.exit(1); });
