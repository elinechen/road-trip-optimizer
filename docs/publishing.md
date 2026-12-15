# GitHub and Cloudflare Pages production release

The public GitHub repository and Cloudflare Pages production deployment are live. The approved ODbL dataset is distributed with the site.

## Release inputs

- Run `python3 -B tests/verify_release.py` from the repository root. Compare the staged paths with `repository_allowlist` in the [release manifest](../release-manifest.json).
- The manifest records `production_live` and the snapshot `southwest-2026-11-01-osrm-26.11.0`. The [MIT license](../LICENSE) covers original code and eligible project-authored content. The [data licensing assessment](data-licensing.md) documents the ODbL dataset and third-party licenses.
- Release files are published from `main`. Keep preview deployments separate from the production branch.

## GitHub repository

Repository name is [`road-trip-optimizer`](https://github.com/elinechen/road-trip-optimizer) and its visibility is Public. The Cloudflare Workers & Pages GitHub App installation remains limited to the repositories explicitly selected by the owner.

> Southwest road-trip planner with browser-based optimization, a reproducible Python and SQLite reference pipeline, and versioned OpenStreetMap and OSRM data.

Topics are `road-trip`, `itinerary-planner`, `data-engineering`, `decision-science`, `python`, `sqlite`, `javascript`, `web-workers`, `leaflet`, `openstreetmap`, `osrm`, and `cloudflare-pages`.

## Cloudflare Pages deployment

The free Pages project uses `main` as its production branch and `preview` for preview builds. Its framework preset is **None**, build command is `python3 -B tests/verify_release.py`, and output directory is `web`. The live site is [https://road-trip-optimizer.pages.dev/](https://road-trip-optimizer.pages.dev/).

For a production release, check HTTPS, CSP, content types, OpenStreetMap attribution, downloadable dataset, notice and provenance, the Web Worker, one itinerary comparison, real road geometry, and the map fallback. Compare the downloaded dataset SHA-256 with the release manifest. Current manual and device coverage is listed in [release validation](validation.md).

[Cloudflare GitHub integration](https://developers.cloudflare.com/pages/configuration/git-integration/github-integration/) · [Cloudflare branch deployment controls](https://developers.cloudflare.com/pages/configuration/branch-build-controls/)
