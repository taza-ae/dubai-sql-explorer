#!/usr/bin/env python3
"""Build the explorer's data: download the pinned public files, convert them to Parquet, write the catalogue.

    python tools/build.py                 # rebuild docs/data/*.parquet and docs/catalog.json from the pinned tags
    python tools/build.py --lock          # the same, and record the hash of every downloaded file in catalog/lock.json
    python tools/build.py --upstream DIR  # read from local clones DIR/<repo>/ instead of downloading
    python tools/build.py --latest        # move every source to its newest vX.Y.Z release first (then --lock)
    python tools/build.py --page          # only write the page again, after a change to the questions or the template

Every table is one file of a public taza-ae repository at a release tag (catalog/sources.json, catalog/tables.json).
Nothing is added, joined or computed here: the Parquet file holds the same rows and columns as the source file. The
one exception is written in catalog/tables.json: "leave_out" names columns and "keep_rows" a condition for rows that
are not served, with the reason in "why".

--latest takes the newest release of each source, builds its tables and asks the ready questions again. If a table no
longer builds, or a figure that a question quotes has moved, that one source stays at the release it had, the others
move, and .cache/held.txt says which source waits for a person and why.
Descriptions come from the source repository's own column list or data dictionary.
"""
import argparse
import csv
import datetime
import gzip
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import duckdb

import grain
import page as page_writer
import texts

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OWNER = "taza-ae"
RAW = "https://raw.githubusercontent.com/{owner}/{repo}/{tag}/{path}"
BLOB = "https://github.com/{owner}/{repo}/blob/{tag}/{path}"
ALLOWED_TYPES = {"VARCHAR", "INTEGER", "BIGINT", "DOUBLE", "BOOLEAN", "DATE"}
LICENCES = {
    "CC-BY-4.0": {
        "name": "CC BY 4.0",
        "url": "https://creativecommons.org/licenses/by/4.0/",
        "text": "Creative Commons Attribution 4.0 International. Any use with credit.",
    },
    "Dubai-ODL": {
        "name": "Dubai Open Data Licence",
        "url": "https://data.dubai/",
        "text": "Adapted from open data of the Dubai Data portal and kept under the portal's Open Data Licence: "
                "name the publisher, link to the original where you can, do not suggest endorsement.",
    },
    "CC-BY-4.0+Dubai-ODL": {
        "name": "CC BY 4.0 and Dubai Open Data Licence",
        "url": "https://data.dubai/",
        "text": "Taza's work is under CC BY 4.0; the publisher's records in it stay under the Dubai Open Data "
                "Licence: credit both, do not suggest endorsement.",
    },
    "CC-BY-4.0+KHDA": {
        "name": "CC BY 4.0 and KHDA open data conditions",
        "url": "https://web.khda.gov.ae/en/Resources/KHDA-data-statistics",
        "text": "Statistics computed by Taza, CC BY 4.0, from open data of the Knowledge and Human Development Authority, "
                "whose conditions continue to apply: name KHDA as the source, do not alter its data, not for profit.",
    },
}
RELEASE = re.compile(r"v(\d+)\.(\d+)\.(\d+)")
CHECK_AGAIN_DAYS = 28


def read_json(*parts):
    with open(os.path.join(ROOT, *parts), encoding="utf-8") as f:
        return json.load(f)


def write_text(path, text):
    """Write only when the content changed, so file dates stay quiet."""
    try:
        with open(path, encoding="utf-8") as f:
            if f.read() == text:
                return
    except FileNotFoundError:
        pass
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


