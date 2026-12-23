// The SQL engine: DuckDB-WASM, loaded from this site after the page is on screen.
// A table's Parquet file is fetched the first time a query names the table.

const VENDOR = new URL('./vendor/duckdb/', import.meta.url);
const WASM_BYTES = 35913747; // size of duckdb-eh.wasm, for the progress bar (the transfer itself is compressed)
const ROW_CAP = 200000;      // rows of one result kept in the page; a longer result is cut and says so

const NUMERIC = new Set([2, 3, 7]); // Arrow type ids: Int, Float, Decimal

function kindOf(type) {
  const id = type.typeId;
  if (NUMERIC.has(id)) return 'number';
  if (id === 5 || id === 20) return 'text';
  if (id === 6) return 'bool';
  if (id === 8) return 'date';
  if (id === 10) return 'time';
  return 'other';
}

const pad = (n, w = 2) => String(n).padStart(w, '0');

function isoDate(ms) {
  const d = new Date(ms);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function convert(v, kind) {
  if (v === null || v === undefined) return null;
  if (kind === 'number') return typeof v === 'number' ? v : Number(v);
  if (kind === 'text' || kind === 'bool') return v;
  if (kind === 'date') return isoDate(typeof v === 'number' ? v : Number(v));
  if (kind === 'time') {
    const ms = typeof v === 'number' ? v : Number(v);
    const d = new Date(ms);
    return `${isoDate(ms)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  }
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'object') {
    try { return JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x)); } catch { return String(v); }
  }
  return String(v);
}

// SQL with comments and quoted text removed, lower case: enough to see which tables it names.
export function bare(sql) {
  return sql.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/'(?:[^']|'')*'/g, "''").toLowerCase();
}

export function tablesNamed(sql, names) {
  const text = bare(sql);
  if (/(^|;)\s*(show|pragma)\b/.test(text) || /\b(information_schema|duckdb_tables|duckdb_columns|duckdb_views|pg_catalog|sqlite_master)\b/.test(text)) {
    return { all: true, names: [...names] };
  }
  const words = new Set(text.match(/[a-z_][a-z0-9_]*/g) || []);
  return { all: false, names: names.filter((n) => words.has(n)) };
}

export class Engine {
  constructor(catalog, onStatus) {
    this.files = new Map(catalog.tables.map((t) => [t.name, t.file]));
    this.names = [...this.files.keys()];
    this.onStatus = onStatus || (() => {});
    this.loaded = new Map(); // table -> promise
    this.boot = null;
    this.version = '';
  }

  // Start the engine once; later calls wait for the same start.
  load() {
    if (!this.boot) {
      this.boot = this.start().catch((err) => { this.boot = null; throw err; });
    }
    return this.boot;
  }

  async start() {
    this.onStatus({ state: 'loading', share: 0 });
    const duck = await import(new URL('duckdb.js', VENDOR).href);
    // The worker starts from a blob so that it inherits this page's content policy: it can reach this site only.
    const boot = new Blob([`importScripts(${JSON.stringify(new URL('duckdb-browser-eh.worker.js', VENDOR).href)});`], { type: 'text/javascript' });
    const blobUrl = URL.createObjectURL(boot);
    this.worker = new Worker(blobUrl);
    const db = new duck.AsyncDuckDB(new duck.ConsoleLogger(duck.LogLevel.ERROR), this.worker);
    await db.instantiate(new URL('duckdb-eh.wasm', VENDOR).href, null, (p) => {
      const total = Math.max(p.bytesTotal || 0, WASM_BYTES);
      this.onStatus({ state: 'loading', share: Math.min(0.99, (p.bytesLoaded || 0) / total) });
    });
    URL.revokeObjectURL(blobUrl);
    await db.open({ query: { castBigIntToDouble: true, castDecimalToDouble: true } });
    const conn = await db.connect();
    // Parquet support is an extension of this engine build. It is served from this site, not from the engine's own host.
    await conn.query(`SET custom_extension_repository='${new URL('ext', VENDOR).href}'`);
    await conn.query('LOAD parquet');
    this.db = db;
    this.conn = conn;
    this.version = String(await db.getVersion()).replace(/^v/, '');
    this.onStatus({ state: 'ready', version: this.version });
  }

  loadTable(name) {
    if (!this.loaded.has(name)) {
      const job = (async () => {
        const res = await fetch(new URL(this.files.get(name), import.meta.url));
        if (!res.ok) throw new Error(`Could not load the table ${name} (HTTP ${res.status}).`);
        const file = `${name}.parquet`;
        await this.db.registerFileBuffer(file, new Uint8Array(await res.arrayBuffer()));
        await this.conn.query(`CREATE OR REPLACE TABLE "${name}" AS SELECT * FROM read_parquet('${file}')`);
        await this.db.dropFile(file);
      })();
      this.loaded.set(name, job);
      job.catch(() => this.loaded.delete(name));
    }
    return this.loaded.get(name);
  }

  async run(sql) {
    await this.load();
    const named = tablesNamed(sql, this.names);
    const missing = named.names.filter((n) => !this.loaded.has(n));
    if (missing.length) this.onStatus({ state: 'tables', count: missing.length });
    await Promise.all(named.names.map((n) => this.loadTable(n)));
    this.onStatus({ state: 'running' });
    const started = performance.now();
    let table;
    try {
      table = await this.conn.query(sql);
    } catch (err) {
      // A query may have dropped or replaced one of our tables: put it back and try once more.
      const m = /Table with name (\w+) does not exist/.exec(String(err && err.message));
      if (!m || !this.loaded.has(m[1])) throw err;
      this.loaded.delete(m[1]);
      await this.loadTable(m[1]);
      table = await this.conn.query(sql);
    }
    const ms = performance.now() - started;
    const fields = table.schema.fields;
    const columns = fields.map((f) => ({ name: f.name, type: String(f.type), kind: kindOf(f.type) }));
    const vectors = fields.map((_, i) => table.getChildAt(i));
    const total = table.numRows;
    const keep = Math.min(total, ROW_CAP);
    const rows = new Array(keep);
    for (let r = 0; r < keep; r++) {
      const row = new Array(columns.length);
      for (let c = 0; c < columns.length; c++) row[c] = convert(vectors[c].get(r), columns[c].kind);
      rows[r] = row;
    }
    this.onStatus({ state: 'ready', version: this.version });
    return { columns, rows, total, ms, tables: named.all ? [] : named.names };
  }

  // Stop whatever is running: the worker is closed and the engine starts again on the next query.
  stop() {
    if (this.worker) this.worker.terminate();
    this.worker = this.db = this.conn = this.boot = null;
    this.loaded.clear();
    this.onStatus({ state: 'stopped' });
  }
}
