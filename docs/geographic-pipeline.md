# Geographic data pipeline

The local pipeline builds a separately versioned OpenStreetMap data package for the nine-city Southwest planner. It downloads five Geofabrik snapshots dated November 1, 2026, then works offline. Arizona, California, Nevada, New Mexico, and Utah cover the selected routing corridor. The source lock records the publisher checksums, geographic limits, city reference points, and ARM64 tool versions. [Source lock](../geo/sources.json) · [Geofabrik extract details](https://download.geofabrik.de/technical.html)

## Build and validate

Use Python 3.11 or later on macOS ARM64 with Homebrew. Check available disk space and memory first. The heavy-stage supervisor pauses when free disk falls below 20 GiB or sustained memory pressure crosses its configured threshold. Downloading the sources and installing the tools are separate operations.

```sh
work=.local-test/phase3c/work
python3 -B geo/tasks.py tools "$work"
python3 -B geo/tasks.py download "$work"
python3 -B geo/build.py "$work"
pack="$work/packages/southwest-2026-11-01-osrm-26.11.0"
python3 -B geo/validate.py "$pack" "$work"
```

The downloader checks the publisher MD5, calculates SHA-256, and can resume partial files. The build compares source replication timestamps and fingerprints the OSRM versions and Lua profiles before reusing a graph. Stage logs and resource samples are saved under `work/checkpoints/`. The versioned package records input and output SHA-256 fingerprints, snapshot timestamp, and routing parameters in `provenance.json`. [Build orchestration](../geo/build.py) · [Independent validator](../geo/validate.py)

## Routing and GIS checks

1. Merge the pinned state extracts and use an Osmium smart crop to retain complete ways, relevant multipolygons, and turn restrictions.
2. Extract a car network with OSRM, then partition and customize the local MLD graph. The route server binds to loopback during the build.
3. Request each ordered pair once from the prepared graph. Keep geometry, distance, modeled elapsed time, snapped endpoints, and annotations from that response.
4. Join consecutive annotated OSM nodes to highway and lighting tags from the same crop. A missing or conflicting tag stays unknown. Keep a conservative bound for modeled duration that cannot be allocated to a road edge.
5. Check all required directions, endpoint snap distances, independently measured polyline lengths, time reconciliation, and distance from the crop boundary. Credentials and commercial prices are outside the geographic schema.

The planner shows a route as unavailable when the routing record is missing. If valid road geometry has incomplete timing annotations, the geometry remains visible and the planner discloses that segment-level night analysis is unavailable. [OSRM API](https://github.com/Project-OSRM/osrm-backend/blob/v26.11.0/docs/http.md)

## Place catalog and licensing

Osmium exports named tourism features as points and polygons. Polygon-derived representative positions, spatial limits, identity checks, and conservative duplicate handling keep records without street addresses eligible. An invalid coordinate is excluded. The Las Vegas lodging search includes a dedicated Strip envelope as well as the city’s traveler radius. Named listings, coordinates, and types are source-derived. Visit durations are estimates. Travelers provide their own lodging totals.

`catalog-inventory.json` records the catalog counts and the Treasure Island name check. `gis-validation.json` records route and annotation coverage. `dataset.json` and `NOTICE.txt` travel with the provenance under the approved ODbL preview distribution. Source PBFs, prepared graphs, and raw OSRM build responses stay outside the Pages root. [Data licensing assessment](data-licensing.md)
