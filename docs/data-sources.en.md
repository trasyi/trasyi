# External data sources and terms

[English](data-sources.en.md) | [日本語](data-sources.md)

Trasyi is unofficial and not affiliated with JR East, LINE Yahoo,
ODPT, or any operator. The MIT license covers this repository's code
only; it grants no rights to external data. Every live fetch is
**opt-in and off by default**; enabling one is the operator's
responsibility, including checking the source's current terms.

Terms below were reviewed against official sources on 2026-12-12.
This is a terms summary, not legal advice; items that could not be
confirmed from official sources are marked unverified.

| Source                                   | Use in Trasyi                                                                                                                            | Default                             | Terms summary                                                                                                                                                                                                                                                                                                                           | Required handling                                                                                                                                                                                                                                                      |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Yahoo!路線情報 (train status)            | **Not fetched.** Outbound official-page links only                                                                                       | n/a                                 | Official help: secondary use of information/screens is basically not permitted; transferring or saving data for use is prohibited as secondary use. No personal-use exception found. Top-page text links are allowed.                                                                                                                   | Link only; never fetch/parse/cache. `scripts/check-public.ts` fails if scraping code returns.                                                                                                                                                                          |
| JR East 運行情報 / どこトレ / 遅延証明書 | **Not fetched.** Outbound official-page links only (incl. delay-certificate page)                                                        | n/a                                 | Site rules: reproduction, adaptation, transmission, and secondary use of content are refused across the board. No personal-use exception found.                                                                                                                                                                                         | Link only; line status is honest `unknown`.                                                                                                                                                                                                                            |
| ODPT (公共交通オープンデータセンター)    | Optional train info with the operator's own token                                                                                        | Off (`TRASYI_ODPT_ENABLED` + token) | Account + own token required; license is per dataset (CC BY 4.0 for some, ODPT basic license for others, challenge-limited for some — JR East data was catalogued as challenge-2026-limited when reviewed, so it must not be assumed freely usable or permanent). Basic/challenge licenses prohibit redistributing data or derivatives. | Operator registers and checks the dataset license before enabling; token via env only, never logged/committed; attribution + no-guarantee + developer-contact notice shown in Web/Android (see below); respect `odpt:frequency` and expiry; never commit fetched data. |
| ATLAS / A.A.S linkage                    | Optional disaster-event counts/kinds                                                                                                     | Off (`TRASYI_LINKAGE_ENABLED`)      | Operator's own system; sync carries counts/kinds only, bodies never forwarded.                                                                                                                                                                                                                                                          | Keep counts/kinds-only boundary.                                                                                                                                                                                                                                       |
| Station coordinates (19 stations)        | Canonical data in `packages/contracts/data/line.json`, generated to hub/web/Android                                                      | Bundled                             | Derived from 国土数値情報 鉄道データ (N02) 2025 edition (reference date 2025-12-31), MLIT, **CC BY 4.0**. Method: arc-length midpoint of each station LineString (`N02_003=高崎線`, `N02_004=東日本旅客鉄道`), rounded to 5 decimal places. Route km values are factual station spacing.                                                | Attribution shown in Web/Android and recorded in `line.json` meta: 「国土数値情報（鉄道データ）」（国土交通省）をもとに作成.                                                                                                                                           |
| Timetable                                | **Operator-supplied**, never bundled. Hub loads `TRASYI_TIMETABLE_PATH` import-format file; otherwise a clearly labeled synthetic sample | Sample                              | No clearly redistributable JR East timetable source is known; Japanese timetable data is normally licensed and services prohibit unauthorized transcription.                                                                                                                                                                            | Keep the real file outside the repo (gitignored names); convert legacy data with `scripts/convert-timetable.ts`; the bundled sample (`data/sample-timetable.json`, pattern-generated, fictional times) is labeled サンプル in every UI surface.                        |

Official sources consulted:

- Yahoo!路線情報 help, secondary use:
  https://support.yahoo-net.jp/PccTransit/s/article/H000007493
- LINE Yahoo common terms: https://www.lycorp.co.jp/ja/company/terms
- JR East site rules: https://www.jreast.co.jp/site/rules.html/
- JR East delay certificate: https://traininfo.jreast.co.jp/delay_certificate/
- ODPT developer site / center rules / basic license / guideline:
  https://developer.odpt.org/ ,
  https://developer.odpt.org/terms/center_use_rules.html ,
  https://developer.odpt.org/terms/data_basic_license.html ,
  https://developer.odpt.org/terms/data_basic_use_guideline.html
- 国土数値情報 railway data (N02, CC BY 4.0 since the 2020 editions):
  https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2025.html
  (download: https://nlftp.mlit.go.jp/ksj/gml/data/N02/N02-25/N02-25_GML.zip)

Unverified: the exact ODPT catalog license/coverage for JR East
Takasaki Line data, and any official statement that railway timetables
may be freely reproduced.

## Resolved before publicizing (2026-12-12)

1. **Yahoo / JR East live fetching — removed.** Fetchers, HTML parsers,
   the env flag, and derived fixtures are gone; hub/Web/Android show
   honest `unknown` plus outbound official links. Estimation delay
   inputs are manual announcements, GPS, and ODPT where it applies.
2. **Bundled timetable/station dataset — replaced.** Station
   coordinates are N02-derived (CC BY 4.0, attribution in UI + meta).
   The real timetable is no longer bundled: the hub loads an
   operator-supplied import file (`TRASYI_TIMETABLE_PATH`, schema in
   `packages/contracts`, converter in `scripts/convert-timetable.ts`)
   or the labeled synthetic sample. Android consumes the hub
   timetable via `GET /api/v3/timetable` and falls back to the bundled
   sample offline, with the same labeling.

   Owner provisioning: convert the legacy line-data file once
   (`bun run scripts/convert-timetable.ts legacy.json timetable.local.json`),
   store the output outside the repository, and set
   `TRASYI_TIMETABLE_PATH` to it. An invalid file fails hub startup
   loudly instead of silently using wrong times.

3. **ODPT attribution UI** — see the ODPT row above and
   `docs/publishing.en.md` for remaining operator obligations
   (dataset-license check, contact email).

## Fetch politeness

ODPT polling respects the dataset's `odpt:frequency` and expiry when
enabled. Train-status pages are never fetched at all.
