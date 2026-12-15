# Release validation

The Phase 1 suite was rerun against a privately remediated V5 copy. The original source and SQLite snapshots were preserved. The suite used mocked third-party integration responses and blocked live map traffic.

| Test group | Phase 1 | Remediated V5 |
|---|---:|---:|
| Python and request handler | 21 / 24 | 24 / 24 |
| Browser | 8 / 9 | 9 / 9 |
| Total | 29 / 33 | 33 / 33 |

The four repaired cases cover a driving leg crossing a calendar boundary, isolation of a DST-invalid candidate, a data error for a missing matrix leg, and a 320 px viewport.

The Python reference and browser planner agree on **30/30** shared synthetic scenarios. A private comparison on equivalent archived inputs also agreed with the remediated V5 in **30/30** cases. The comparisons cover recommendations, eligibility, exact lodging cents, decision scores, date and offset handling, elapsed driving, modeled road-analysis bounds, and error types. Floating-point values are checked to within 0.001 of their documented unit, with timestamps compared at millisecond precision.

## Chrome visual QA

The static candidate passed **15/15** automated Chrome checks with zero uncaught exceptions, including Worker execution, custom stops, visit overrides, budget limits, catalog and map failure handling, and Leaflet integrity. The suite supplies local tile fixtures when it needs to keep the street map visible. It checks the attribution icon and both attribution links at 1440, 390, and 320 px. It also checks independent desktop settings scrolling and a visible Compare button, and normal mobile page scrolling to the button.