class Fetcher:
    """Reads a file of a source repository at its pinned tag, from the network or from local clones."""

    def __init__(self, sources, upstream, cache, lock, write_lock):
        self.sources, self.upstream, self.cache = sources, upstream, cache
        self.lock, self.write_lock, self.seen = lock, write_lock, {}

    def get(self, repo, path, optional=False):
        tag = self.sources[repo]["tag"]
        key = f"{repo}@{tag}/{path}"
        if self.upstream:
            local = os.path.join(self.upstream, repo, path)
            if not os.path.exists(local):
                if optional:
                    return None
                raise SystemExit(f"missing in local clone: {local}")
            with open(local, "rb") as f:
                data = f.read()
        else:
            local = os.path.join(self.cache, f"{repo}@{tag}", path)
            if os.path.exists(local):
                with open(local, "rb") as f:
                    data = f.read()
            else:
                url = RAW.format(owner=OWNER, repo=repo, tag=tag, path=path)
                try:
                    with urllib.request.urlopen(url, timeout=60) as r:
                        data = r.read()
                except Exception as e:
                    if optional and getattr(e, "code", None) == 404:
                        return None
                    raise SystemExit(f"cannot download {url}: {e}")
                os.makedirs(os.path.dirname(local), exist_ok=True)
                with open(local, "wb") as f:
                    f.write(data)
        digest = hashlib.sha256(data).hexdigest()
        if not optional:
            want = self.lock.get(key)
            if want and want != digest and not self.write_lock:
                raise SystemExit(f"{key}: content differs from catalog/lock.json (a tag must never change)")
            self.seen[key] = digest
        return data


def clean_md(s):
    s = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", s)      # links
    s = s.replace("`", "").replace("**", "").replace("\\|", "|")
    return re.sub(r"\s+", " ", s).strip()


def md_dictionary(text, basename):
    """Column meanings from a markdown data dictionary: the first table under a heading that names the file.
    A row that lists several columns gives each of them the same meaning."""
    lines = text.splitlines()
    starts = [i + 1 for i, line in enumerate(lines)
              if line.startswith("#") and re.search(r"(^|[^A-Za-z0-9_-])" + re.escape(basename), line.replace("`", ""))]
    if not starts and sum(1 for l in lines if re.match(r"^\|\s*Column", l)) == 1:
        starts = [0]                       # a dictionary for a single file has no file heading
    for start in starts:
        out, in_table = {}, False
        for line in lines[start:]:
            if line.startswith("#") and start:
                break
            if line.startswith("|"):
                cells = [c.strip() for c in re.split(r"(?<!\\)\|", line.strip().strip("|"))]
                if len(cells) < 2 or set(cells[0]) <= set("-: ") or cells[0].lower() in ("column", "property"):
                    in_table = True
                    continue
                meaning = clean_md(cells[-1])
                for n in [n.strip() for n in clean_md(cells[0]).split(",")]:
                    if re.fullmatch(r"[A-Za-z0-9_.]+", n):
                        out.setdefault(n, meaning)
            elif in_table and line.strip() == "" and out:
                break
        if out:
            return out
    return {}


def source_descriptions(fetch, repo, source, path):
    """(table description, {column: meaning}) as the source repository states them."""
    base = os.path.basename(path)
    if base.endswith(".gz"):
        base = base[:-3]
    raw = fetch.get(repo, f".github/editions/{repo}/columns.json", optional=True)
    if raw:
        entry = json.loads(raw).get(base)
        if entry:
            return entry.get("description", ""), dict(entry.get("columns", {}))
    for name in (source.get("dictionary"), "DATA-DICTIONARY.md", "DATA.md", "data/COLUMNS.md"):
        if not name:
            continue
        raw = fetch.get(repo, name, optional=True)
        if raw:
            found = md_dictionary(raw.decode("utf-8"), base)
            if found:
                return "", found
    return "", {}


