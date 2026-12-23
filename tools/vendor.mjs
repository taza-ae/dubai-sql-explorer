// Copies the SQL engine into docs/vendor/duckdb so the page loads nothing from another host.
//   npm ci && node tools/vendor.mjs
// Writes: duckdb.js (the DuckDB-Wasm client with Apache Arrow, one ES module), the worker script, the WebAssembly
// file, the Parquet and JSON extensions, VERSION.json (versions and SHA-256 of each file) and LICENSES.txt (licence text of every bundled package).
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'docs', 'vendor', 'duckdb');
const pkgDir = (name) => join(root, 'node_modules', name);
const dist = join(pkgDir('@duckdb/duckdb-wasm'), 'dist');
mkdirSync(out, { recursive: true });

const result = await build({
  stdin: {
    contents: "export { AsyncDuckDB, ConsoleLogger, LogLevel, DuckDBDataProtocol } from '@duckdb/duckdb-wasm/dist/duckdb-browser.mjs';",
    resolveDir: root,
    loader: 'js',
  },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2020',
  minify: true,
  legalComments: 'none',
  metafile: true,
  outfile: join(out, 'duckdb.js'),
  logLevel: 'warning',
});

// The "eh" build needs WebAssembly exception handling: Chrome 95, Firefox 100, Safari 15.2 and later.
copyFileSync(join(dist, 'duckdb-browser-eh.worker.js'), join(out, 'duckdb-browser-eh.worker.js'));
copyFileSync(join(dist, 'duckdb-eh.wasm'), join(out, 'duckdb-eh.wasm'));

// The engine loads Parquet and JSON support as extensions. They are the DuckDB project's own signed builds for this
// engine version, kept here so the page asks no other host for them. The folder layout is the one the engine expects
// of an extension repository: <version>/<platform>/<name>.duckdb_extension.wasm
const DUCKDB = 'v1.5.4', PLATFORM = 'wasm_eh', EXTENSIONS = ['parquet', 'json'];
const extDir = join(out, 'ext', DUCKDB, PLATFORM);
mkdirSync(extDir, { recursive: true });
for (const name of EXTENSIONS) {
  const file = join(extDir, `${name}.duckdb_extension.wasm`);
  if (existsSync(file)) continue;
  const url = `https://extensions.duckdb.org/${DUCKDB}/${PLATFORM}/${name}.duckdb_extension.wasm`;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  writeFileSync(file, Buffer.from(await r.arrayBuffer()));
}

// every package that ended up in the bundle, with its licence text
const packages = new Set(['@duckdb/duckdb-wasm']);
for (const file of Object.keys(result.metafile.inputs)) {
  const m = file.match(/node_modules\/((?:@[^/]+\/)?[^/]+)\//);
  if (m) packages.add(m[1]);
}
let licences = 'Licences of the software in this folder. The engine is DuckDB-Wasm; the rest is bundled with its client.\n'
  + 'The files in ext/ are extensions built and signed by the DuckDB project (https://github.com/duckdb/duckdb), MIT licence,\n'
  + 'the same text as for DuckDB-Wasm below.\n';
const versions = {};
for (const name of [...packages].sort()) {
  const meta = JSON.parse(readFileSync(join(pkgDir(name), 'package.json'), 'utf8'));
  versions[name] = meta.version;
  licences += `\n${'='.repeat(78)}\n${name} ${meta.version}\nLicence: ${meta.license}\n${meta.homepage || ''}\n${'='.repeat(78)}\n`;
  const files = readdirSync(pkgDir(name)).filter((f) => /^(licen[sc]e|notice)/i.test(f)).sort().map((f) => join(pkgDir(name), f));
  // a package that ships no licence file: its text is kept in tools/licences/, copied from its repository
  const kept = join(root, 'tools', 'licences', name.split('/').pop() + '.txt');
  if (!files.length && existsSync(kept)) files.push(kept);
  if (!files.length) throw new Error(`no licence file for ${name}`);
  for (const f of files) licences += `\n${readFileSync(f, 'utf8').trim()}\n`;
}
writeFileSync(join(out, 'LICENSES.txt'), licences);

const sha = (f) => createHash('sha256').update(readFileSync(join(out, f))).digest('hex');
const files = {};
for (const f of ['duckdb.js', 'duckdb-browser-eh.worker.js', 'duckdb-eh.wasm',
  ...EXTENSIONS.map((n) => `ext/${DUCKDB}/${PLATFORM}/${n}.duckdb_extension.wasm`)]) {
  if (!existsSync(join(out, f))) throw new Error(`missing ${f}`);
  files[f] = { bytes: readFileSync(join(out, f)).length, sha256: sha(f) };
}
writeFileSync(join(out, 'VERSION.json'), JSON.stringify({ duckdb: DUCKDB, platform: PLATFORM, extensions: EXTENSIONS, packages: versions, files }, null, 1) + '\n');
console.log(versions, Object.fromEntries(Object.entries(files).map(([k, v]) => [k, v.bytes])));
