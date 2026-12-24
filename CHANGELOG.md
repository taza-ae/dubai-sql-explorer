# Changelog

## 1.1.1

- `rental_yields_areas` no longer gives the lowest and the highest building of an area, since each of those was the
  figure of one building. The middle half of the area's buildings takes their place: `service_charge_p25_aed_sqft`,
  `service_charge_p75_aed_sqft`.
- Tables rebuilt from the newest releases of their sources. No figure in a ready question moved.
- The release is archived on Zenodo, so that this work can be cited by DOI.

## 1.1.0

- New tables from eight more datasets: EIBOR, the UAE Base Rate and home-loan rules; electricity and water tariffs of
  the seven emirates; property rules of six Gulf countries; private school fees; Salik toll gates, their history and
  parking fees; public holidays as announced; haze, dust and fine particles; light at night.
- Seven new ready questions: the Base Rate, one point on a home loan, school fees, the utility bill by emirate, the
  haziest months, light at night, public holidays.
- `golden_visa_line_by_quarter` is replaced by `golden_visa_line`: totals for 2018 to 2021 and since October 2022, in
  windows of 5% and 10%. The quarterly table counted sales within 2.5% of AED 2 million and at exactly that price, down
  to single sales. The rule in `tools/grain.py` now refuses such a table, and a test shows it. The answer of the ready
  question is the same.
- Coastline 1.1.0 (Naïa Island) and official indices 1.1.0 (prices to the third quarter of 2026, rents to November).
- Metro 1.1.0 corrects December 2023, which stood at a third of the real figure for 23 stations, and one day of June 2025.
  Three of the ten busiest stations of 2025 move by 0.3%.
- Air 1.1.0 marks the airport months that cannot be compared and names the satellite sensor of each year; the utility
  tariffs, running costs, property rules and holidays come in their corrected 1.1.0 and 1.0.2 releases.
- The weekly refresh reads tags of the form vX.Y.Z only. The tag `2026.12` of dubai-net-rental-yields, older than its
  v1.0.2, would have stopped it. A source whose figures moved now waits alone; the others are refreshed. The refresh
  also asks GitHub Pages for a new build, which a commit by a workflow does not start.
- On a phone the answer comes into view after a tap on a question.
- The counts and answers in the README, `llms.txt` and the citation files are written by the build.
- The page carries the name taza.ae at the top and the day the source releases were last checked at the foot.

## 1.0.0

- 53 tables from 24 open datasets by Taza, as Parquet, with a catalogue of columns, sources, licences and DOIs.
- The page: table list, query box, ten ready questions, chart, link, CSV, citation, light and dark, 390 px.
- DuckDB-WASM and its Parquet reader served with the page; a security policy that allows the page's own address only.
- Tests: tables against their source files, questions against the figures their sources state, the page in a browser.
- A rule in the build and a test: no narrow price bands, no monthly counts of sales.
- A folder for a Hugging Face static Space, made by `tools/space.py`.
