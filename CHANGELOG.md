# Changelog

## 1.0.0

- 53 tables from 24 open datasets by Taza, as Parquet, with a catalogue of columns, sources, licences and DOIs.
- The page: table list, query box, ten ready questions, chart, link, CSV, citation, light and dark, 390 px.
- DuckDB-WASM and its Parquet reader served with the page; a security policy that allows the page's own address only.
- Tests: tables against their source files, questions against the figures their sources state, the page in a browser.
- A rule in the build and a test: no narrow price bands, no monthly counts of sales.
- A folder for a Hugging Face static Space, made by `tools/space.py`.
