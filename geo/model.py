"""Normalization and acceptance tests for one pinned OSM/OSRM snapshot."""

from collections import Counter, defaultdict
import math
import re
import unicodedata

LODGING = {"hotel", "motel", "hostel", "guest_house", "apartment"}
ATTRACTIONS = {"attraction": 45, "viewpoint": 30, "museum": 90, "zoo": 120,
               "theme_park": 180, "aquarium": 90, "gallery": 60, "artwork": 30}
MAJOR = {"motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link"}
FEATURE_TYPES = {"node": 0, "way": 1, "relation": 2}


def metric(value):
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


def coordinate(point):
    return (isinstance(point, (tuple, list)) and len(point) == 2
            and all(type(value) in (int, float) and math.isfinite(value) for value in point)
            and -180 <= point[0] <= 180 and -90 <= point[1] <= 90)


def haversine(a, b):
    lon1, lat1, lon2, lat2 = map(math.radians, (*a, *b))
    s = math.sin((lat2-lat1)/2)**2 + math.cos(lat1)*math.cos(lat2)*math.sin((lon2-lon1)/2)**2
    return 12_742_000 * math.asin(math.sqrt(min(1, s)))


def point_in_box(point, bbox):
    x, y = point
    return bbox[0] <= x <= bbox[2] and bbox[1] <= y <= bbox[3]


def box_clearance(geometry, bbox):
    return min(min(haversine((x, y), p) for p in (
        (bbox[0], y), (bbox[2], y), (x, bbox[1]), (x, bbox[3]))) for x, y in geometry)


def edge_pair(a, b):
    return tuple(sorted((a, b))) if type(a) is int and type(b) is int and a > 0 and b > 0 and a != b else None


def require(test, message):
    if not test:
        raise ValueError(message)


def normalize_route(response, start, stop, lock):
    """Use one selected route response for all metrics, geometry and analysis."""
    require(response.get("code") == "Ok", str(response.get("code", "Missing OSRM response code")))
    route, = response["routes"]
    waypoints = [wp["location"] for wp in response["waypoints"]]
    geom = route["geometry"]["coordinates"]
    meters, seconds = route["distance"], route["duration"]
    bbox = lock["corridor_bbox"]
    require(metric(meters) and meters > 0 and metric(seconds) and seconds > 0, "Invalid route distance or time")
    require(route["geometry"]["type"] == "LineString" and len(geom) > 1
            and all(coordinate(p) and point_in_box(p, bbox) for p in geom), "Invalid or outside-corridor route geometry")
    require(len(waypoints) == 2 and [geom[0], geom[-1]] == waypoints, "Geometry endpoints disagree with snapped waypoints")
    snaps = [haversine(a, b) for a, b in zip((start, stop), waypoints)]
    require(max(snaps) <= lock["maximum_waypoint_snap_m"], "Waypoint snapped beyond the allowed city reference radius")
    length = math.fsum(haversine(a, b) for a, b in zip(geom, geom[1:]))
    require(abs(length - meters) <= max(5, meters * .005), "Independent polyline length differs from OSRM")
    clearance = box_clearance(geom, bbox)
    require(clearance >= lock["minimum_boundary_clearance_m"], "Route approaches extract boundary; expand and regenerate")
    result = {"seconds": seconds, "meters": meters, "geometry": geom, "edges": [], "gap": 0}
    evidence = {"seconds": seconds, "meters": meters, "vertices": len(geom), "snapped_waypoints": waypoints,
                "snap_meters": snaps, "polyline_meters": length, "min_boundary_clearance_m": clearance}
    legs = route.get("legs", [])
    annotation = legs[0].get("annotation", {}) if len(legs) == 1 else {}
    ds, ts, ns = (annotation.get(k, []) for k in ("distance", "duration", "nodes"))
    pairs = []
    if (len(ds) != len(geom) - 1 or len(ts) != len(ds) or len(ns) != len(geom)
            or not all(metric(value) for value in ds + ts)):
        evidence["analysis_unavailable"] = "OSRM annotations did not align to the full geometry"
        return result, evidence, pairs
    duration = math.fsum(ts)
    gap = seconds - duration
    # OSRM serializes tenths of a second. Preserve real turn/unallocated time.
    if gap < -.11 or abs(math.fsum(ds) - meters) > max(5, meters * .005):
        evidence["analysis_unavailable"] = "Route and annotation totals did not reconcile"
        return result, evidence, pairs
    result["gap"] = max(0.0, gap)
    evidence["annotation_gap_seconds"] = result["gap"]
    evidence["annotated_meters"] = math.fsum(ds)
    result["edges"] = [[ts[i], round((a[1]+b[1])/2, 7), round((a[0]+b[0])/2, 7), "unknown", "unknown"]
                       for i, (a, b) in enumerate(zip(geom, geom[1:]))]
    pairs = [edge_pair(a, b) for a, b in zip(ns, ns[1:])]
    return result, evidence, pairs


