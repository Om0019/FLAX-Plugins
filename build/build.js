#!/usr/bin/env node
/**
 * Bundles build/entries/<id>.js into providers/<id>.js, one self-contained file
 * per source, for Nuvio's sandboxed JS runtime.
 *
 *   node build/build.js            all providers
 *   node build/build.js okru       just one
 */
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
  for (const id of declared) {
    if (!fs.existsSync(path.join(outDir, `${id}.js`))) throw new Error(`manifest.json lists "${id}" but providers/${id}.js is missing`);
  }
}

main().catch((error) => { console.error(error.message || error); process.exit(1); });
