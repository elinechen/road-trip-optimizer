"""Build a private versioned OSM data pack using only a pinned local OSRM graph."""

import argparse
from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
import socket
import subprocess
import time
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import build_opener, ProxyHandler

from model import ATTRACTIONS, LODGING, attach_road_tags, build_catalog, normalize_route, read_road_tags, require
from tasks import LIMIT, LOCK, atomic_json, file_hash, monitor, observe

BIN = Path("/opt/homebrew/bin")
PROFILE = Path("/opt/homebrew/opt/osrm-backend/share/osrm-backend/profiles/car.lua")
ROUTE_OPT = urlencode({"alternatives": "false", "overview": "full", "geometries": "geojson",
                       "annotations": "nodes,distance,duration", "generate_hints": "false",
                       "radiuses": "1500;1500", "steps": "false"})
CLIENT = build_opener(ProxyHandler({}))


def using_file(work, stage, target, command):
    if not target.exists():
        partial = target.with_name(target.stem + ".part" + target.suffix)
        command = [str(c) for c in command] + ["--overwrite", "-o", str(partial)]
        monitor(command, stage, work, heavy=True)
        require(partial.is_file() and partial.stat().st_size > 0, f"{stage} produced an empty artifact")
        partial.replace(target)
    return target


def completed(work, name):
    checkpoint = work / "checkpoints" / (name + ".json")
    return checkpoint.is_file() and json.loads(checkpoint.read_text()).get("status") == "succeeded"


def native_versions():
    return {command: subprocess.check_output([str(BIN / command), "--version"], text=True).splitlines()[0]
            for command in ("osmium", "osrm-extract", "osrm-partition", "osrm-customize", "osrm-routed")}


def verify_inputs(work, lock):
    seen = json.loads((work / "inputs-verified.json").read_text())
    paths = [work / "inputs" / item["file"] for item in lock["inputs"]]
    for item, path in zip(lock["inputs"], paths):
        require(path.is_file() and seen[item["region"]]["publisher_md5"] == item["publisher_md5"]
                and file_hash(path) == seen[item["region"]]["sha256"], f"Unverified input: {item['file']}")
    stamps = [subprocess.check_output([BIN/"osmium", "fileinfo", "-g",
               "header.option.osmosis_replication_timestamp", path], text=True).strip() for path in paths]
    require(all(stamps) and len(set(stamps)) == 1, f"Input replication timestamps differ: {stamps}")
    return paths, seen, stamps[0]


def build_graph(work, lock, profile, versions, paths, key):
    root = work / "graph" / key
    root.mkdir(parents=True, exist_ok=True)
    osmium = BIN / "osmium"
    print("Preparing one corridor extract from the checked Geofabrik snapshots.", flush=True)
    merged = using_file(work, "merge-"+key, root/"merged.pbf", [osmium, "merge", *paths])
    cropped = using_file(work, "crop-"+key, root/"corridor.osm.pbf", [osmium, "extract", "--strategy", "smart",
                        "-S", "types=multipolygon,restriction",
                        "--bbox=" + ",".join(map(str, lock["corridor_bbox"])), merged])
    extract_name = "extract-"+key
    partition_name = "partition-"+key
    customize_name = "customize-"+key
    graph = root / "corridor.osrm"
    if not completed(work, extract_name):
        monitor([BIN/"osrm-extract", cropped, "--profile", profile, "--threads", "4", "--data_version",
                 lock["source_date"]], extract_name, work, heavy=True)
    if not completed(work, partition_name):
        monitor([BIN/"osrm-partition", graph, "--threads", "4"], partition_name, work, heavy=True)
    if not completed(work, customize_name):
        monitor([BIN/"osrm-customize", graph, "--threads", "4"], customize_name, work, heavy=True)
    return cropped, graph


