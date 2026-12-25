#!/usr/bin/env python3
"""Make dist/space: the same page as a folder ready to upload as a Hugging Face static Space.

    python tools/space.py

The folder is a copy of docs/ plus README.md, which is the Space card. Nothing is uploaded from here.
The engine file is larger than 10 MB, so the Space stores it with Git LFS; .gitattributes says so.

One line of the page differs in this copy. Hugging Face serves large files of a static Space by redirecting to its
own file host (a name under hf.co), so the page's rule "contact this address only" would stop the engine and the
tables from loading. The copy allows that host too, and its "How it works" text says so.
"""
import json
import os
import shutil

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "dist", "space")
SPACE = "https://huggingface.co/spaces/taza-ae/dubai-sql-explorer"
# source repositories that have no dataset page on Hugging Face
NOT_ON_HF = {"dubai-property-law-timeline", "dubai-property-glossary", "dubai-open-data-catalog"}

CARD = """---
title: Dubai SQL Explorer
emoji: 🔎
colorFrom: blue
colorTo: red
sdk: static
app_file: index.html
pinned: false
fullWidth: true
header: mini
license: mit
short_description: Run SQL in your browser on {tables} open tables about Dubai
thumbnail: https://taza-ae-dubai-sql-explorer.static.hf.space/cover.jpg
tags:
  - sql
  - duckdb
  - duckdb-wasm
  - parquet
  - dubai
  - uae
  - real-estate
  - open-data
datasets:
{datasets}
---

![Dubai SQL Explorer](cover.jpg)

# Dubai SQL Explorer

{tables} open tables about Dubai, {rows:,} rows: rents, rental yields, service charges, EIBOR and the Base Rate, school
fees, utility tariffs, rules, public holidays, the metro, population, the coastline, air and climate. Ask them anything in SQL. The query runs inside your browser with DuckDB-WASM;
nothing you type is sent anywhere. The page may fetch its own files from Hugging Face's file host and nothing else.

- {questions} ready questions with one click. Each answer is checked against the figure its source dataset states.
- A chart under the result, a link that carries the query, the result as CSV.
- "Cite this result" gives the credit line, the DOI and the licence of every table the query read.
- Works on a phone.

## Where the tables come from

Every table is a file that Taza has already published, copied column for column from a release of its repository. If a
part of a file is left out, the table says which.
The list with every column: [DATA-DICTIONARY.md](https://github.com/taza-ae/dubai-sql-explorer/blob/main/DATA-DICTIONARY.md).
Sources, licences and DOIs: [SOURCES.md](https://github.com/taza-ae/dubai-sql-explorer/blob/main/SOURCES.md).
Tables adapted from the Dubai Data portal stay under the Dubai Open Data Licence; the page says so beside each one.
The school tables also keep the conditions of KHDA, the Dubai schools authority.

## Limits

City and area figures only: no table here describes a single building or a single deal. The tables change when their
source repository makes a new release, not daily. The engine is about 8 MB on the first visit and is kept by the
browser after that.

## Who made it

Taza: the best map of Dubai property, open and free, with AI chat. Open data and tools from the people who know Dubai homes best. [taza.ae](https://taza.ae/)

Source code of this Space: [github.com/taza-ae/dubai-sql-explorer](https://github.com/taza-ae/dubai-sql-explorer) (MIT).

How to credit: `{credit}`
"""


def main():
    with open(os.path.join(ROOT, "docs", "catalog.json"), encoding="utf-8") as f:
        catalog = json.load(f)
    with open(os.path.join(ROOT, "docs", "questions.json"), encoding="utf-8") as f:
        questions = json.load(f)
    if os.path.isdir(OUT):
        shutil.rmtree(OUT)
    shutil.copytree(os.path.join(ROOT, "docs"), OUT, ignore=shutil.ignore_patterns(".nojekyll", ".DS_Store"))
    shutil.copyfile(os.path.join(ROOT, "img", "space-cover.jpg"), os.path.join(OUT, "cover.jpg"))  # the Space card has its own cover
    page = os.path.join(OUT, "index.html")
    with open(page, encoding="utf-8") as f:
        html = f.read()
    for old, new in (
        ("connect-src 'self';", "connect-src 'self' https://*.hf.co;"),
        ("The page is not allowed to contact any other address.",
         "The page is allowed to fetch its own files from Hugging Face's file host and to contact nothing else."),
    ):
        if html.count(old) != 1:
            raise SystemExit(f"space.py: expected exactly one {old!r} in docs/index.html")
        html = html.replace(old, new)
    html = html.replace("utm_source=github&amp;utm_medium=pages", "utm_source=huggingface&amp;utm_medium=space")
    with open(page, "w", encoding="utf-8", newline="\n") as f:
        f.write(html)
    datasets = "\n".join(f"  - taza-ae/{k}" for k in catalog["sources"] if k not in NOT_ON_HF)
    card = CARD.format(tables=len(catalog["tables"]), rows=sum(t["rows"] for t in catalog["tables"]),
                       questions=len(questions), datasets=datasets, credit=catalog["credit"])
    with open(os.path.join(OUT, "README.md"), "w", encoding="utf-8", newline="\n") as f:
        f.write(card)
    with open(os.path.join(OUT, ".gitattributes"), "w", encoding="utf-8", newline="\n") as f:
        f.write("*.wasm filter=lfs diff=lfs merge=lfs -text\n*.parquet filter=lfs diff=lfs merge=lfs -text\n*.jpg filter=lfs diff=lfs merge=lfs -text\n")
    size = sum(os.path.getsize(os.path.join(d, n)) for d, _, names in os.walk(OUT) for n in names)
    print(f"dist/space: {sum(len(n) for _, _, n in os.walk(OUT))} files, {size / 1e6:.1f} MB. Card: dist/space/README.md. Space: {SPACE}")


if __name__ == "__main__":
    main()
