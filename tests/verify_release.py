"""Verify a reviewed public checkout and the exact static Pages deploy surface."""

import argparse
from hashlib import sha256
import json
import math
from pathlib import Path
import re
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = "release-manifest.json"
REPOSITORY = {
    MANIFEST, ".gitignore", "LICENSE", "README.md", "THIRD_PARTY_NOTICES.md",
    "docs/data-field-allowlist.json", "docs/data-licenses.json", "docs/data-licensing.md",
    "docs/publishing.md", "docs/geographic-pipeline.md", "docs/validation.md", "python/etl.py", "python/matching.py",
    "python/preview.py", "python/reference.py", "python/schedule.py", "sql/schema.sql",
    "geo/sources.json", "geo/tasks.py", "geo/model.py", "geo/build.py", "geo/validate.py", "geo/wait_inputs.py", "tests/test_geo.py",
    "tests/fixtures/synthetic-dataset.json", "tests/contract.test.mjs", "tests/client.test.mjs", "tests/measure-pack.mjs", "tests/real_parity.py", "tests/firefox.mjs", "tests/browser.mjs", "tests/product-browser-cases.mjs", "tests/parity-runner.mjs", "tests/test_parity.py", "tests/verify_release.py",
}
DEPLOY = {
    "web/_headers", "web/app.mjs", "web/index.html", "web/map.mjs",
    "web/planner.mjs", "web/rules.mjs", "web/client.mjs", "web/evening.mjs", "web/format.mjs", "web/style.css", "web/vendor/LEAFLET-LICENSE.txt", "web/vendor/leaflet.css",
    "web/vendor/leaflet.js", "web/worker.mjs", "web/data/dataset.json",
    "web/data/NOTICE.txt", "web/data/provenance.json", "web/og-cover.jpg",
    "web/logo.svg",
}
SCREENSHOTS = {"docs/screenshots/demo-desktop.png", "docs/screenshots/demo-journey.png", "docs/screenshots/demo-mobile.png"}
UPSTREAM = {
    "web/vendor/leaflet.js": "db49d009c841f5ca34a888c96511ae936fd9f5533e90d8b2c4d57596f4e5641a",
    "web/vendor/leaflet.css": "a7837102824184820dfa198d1ebcd109ff6d0ff9a2672a074b9a1b4d147d04c6",
}
SECRET_MARKER = re.compile(
    r"(?i)(?:/Users/|/home/|[a-z]:\\Users\\|"
    r"\b(?:gh[pousr]_|github_pat_|sk_live_|sand_|sandbox_)[a-z0-9_\-]{16,}|"
    r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|"
    r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b|api\.liteapi\.travel|"
    r"(?:X-API-Key|access_token|client_secret)\s*[:=]\s*[\"'][^\"'\s]{8,})"
)
VERIFY_ONLY = {"tests/verify_release.py", "web/vendor/leaflet.js", "web/vendor/leaflet.css"}
PRODUCTION_DATA_SHA256 = "22b201abb793e39f105c67c3d802cc6f9d9daf692b065ea2633ff3ba0f54a60d"
PRODUCTION_SNAPSHOT = "southwest-2026-11-01-osrm-26.11.0"


def check(condition, message):
    if not condition:
        raise SystemExit(message)


def digest(relative):
    return sha256((ROOT / relative).read_bytes()).hexdigest()


def coordinates(row):
    return (-90 <= row["lat"] <= 90 and -180 <= row["lon"] <= 180
            and all(math.isfinite(row[key]) for key in ("lat", "lon")))


def verify_synthetic_fixture(whitelist):
    data = json.loads((ROOT / "tests/fixtures/synthetic-dataset.json").read_text())

    def allowed(value, label):
        check(set(value) == set(whitelist[label]), f"Non-whitelisted fields in {label}")

    allowed(data, "dataset")
    check(data["version"] == 1 and data["source"] == "synthetic_demo", "Unexpected dataset provenance")
    cities = {c["id"] for c in data["cities"]}
    check(len(cities) == len(data["cities"]) == 9, "Unexpected city counts")
    for city in data["cities"]:
        allowed(city, "city")
        check(city["state"] in ("Arizona", "Nevada") and coordinates(city), "Invalid city")
    for label, count in (("hotel", 27), ("attraction", 36)):
        rows = data[label + "s"]
        check(len(rows) == len({r["id"] for r in rows}) == count, f"Unexpected {label} count")
        for row in rows:
            allowed(row, label)
            check(row["city"] in cities and coordinates(row) and bool(row["name"].strip()), f"Invalid {label}")
            if label == "attraction":
                check(row["source"] == "estimated_default" and 1 <= row["minutes"] <= 1440, "Invalid visit estimator")
    check(set(data["routes"]) == {f"{a}-{b}" for a in cities for b in cities if a != b}, "Incomplete directed matrix")
    for row in data["routes"].values():
        allowed(row, "route")
        check(all(math.isfinite(row[k]) and 0 < row[k] for k in ("meters", "seconds")), "Invalid route matrix")
    check(set(data["details"]) == {"7-1", "1-9"}, "Unexpected detail coverage")
    for key, detail in data["details"].items():
        allowed(detail, "detail")
        check(0 <= detail["gap"] < data["routes"][key]["seconds"], "Invalid detail gap")
        check(len(detail["geometry"]) >= 2 and len(detail["geometry"]) == len(detail["edges"]) + 1, "Invalid geometry shape")
        for lon, lat in detail["geometry"]:
            check(coordinates(dict(lon=lon, lat=lat)), "Invalid geometry coordinate")
        for edge in detail["edges"]:
            allowed(edge, "edge")
            check(coordinates(edge) and 0 < edge["seconds"] and math.isfinite(edge["seconds"])
                  and edge["road"] in ("major", "other", "unknown")
                  and edge["lighting"] in ("yes", "no", "unknown"), "Invalid edge")
        check(math.isclose(sum(e["seconds"] for e in detail["edges"]) + detail["gap"], data["routes"][key]["seconds"]),
              "Route details do not reconcile with the matrix")


