# GitHub private repository and Cloudflare Pages preview

The owner approved the private GitHub repository, the Cloudflare Pages preview, and ODbL data distribution through that preview. Production launch and public repository visibility require separate approval.

## Release inputs

- Run `python3 -B tests/verify_release.py` from the repository root. Compare the staged paths with `repository_allowlist` in the [release manifest](../release-manifest.json).
- The manifest records `preview_approved` and the snapshot `southwest-2026-11-01-osrm-26.11.0`. The [MIT license](../LICENSE) covers original code and eligible project-authored content. The [data licensing assessment](data-licensing.md) documents the ODbL dataset and third-party licenses.
- Keep the release files on `preview`. Reserve the empty `main` branch for production and disable automatic production deployments.

## GitHub private repository

Repository name is `road-trip-optimizer`. Set visibility to Private and limit the Cloudflare Workers & Pages GitHub App installation to this repository.

> Southwest road-trip planner with browser-based optimization, a reproducible Python and SQLite reference pipeline, and versioned OpenStreetMap and OSRM data.

Topics are `road-trip`, `itinerary-planner`, `data-engineering`, `decision-science`, `python`, `sqlite`, `javascript`, `web-workers`, `leaflet`, `openstreetmap`, `osrm`, and `cloudflare-pages`.

## Cloudflare Pages preview

Use the free Pages plan and select the GitHub repository. Set the production branch to `main` and disable production builds before triggering any deployment. Enable preview builds for `preview` only. Use framework preset **None**, build command `python3 -B tests/verify_release.py`, and output directory `web`. Confirm the successful deployment is labeled Preview and matches the reviewed commit.

On the preview URL, check HTTPS, CSP, content types, OpenStreetMap attribution, downloadable dataset, notice and provenance, the Web Worker, one itinerary comparison, real road geometry, and the map fallback. Compare the downloaded dataset SHA-256 with the release manifest. Safari WebDriver requires **Allow Remote Automation** in Safari’s Developer settings.

[Cloudflare GitHub integration](https://developers.cloudflare.com/pages/configuration/git-integration/github-integration/) · [Cloudflare branch deployment controls](https://developers.cloudflare.com/pages/configuration/branch-build-controls/)