def load_csv(con, data, name):
    """Bytes of a CSV (plain or gzip) into a DuckDB table with plain, portable column types."""
    if data[:2] == b"\x1f\x8b":
        data = gzip.decompress(data)
    tmp = os.path.join(ROOT, ".cache", "_in.csv")
    os.makedirs(os.path.dirname(tmp), exist_ok=True)
    with open(tmp, "wb") as f:
        f.write(data)
    read = "read_csv(?, header=true, sample_size=-1, nullstr='', quote='\"', escape='\"', delim=','{extra})"
    con.execute(f'CREATE OR REPLACE TABLE "{name}" AS SELECT * FROM ' + read.format(extra=""), [tmp])
    types = {r[0]: r[1] for r in con.execute(f'DESCRIBE "{name}"').fetchall()}
    # clock times and time stamps stay text, exactly as the source writes them; so does yes/no,
    # which the reader would turn into true/false
    as_text = {c: "VARCHAR" for c, t in types.items() if t.startswith(("TIME", "TIMESTAMP")) or t == "BOOLEAN"}
    if as_text:
        extra = ", types=" + json.dumps(as_text).replace('"', "'")
        con.execute(f'CREATE OR REPLACE TABLE "{name}" AS SELECT * FROM ' + read.format(extra=extra), [tmp])
        for col in [c for c, t in types.items() if t == "BOOLEAN"]:
            words = {r[0] for r in con.execute(f'SELECT DISTINCT lower("{col}") FROM "{name}" WHERE "{col}" IS NOT NULL').fetchall()}
            if words <= {"true", "false"}:
                con.execute(f'ALTER TABLE "{name}" ALTER "{col}" TYPE BOOLEAN')
                as_text.pop(col)
        types.update(as_text)
    for col, typ in types.items():
        if typ == "BIGINT":
            lo, hi = con.execute(f'SELECT min("{col}"), max("{col}") FROM "{name}"').fetchone()
            if lo is None or (-2**31 < lo and hi < 2**31):
                con.execute(f'ALTER TABLE "{name}" ALTER "{col}" TYPE INTEGER')
    os.remove(tmp)


def build_table(con, fetch, sources, t):
    repo, source = t["source"], sources[t["source"]]
    name = t["name"]
    if "union" in t:
        u = t["union"]
        package = json.loads(fetch.get(repo, u["datapackage"]))
        paths = sorted(r["path"] for r in package["resources"] if r["path"].startswith(u["prefix"]))
        parts, kept = [], []
        for i, p in enumerate(paths):
            data = fetch.get(repo, p)
            header = next(csv.reader(io.StringIO(data.decode("utf-8"))))
            if not all(c in header for c in u["columns"]):
                continue                      # a list without these columns stays out of the union
            kept.append(p)
            load_csv(con, data, f"_part{i}")
            key = os.path.basename(p)[:-4]
            cols = ", ".join(f'CAST("{c}" AS VARCHAR) AS "{c}"' for c in u["columns"])
            parts.append(f"SELECT '{key}' AS \"{u['key']}\", {cols} FROM _part{i}")
        con.execute(f'CREATE OR REPLACE TABLE "{name}" AS ' + " UNION ALL ".join(parts))
        for i, p in enumerate(paths):
            if p in kept:
                con.execute(f"DROP TABLE _part{i}")
        files, table_desc, col_desc = kept, "", {}
    else:
        load_csv(con, fetch.get(repo, t["path"]), name)
        files = [t["path"]]
        table_desc, col_desc = source_descriptions(fetch, repo, source, t["path"])
    if "keep_rows" in t:
        con.execute(f'DELETE FROM "{name}" WHERE NOT ({t["keep_rows"]})')
    for col in t.get("leave_out", []):
        con.execute(f'ALTER TABLE "{name}" DROP COLUMN "{col}"')
    col_desc.update(t.get("describe", {}))
    too_fine = grain.problems(con, f'"{name}"')
    if too_fine:
        raise SystemExit(f"{name} may not be served (tools/grain.py): " + "; ".join(too_fine))
    columns = []
    for col, typ, *_ in con.execute(f'DESCRIBE "{name}"').fetchall():
        if typ not in ALLOWED_TYPES:
            raise SystemExit(f"{name}.{col}: unexpected type {typ}")
        if not col_desc.get(col):
            raise SystemExit(f"{name}.{col}: no description in the source repository; add one under describe")
        columns.append({"name": col, "type": typ, "desc": col_desc[col]})
    desc = t.get("desc") or table_desc
    if not desc:
        raise SystemExit(f"{name}: no table description; add desc")
    out = os.path.join(ROOT, "docs", "data", f"{name}.parquet")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    con.execute(f"COPY \"{name}\" TO '{out}' (FORMAT parquet, COMPRESSION zstd, COMPRESSION_LEVEL 19)")
    rows = con.execute(f'SELECT count(*) FROM "{name}"').fetchone()[0]
    licence = t.get("licence", source["licence"])
    tag = source["tag"]
    return {
        "name": name, "group": t["group"], "title": t["title"], "desc": desc,
        "rows": rows, "bytes": os.path.getsize(out), "file": f"data/{name}.parquet",
        "columns": columns, "source": repo, "licence": licence, **({"left_out": t["why"]} if "why" in t else {}),
        "files": [{"path": p, "url": BLOB.format(owner=OWNER, repo=repo, tag=tag, path=p)} for p in files[:1]]
                 if "union" not in t else
                 [{"path": t["union"]["prefix"], "url": f"https://github.com/{OWNER}/{repo}/tree/{tag}/{t['union']['prefix']}"}],
        "inputs": files,
    }


