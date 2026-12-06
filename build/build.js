#!/usr/bin/env node
/**
 * Bundles build/entries/<id>.js into providers/<id>.js, one self-contained file
 * per source, for Nuvio's sandboxed JS runtime.
 *
 *   node build/build.js            all providers
 *   node build/build.js okru       just one
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const root = __dirname;
const entriesDir = path.join(root, 'entries');
const repoRoot = path.join(root, '..');
const outDir = path.join(repoRoot, 'providers');
// Node builtins that must not survive into a bundle: Nuvio has none of them.
const FORBIDDEN = ['crypto', 'buffer', 'fs', 'path', 'stream', 'http', 'https', 'zlib', 'os', 'url', 'util', 'events', 'node:'];
// The only modules Nuvio's require() knows about.
const ALLOWED_REQUIRE = new Set(['cheerio', 'crypto-js']);

function listEntries() {
  return fs.readdirSync(entriesDir).filter((f) => f.endsWith('.js')).map((f) => path.basename(f, '.js'));
}

async function build(id) {
  const outfile = path.join(outDir, `${id}.js`);
  await esbuild.build({
    entryPoints: [path.join(entriesDir, `${id}.js`)],
    outfile,
    // Fixed so the bundle's path comments (and so the committed output) don't depend on the cwd.
    absWorkingDir: repoRoot,
    bundle: true,
    platform: 'neutral',
    format: 'cjs',
    mainFields: ['main'],
    // es2016 lowers async/await to generators (Hermes chokes on async in dynamic code),
    // plus ?. ?? and object spread.
    target: 'es2016',
    external: ['cheerio', 'crypto-js'],
    alias: { crypto: path.join(root, 'shims/crypto.js') },
    inject: [path.join(root, 'shims/process.js'), path.join(root, 'shims/buffer-global.js')],
    banner: { js: fs.readFileSync(path.join(root, 'shims/polyfills.js'), 'utf8') },
    legalComments: 'none',
    logLevel: 'warning'
  });

  const code = fs.readFileSync(outfile, 'utf8');
  const required = new Set([...code.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]));
  for (const name of required) {
    if (!ALLOWED_REQUIRE.has(name)) throw new Error(`${id}: bundle requires "${name}", which Nuvio does not provide`);
  }
  for (const name of FORBIDDEN) {
    if (new RegExp(`from\\s+["']${name}`).test(code)) throw new Error(`${id}: bundle imports "${name}"`);
  }
  return { id, bytes: Buffer.byteLength(code) };
}

/**
 * Nuvio only re-downloads a plugin when its manifest version changes, so every change to a
 * bundle needs a version bump for that plugin. build/versions.json remembers each bundle's
 * hash at the version it was released as; a changed bundle under an unchanged version fails
 * the build, and a bumped version records the new hash.
 */
function checkVersions(manifest, ids) {
  const lockFile = path.join(root, 'versions.json');
  const lock = fs.existsSync(lockFile) ? JSON.parse(fs.readFileSync(lockFile, 'utf8')) : {};
  const stale = [];
  for (const id of ids) {
    const entry = manifest.scrapers.find((s) => path.basename(s.filename, '.js') === id);
    if (!entry) continue;
    const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(outDir, `${id}.js`))).digest('hex');
    const known = lock[id];
    if (known && known.sha !== sha && known.version === entry.version) stale.push(`${id} (still ${entry.version})`);
    else lock[id] = { version: entry.version, sha };
  }
  if (stale.length) {
    throw new Error(`These plugins changed but their version in manifest.json did not: ${stale.join(', ')}. Bump each one's "version" so Nuvio picks up the update.`);
  }
  fs.writeFileSync(lockFile, `${JSON.stringify(lock, null, 2)}\n`);
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const wanted = process.argv.slice(2);
  const ids = wanted.length ? wanted : listEntries();
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'manifest.json'), 'utf8'));
  const declared = new Set(manifest.scrapers.map((s) => path.basename(s.filename, '.js')));

  for (const id of ids) {
    if (!fs.existsSync(path.join(entriesDir, `${id}.js`))) throw new Error(`No entry for "${id}"`);
    const { bytes } = await build(id);
    console.log(`built providers/${id}.js  ${(bytes / 1024).toFixed(1)} KB${declared.has(id) ? '' : '  (not in manifest.json!)'}`);
  }
  checkVersions(manifest, ids);
  for (const id of declared) {
    if (!fs.existsSync(path.join(outDir, `${id}.js`))) throw new Error(`manifest.json lists "${id}" but providers/${id}.js is missing`);
  }
}

main().catch((error) => { console.error(error.message || error); process.exit(1); });
