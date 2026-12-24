"""Write docs/index.html and docs/questions.json from the catalogue and the ready questions.

The page shows the whole table list before any script runs, so the list is written into the HTML here.
Called by tools/build.py; no data is read or changed in this file.
"""
import datetime
import html
import json
import os
import re

import texts

HOME = "https://taza-ae.github.io/dubai-sql-explorer/"
REPO = "https://github.com/taza-ae/dubai-sql-explorer"
TYPE_WORDS = {"VARCHAR": "text", "INTEGER": "integer", "BIGINT": "integer", "DOUBLE": "number",
              "BOOLEAN": "true/false", "DATE": "date"}


def e(s):
    return html.escape(str(s), quote=True)


def public_questions(questions, sources):
    """The part of catalog/questions.json the page needs: no checks, and a link for every quoted source file."""
    out = []
    for q in questions:
        refs = []
        for quote in q["quotes"]:
            tag = sources[quote["source"]]["tag"]
            ref = {"source": quote["source"], "file": quote["file"],
                   "url": f"https://github.com/taza-ae/{quote['source']}/blob/{tag}/{quote['file']}"}
            if ref not in refs:
                refs.append(ref)
        out.append({"id": q["id"], "title": q["title"], "blurb": q["blurb"], "sql": q["sql"], "chart": q["chart"],
                    "says": q["says"], "checked": len(q["checks"]), "refs": refs})
    return out


def catalogue_html(catalog):
    licences, sources, parts = catalog["licences"], catalog["sources"], []
    for g in catalog["groups"]:
        tables = [t for t in catalog["tables"] if t["group"] == g["id"]]
        parts.append(f'  <section class="group" data-group="{e(g["id"])}">\n   <h3>{e(g["title"])} <span class="count">{len(tables)}</span></h3>')
        for t in tables:
            s = sources[t["source"]]
            cols = "\n".join(
                f'     <li><code>{e(c["name"])}</code> <span class="ty">{TYPE_WORDS[c["type"]]}</span> <span class="cd">{e(c["desc"])}</span></li>'
                for c in t["columns"])
            doi = f' · <a href="https://doi.org/{e(s["doi"])}">DOI {e(s["doi"])}</a>' if s.get("doi") else ""
            desc = f'\n    <p class="t-desc">{e(t["desc"])}</p>' if t.get("desc") else ""
            if t.get("left_out"):
                desc += f'\n    <p class="t-desc">Left out here: {e(t["left_out"])}</p>'
            parts.append(f'''   <details class="t" data-table="{e(t["name"])}">
    <summary><code>{e(t["name"])}</code><span class="t-title">{e(t["title"])}</span><span class="t-meta">{t["rows"]:,} rows · {len(t["columns"])} columns · {e(licences[t["licence"]]["name"])}</span></summary>{desc}
    <p class="t-act"><button type="button" class="ghost" data-preview="{e(t["name"])}">Preview rows</button> <button type="button" class="ghost" data-insert="{e(t["name"])}">Put the name in the query</button></p>
    <ul class="cols">
{cols}
    </ul>
    <p class="t-src">From <a href="{e(s["release"])}">{e(t["source"])} {e(s["tag"])}</a>{doi}. Licence: <a href="{e(s["licence_url"])}">{e(licences[t["licence"]]["name"])}</a>. {e(s["credit"])}.</p>
   </details>''')
        parts.append("  </section>")
    return "\n".join(parts)


def questions_html(questions):
    return "\n".join(
        f'      <li><button type="button" data-q="{e(q["id"])}" title="{e(q["blurb"])}">{e(q["title"])}</button></li>'
        for q in questions)


def render(root, catalog, questions):
    with open(os.path.join(root, "tools", "page.html"), encoding="utf-8") as f:
        page = f.read()
    with open(os.path.join(root, "catalog", "checked.json"), encoding="utf-8") as f:
        day = datetime.date.fromisoformat(json.load(f)["releases_checked"])
    checked = f"{day.day} {day:%B %Y}"
    tables = catalog["tables"]
    rows = sum(t["rows"] for t in tables)
    description = (f"Run SQL in your browser over {len(tables)} open tables about Dubai: rents, yields, service charges, "
                   f"fees and rules, metro, population, coastline, climate. {texts.word(len(questions), True)} ready questions, charts, CSV, "
                   "a citation for every result. Nothing you type is sent anywhere. By Taza.")
    jsonld = {
        "@context": "https://schema.org", "@type": "WebApplication", "name": "Dubai SQL Explorer",
        "url": HOME, "applicationCategory": "DataVisualization", "operatingSystem": "Any",
        "browserRequirements": "Requires JavaScript and WebAssembly",
        "isAccessibleForFree": True, "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"},
        "description": description, "codeRepository": REPO,
        "creator": {"@type": "Organization", "name": "Taza", "url": "https://taza.ae"},
        "isBasedOn": [s["url"] for s in catalog["sources"].values()],
    }
    values = {
        "DESCRIPTION": e(description), "HOME": HOME, "REPO": REPO,
        "JSONLD": json.dumps(jsonld, ensure_ascii=False).replace("</", "<\\/"),
        "TABLES": str(len(tables)), "ROWS": f"{rows:,}",
        "CATALOGUE": catalogue_html(catalog), "QUESTIONS": questions_html(questions),
        "QCOUNT": texts.word(len(questions), True), "CHECKED": checked,
        "CREDIT": e(catalog["credit"]),
    }
    for k, v in values.items():
        page = page.replace("{{" + k + "}}", v)
    left = re.findall(r"\{\{[A-Z]+\}\}", page)
    if left:
        raise SystemExit(f"page.html: unfilled {left}")
    return page, json.dumps(public_questions(questions, catalog["sources"]), ensure_ascii=False, separators=(",", ":")) + "\n"
