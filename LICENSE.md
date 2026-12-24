# Licence

This repository has three parts under three kinds of licence.

## The code: MIT

The page (`docs/*.js`, `docs/app.css`, `docs/index.html`), the build scripts in `tools/` and the tests in `tests/` are
under the MIT licence:

Copyright (c) 2026 Taza (https://taza.ae)

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

`docs/vendor/duckdb` holds DuckDB-WASM, unchanged, under its own MIT licence; the text is in
`docs/vendor/duckdb/LICENSES.txt`.

## The tables: the licence of their source

Each file in `docs/data` is a copy of a file from another Taza repository and stays under the licence of that
repository. [`SOURCES.md`](SOURCES.md) and `docs/catalog.json` name the licence of every table, and the page shows it
beside the table. There are four cases.

- **CC BY 4.0** (https://creativecommons.org/licenses/by/4.0/): Taza's own work. You may copy, share and adapt it for
  any purpose, including commercial use, if you give credit with the line of the source dataset.
- **Dubai Open Data Licence**: tables adapted from open data of the Dubai Data portal (https://data.dubai/). They
  remain under that licence: credit the publisher named beside the table, link to the original where you can, and do
  not suggest that the publisher endorses your work.
- **CC BY 4.0 and Dubai Open Data Licence**: Taza's work on top of a publisher's records. Credit both.
- **CC BY 4.0 and KHDA open data conditions**: school figures computed by Taza from open data of the Knowledge and Human
  Development Authority (https://web.khda.gov.ae/en/Resources/KHDA-data-statistics). Its conditions continue to apply:
  name KHDA as the source, do not alter its data, not for profit.

The publishers have not reviewed or endorsed these files. Their names are used only to state the source.

## The text and the pictures: CC BY 4.0

The documentation, the ready questions in `catalog/questions.json` and the pictures in `img/` are the work of Taza
(https://taza.ae/) under the Creative Commons Attribution 4.0 International licence
(https://creativecommons.org/licenses/by/4.0/). Credit:

> Source: Taza (https://taza.ae), dubai-sql-explorer