def verify_production_data(whitelist):
    path = ROOT / "web/data/dataset.json"
    provenance_path = ROOT / "web/data/provenance.json"
    notice = (ROOT / "web/data/NOTICE.txt").read_text()
    data = json.loads(path.read_text())
    provenance = json.loads(provenance_path.read_text())

    def allowed(value, label):
        check(set(value) == set(whitelist[label]), f"Non-whitelisted production fields in {label}")

    allowed(data, "osm_dataset")
    check(digest("web/data/dataset.json") == PRODUCTION_DATA_SHA256,
          "Production dataset does not match the approved Phase 3C digest")
    check(provenance["output"] == {"sha256": PRODUCTION_DATA_SHA256, "bytes": path.stat().st_size},
          "Production dataset and provenance disagree")
    check(data["version"] == 1 and data["source"] == "osm_extract"
          and data["snapshot"] == provenance["snapshot"] == PRODUCTION_SNAPSHOT
          and data["sourceDate"] == provenance["source_date"] == "2026-11-01"
          and data["data_license"] == provenance["data_license"] == "ODbL-1.0"
          and data["attribution"] == "© OpenStreetMap contributors",
          "Unexpected production data provenance")
    check("OpenStreetMap contributors" in notice and "ODbL 1.0" in notice
          and provenance["license_url"] == "https://opendatacommons.org/licenses/odbl/1-0/"
          and provenance["attribution_url"] == "https://www.openstreetmap.org/copyright",
          "Incomplete production data notice")

    cities = {row["id"] for row in data["cities"]}
    check(len(cities) == len(data["cities"]) == 9, "Unexpected production city count")
    for row in data["cities"]:
        allowed(row, "city")
        check(row["state"] in ("Arizona", "Nevada") and coordinates(row), "Invalid production city")
    for label, count in (("hotel", 506), ("attraction", 391)):
        rows = data[label + "s"]
        check(len(rows) == len({row["id"] for row in rows}) == count,
              f"Unexpected production {label} count")
        for row in rows:
            allowed(row, label)
            check(row["city"] in cities and coordinates(row) and bool(row["name"].strip()),
                  f"Invalid production {label}")
            if label == "attraction":
                check(row["source"] == "estimated_default" and 1 <= row["minutes"] <= 1440,
                      "Invalid production visit estimate")

    directions = {f"{a}-{b}" for a in cities for b in cities if a != b}
    check(set(data["routes"]) == set(data["details"]) == directions and data["unavailable"] == [],
          "Incomplete production route coverage")
    for key in directions:
        route, detail = data["routes"][key], data["details"][key]
        allowed(route, "route")
        allowed(detail, "osm_detail")
        check(all(math.isfinite(route[field]) and route[field] > 0 for field in ("meters", "seconds"))
              and detail["meters"] == route["meters"] and detail["seconds"] == route["seconds"],
              "Production route metrics disagree")
        check(len(detail["geometry"]) >= 2 and len(detail["edges"]) == len(detail["geometry"]) - 1,
              "Invalid production geometry shape")
        check(all(-180 <= lon <= 180 and -90 <= lat <= 90
                  and math.isfinite(lon) and math.isfinite(lat) for lon, lat in detail["geometry"]),
              "Invalid production geometry coordinate")
        for edge in detail["edges"]:
            check(isinstance(edge, list) and len(edge) == len(whitelist["osm_edge_tuple"])
                  and all(isinstance(value, (int, float)) and math.isfinite(value) for value in edge[:3])
                  and edge[0] >= 0 and -90 <= edge[1] <= 90 and -180 <= edge[2] <= 180
                  and edge[3] in ("major", "other", "unknown")
                  and edge[4] in ("yes", "no", "unknown"), "Invalid production route edge")
        check(detail["gap"] >= 0
              and math.isclose(sum(edge[0] for edge in detail["edges"]) + detail["gap"],
                               route["seconds"], abs_tol=.11),
              "Production route timing does not reconcile")


