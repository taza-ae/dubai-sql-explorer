"""Which tables are too fine to be served: the build and the tests both ask this file.

The explorer carries city and area figures, never anything that comes close to one deal. Two shapes of table do come
close even though they hold only counts, and both are refused:

1. Rows that are price bands narrower than MIN_BAND_AED. Where a band holds one sale, the row is the price of that sale
   to within the band. AED 500,000 is a quarter or more of the price of a home that costs up to AED 2 million, so a
   band that wide says which part of the market a sale was in and not what was paid.
2. A count of sales on rows of one month, one week or one day. A short period with a small count points at single deals.

There is no list of exceptions. A table that needs one belongs in its own repository.
"""
import re

MIN_BAND_AED = 500_000

BAND = re.compile(r"(^|_)(band|bucket|bin|bracket)s?(_|$)|(^|_)price(_\w+)?_(from|to|low|high|lower|upper)(_|$)", re.I)
LOW = re.compile(r"(^|_)(from|low|lower|start|min)(_|$)", re.I)
HIGH = re.compile(r"(^|_)(to|high|upper|end|max)(_|$)", re.I)
SALES = re.compile(r"(^|_)(sales?|sold|deals?|transactions?)(_|$)", re.I)
FINE_DATE = re.compile(r"^\d{4}-?(0[1-9]|1[0-2])(-?\d{2})?$|^\d{4}-W\d{2}$")
FINE_NAME = re.compile(r"(^|_)(month|week|day|date)(_|$)", re.I)
NUMBER = re.compile(r"INT|DOUBLE|FLOAT|DECIMAL|REAL", re.I)
WHOLE = re.compile(r"INT", re.I)


def problems(con, relation):
    """Reasons why a table may not be served; an empty list when it may. relation: a name or read_parquet('...')."""
    columns = [(c[0], c[1]) for c in con.execute(f"DESCRIBE SELECT * FROM {relation}").fetchall()]
    found = []

    bands = [(c, t) for c, t in columns if BAND.search(c)
             and not SALES.search(c)]                      # sales_at_band_from is a count, not an edge
    for c, t in bands:
        # a text column of categories ("agency", "utilities") is no band; one with figures in it is
        if not NUMBER.search(t) and con.execute(
                f'SELECT count(*) FROM {relation} WHERE regexp_matches(CAST("{c}" AS VARCHAR), \'[0-9]\')').fetchone()[0]:
            found.append(f"{c}: a price band written as text, so its width cannot be checked")
    numeric = [c for c, t in bands if NUMBER.search(t)]
    lows, highs = [c for c in numeric if LOW.search(c)], [c for c in numeric if HIGH.search(c)]
    if lows and highs:
        width = con.execute(f'SELECT min("{highs[0]}" - "{lows[0]}") FROM {relation}').fetchone()[0]
    elif numeric:                                          # one edge only: the step between neighbours is the width
        width = con.execute(f'SELECT min(b - a) FROM (SELECT v AS a, lead(v) OVER (ORDER BY v) AS b FROM '
                            f'(SELECT DISTINCT "{numeric[0]}" AS v FROM {relation}))').fetchone()[0]
    else:
        width = None
    if width is not None and width < MIN_BAND_AED:
        found.append(f"rows are price bands AED {width:,.0f} wide, narrower than AED {MIN_BAND_AED:,}")

    counts = [c for c, t in columns if SALES.search(c) and WHOLE.search(t)]
    if counts:
        for c, t in columns:
            if t.upper() in ("DATE", "TIMESTAMP"):
                fine = True
            elif t.upper() == "VARCHAR":
                values = [v for (v,) in con.execute(f'SELECT DISTINCT "{c}" FROM {relation} WHERE "{c}" IS NOT NULL LIMIT 200').fetchall()]
                fine = bool(values) and all(FINE_DATE.match(v) for v in values)
            else:
                fine = bool(FINE_NAME.search(c)) and not SALES.search(c)
            if fine:
                found.append(f"{', '.join(counts)}: a count of sales on rows of one {c}")
                break
    return found
