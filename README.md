# Road Trip Optimizer

**Live Demo:** [https://road-trip-optimizer.pages.dev/](https://road-trip-optimizer.pages.dev/)

Road Trip Optimizer helps travelers compare overnight stops on a Southwest road trip. A cheaper stay can leave a longer drive the next morning. A departure that fits one itinerary can put another on the road after dark. The app makes these trade-offs visible before you choose where to stay.

## The planning problem

Choose 2–9 cities in order, select attractions and visit durations, and compare one to three overnight stays. The planner ranks eligible lodging combinations using your budget, drive-time limit, and night-driving preference. It accounts for Arizona and Nevada local clocks and shows which legs have enough road detail for a daylight estimate.

The production dataset uses the November 1, 2026 OpenStreetMap snapshot and a locally built OSRM graph. It contains nine city reference points, 72 directed routes, 506 lodging records, and 391 attraction records. The Las Vegas traveler area includes the Strip and the mapped Treasure Island Hotel and Casino. Enter your own one-night lodging totals. You can select an OpenStreetMap listing or enter the name of a hotel you found independently.

## Live product

The production app uses the dated OpenStreetMap catalog and locally generated OSRM route geometry. It is deployed on Cloudflare Pages from the public GitHub repository. The screens and features below describe V2.0.

![Compare view: the recommended overnight town beside the route map, with other plans in rank order](docs/screenshots/demo-desktop.png)

The interface has three views of one trip:

- **Plan:** route, towns where you could sleep, one-night prices, departure time, and driving preferences.
- **Compare:** the Distance Sign names the recommended overnight town, its estimated arrival, its lodging total, and modeled driving after dark. Every plan follows in rank order.
- **Journey:** one plan as a day-by-day timeline with the Evening Clock, which sets each drive against sunset.

![Journey view: the Evening Clock and timed steps for one plan](docs/screenshots/demo-journey.png)

Ranking is daylight aware: your night-driving preference decides which plans qualify and how they are ordered. Arrival times are estimates from modeled drive time, not predictions of actual arrival. Map data in the screenshots is © OpenStreetMap contributors, available under the ODbL.

### Example trip

**Try an example trip** loads Grand Canyon Village, Williams, Kingman, and Las Vegas, leaving on October 15, 2027 at 3:00 PM with a $150 lodging budget. The prices are illustrative, not live hotel rates.

| Overnight | Illustrative price | Estimated arrival | Modeled driving after dark | Result |
|---|---:|---|---|---|
| Williams | $119 | 4:23 PM MST | None | Recommended |
| Kingman | $84 | 6:21 PM MST | 20–21 min | Eligible, review |
| Las Vegas | $164 | 8:29 PM PDT | 148–149 min | Over budget |

<details>
<summary>Phone view</summary>

![Phone view of the comparison](docs/screenshots/demo-mobile.png)

</details>

## System architecture

```mermaid
flowchart LR
    OSM["Five pinned OpenStreetMap extracts"] --> ETL["Osmium places + local OSRM routes"]
    ETL --> CHECK["GIS validation and field allowlist"]
    CHECK --> JSON["Versioned ODbL data package"]
    SQL["SQLite reference pipeline"] --> TEST["Shared regression cases"]
    JSON --> WORKER["Browser Web Worker"]
    WORKER --> UI["Trip settings, results, and route outline"]
    UI -. "Optional" .-> TILES["Leaflet and OpenStreetMap tiles"]
    PY["Python reference"] --> TEST["Shared regression cases"]
    WORKER --> TEST
```

Cloudflare Pages serves the static files under `web/`. A browser Web Worker loads the versioned snapshot and calculates itineraries. The form can be used during the browser session without sending trip inputs to a planning service. The optional street map uses a local copy of Leaflet and requests tiles for the displayed viewport. The street map draws the OSRM road geometry and shows city reference points and selected listings. The route outline labels unavailable road geometry explicitly. The route outline remains available if map assets or tiles fail. The complete machine-readable derivative, [ODbL notice](web/data/NOTICE.txt), and [provenance](web/data/provenance.json) ship with the app. [Download the dataset](web/data/dataset.json)

The Python reference and the ETL are part of the repository. They are outside the Pages output directory.

## Data pipeline and database schema

The reference ETL loads independent synthetic seeds into SQLite, enforces foreign keys and uniqueness, checks the directed route matrix, and exports a deterministic test fixture. A field allowlist controls both fixture and production validation. The browser uses the checked-in, versioned geographic package. [Geographic pipeline and reproduction steps](docs/geographic-pipeline.md)

| SQL relation | Parent or key | Contents |
|---|---|---|
| `cities` | City ID | Name, state, approximate reference point |
| `hotels` | City ID foreign key | Fictional lodging name, type, and location |
| `attractions` | City ID foreign key | Fictional attraction name, type, and location |
| `city_routes` | Origin and destination key | Estimated distance and elapsed time for each direction |
| `attraction_planning` | View of attractions | Type-based visit duration and its provenance |

`python/etl.py` creates nine cities, 27 fictional hotels, and 36 fictional attractions. It generates 72 directed pairs, plus synthetic geometry and road profiles for Grand Canyon Village → Kingman and Kingman → Las Vegas. Data quality checks cover reproducibility, counts, coordinates, foreign keys, full directed coverage, and reconciliation of route detail with total duration. [Schema](sql/schema.sql) · [Data field allowlist](docs/data-field-allowlist.json)

### Entity matching

The example matcher indexes a second catalog by normalized name, city, and street, then uses geographic distance to check plausible matches. It accepts a unique result within the configured radius. It sends ambiguous or unmatched records to review. The parity test suite exercises this with fictional records, including an accent variant, a different city, and duplicate candidates. The demo does not perform network lookups or link to commercial inventories. [Matching reference](python/matching.py)

## Original Data Engineering Prototype

The project began as a private research prototype for exploring lodging and driving trade-offs in the Southwest. Its audited SQLite snapshot contained **9 geographic locations, 252 OpenStreetMap lodging records, 179 OpenStreetMap attraction records, and 72 directed city-to-city routes**. These figures describe that prototype. The real-data candidate uses a separately generated OSM snapshot. Synthetic regression data is stored separately.

| Area | Private prototype |
|---|---|
| Place ingestion | Queried OpenStreetMap through the Overpass API. Normalized lodging and attraction fields, tracked missing attributes, and used OSM element type and ID for repeatable inserts. |
| Road network | Used OSRM through the FOSSGIS service for the directed matrix and route detail. Detailed records supported a small daylight and road-class experiment. |
| API operations | Checked HTTP responses, bounded retries for temporary failures, honored rate limits and cooldowns, and recorded progress in logs and checkpoints so interrupted runs could resume. |
| Hotel integration | Used the Nuitée Sandbox API to explore hotel lookup and rate-response parsing. The matching runs evaluated **126 distinct local lodging records** across Kingman (32), Williams (32), and Flagstaff (62). Repeat runs for the same Kingman cohort count once. The outputs were diagnostic candidates for review. |

Entity matching used normalized name, street address, city and country, and geographic distance. Iterations identified missing addresses, address conflicts, duplicate or shared provider candidates, and ambiguous matches. Cases with insufficient evidence stayed unresolved or were flagged for review. The matching experiments did not establish production mappings or rates.

The audit also identified a data coverage limitation around the Las Vegas Strip. The lodging query followed the City of Las Vegas boundary, which excluded parts of the Strip in unincorporated Clark County. This affected which properties could appear in the private catalog. The prototype databases, cached source responses, and commercial integration artifacts remain private. [Clark County boundary context](https://www.clarkcountynv.gov/residents/about_clark_county/) · [Data licensing assessment](docs/data-licensing.md)

### Development history and trade-offs

1. **Research prototype.** Built and audited the SQLite intake, matching experiments, route matrix, and local V5 planner.
2. **Public release foundation.** Retained Python and SQLite as reference implementations, moved interactive calculation to a browser Web Worker, and separated reproducible synthetic test fixtures from the private data. The static architecture avoids a planner backend and keeps user-entered trip settings in the browser. Synthetic scenarios remain test-only and do not support claims about real destinations.
3. **Visual and portfolio QA.** Scoped the schematic SVG styles to preserve Leaflet’s attribution and overlay layout. Checked the street map on desktop and narrow mobile viewports and retained a deterministic visual regression test. The schematic stays useful if the optional map fails.
4. **Geographic restoration.** Built a separate dated OSM pipeline, added city search coverage for the Las Vegas Strip, and made user-entered hotels work without assigning a location.

## Optimization methodology

1. Preserve the city order and enumerate lodging combinations of the requested size.
2. Simulate each trip in UTC. Display departures in the origin’s time zone and arrivals in the destination’s time zone. Resume on the calendar day after reaching the overnight stop.
3. Split each leg’s elapsed driving time at midnight in its **origin city’s time zone**. Aggregate the portions by `YYYY-MM-DD` across all legs. For example, a drive that starts in Nevada at 10:45 p.m. contributes its first 75 minutes to that Nevada date even if it reaches Arizona after midnight. The next leg uses its own origin time zone.
4. Skip just the affected lodging combination when its resume time falls in a DST gap or repeated hour. An invalid first departure requires changing the departure time. A missing route produces a data error.
5. Filter by lodging budget and daily driving limit. Daylight-only mode requires segment detail and accepts an itinerary only when the model estimates no driving after dark. Major-road mode can return an option whose modeled night driving needs review. Flexible mode allows driving at any time.
6. Rank eligible options by preference status, then decision score, then the city-ID key as a stable tiebreaker. Scores are compared after rounding to six decimal places so the Python and JavaScript implementations order them the same way. That is a numeric convention, not a measure of real-world accuracy.

The score adds lodging in dollars, elapsed driving after the first stay multiplied by the hourly weight, and the review duration multiplied by the per-minute weight in major-road mode. The budget check uses lodging cents. The score describes weighted preferences.

Daylight is estimated from NOAA GML solar equations at segment midpoints. Night bounds account for the unallocated duration in a detailed route. A matrix-only leg uses its full duration as a conservative review bound in major-road mode. The bounds illustrate assumptions about timing and coverage.

## Technical challenges and solutions

- **Civil time and DST.** All elapsed-time arithmetic uses UTC. IANA zone rules resolve the two local clocks and detect nonexistent and repeated wall times. Calendar daily limits and overnight-separated scoring segments have separate meanings.
- **Incomplete route detail.** The schematic labels a dashed diagram connector when detailed geometry is unavailable. The street map omits that route line. Plans mark unassessed night driving and identify unknown lighting separately.
- **Browser resources.** The application runs computation in a dedicated Worker and stores geometry once per leg. A content security policy restricts resource sources. Leaflet loads only when requested, using pinned integrity hashes.
- **Reproducible exports.** The C++ routing tools and Python ETL build the geographic package offline after the dated inputs have been verified. The standalone SQL example regenerates the synthetic fixture independently.

## Data provenance and limitations

The catalog contains OpenStreetMap place names and coordinates from the pinned extract. OSRM models distance and drive time on that same dated road network. Exact catalog coverage depends on contributors’ tagging and the configured search areas. Missing road lighting is shown as unknown. Daylight and default visit durations are estimates. Lodging totals, custom hotel names, and visit overrides are user inputs. A custom hotel without coordinates appears only in the itinerary.

### Known limitations

- The offline route map is a schematic with a scale bar. It has no terrain, state boundaries, or base roads.
- Automated checks ran in Chrome. The owner reported completing a manual Safari checklist. Firefox and physical phones have not been tested with this version, and screen reader output has not been confirmed.
- A comparison of 56 plans can block a slow phone for slightly more than 50 ms.
- At smaller window sizes, some candidate plans need scrolling.

The planner helps compare itineraries. Check providers for current prices and use a navigation service for directions, current traffic, and road conditions. The planner provides no road safety rating.

The optional base map shows OpenStreetMap attribution. The geographic package carries ODbL provenance. Private research data, archived FOSSGIS outputs, and commercial supplier records are excluded. [Data licensing assessment](docs/data-licensing.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)

## Test results

The isolated V5 regression suite improved from 29/33 to 33/33. Shared tests cover score parity, time zones, DST, lodging input, road coverage, and data failures. Browser automation checks computed marker alignment, route shape, interaction, viewport layout, and offline fallback. [Validation scope and results](docs/validation.md)

For V2.0, Chrome passed 35 synthetic and 24 real-data browser checks, and 28 contract and client tests passed. Run the latter with `node --test tests/contract.test.mjs tests/client.test.mjs`.

## Local development

Python 3.11 or later serves the app and runs the reference. Node.js 22 or later runs the shared planner tests and browser harness. Preview and regression tests use Python and Node.js. Rebuilding the geographic data additionally requires pinned OSRM and Osmium tools.

```sh
python3 -B python/preview.py --port 8000
```

Open `http://127.0.0.1:8000/`. The preview applies the same checked-in security headers as Pages and serves the approved production dataset. Use `--synthetic-fixture` for an explicit fixture preview. To check the release surface:

```sh
python3 -B tests/verify_release.py
node tests/browser.mjs --chrome /path/to/chrome --dataset web/data/dataset.json \
  --out .local-test/phase3c/local-browser-results
```

The browser harness uses a temporary profile and local tile fixtures. Omit `--dataset` to run the synthetic fixture regression. It saves screenshots and test results to the specified location.

## Deployment

The production Cloudflare Pages project uses framework preset **None**, build command `python3 -B tests/verify_release.py`, output directory `web`, and `main` as the production branch. [GitHub and Cloudflare release notes](docs/publishing.md)

## License

Original code and eligible project-authored content are available under the [MIT License](LICENSE). The [geographic dataset](web/data/dataset.json) is available under ODbL 1.0. Third-party components retain their original licenses. [Data and licensing](docs/data-licensing.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)

## AI-assisted development

The author set the planning goals, data boundaries, and release requirements, reviewed the audit, approved the architecture, and tested the local preview in a browser. ChatGPT assisted during development. OpenAI Codex contributed to the engineering and security audits, wrote and revised portions of the browser implementation and test harnesses, and helped prepare the documentation. The author reviews the work and decides what to publish.