def version(tag):
    m = RELEASE.fullmatch(tag)
    return tuple(int(x) for x in m.groups()) if m else None


def newest_release(tags):
    """The newest tag of the form vX.Y.Z, or None. Tags of any other form (a month such as 2026.12, a draft such as
    v2.0.0-rc1) name something else than a release of the data and are not read."""
    return max((t for t in tags if version(t)), key=version, default=None)


def remote_tags(repo):
    out = subprocess.run(["git", "ls-remote", "--tags", "--refs", f"https://github.com/{OWNER}/{repo}.git"],
                         capture_output=True, text=True, check=True).stdout
    return [line.split("refs/tags/")[1] for line in out.splitlines() if "refs/tags/" in line]


def latest_tags(sources, tags_of=remote_tags):
    """Move every source to its newest release, never back. Returns {repository: the tag it had}."""
    with ThreadPoolExecutor(8) as pool:
        found = dict(zip(sources, pool.map(tags_of, sources)))
    moved = {}
    for repo, s in sources.items():
        newest = newest_release(found[repo])
        if newest and version(newest) > (version(s["tag"]) or (0, 0, 0)):
            print(f"{repo}: {s['tag']} -> {newest}")
            moved[repo], s["tag"] = s["tag"], newest
    return moved


def markdown_docs(catalog):
    """DATA-DICTIONARY.md and SOURCES.md, both generated from the catalogue."""
    groups = {g["id"]: g["title"] for g in catalog["groups"]}
    d = ["# Data dictionary", "",
         "Generated by `tools/build.py` from `docs/catalog.json`. Do not edit by hand.", "",
         f"{len(catalog['tables'])} tables, {sum(t['rows'] for t in catalog['tables']):,} rows, "
         f"{sum(len(t['columns']) for t in catalog['tables'])} columns. Each table is one file of a public "
         "repository at a release tag, converted to Parquet with the same rows and columns; where something is left "
         "out, the table says what and why. The meanings are the source repository's own.", ""]
    for gid, gtitle in groups.items():
        d += [f"## {gtitle}", ""]
        for t in [t for t in catalog["tables"] if t["group"] == gid]:
            s = catalog["sources"][t["source"]]
            d += [f"### `{t['name']}`", "", f"{t['title']}. {t['desc']}", "",
                  f"- Rows: {t['rows']:,}. File: [`docs/{t['file']}`](docs/{t['file']}) ({t['bytes']:,} bytes).",
                  f"- Source: [{t['source']}](https://github.com/{OWNER}/{t['source']}) {s['tag']}, "
                  f"[`{t['files'][0]['path']}`]({t['files'][0]['url']})."
                  + (f" DOI [{s['doi']}](https://doi.org/{s['doi']})." if s.get("doi") else ""),
                  f"- Licence: {catalog['licences'][t['licence']]['name']}. Credit line: {s['credit']}",
                  *([f"- Left out: {t['left_out']}"] if t.get("left_out") else []), "",
                  "| Column | Type | Meaning |", "|---|---|---|"]
            d += [f"| `{c['name']}` | {c['type']} | {c['desc'].replace('|', chr(92) + '|')} |" for c in t["columns"]]
            d.append("")
    s = ["# Sources", "",
         "Generated by `tools/build.py` from `catalog/sources.json`. Do not edit by hand.", "",
         "Every table of the explorer is a file that Taza has already published in one of the repositories below, "
         "read at the release tag shown. The explorer adds no data of its own. Each source keeps its licence; the "
         "terms were read in the `LICENSE.md` and `NOTICE` of each repository at that tag.", "",
         "| Repository | Release | DOI | Licence of the tables | Tables here |", "|---|---|---|---|---|"]
    for repo, src in catalog["sources"].items():
        names = ", ".join(f"`{t['name']}`" for t in catalog["tables"] if t["source"] == repo)
        lic = sorted({catalog["licences"][t["licence"]]["name"] for t in catalog["tables"] if t["source"] == repo})
        s.append(f"| [{repo}](https://github.com/{OWNER}/{repo}) | [{src['tag']}](https://github.com/{OWNER}/{repo}/releases/tag/{src['tag']}) "
                 f"| {('[' + src['doi'] + '](https://doi.org/' + src['doi'] + ')') if src.get('doi') else ''} | {'; '.join(lic)} | {names} |")
    s += ["", "## Credit lines", "", "Use the line of each source whose table your query reads. The page builds it "
          "for you under \"Cite this result\".", ""]
    for repo, src in catalog["sources"].items():
        s += [f"- **{repo}**: {src['credit'].rstrip('.')}. {src['also']}"]
    s += ["", "## The licences", ""]
    for lic in catalog["licences"].values():
        s.append(f"- **{lic['name']}** ({lic['url']}): {lic['text']}")
    s += ["", "## The engine", "",
          "DuckDB-Wasm (https://github.com/duckdb/duckdb-wasm), MIT licence, and Apache Arrow JS "
          "(https://github.com/apache/arrow), Apache 2.0 licence, are bundled in `docs/vendor/` by `tools/vendor.mjs`. "
          "Their licence texts are in `docs/vendor/LICENSES.txt`.", ""]
    return "\n".join(d), "\n".join(s)


