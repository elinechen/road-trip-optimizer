# Data licensing assessment

## OpenStreetMap and Geofabrik

The candidate uses five dated Geofabrik extracts of OpenStreetMap. The staged package documents the actual source date, input checksums, cartographic scope, tool profile, transforms, and dataset fingerprint. Its reuse-ready catalog and computed routing records are handled as an ODbL derivative database. The deployed app provides the [complete machine-readable derivative](../web/data/dataset.json), [ODbL notice](../web/data/NOTICE.txt), and [provenance](../web/data/provenance.json) beside the Produced Work. On-screen map attribution remains visible. ODbL distribution is approved for the Pages preview. Production launch is pending owner approval. [Geofabrik extract details](https://download.geofabrik.de/technical.html) · [OpenStreetMap copyright](https://www.openstreetmap.org/copyright) · [ODbL 1.0, sections 4.2–4.6](https://opendatacommons.org/licenses/odbl/1-0/) · [OSMF Produced Work guidance](https://osmfoundation.org/wiki/Licence/Community_Guidelines/Produced_Work_-_Guideline)

The optional basemap requests tiles for the active viewport, displays Leaflet and OpenStreetMap attribution, and leaves the browser to honor server caching. Offline fallback uses an in-app schematic. It needs no offline tile download, prefetch, or cache. Production tile use needs a review against the expected traffic and the provider’s current policy. [OSM Foundation tile policy](https://operations.osmfoundation.org/policies/tiles/)

## OSRM and FOSSGIS

OSRM’s BSD 2-Clause software license applies to the routing engine. ODbL obligations travel with the data. The project builds and queries OSRM locally. Previously archived FOSSGIS responses remain private because redistribution scope for those artifacts was unresolved. Hosted routing introduces separate service terms governing access, attribution, and retention. [OSRM engine license](https://github.com/Project-OSRM/osrm-backend/blob/master/LICENSE.TXT) · [FOSSGIS hosted service policy](https://routing.openstreetmap.de/about.html)

## Code, synthetic fixture, and third-party components

The MIT license covers the original code and the independently authored synthetic fixture. Copyright (c) 2026 Eline Chen. The real-data package has its own notice and ODbL terms. Leaflet 1.9.4 is bundled with its original BSD 2-Clause license and pinned integrity digests. NOAA GML solar calculations are attributed and implemented locally. Commercial supplier data, rate responses, credentials, and logs remain outside the release. The production verifier pins the approved dataset SHA-256 and validates its source, schema, field allowlist, counts, full directed-route coverage, notice, and provenance. [Field allowlist](data-field-allowlist.json) · [Machine-readable license list](data-licenses.json) · [Leaflet license](../web/vendor/LEAFLET-LICENSE.txt) · [Leaflet hashes](https://leafletjs.com/install.html) · [NOAA solar equations](https://gml.noaa.gov/grad/solcalc/solareqns.PDF)
