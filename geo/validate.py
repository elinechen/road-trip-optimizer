"""Recheck a private package against its source route responses and provenance."""

import argparse
from collections import Counter
import json
from math import fsum, isclose
from pathlib import Path

from model import box_clearance, coordinate, haversine, point_in_box, require
from tasks import LOCK, atomic_json, file_hash


def run(package, work):
    lock = json.loads(LOCK.read_text())
    pack = json.loads((package/"dataset.json").read_text())
    prov = json.loads((package/"provenance.json").read_text())
    graph = json.loads((work/"graph-provenance.json").read_text())
    gis = json.loads((package/"gis-validation.json").read_text())
    inventory = json.loads((package/"catalog-inventory.json").read_text())
    require(file_hash(package/"dataset.json") == prov["output"]["sha256"], "Package does not match manifest digest")
    for original in lock["inputs"]:
        origin = work/"inputs"/original["file"]
        pinned = prov["source_inputs"][original["region"]]
        require(original["publisher_md5"] == pinned["publisher_md5"] == file_hash(origin, "md5")
                and pinned["sha256"] == file_hash(origin), f"{origin.name} no longer matches provenance")
    require(pack["source"] == "osm_extract" and pack["data_license"] == "ODbL-1.0"
            and pack["sourceDate"] == lock["source_date"], "Package provenance disagreement")
    whitelist = json.loads((Path(__file__).resolve().parents[1] / "docs/data-field-allowlist.json").read_text())
    require(set(pack) == set(whitelist["osm_dataset"]), "Non-allowlisted dataset fields")
    require(all(set(row) == set(whitelist["city"]) for row in pack["cities"]), "Non-allowlisted city fields")
    by_city = {row["id"]: (row["lon"], row["lat"]) for row in pack["cities"]}
    ids = set(by_city)
    expected = {f"{a}-{b}" for a in ids for b in ids if a != b}
    require(len(ids) == len(pack["cities"]) == 9 and len(expected) == 72, "Unexpected city coverage")
    require(set(pack["routes"]) == set(pack["details"]) == expected and not pack["unavailable"],
            "All 72 directional tuples must be present")
    timings = []
    max_length_error = 0
    max_snap = 0
    near_boundary = []
    different_reverse_geometry = 0
    light_counts = Counter()
    route_distances, elapsed, speeds = [], [], []
    for key in sorted(expected):
        source = work / "route-responses" / graph["key"] / (key+".json")
        require(file_hash(source) == gis["routes"][key]["response_sha256"], "Unrecognized route response")
        raw = json.loads(source.read_text())
        direct, = raw["routes"]
        detail, route = pack["details"][key], pack["routes"][key]
        require(set(detail) == set(whitelist["osm_detail"]), "Non-allowlisted route detail fields")
        coords = detail["geometry"]
        require(route == {"seconds": direct["duration"], "meters": direct["distance"]}, "Canonical metrics mismatch")
        require((detail["seconds"], detail["meters"]) == (route["seconds"], route["meters"]),
                "Geometry and routing summary do not match")
        require(coords == direct["geometry"]["coordinates"]
                and [coords[0], coords[-1]] == [p["location"] for p in raw["waypoints"]],
                "Geometry or snap mismatch")
        require(all(coordinate(p) and point_in_box(p, lock["corridor_bbox"]) for p in coords), "Invalid route coordinates")
        measured = fsum(haversine(a,b) for a,b in zip(coords,coords[1:]))
        error = abs(measured - route["meters"])/route["meters"]
        max_length_error = max(max_length_error, error)
        require(error <= .005, "Independent geodesic length differs from OSRM")
        record = gis["routes"][key]
        a, b = key.split("-")
        snaps = [haversine(by_city[int(origin)], point) for origin, point in zip((a, b), (coords[0], coords[-1]))]
        require(all(isclose(actual, recorded, abs_tol=.001) for actual, recorded in zip(snaps, record["snap_meters"])),
                "Validated city snap differs from the reported figure")
        max_snap = max(max_snap, *snaps)
        if box_clearance(coords, lock["corridor_bbox"]) < lock["minimum_boundary_clearance_m"]:
            near_boundary.append(key)
        route_distances.append(route["meters"])
        elapsed.append(route["seconds"])
        speeds.append(route["meters"] / route["seconds"] * 3.6)
        require(5 <= speeds[-1] <= 135, "Network mean speed falls outside the corridor QA range")
        if a < b and coords != list(reversed(pack["details"][b + "-" + a]["geometry"])):
            different_reverse_geometry += 1
        edges = detail["edges"]
        if edges:
            require(len(edges) == len(coords) - 1, "Annotation count mismatch")
            require(all(len(e) == 5 and e[0] >= 0 and coordinate((e[2], e[1]))
                        and e[3] in ("major","other","unknown") and e[4] in ("yes","no","unknown") for e in edges),
                    "Invalid segment metadata")
            require(isclose(fsum(e[0] for e in edges)+detail["gap"], route["seconds"], abs_tol=.11),
                    "Segment duration accounting mismatch")
            timings.append(key)
            light_counts.update(e[4] for e in edges)
    require(not near_boundary and max_snap <= lock["maximum_waypoint_snap_m"], "Corridor clearance or snapping gate failed")

    counts = {}
    for kind in ("hotels", "attractions"):
        rows = pack[kind]
        require(len(rows) == len({row["id"] for row in rows}), f"Repeated IDs in {kind}")
        require(all(row["name"].strip() and row["city"] in ids and coordinate((row["lon"],row["lat"]))
                    for row in rows), f"Invalid catalog records in {kind}")
        expected_names = {"id","city","name","type","lat","lon"} | ({"source","minutes"} if kind == "attractions" else set())
        require(all(set(row) == expected_names for row in rows), f"Non-allowlisted fields in {kind}")
        counts[kind] = {str(k): v for k,v in Counter(row["city"] for row in rows).items()}
        require(counts[kind] == inventory["by_city"][kind], "Catalog totals do not match inventory")
    for item in inventory["treasure_island_candidates"]:
        require(item["inside_strip_bounds"] == point_in_box(item["point"], lock["las_vegas_strip_bbox"]),
                "Treasure Island evidence outside expected coverage")
    return {"status": "local_verified", "routes_exact_source": len(expected), "geometry_directions": len(expected),
            "segment_analysis_directions": len(timings), "maximum_snap_meters": max_snap,
            "maximum_geodesic_error_percent": max_length_error*100, "asymmetric_geometry_pairs": different_reverse_geometry,
            "route_meters_range": [min(route_distances), max(route_distances)],
            "route_duration_seconds_range": [min(elapsed), max(elapsed)], "mean_speed_kmh_range": [min(speeds), max(speeds)],
            "lighting_segment_counts_across_routes": dict(light_counts),
            "bundle_bytes": prov["output"]["bytes"], "catalog_counts": counts,
            "treasure_island_from_pinned_extract": inventory["treasure_island_candidates"]}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("package", type=Path)
    cli.add_argument("work", type=Path)
    cli.add_argument("--out", type=Path)
    args = cli.parse_args()
    results = run(args.package, args.work)
    if args.out:
        atomic_json(args.out, results)
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