def body(sql):
    return sql.strip().rstrip(";")


def question_trouble(fetch, con, q):
    """What no longer fits a ready question at the releases in use: [(source or None, what)].
    Every question quotes the line of the source repository that states its answer, and that line must still be there;
    its checks compare the result with the figures of that line."""
    def squash(text):
        return re.sub(r"\s+", " ", text)
    found = []
    for quote in q["quotes"]:
        text = fetch.get(quote["source"], quote["file"], optional=True)
        if text is None or squash(quote["text"]) not in squash(text.decode("utf-8")):
            found.append((quote["source"], f"question {q['id']}: {quote['file']} no longer says: {quote['text']}"))
    for c in q["checks"]:
        try:
            got = con.execute(f"WITH result AS ({body(q['sql'])}) {c['sql']}").fetchone()[0]
        except duckdb.Error as e:
            found.append((None, f"question {q['id']}: {str(e).splitlines()[0]}"))
            break
        want = c["equals"]
        same = got == want if isinstance(want, str) else got is not None and abs(float(got) - float(want)) < 1e-9
        if not same:
            found.append((None, f"question {q['id']}: {c['what']}: the table gives {got!r}, the page says {want!r}"))
    return found


def build_all(con, fetch, sources, config, questions, moved):
    """Every table, in the order of the configuration, and {source: reason} for the sources held at their old release."""
    built, held = {}, {}

    def build_source(repo):
        for t in [t for t in config["tables"] if t["source"] == repo]:
            built[t["name"]] = build_table(con, fetch, sources, t)
            print(f"{t['name']:36s} {built[t['name']]['rows']:>8,} rows {built[t['name']]['bytes']:>9,} bytes")

    def hold(repo, why):
        print(f"{repo}: stays at {moved[repo]}, {sources[repo]['tag']} waits for a person: {why}")
        held[repo] = f"{repo} {sources[repo]['tag']} was not taken, the page keeps {moved[repo]}. {why}"
        sources[repo]["tag"] = moved[repo]
        build_source(repo)

    for repo in dict.fromkeys(t["source"] for t in config["tables"]):
        try:
            build_source(repo)
        except SystemExit as e:
            if repo not in moved:
                raise
            hold(repo, str(e))
    of_table = {t["name"]: t["source"] for t in config["tables"]}
    for q in questions:
        trouble = question_trouble(fetch, con, q)
        if not trouble:
            continue
        reads = {of_table[w] for w in set(re.findall(r"[a-z_][a-z0-9_]*", q["sql"].lower())) if w in of_table}
        for repo in sorted({r for source, _ in trouble for r in ([source] if source else reads)}):
            if repo in moved and repo not in held:
                hold(repo, "; ".join(what for source, what in trouble if source in (None, repo)))
        trouble = question_trouble(fetch, con, q)
        if trouble:
            raise SystemExit("\n".join(what for _, what in trouble))
    return [built[t["name"]] for t in config["tables"]], held


