"""Shared helpers: where the source files come from, and plain-Python readers that do not use the SQL engine."""
import csv
import gzip
import io
import json
import os
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import build  # noqa: E402


def _json(*parts):
    with open(os.path.join(ROOT, *parts), encoding="utf-8") as f:
        return json.load(f)


@pytest.fixture(scope="session")
def catalog():
    return _json("docs", "catalog.json")


@pytest.fixture(scope="session")
def inputs():
    return _json("catalog", "inputs.json")


@pytest.fixture(scope="session")
def fetch():
    """Source files at the pinned tags: from UPSTREAM (local clones) or downloaded and checked against the lock."""
    sources = {k: v for k, v in _json("catalog", "sources.json").items() if not k.startswith("_")}
    return build.Fetcher(sources, os.environ.get("UPSTREAM"), os.path.join(ROOT, ".cache"),
                         _json("catalog", "lock.json"), False)


@pytest.fixture(scope="session")
def source_rows(fetch, inputs):
    """rows(table) -> list of dicts read from the source CSV with Python's csv module: text only, no type guessing."""
    cache = {}

    def rows(table):
        if table not in cache:
            entry, out = inputs[table], []
            for path in entry["files"]:
                data = fetch.get(entry["source"], path)
                if data[:2] == b"\x1f\x8b":
                    data = gzip.decompress(data)
                part = list(csv.DictReader(io.StringIO(data.decode("utf-8"), newline="")))
                if len(entry["files"]) > 1:
                    for r in part:
                        r["__file__"] = os.path.basename(path)[:-4]
                out += part
            cache[table] = out
        return cache[table]
    return rows