A separate local check in headed Chrome used live OpenStreetMap tiles at all three widths. Before the fix, a map-frame rule applied schematic SVG dimensions to Leaflet’s inline attribution flag and overlay SVG. At 1440 px, the flag occupied approximately 842 × 418 px. Scoping the rule to the schematic restored the flag to 12 × 8 px at each width. The attribution control retained its Leaflet and OpenStreetMap links, and the route overlay stayed visible. [Leaflet attribution control](https://leafletjs.com/reference-1.9.4.html#control-attribution) · [OSM tile usage policy](https://operations.osmfoundation.org/policies/tiles/)

## Release checks

The verifier checks the repository and Pages asset lists, SHA-256 digests, data field whitelist, relative documentation links, security headers, and Leaflet’s upstream hashes. The browser app uses no registry-installed runtime dependencies. The Python reference uses the standard library.

Cloudflare production smoke tests covered HTTPS, security headers, content types, the dataset checksum, attribution, Worker execution, itinerary comparison, real road geometry, map markers, and offline fallback. Native Safari and physical mobile devices remain **NOT TESTED**. Playwright Firefox is covered below. The offline outline works if optional map assets or tiles fail after the site loads. First-time access requires the site and its data asset.

## Phase 3B product QA and publication hold

This phase tested the earlier candidate before preview approval. The browser suites exercised actual trip results, controls, map geometry, marker alignment, and recovery. Chrome passed 33 public-fixture checks and 18 private-snapshot checks. Playwright Firefox passed the 18 private-snapshot checks. The layout matrix covered 1920, 1440, 1280, 768, 430, 390, 375, and 320 CSS px. These are desktop browser viewports. Native Safari and physical devices remain unverified.

On loopback with the private snapshot, the suite rendered all 72 directed city pairs and exercised all three driving preferences for 216 Worker decisions. The 72 matrix entries agree with the archived OSRM matrix. Two directed routes have detailed geometry, aligned distance and duration, and linked road attributes. A separate headed Chrome check displayed those two routes over live OpenStreetMap tiles. Geometry and night analysis are unavailable for the 70 matrix-only directions.

City marker glyphs were measured with a DOM Range against their icon centers, and Leaflet anchor positions were checked against projected coordinates. The earlier attribution issue did not recur. The public synthetic fixture draws its modeled paths only in the schematic.

These results describe the Phase 3B snapshot. Phase 3C below records the verification of the replacement dataset.

## Phase 3C geographic candidate

The local build restored all 72 directed routes from a single pinned OSRM car graph. The independent GIS pass reopened each route response and matched its distance, duration, and full geometry to the package. It checked endpoints, network snaps, geographic coordinates, geometry length, and annotation timing. The largest independent length difference was 0.1875%. The largest city-reference snap was 1,003 m in Grand Canyon Village. Place pins and roadway endpoints have separate meanings in the UI.

The November 1, 2026 package contains 506 lodging records and 391 attractions. The Las Vegas catalog includes the mapped Treasure Island Hotel and Casino. Edge lighting stays unknown where tags are missing or ambiguous. The plan uses traveler-supplied prices and does not assign coordinates to custom hotels.

The Python reference and JavaScript planner agree on 251 real-data scenarios, including 216 cases covering every ordered pair and all three driving preferences. The 35 shared synthetic scenarios also agree. Chrome and Playwright Firefox each passed 24 real-data product checks. Both independently exercised every direction through the form and checked exact Leaflet geometry. The viewport matrix covers 1920, 1440, 1280, 768, 430, 390, 375, and 320 CSS px. Headed Chrome showed the default route over live OpenStreetMap tiles at 1440 and 390 px. The automation verified that city markers remain clear of the zoom controls and attribution at the initial fit and after resize.

Safari 18.6 and physical mobile devices are **NOT TESTED**. Safari WebDriver did not establish an automation session during the release smoke attempt. These checks remain outside the verified release scope.

The geographic JSON is 7,535,738 bytes and compresses to 1,865,278 bytes with gzip in the local benchmark. The warmed Node.js median was approximately 8.4 ms for the default trip and 63 ms for a nine-city, three-night comparison with 56 candidates. Phase 4A stages that exact approved JSON, its ODbL notice, and its provenance in `web/data/`. Raw build artifacts and private QA evidence remain outside the deployment. [Geographic pipeline](geographic-pipeline.md) · [Data licensing assessment](data-licensing.md)

## Phase 4A release preparation

The production verifier pins the Phase 3C dataset SHA-256 and validates the deployed file rather than a private source path. It also checks the production schema, field allowlist, source date, ODbL notice, provenance, catalog counts, 72-route coverage, geometry shape, and segment-time reconciliation. The release manifest lists all three data artifacts in the exact Cloudflare Pages surface. Existing Phase 3C functional, visual, GIS, and parity evidence remains authoritative for unchanged planner behavior.

## Planner contract V2 (local, not released)

The planner result gains additive fields: `contract`, `ranked`, `unranked`, `lights`, `sun`, each option's `rank` and `reasons`, each leg's `light`, and each rejected option's `code`. Every V1 field keeps its value. Removing the new fields reproduces the previous output byte for byte in JavaScript and Python on 706 production-data scenarios. The 251 real-data parity cases now also compare the V2 fields. Options rank by driving preference, then by the score rounded to millionths of a dollar, then by option key, and both implementations must produce the same order.

Run the contract checks with:

```sh
node --test tests/contract.test.mjs
python3 -B tests/test_parity.py
```

The contract tests check that day, night, and unassessed time add up to each leg, that night time matches `road_night`, and that the estimate stays within `night_bounds`. They also check ranking and reasons, missing route detail, DST rejections, and that sunrise and sunset inside an edge match that edge's solar window.

## V2.0 release candidate

Chrome passed 35 synthetic and 24 real-data browser checks. The contract and client tests passed 28/28. Additional local Chrome checks covered the Plan, Compare, and Journey views, selecting the fifth and last of 56 plans, a comparison with no eligible plan, timeout and dataset recovery, keyboard focus under the sticky phone tabs, reduced motion, one to three nights, and reflow at CSS viewport sizes equivalent to 200% and 400% zoom. Layouts were measured at 1440, 1024, 768, 390, and 320 CSS px.

First-load code is 38,589 bytes with Brotli against a 40,000 byte budget. With CPU throttled 4x at 390 px, a 56-plan comparison showed main-thread tasks of about 56 to 69 ms.

Manual checks reported by the owner:

- Safari: the manual acceptance checklist was reported complete. The Safari version and device were not recorded, and this was not an automated run.
- VoiceOver: it was started successfully on macOS. No result for how the site is read has been reported, so screen reader support is **NOT CONFIRMED**.

Firefox and physical devices are **NOT TESTED** for V2.0. Earlier Firefox notes above apply to earlier versions only.
