"""python tools/build.py --latest: which tag is the newest release, and what happens when a release does not fit."""
import copy
import datetime
import json
import os

import duckdb
import pytest

from conftest import ROOT, _json
import build


def test_only_releases_are_read():
    """dubai-net-rental-yields has a tag 2026.12, older than v1.0.2 and without most of its tables."""
    assert build.newest_release(["2026.12", "v1.0.0", "v1.0.1", "v1.0.2"]) == "v1.0.2"
    assert build.newest_release(["v1.9.0", "v1.10.0", "v2.0.0-rc1", "v2", "data-2027", "v1.2.0"]) == "v1.10.0"
    assert build.newest_release(["2026.12"]) is None


def test_a_source_never_moves_back():
    sources = {"a": {"tag": "v1.1.0"}, "b": {"tag": "v1.0.0"}, "c": {"tag": "v1.0.0"}}
    tags = {"a": ["v1.0.0", "2030.1"], "b": ["v1.0.0", "v1.0.1"], "c": []}
    assert build.latest_tags(sources, tags.get) == {"b": "v1.0.0"}
    assert [s["tag"] for s in sources.values()] == ["v1.1.0", "v1.0.1", "v1.0.0"]


def test_every_pinned_tag_is_a_release():
    for repo, s in _json("catalog", "sources.json").items():
        assert repo.startswith("_") or build.version(s["tag"]), f"{repo}: {s['tag']}"


class Files:
    """Two releases of one made-up source; the newer one can be broken in different ways."""

    def __init__(self, sources, new):
        self.sources = sources
        self.files = {"v1.0.0": {"data/x.csv": b"year,value\n2024,5\n2025,7\n", "README.md": b"It was **7** in 2025."}, "v1.1.0": new}

    def get(self, repo, path, optional=False):
        data = self.files[self.sources[repo]["tag"]].get(path)
        if data is None and not optional:
            raise SystemExit(f"cannot download {path}")
        return data


CONFIG = {"tables": [{"name": "x", "group": "g", "source": "s", "path": "data/x.csv", "title": "X", "desc": "X",
                      "describe": {"year": "The year", "value": "The value"}}]}
QUESTION = {"id": "q", "sql": "SELECT * FROM x;", "quotes": [{"source": "s", "file": "README.md", "text": "It was **7** in 2025"}],
            "checks": [{"what": "value in 2025", "sql": "SELECT value FROM result WHERE year = 2025", "equals": 7}]}
GOOD = {"data/x.csv": b"year,value\n2024,5\n2025,7\n2026,9\n", "README.md": b"It was **7** in 2025."}


@pytest.mark.parametrize("change, word", [
    ({}, None),
    ({"data/x.csv": None}, "cannot download"),
    ({"data/x.csv": b"year,value\n2024,5\n2025,8\n"}, "value in 2025"),
    ({"data/x.csv": b"year,amount\n2025,7\n"}, "no description"),
    ({"README.md": b"It was **8** in 2025."}, "no longer says"),
], ids=["fits", "a file is gone", "a figure moved", "a column was renamed", "the text changed"])
def test_a_release_that_does_not_fit_is_held(change, word, tmp_path, monkeypatch):
    monkeypatch.setattr(build, "ROOT", str(tmp_path))
    sources = {"s": {"tag": "v1.1.0", "licence": "CC-BY-4.0"}}
    fetch = Files(sources, {k: v for k, v in {**GOOD, **change}.items() if v is not None})
    tables, held = build.build_all(duckdb.connect(), fetch, sources, copy.deepcopy(CONFIG), [QUESTION], {"s": "v1.0.0"})
    if word is None:
        assert not held and tables[0]["rows"] == 3 and sources["s"]["tag"] == "v1.1.0"
    else:
        assert word in held["s"] and "v1.1.0" in held["s"]
        assert tables[0]["rows"] == 2 and sources["s"]["tag"] == "v1.0.0"
        assert "/v1.0.0/" in tables[0]["files"][0]["url"]


def test_a_pinned_release_that_does_not_fit_stops_the_build(tmp_path, monkeypatch):
    monkeypatch.setattr(build, "ROOT", str(tmp_path))
    sources = {"s": {"tag": "v1.1.0", "licence": "CC-BY-4.0"}}
    fetch = Files(sources, {**GOOD, "README.md": b"It was **8** in 2025."})
    with pytest.raises(SystemExit, match="no longer says"):
        build.build_all(duckdb.connect(), fetch, sources, copy.deepcopy(CONFIG), [QUESTION], {})


def test_the_day_of_the_check(tmp_path, monkeypatch):
    """Written when a source moved, otherwise once in four weeks: never every week for nothing."""
    monkeypatch.setattr(build, "ROOT", str(tmp_path))
    file = tmp_path / "catalog" / "checked.json"
    def day():
        return json.loads(file.read_text())["releases_checked"]
    build.record_check(False, datetime.date(2027, 1, 4))
    assert day() == "2027-01-04"
    build.record_check(False, datetime.date(2027, 1, 25))
    assert day() == "2027-01-04"
    build.record_check(False, datetime.date(2027, 2, 1))
    assert day() == "2027-02-01"
    build.record_check(True, datetime.date(2027, 2, 8))
    assert day() == "2027-02-08"


def test_the_workflow_commits_everything_the_build_writes():
    with open(os.path.join(ROOT, ".github", "workflows", "refresh.yml"), encoding="utf-8") as f:
        text = f.read()
    for name in ("catalog", "docs", "DATA-DICTIONARY.md", "SOURCES.md", "README.md", "llms.txt", "CITATION.cff", ".zenodo.json"):
        assert name in text, f"refresh.yml does not commit {name}"