def record_check(changed, today):
    """The day the releases were last looked at, shown on the page. Written when something moved, and otherwise once
    in four weeks, so that a reader sees that a quiet page is still looked after."""
    try:
        last = datetime.date.fromisoformat(read_json("catalog", "checked.json")["releases_checked"])
    except FileNotFoundError:
        last = datetime.date.min
    if changed or (today - last).days >= CHECK_AGAIN_DAYS:
        write_text(os.path.join(ROOT, "catalog", "checked.json"), json.dumps({"releases_checked": today.isoformat()}) + "\n")


def write_page(catalog, questions):
    html_page, questions_json = page_writer.render(ROOT, catalog, questions)
    write_text(os.path.join(ROOT, "docs", "index.html"), html_page)
    write_text(os.path.join(ROOT, "docs", "questions.json"), questions_json)
    for name, text in texts.stamped(ROOT, catalog, questions).items():
        write_text(os.path.join(ROOT, name), text)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--upstream", help="folder of local clones, one per repository, checked out at the pinned tags")
    ap.add_argument("--cache", default=os.path.join(ROOT, ".cache"))
    ap.add_argument("--lock", action="store_true", help="write catalog/lock.json from what was downloaded")
    ap.add_argument("--latest", action="store_true", help="move every source to its newest vX.Y.Z release")
    ap.add_argument("--page", action="store_true", help="only write the page and the counts in the texts again, from the catalogue on disk")
    a = ap.parse_args()
    if a.page:
        write_page(read_json("docs", "catalog.json"), read_json("catalog", "questions.json"))
        return
    if a.latest and a.upstream:
        ap.error("--latest reads the releases from GitHub; it does not go with --upstream")

    sources_all = read_json("catalog", "sources.json")
    sources = {k: v for k, v in sources_all.items() if not k.startswith("_")}
    moved = latest_tags(sources) if a.latest else {}
    config = read_json("catalog", "tables.json")
    try:
        lock = read_json("catalog", "lock.json")
    except FileNotFoundError:
        lock = {}
    fetch = Fetcher(sources, a.upstream, a.cache, lock, a.lock or a.latest)
    questions = read_json("catalog", "questions.json")
    for t in config["tables"]:
        if not re.fullmatch(r"[a-z][a-z0-9_]*", t["name"]):
            raise SystemExit(f"bad table name {t['name']}")
    con = duckdb.connect()
    tables, held = build_all(con, fetch, sources, config, questions, moved)
    names = {t["name"] for t in tables}
    for f in os.listdir(os.path.join(ROOT, "docs", "data")):  # a table taken out of the list leaves the site too
        if f.endswith(".parquet") and f[:-8] not in names:
            os.remove(os.path.join(ROOT, "docs", "data", f))
            print(f"{f}: not in catalog/tables.json, removed")
    used = {t["source"] for t in tables}
    years = {}
    for k in used:  # the year of the release, for citations, and a DOI that the source has received since
        cff = (fetch.get(k, "CITATION.cff", optional=True) or b"").decode("utf-8")
        m = re.search(r"^date-released:\s*['\"]?(\d{4})", cff, re.M)
        if m:
            years[k] = int(m.group(1))
        m = re.search(r"^doi:\s*['\"]?(10\.5281/zenodo\.\d+)", cff, re.M)
        if m and not sources[k].get("doi"):
            sources[k]["doi"] = m.group(1)
    if a.latest:
        write_text(os.path.join(ROOT, "catalog", "sources.json"), json.dumps(sources_all, indent=2, ensure_ascii=False) + "\n")
        record_check(any(repo not in held for repo in moved), datetime.datetime.now(datetime.timezone.utc).date())
    os.makedirs(os.path.join(ROOT, ".cache"), exist_ok=True)
    with open(os.path.join(ROOT, ".cache", "held.txt"), "w", encoding="utf-8") as f:
        f.write("".join(line + "\n" for line in held.values()))
    catalog = {
        "about": "Catalogue of dubai-sql-explorer: every table, its columns, source, licence and credit line. "
                 "Made by tools/build.py.",
        "credit": "Source: Taza (https://taza.ae), dubai-sql-explorer",
        "groups": config["groups"],
        "licences": LICENCES,
        "sources": {k: {**v, **({"year": years[k]} if k in years else {}), "url": f"https://github.com/{OWNER}/{k}", "release": f"https://github.com/{OWNER}/{k}/releases/tag/{v['tag']}",
                        "licence_url": f"https://github.com/{OWNER}/{k}/blob/{v['tag']}/" + ("LICENSE-DATA.md" if k in ("dubai-sunlight", "dubai-salik-parkin") else "LICENSE.md")}
                    for k, v in sources.items() if k in used},
        "tables": [{k: v for k, v in t.items() if k != "inputs"} for t in tables],
    }
    write_text(os.path.join(ROOT, "docs", "catalog.json"), json.dumps(catalog, ensure_ascii=False, separators=(",", ":")) + "\n")
    write_page(catalog, questions)
    write_text(os.path.join(ROOT, "docs", ".nojekyll"), "")
    dictionary, sources_md = markdown_docs(catalog)
    write_text(os.path.join(ROOT, "DATA-DICTIONARY.md"), dictionary)
    write_text(os.path.join(ROOT, "SOURCES.md"), sources_md)
    # which source file became which table: read by the tests
    write_text(os.path.join(ROOT, "catalog", "inputs.json"),
               json.dumps({t["name"]: {"source": t["source"], "files": t["inputs"]} for t in tables}, indent=1) + "\n")
    if a.lock or a.latest:
        current = {f"{repo}@{s['tag']}" for repo, s in sources.items()}
        seen = {k: v for k, v in sorted(fetch.seen.items()) if k.split("/")[0] in current}
        write_text(os.path.join(ROOT, "catalog", "lock.json"), json.dumps(seen, indent=1) + "\n")
    total = sum(t["bytes"] for t in tables)
    print(f"{len(tables)} tables, {sum(t['rows'] for t in tables):,} rows, {total:,} bytes of Parquet")


if __name__ == "__main__":
    main()
