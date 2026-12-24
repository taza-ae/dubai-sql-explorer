"""No table may come close to a single deal: no narrow price bands, no small counts beside one price, no counts at one
exact price, no monthly counts of sales (tools/grain.py)."""
import os

import duckdb
import pytest

from conftest import ROOT, _json
import grain

NAMES = [t["name"] for t in _json("docs", "catalog.json")["tables"]]


@pytest.mark.parametrize("name", NAMES)
def test_served_table_is_coarse_enough(name):
    path = os.path.join(ROOT, "docs", "data", f"{name}.parquet").replace("'", "''")
    assert grain.problems(duckdb.connect(), f"read_parquet('{path}')") == []


def test_every_served_file_is_in_the_catalogue():
    """A table taken out of the catalogue must not stay on the site as a file."""
    files = {f[:-8] for f in os.listdir(os.path.join(ROOT, "docs", "data")) if f.endswith(".parquet")}
    assert files == set(NAMES)


REFUSED = {
    "narrow bands, monthly counts": "SELECT '2024-05' AS month, 1990000 AS band_from_aed, 2000000 AS band_to_aed, 1 AS sales",
    "narrow bands, yearly counts": "SELECT 2024 AS year, 1900000 AS price_from, 2000000 AS price_to, 7 AS n",
    "one edge of a narrow band": "SELECT * FROM (VALUES (1900000, 3), (1910000, 1)) t(price_band, n)",
    "bands as text": "SELECT '1.99M-2.00M' AS price_band, 1 AS n",
    "monthly sales": "SELECT '2024-05' AS month, 'JVC' AS area, 3 AS sales",
    "monthly sales, date column": "SELECT DATE '2024-05-01' AS period, 3 AS resale_sales",
    "monthly sales, year and month as numbers": "SELECT 2024 AS year, 5 AS month, 3 AS deals",
    "daily sales": "SELECT '2024-05-17' AS d, 1 AS transactions",
    "one exact price": "SELECT 2024 AS year, 250 AS sales_exactly_2m",
    "one exact price, another name": "SELECT 2024 AS year, 250 AS sales_at_band_from",
    "a window around a price, by quarter": "SELECT '2024-Q2' AS quarter, 190 AS above_5pct, 121 AS below_5pct",
    "a window with a few sales in it": "SELECT 'ready' AS segment, 5.0 AS band_pct, 100000 AS band_aed, 7 AS above_before",
    "a window of AED 20,000": "SELECT 'ready' AS segment, 1.0 AS band_pct, 20000 AS band_aed, 490 AS above_before",
    "the table served in version 1.0.0": "SELECT 'ready_delayed' AS segment, '2024-Q2' AS quarter, 1 AS \"above_2.5pct\", 1 AS sales_exactly_2m",
}
ALLOWED = {
    "quarterly sales": "SELECT '2024-Q2' AS quarter, 41000 AS sales",
    "a window over years": "SELECT 'ready' AS segment, 5.0 AS band_pct, 100000 AS band_aed, 899 AS above_before, 745 AS below_before",
    "wide bands": "SELECT 2024 AS year, 1000000 AS price_from, 2000000 AS price_to, 9000 AS n",
    "monthly metro trips": "SELECT '2024-05' AS month, 66087 AS trips",
    "a bucket that is a category": "SELECT 'agency' AS bucket, 5000 AS amount_aed",
    "yearly sales": "SELECT 2024 AS year, 41000 AS sales",
}


@pytest.mark.parametrize("sql", REFUSED.values(), ids=REFUSED.keys())
def test_rule_refuses(sql):
    assert grain.problems(duckdb.connect(), f"({sql})")


@pytest.mark.parametrize("sql", ALLOWED.values(), ids=ALLOWED.keys())
def test_rule_allows(sql):
    assert grain.problems(duckdb.connect(), f"({sql})") == []