def verify_data():
    whitelist = json.loads((ROOT / "docs/data-field-allowlist.json").read_text())
    verify_synthetic_fixture(whitelist)
    verify_production_data(whitelist)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--refresh", action="store_true", help="Refresh hashes for the explicitly reviewed path sets.")
    args = parser.parse_args()
    files = set()
    for p in ROOT.rglob("*"):
        rel = p.relative_to(ROOT)
        if rel.parts[0] in {".git", ".local-test"}:
            continue
        check(not p.is_symlink(), f"Unexpected symbolic link: {rel}")
        if p.is_file():
            files.add(rel.as_posix())
    expected = REPOSITORY | DEPLOY | SCREENSHOTS
    required = expected - ({MANIFEST} if args.refresh else set())
    check(required <= files and files <= expected,
          f"Path whitelist mismatch. Missing {sorted(required-files)}. Extra {sorted(files-expected)}.")
    for rel, upstream in UPSTREAM.items():
        check(digest(rel) == upstream, f"Upstream Leaflet hash mismatch for {rel}")
    for rel in sorted(files - VERIFY_ONLY - SCREENSHOTS - {MANIFEST, "web/og-cover.jpg"}):
        body = (ROOT / rel).read_text(encoding="utf-8")
        check(not SECRET_MARKER.search(body), f"Sensitive pattern in {rel}")
        if rel.endswith(".md"):
            for link in re.findall(r"\]\(([^)\s]+)\)", body):
                url = urlsplit(link)
                if url.scheme or url.netloc or not url.path:
                    continue
                target = (ROOT / rel).parent.joinpath(unquote(url.path)).resolve()
                check(target.is_relative_to(ROOT) and target.relative_to(ROOT).as_posix() in expected,
                      f"Unlisted relative link in {rel}: {link}")
    for rel in SCREENSHOTS:
        image = (ROOT / rel).read_bytes()
        check(image.startswith(b"\x89PNG\r\n\x1a\n") and image[12:16] == b"IHDR", f"Invalid image: {rel}")

    check((ROOT / "web/og-cover.jpg").read_bytes().startswith(b"\xff\xd8\xff"), "Invalid image: web/og-cover.jpg")

    for rel in ("web/app.mjs", "web/client.mjs", "web/evening.mjs", "web/format.mjs", "web/map.mjs", "web/rules.mjs"):
        check("planner.mjs" not in (ROOT / rel).read_text(), f"Planner imported outside the Worker: {rel}")
    for rel in ("web/app.mjs", "web/client.mjs", "web/evening.mjs", "web/format.mjs", "web/map.mjs", "web/worker.mjs", "web/planner.mjs", "web/rules.mjs"):
        body = (ROOT / rel).read_text()
        check(not re.search(r"\b(?:innerHTML|outerHTML|insertAdjacentHTML|eval)\b", body), f"Unexpected HTML sink in {rel}")
        body = body.replace("https://gml.noaa.gov/grad/solcalc/solareqns.PDF", "")
        for host in re.findall(r"https://([a-z.]+)", body):
            check(host in ("www.openstreetmap.org", "tile.openstreetmap.org"), f"Unexpected runtime origin in {rel}")
    headers = (ROOT / "web/_headers").read_text()
    for required in ("default-src 'none'", "script-src 'self'", "worker-src 'self'", "connect-src 'self'",
                     "frame-ancestors 'none'", "form-action 'none'", "X-Content-Type-Options: nosniff",
                     "Referrer-Policy: strict-origin-when-cross-origin", "Strict-Transport-Security:", "Permissions-Policy:"):
        check(required in headers, f"Missing header directive: {required}")
    check("unsafe-inline" not in headers and "unsafe-eval" not in headers, "Unexpected CSP override")
    verify_data()
    manifest = {
        "schema_version": 2, "status": "production_live", "production_launch": "approved_and_deployed",
        "data": "odbl_production_distribution_approved",
        "project_license": {"file": "LICENSE", "license": "MIT", "status": "approved",
                            "copyright": "Copyright (c) 2026 Eline Chen"},
        "production_data": {"file": "web/data/dataset.json", "source": "OpenStreetMap",
                            "snapshot": PRODUCTION_SNAPSHOT, "source_date": "2026-11-01",
                            "license": "ODbL-1.0", "sha256": PRODUCTION_DATA_SHA256,
                            "notice": "web/data/NOTICE.txt", "provenance": "web/data/provenance.json"},
        "repository_allowlist": sorted(expected), "cloudflare_pages": {"output_directory": "web", "files": sorted(DEPLOY)},
        "sha256": {path: digest(path) for path in sorted(expected - {MANIFEST})},
    }
    manifest_path = ROOT / MANIFEST
    if args.refresh:
        manifest_path.write_text(json.dumps(manifest, indent=2) + "\n")
    else:
        check(json.loads(manifest_path.read_text()) == manifest, "Release manifest or file digest mismatch.")
    print(f"Verified {len(expected)} repository files and {len(DEPLOY)} Pages assets.")
    print("Verified production and synthetic schemas, approved ODbL provenance and digest, field allowlists, runtime origins, safe DOM sinks, headers, links, and Leaflet hashes.")


if __name__ == "__main__":
    main()