def read_road_tags(lines, wanted):
    found = defaultdict(set)
    for line in lines:
        if not line.startswith("w"):
            continue
        fields = line.split()
        tags = next((field[1:] for field in fields if field.startswith("T")), "")
        values = dict(pair.split("=", 1) for pair in tags.split(",") if "=" in pair)
        highway = values.get("highway")
        if not highway:
            continue
        road = "major" if highway in MAJOR else "other"
        lighting = values.get("lit")
        light = lighting if lighting in ("yes", "no") else "unknown"
        sequence = next((field[1:] for field in fields if field.startswith("N")), "")
        if not sequence:
            continue
        nodes = [int(node[1:]) for node in sequence.split(",")]
        for a, b in zip(nodes, nodes[1:]):
            key = edge_pair(a, b)
            if key in wanted:
                found[key].add((road, light))
    return found


def attach_road_tags(route, evidence, pairs, tags):
    counts = Counter()
    unknown_light_seconds = 0
    for edge, pair in zip(route["edges"], pairs):
        options = tags.get(pair, set())
        classes = {road for road, _ in options}
        lights = {light for _, light in options}
        edge[3] = next(iter(classes)) if len(classes) == 1 else "unknown"
        edge[4] = next(iter(lights)) if len(lights) == 1 else "unknown"
        if len(options) > 1:
            counts["conflicting_tags"] += 1
        if not options:
            counts["unmatched"] += 1
        if edge[4] == "unknown":
            unknown_light_seconds += edge[0]
        counts["road_" + edge[3]] += 1
        counts["lighting_" + edge[4]] += 1
    evidence["edge_counts"] = dict(counts)
    evidence["lighting_unknown_seconds"] = round(unknown_light_seconds, 3)


def polygon_point(rings):
    if not rings or any(len(ring) < 4 or not all(coordinate(p) for p in ring) for ring in rings):
        return None
    outer = rings[0]
    lo, hi = min(p[1] for p in outer), max(p[1] for p in outer)
    for factor in (.5, .43, .57, .25, .75):
        y = lo + (hi-lo)*factor
        intersections = sorted(a[0]+(y-a[1])*(b[0]-a[0])/(b[1]-a[1])
                               for ring in rings for a, b in zip(ring, ring[1:])
                               if (a[1] <= y < b[1]) or (b[1] <= y < a[1]))
        intervals = list(zip(intersections[::2], intersections[1::2]))
        if intervals:
            a, b = max(intervals, key=lambda pair: pair[1]-pair[0])
            if b > a:
                return [(a+b)/2, y]
    return None


def feature_point(geom):
    kind, coords = geom.get("type"), geom.get("coordinates")
    if kind == "Point" and coordinate(coords):
        return coords
    if kind == "Polygon":
        return polygon_point(coords)
    if kind == "MultiPolygon":
        by_size = sorted(coords, key=lambda p: abs(sum(
            a[0]*b[1]-b[0]*a[1] for a,b in zip(p[0], p[0][1:]))) if p and p[0] else 0, reverse=True)
        return next((point for item in by_size if (point := polygon_point(item))), None)
    return None


