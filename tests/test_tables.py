"""Every Parquet table holds exactly what its source file holds: same rows, same columns, same values.

The source side is read with Python's csv module as plain text; the Parquet side with DuckDB. A table passes only if
every cell agrees, so a wrong guess of a column type (a lost leading zero, a date read as text) fails here.
"""
import datetime
import math
import os
import re

import duckdb
import pytest

from conftest import ROOT, _json

TABLES = [t["name"] for t in _json("docs", "catalog.json")["tables"]]
CONFIG = {t["name"]: t for t in _json("catalog", "tables.json")["tables"]}
UNION_KEY = {t["name"]: t["union"] for t in _json("catalog", "tables.json")["tables"] if "union" in t}


def same(text, value, typ):
    if text == "":
        return value is None
    if value is None:
        return False
    if typ == "VARCHAR":
        return text == value
    if typ in ("INTEGER", "BIGINT"):
        return re.fullmatch(r"-?(0|[1-9]\d*)", text) is not None and int(text) == value
    if typ == "DOUBLE":
        return math.isclose(float(text), value, rel_tol=1e-12, abs_tol=0.0)
    if typ == "BOOLEAN":
        return text.lower() in ("true", "false") and (text.lower() == "true") == value
    if typ == "DATE":
        return isinstance(value, datetime.date) and text == value.isoformat()
    return False


@pytest.mark.parametrize("name", TABLES)
def test_parquet_equals_source(name, catalog, source_rows):
    table = next(t for t in catalog["tables"] if t["name"] == name)
    path = os.path.join(ROOT, "docs", table["file"])
    assert os.path.getsize(path) == table["bytes"]
    con = duckdb.connect()
    got = con.execute(f"SELECT * FROM read_parquet('{path}')").fetchall()
    types = [c["type"] for c in table["columns"]]
    names = [c["name"] for c in table["columns"]]
    assert [d[0] for d in con.description] == names
    src = source_rows(name)
    if name in UNION_KEY:
        u = UNION_KEY[name]
        src = [{u["key"]: r["__file__"], **{c: r[c] for c in u["columns"]}} for r in src]
    else:
        config = CONFIG[name]
        left_out = config.get("leave_out", [])
        assert [c for c in src[0] if c not in left_out] == names, "columns differ from the source file"
        if "keep_rows" in config:  # the condition is read here without the engine: column >= number
            column, least = re.fullmatch(r"(\w+) >= ([\d.]+)", config["keep_rows"]).groups()
            src = [r for r in src if float(r[column]) >= float(least)]
    assert len(got) == len(src) == table["rows"]
    for i, (row, s) in enumerate(zip(got, src)):
        for col, typ, value in zip(names, types, row):
            assert same(s[col], value, typ), f"{name} row {i + 2} column {col}: source {s[col]!r}, parquet {value!r} ({typ})"


def test_every_column_is_described(catalog):
    for t in catalog["tables"]:
        assert t["desc"].strip() and t["title"].strip()
        for c in t["columns"]:
            assert len(c["desc"].strip()) >= 3, f"{t['name']}.{c['name']}"


def test_licence_and_credit_on_every_table(catalog):
    for t in catalog["tables"]:
        src = catalog["sources"][t["source"]]
        assert t["licence"] in catalog["licences"]
        assert "taza.ae" in src["credit"]
        assert src.get("doi", "10.5281/zenodo.1").startswith("10.5281/zenodo.")
        assert t["files"][0]["url"].startswith(f"https://github.com/taza-ae/{t['source']}/")
        # a table adapted from the Dubai Data portal says so in its licence and names the publisher in its credit
        if "Dubai-ODL" in t["licence"]:
            assert "Dubai" in src["credit"] + src["also"]


def test_what_is_left_out_is_said(catalog):
    """A table that is not the whole source file says so on the page and in the data dictionary."""
    with open(os.path.join(ROOT, "DATA-DICTIONARY.md"), encoding="utf-8") as f:
        dictionary = f.read()
    for t in catalog["tables"]:
        cut = "leave_out" in CONFIG[t["name"]] or "keep_rows" in CONFIG[t["name"]]
        assert cut == bool(t.get("left_out")), t["name"]
        assert not cut or t["left_out"] in dictionary


def test_no_places_on_the_map(catalog):
    """Names and dates of places are fine, their positions are not: no coordinates of toll gates or of area names."""
    place = re.compile(r"(^|_)(lat|lon|lng|latitude|longitude|geometry|geom|wkt|easting|northing)(_|$)")
    with_positions = {t["name"] for t in catalog["tables"] if any(place.search(c["name"]) for c in t["columns"])}
    assert with_positions <= {"metro_stations", "islands"}, with_positions


def test_no_building_level_columns(catalog):
    """The explorer holds city, area and community figures only: no table may carry a building or project key."""
    banned = re.compile(r"^(building|project|tower|unit|plot|parcel|makani|property)_?(id|no|number|name|name_en|name_ar)$")
    for t in catalog["tables"]:
        for c in t["columns"]:
            assert not banned.match(c["name"]), f"{t['name']}.{c['name']}"