@contextmanager
def routing_service(work, graph):
    with socket.socket() as temporary:
        temporary.bind(("127.0.0.1", 0))
        port = temporary.getsockname()[1]
    with (work/"osrm-local.log").open("ab") as log:
        process = subprocess.Popen([BIN/"osrm-routed", graph, "--ip", "127.0.0.1", "--port", str(port),
                                    "--threads", "4", "--algorithm", "mld", "--mmap"],
                                   stdout=log, stderr=subprocess.STDOUT)
        try:
            end = time.monotonic() + 120
            while time.monotonic() < end:
                if process.poll() is not None:
                    raise RuntimeError("Local OSRM exited during startup. Inspect osrm-local.log.")
                with socket.socket() as ready:
                    ready.settimeout(.2)
                    if ready.connect_ex(("127.0.0.1", port)) == 0:
                        break
                time.sleep(.2)
            else:
                raise RuntimeError("Local OSRM startup timed out.")
            yield port
        finally:
            process.terminate()
            process.wait(timeout=15)


def route_requests(work, graph, key, lock):
    cache = work / "route-responses" / key
    cache.mkdir(parents=True, exist_ok=True)
    details = {}
    metrics = {}
    report = {}
    pairs = {}
    with routing_service(work, graph) as port:
        target = [(a, b) for a in lock["cities"] for b in lock["cities"] if a != b]
        for count, (a, b) in enumerate(target, 1):
            state, free = observe(work)
            if free < LIMIT:
                raise RuntimeError(f"Paused in route generation: {state}")
            direction = f"{a['id']}-{b['id']}"
            path = cache / (direction+".json")
            start, stop = (a["lon"], a["lat"]), (b["lon"], b["lat"])
            if not path.exists():
                coords = ";".join(",".join(map(str, point)) for point in (start, stop))
                url = f"http://127.0.0.1:{port}/route/v1/driving/{coords}?{ROUTE_OPT}"
                try:
                    with CLIENT.open(url, timeout=120) as response:
                        raw = json.load(response)
                except HTTPError as failure:
                    with failure:
                        raw = json.load(failure)
                atomic_json(path, raw)
            raw = json.loads(path.read_text())
            try:
                row, evidence, matched = normalize_route(raw, start, stop, lock)
                if evidence.get("analysis_unavailable"):
                    print(direction, evidence["analysis_unavailable"], flush=True)
                evidence["response_sha256"] = file_hash(path)
                details[direction] = row
                metrics[direction] = {"meters": row["meters"], "seconds": row["seconds"]}
                pairs[direction] = matched
                report[direction] = evidence
            except (TypeError, KeyError, ValueError) as error:
                report[direction] = {"unavailable": str(error)}
                print(direction, "unavailable:", error, flush=True)
            atomic_json(work / "routes-checkpoint.json", {"profile_key": key, "completed": count, "accepted": len(metrics),
                        "total": len(target), "status": "collecting", **state})
            if count % 12 == 0:
                print(f"Verified {len(metrics)} of {count} examined route directions.", flush=True)
    return metrics, details, report, pairs


def catalog(work, cropped, key, lock):
    osmium = BIN / "osmium"
    subset = cropped.with_name("tourism.pbf")
    expressions = ",".join(sorted(LODGING | ATTRACTIONS.keys()))
    using_file(work, "tourism-"+key, subset, [osmium, "tags-filter", cropped, f"nwr/tourism={expressions}"])
    features = cropped.with_name("catalog.geojsonseq")
    using_file(work, "catalog-export-"+key, features, [osmium, "export", subset,
               "--geometry-types", "point,polygon", "--attributes", "type,id", "-f", "geojsonseq"])
    with features.open(encoding="utf-8") as stream:
        return build_catalog((json.loads(line.lstrip("\x1e")) for line in stream if line.strip()), lock)


