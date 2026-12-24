"""Every ready question returns the figure its source repository states.

Each question in catalog/questions.json carries checks (a small query over its result and the value it must give)
and quotes (the line of the source repository's README or FACTS file that states the answer). The checks run here
on the Parquet files with DuckDB; the quotes are looked up in the source files at the pinned release tags.
tests/browser.test.mjs runs the same checks again inside the page.
"""
import math
import os
import re

import duckdb
import pytest

from conftest import ROOT, _json

import page as page_writer  # tools/page.py

QUESTIONS = _json("catalog", "questions.json")
IDS = [q["id"] for q in QUESTIONS]


@pytest.fixture(scope="module")
def con(catalog):
    con = duckdb.connect()
    for t in catalog["tables"]:
        path = os.path.join(ROOT, "docs", t["file"])
        con.execute(f'CREATE VIEW "{t["name"]}" AS SELECT * FROM read_parquet(\'{path}\')')
    return con


def body(sql):
    return sql.strip().rstrip(";")


def agrees(got, want):
    if isinstance(want, str):
        return got == want
    return got is not None and math.isclose(float(got), float(want), rel_tol=0, abs_tol=1e-9)


def test_the_list_of_questions_is_whole():
    assert 10 <= len(QUESTIONS) <= 20
    assert len(set(IDS)) == len(IDS)
    for q in QUESTIONS:
        assert re.fullmatch(r"[a-z0-9-]+", q["id"])
        assert q["checks"] and q["quotes"] and q["says"] and q["short"] and q["shown"]


@pytest.mark.parametrize("q", QUESTIONS, ids=IDS)
def test_answer_matches_the_source_figures(q, con):
    for check in q["checks"]:
        got = con.execute(f"WITH result AS ({body(q['sql'])}) {check['sql']}").fetchone()[0]
        assert agrees(got, check["equals"]), f"{q['id']}: {check['what']}: got {got!r}, the source says {check['equals']!r}"


@pytest.mark.parametrize("q", QUESTIONS, ids=IDS)
def test_source_repository_states_the_answer(q, fetch):
    squash = lambda s: re.sub(r"\s+", " ", s)
    for quote in q["quotes"]:
        text = fetch.get(quote["source"], quote["file"]).decode("utf-8")
        assert squash(quote["text"]) in squash(text), f"{quote['source']}/{quote['file']} does not say: {quote['text']}"


@pytest.mark.parametrize("q", QUESTIONS, ids=IDS)
def test_question_uses_catalogue_tables_and_its_chart_columns_exist(q, con, catalog):
    names = {t["name"] for t in catalog["tables"]}
    words = set(re.findall(r"[a-z_][a-z0-9_]*", re.sub(r"--[^\n]*|'[^']*'", " ", q["sql"].lower())))
    assert words & names, "the question reads no table of the catalogue"
    con.execute(body(q["sql"]))
    columns = [d[0] for d in con.description]
    chart = q["chart"]
    assert chart["type"] in ("line", "bar", "hbar")
    assert chart["x"] in columns and set(chart["y"]) <= set(columns)
    quoted = {quote["source"] for quote in q["quotes"]}
    used = {t["source"] for t in catalog["tables"] if t["name"] in words}
    assert quoted <= used, "a quote comes from a repository whose tables the question does not read"


def test_page_files_are_up_to_date(catalog):
    """docs/index.html and docs/questions.json are what tools/build.py would write now."""
    html_page, questions_json = page_writer.render(ROOT, catalog, QUESTIONS)
    with open(os.path.join(ROOT, "docs", "index.html"), encoding="utf-8") as f:
        assert f.read() == html_page
    with open(os.path.join(ROOT, "docs", "questions.json"), encoding="utf-8") as f:
        assert f.read() == questions_json


def test_page_shows_the_table_list_without_scripts(catalog):
    with open(os.path.join(ROOT, "docs", "index.html"), encoding="utf-8") as f:
        page = f.read()
    for t in catalog["tables"]:
        assert f'data-table="{t["name"]}"' in page
        assert catalog["sources"][t["source"]]["credit"] in page.replace("&amp;", "&")
    for q in QUESTIONS:
        assert f'data-q="{q["id"]}"' in page
    assert "Dubai Open Data Licence" in page
    assert "https://taza.ae" in page
    assert '<p class="brand"><a href="https://taza.ae/?utm_source=github&amp;utm_medium=pages&amp;utm_campaign=dubai-sql-explorer">taza.ae</a></p>' in page
    assert not re.search(r"\sstyle=", page), "inline styles are not allowed by the page's content policy"
    assert not re.search(r"<script(?![^>]*(src=|application/ld\+json))", page), "inline scripts are not allowed"
    assert not re.search(r'(src|href)="https?://[^"]+\.(js|css|wasm|woff2?)"', page), "no script, style or font from another site"
