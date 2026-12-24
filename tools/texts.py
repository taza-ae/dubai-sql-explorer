"""Keep the counts and the list of answers in the texts equal to the catalogue.

README.md, llms.txt, CITATION.cff and .zenodo.json say how many tables, rows and datasets there are and what the ready
questions answer. tools/build.py passes them through stamped() on every build, so a new release of a source cannot
leave an old number behind; tests/test_texts.py fails when a text and the catalogue differ.
"""
import os
import re

FILES = ("README.md", "llms.txt", "CITATION.cff", ".zenodo.json")
WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
         "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"]
NUMBER_WORD = "(?:" + "|".join(sorted(WORDS, key=len, reverse=True)) + r"|\d+)"


def word(n, capital=False):
    text = WORDS[n] if n < len(WORDS) else str(n)
    return text.capitalize() if capital else text


def between(text, mark, body):
    """Replace what stands between <!-- mark:start --> and <!-- mark:end -->, where the text has these marks."""
    pattern = re.compile(rf"(<!-- {mark}:start -->\n).*?(<!-- {mark}:end -->)", re.S)
    return pattern.sub(lambda m: m.group(1) + body + m.group(2), text)


def sources_of(q):
    return list(dict.fromkeys(quote["source"] for quote in q["quotes"]))


def readme_questions(questions):
    rows = ["| Question | Answer | Source |", "|---|---|---|"]
    for q in questions:
        links = " + ".join(f"[{s}](https://github.com/taza-ae/{s})" for s in sources_of(q))
        rows.append(f"| [{q['title']}](https://taza-ae.github.io/dubai-sql-explorer/#q={q['id']}) | {q['short']} | {links} |")
    return "\n".join(rows) + "\n"


def readme_groups(catalog):
    rows = ["| Group | Tables | Examples |", "|---|---:|---|"]
    for g in catalog["groups"]:
        names = [t["name"] for t in catalog["tables"] if t["group"] == g["id"]]
        step = max(1, len(names) // 5)
        rows.append(f"| {g['title']} | {len(names)} | {', '.join(f'`{n}`' for n in names[::step][:5])} |")
    return "\n".join(rows) + "\n"


def stamped(root, catalog, questions):
    """{file name: its text with today's counts}"""
    tables = catalog["tables"]
    n, rows, sources, asked = len(tables), sum(t["rows"] for t in tables), len(catalog["sources"]), len(questions)
    size = f"{sum(t['bytes'] for t in tables) / 1e6:.1f} MB"
    rules = [
        (r"\b\d+(?= open tables\b)", str(n)),
        (r"\b\d+(?= tables, [\d.]+ MB together)", str(n)),
        (r"(?<=All )\d+(?= together are)", str(n)),
        (r"(?<=each of the )\d+(?= tables)", str(n)),
        (r"\b[\d,]+(?= rows from \d+ open datasets)", f"{rows:,}"),
        (r"\b\d+(?= open datasets\b)", str(sources)),
        (r"\b\d+(?= source repositories)", str(sources)),
        (r"(?<=for all )\d+(?= sources)", str(sources)),
        (r"(?<=together are )[\d.]+ MB", size),
        (r"(?<= tables, )[\d.]+ MB(?= together)", size),
        (rf"\b{NUMBER_WORD}(?= ready questions)", word(asked)),
        (rf"\b{NUMBER_WORD}(?= questions, one click each)", word(asked)),
        (rf"(?<=each of the ){NUMBER_WORD}(?= returns the figures)", word(asked)),
    ]
    out = {}
    for name in FILES:
        path = os.path.join(root, name)
        if not os.path.exists(path):
            continue
        with open(path, encoding="utf-8") as f:
            text = f.read()
        for pattern, value in rules:
            text = re.sub(pattern, lambda m, v=value: v.capitalize() if m.group(0)[0].isupper() else v, text, flags=re.I)
        text = between(text, "questions", readme_questions(questions))
        text = between(text, "groups", readme_groups(catalog))
        text = between(text, "answers", "".join(f"- {q['id']}: {q['short']}\n" for q in questions))
        out[name] = text
    return out