def road_metadata(work, cropped, key, detail, report, pairs):
    wanted = {pair for row in pairs.values() for pair in row if pair}
    roadfile = cropped.with_name("highway.opl")
    using_file(work, "roads-"+key, roadfile, [BIN/"osmium", "tags-filter", "-R", cropped, "w/highway", "-f", "opl"])
    with roadfile.open(encoding="utf-8") as stream:
        tags = read_road_tags(stream, wanted)
    for direction, record in detail.items():
        attach_road_tags(record, report[direction], pairs[direction], tags)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("work", type=Path)
    args = parser.parse_args()
    work = args.work.resolve()
    require(".local-test" in work.parts and work.is_dir(), "Build only in the ignored local QA tree")
    lock = json.loads(LOCK.read_text())
    paths, verified, timestamp = verify_inputs(work, lock)
    versions = native_versions()
    for command, version in versions.items():
        wanted = lock["runtime"]["osmium-tool" if command == "osmium" else "osrm-backend"]["version"]
        require(wanted in version, f"Runtime version drift: {command}")
    profile_hashes = {p.relative_to(PROFILE.parent).as_posix(): file_hash(p)
                      for p in sorted(PROFILE.parent.rglob("*.lua"))}
    graph_inputs = {"source_sha256": {k: value["sha256"] for k, value in verified.items()},
                    "bbox": lock["corridor_bbox"], "versions": versions, "profile_sha256": profile_hashes,
                    "commands": ["osmium merge", "osmium extract smart multipolygon,restriction",
                                 "osrm-extract car threads=4", "osrm-partition threads=4", "osrm-customize threads=4"]}
    key = hashlib.sha256(json.dumps(graph_inputs, sort_keys=True).encode()).hexdigest()[:16]
    atomic_json(work/"graph-provenance.json", dict(graph_inputs, key=key))
    cropped, graph = build_graph(work, lock, PROFILE, versions, paths, key)
    catalogs, inventory = catalog(work, cropped, key, lock)
    print("Extracted", len(catalogs["hotels"]), "lodging and", len(catalogs["attractions"]), "attraction records.", flush=True)
    metrics, detail, report, pairs = route_requests(work, graph, key, lock)
    road_metadata(work, cropped, key, detail, report, pairs)
    bundle = {"version": 1, "source": "osm_extract", "snapshot": lock["release"], "sourceDate": lock["source_date"],
              "data_license": lock["license"], "attribution": "© OpenStreetMap contributors",
              "cities": [{k:v for k,v in city.items() if k != "radius_km"} for city in lock["cities"]],
              **catalogs, "routes": metrics, "details": detail,
              "unavailable": sorted(k for k in report if k not in metrics)}
    artifact = work / "packages" / lock["release"]
    artifact.mkdir(parents=True, exist_ok=True)
    bundle_file = artifact / "dataset.json"
    tmp = bundle_file.with_suffix(".tmp")
    tmp.write_text(json.dumps(bundle, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n")
    tmp.replace(bundle_file)
    report_summary = {"directions": len(metrics), "detailed_geometry": len(detail),
                      "with_segment_analysis": sum(bool(r["edges"]) for r in detail.values()),
                      "routes": report}
    atomic_json(artifact/"gis-validation.json", report_summary)
    atomic_json(artifact/"catalog-inventory.json", inventory)
    provenance = {"snapshot": lock["release"], "source_date": lock["source_date"], "replication_timestamp": timestamp,
                  "source_inputs": verified, "graph": graph_inputs, "corridor_sha256": file_hash(cropped),
                  "route_query": ROUTE_OPT, "output": {"sha256": file_hash(bundle_file), "bytes": bundle_file.stat().st_size},
                  "data_license": lock["license"], "license_url": "https://opendatacommons.org/licenses/odbl/1-0/",
                  "attribution_url": "https://www.openstreetmap.org/copyright"}
    atomic_json(artifact/"provenance.json", provenance)
    (artifact/"NOTICE.txt").write_text(
        "© OpenStreetMap contributors · https://www.openstreetmap.org/copyright\n"
        "This data package is available under ODbL 1.0. https://opendatacommons.org/licenses/odbl/1-0/\n"
        "Source snapshots, checksums, route provenance and transformations appear in provenance.json.\n"
        "OSRM routes are archived planning estimates. Current traffic, lighting and road safety are outside this model.\n")
    atomic_json(work/"build-result.json", {"status": "local_data_complete" if len(metrics) == 72 else "partial",
                "directions": len(metrics), "night_analysis": report_summary["with_segment_analysis"],
                "bundle_bytes": bundle_file.stat().st_size, "treasure_island_candidates": inventory["treasure_island_candidates"]})
    print("Local dataset:", bundle_file, flush=True)
    require(len(metrics) == 72, "The local package is partial; inspect GIS validation before release.")
    print("All 72 directed routes passed geometry and metric validation.", flush=True)


if __name__ == "__main__":
    main()
