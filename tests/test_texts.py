"""The texts say what the catalogue holds: counts of tables, rows and datasets, and the answers of the questions."""
import os
import re

import pytest

from conftest import ROOT, _json

import texts  # tools/texts.py

STAMPED = texts.stamped(ROOT, _json("docs", "catalog.json"), _json("catalog", "questions.json"))


@pytest.mark.parametrize("name", texts.FILES)
def test_counts_and_answers_are_current(name):
    with open(os.path.join(ROOT, name), encoding="utf-8") as f:
        assert f.read() == STAMPED[name], f"{name} is behind the catalogue: run python tools/build.py --page"


@pytest.mark.parametrize("name", texts.FILES)
def test_the_counts_are_in_the_text(name, catalog):
    """The patterns must keep finding the numbers: a reworded sentence would otherwise go stale without a sound."""
    text = STAMPED[name]
    assert f"{len(catalog['tables'])} open tables" in text
    assert f"{len(catalog['sources'])} open datasets" in text


def test_a_stale_text_is_corrected(tmp_path, catalog):
    for name in texts.FILES:
        path = tmp_path / name
        path.write_text("over 12 open tables, 1,234 rows from 5 open datasets. Ten ready questions, eight ready questions", encoding="utf-8")
    out = texts.stamped(str(tmp_path), catalog, _json("catalog", "questions.json"))["README.md"]
    n = len(_json("catalog", "questions.json"))
    assert out == (f"over {len(catalog['tables'])} open tables, {sum(t['rows'] for t in catalog['tables']):,} rows from "
                   f"{len(catalog['sources'])} open datasets. {texts.word(n, True)} ready questions, {texts.word(n)} ready questions")


def test_the_smallest_count_beside_the_price_line(catalog):
    import duckdb
    path = os.path.join(ROOT, "docs", "data", "golden_visa_line.parquet")
    least = duckdb.connect().execute(f"SELECT min(least(above_before, below_before, above_after, below_after)) FROM '{path}'").fetchone()[0]
    with open(os.path.join(ROOT, "README.md"), encoding="utf-8") as f:
        assert f"{least} sales in the smallest" in re.sub(r"\s+", " ", f.read())


def test_one_version_everywhere():
    def read(*parts):
        with open(os.path.join(ROOT, *parts), encoding="utf-8") as f:
            return f.read()
    version = re.search(r'^version: "([\d.]+)"', read("CITATION.cff"), re.M).group(1)
    assert _json("package.json")["version"] == version
    assert _json("package-lock.json")["version"] == version
    assert _json(".zenodo.json")["version"] == version
    assert re.search(r"^## ([\d.]+)", read("CHANGELOG.md"), re.M).group(1) == version