def folded(value):
    return " ".join(re.findall(r"[^\W_]+", unicodedata.normalize("NFKC", value).casefold()))


def city_for(point, lock):
    if point_in_box(point, lock["las_vegas_strip_bbox"]):
        return 9
    options = [(haversine(point, (city["lon"], city["lat"])), city) for city in lock["cities"]]
    return next((city["id"] for distance, city in sorted(options, key=lambda pair: (pair[0], pair[1]["id"]))
                 if distance <= city["radius_km"]*1000), None)


def build_catalog(features, lock):
    provided = {}
    stats = Counter()
    for feature in features:
        props = feature.get("properties", {})
        tourism = props.get("tourism")
        if tourism not in LODGING and tourism not in ATTRACTIONS:
            continue
        typ, osm_id = props.get("@type"), props.get("@id")
        title = (props.get("name:en") or props.get("name") or "").strip()
        pt = feature_point(feature.get("geometry", {}))
        if not title or not pt or typ not in FEATURE_TYPES or type(osm_id) is not int or osm_id <= 0:
            stats["rejected_missing_name_coordinates_or_id"] += 1
            continue
        city = city_for(pt, lock)
        if city is None:
            stats["outside_lodging_and_attraction_areas"] += 1
            continue
        ident = osm_id*4 + FEATURE_TYPES[typ]
        require(ident < 2**53, "OSM ID cannot be represented exactly in browser JSON")
        if ident in provided:
            stats["repeated_osm_object"] += 1
            continue
        row = {"id": ident, "city": city, "name": title, "type": tourism,
               "lon": round(pt[0], 7), "lat": round(pt[1], 7)}
        if tourism in ATTRACTIONS:
            row.update(minutes=ATTRACTIONS[tourism], source="estimated_default")
        street = folded(props.get("addr:street", ""))
        number = folded(props.get("addr:housenumber", ""))
        addr = (street, number) if street and number else None
        if tourism in LODGING and addr is None:
            stats["lodging_without_full_street_address"] += 1
        provided[ident] = row, addr, (typ, osm_id)
    groups = defaultdict(list)
    catalogs = {"hotels": [], "attractions": []}
    islands = []
    # Prefer a mapped property area over a name/address-identical POI node.
    for row, address, ref in sorted(provided.values(), key=lambda item: (item[2][0] == "node", item[0]["id"])):
        kind = "hotels" if row["type"] in LODGING else "attractions"
        name = folded(row["name"])
        key = kind, row["city"], name, address
        p = row["lon"], row["lat"]
        if (address is not None and any(haversine(p, other) <= 50 for other in groups[key])):
            stats["confirmed_nearby_same_name_address_duplicates"] += 1
            continue
        groups[key].append(p)
        catalogs[kind].append(row)
        if kind == "hotels" and row["city"] == 9 and (
                "treasure island" in name or ref == ("way", 33959894)):
            islands.append({"name": row["name"], "osm_type": ref[0], "osm_id": ref[1], "point": list(p),
                            "inside_strip_bounds": point_in_box(p, lock["las_vegas_strip_bbox"])})
    for rows in catalogs.values():
        rows.sort(key=lambda row: (row["city"], folded(row["name"]), row["id"]))
    same_names = {kind: sum(n > 1 for n in Counter((row["city"], folded(row["name"])) for row in rows).values())
                  for kind, rows in catalogs.items()}
    return catalogs, {"quality": dict(stats), "duplicate_name_groups_kept_distinct": same_names,
                      "treasure_island_candidates": islands,
                      "by_city": {kind: dict(Counter(row["city"] for row in rows)) for kind, rows in catalogs.items()}}
