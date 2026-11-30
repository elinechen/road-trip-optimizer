"""Build a deterministic, synthetic portfolio dataset entirely offline."""

import argparse
from contextlib import closing
import json
import math
from pathlib import Path
import sqlite3

ROOT = Path(__file__).resolve().parents[1]
# City names and zones are geographic labels. The reference points below are
# deliberately rounded, approximate centers authored for this example.
CITIES = [
    (1, "Kingman", "Arizona", 35.20, -114.05),
    (2, "Seligman", "Arizona", 35.33, -112.88),
    (3, "Williams", "Arizona", 35.25, -112.19),
    (4, "Flagstaff", "Arizona", 35.20, -111.65),
    (5, "Winslow", "Arizona", 35.02, -110.70),
    (6, "Holbrook", "Arizona", 34.91, -110.17),
    (7, "Grand Canyon Village", "Arizona", 36.05, -112.14),
    (8, "Tusayan", "Arizona", 35.98, -112.12),
    (9, "Las Vegas", "Nevada", 36.17, -115.14),
]
STOPS = (
    ("Mesa Overlook", "viewpoint", .012, .028),
    ("Trailhead Loop", "trailhead", -.011, .037),
    ("Regional History Exhibit", "museum", .009, -.022),
    ("Rim View", "viewpoint", -.016, -.019),
)
STAYS = (
    ("Demo Lodge", "hotel", .007, .016),
    ("Demo Motor Inn", "motel", -.012, .005),
    ("Demo Guesthouse", "guesthouse", .006, -.017),
)
PUBLIC_COLUMNS = {
    "cities": ("id", "name", "state", "lat", "lon"),
    "attraction_planning": ("id", "city", "name", "type", "lat", "lon", "minutes", "source"),
    "hotels": ("id", "city", "name", "type", "lat", "lon"),
}


def distance(a, b):
    dy = (a[0] - b[0]) * 111_195
    dx = (a[1] - b[1]) * 111_195 * math.cos(math.radians((a[0] + b[0]) / 2))
    return math.hypot(dx, dy)


def seed_places(conn, table, items):
    # Table names are set by the caller from constant local names.
    for city, name, _, lat, lon in CITIES:
        rows = [(city * 100 + i, city, f"{name} {label}", kind, round(lat + dy, 5),
                 round(lon + dx, 5)) for i, (label, kind, dy, dx) in enumerate(items, 1)]
        conn.executemany(f"INSERT INTO {table} VALUES (?, ?, ?, ?, ?, ?)", rows)


def build_network(conn):
    routes = {}
    details = {}
    for a, _, _, alat, alon in CITIES:
        for b, _, _, blat, blon in CITIES:
            if a == b:
                continue
            meters = round(distance((alat, alon), (blat, blon)) * (1.16 + (a * 7 + b * 3) % 8 / 100))
            seconds = round(meters / (20 + (a + b * 2) % 5), 1)
            conn.execute("INSERT INTO city_routes VALUES (?, ?, ?, ?)", (a, b, seconds, meters))
            routes[f"{a}-{b}"] = {"seconds": seconds, "meters": meters}
    for a, b in ((7, 1), (1, 9)):
        _, _, _, alat, alon = CITIES[a - 1]
        _, _, _, blat, blon = CITIES[b - 1]
        row = routes[f"{a}-{b}"]
        coords = [[round(alon + (blon - alon) * i / 8, 5),
                   round(alat + (blat - alat) * i / 8 + (.075 * math.sin(math.pi * i / 8)), 5)]
                  for i in range(9)]
        gap = 18
        weights = ("major", "major", "other", "major", "major", "unknown", "major", "major")
        edges = [{"seconds": (row["seconds"] - gap) / 8, "lat": (left[1] + right[1]) / 2,
                  "lon": (left[0] + right[0]) / 2, "road": weights[i],
                  "lighting": ("unknown" if i % 3 else "yes")}
                 for i, (left, right) in enumerate(zip(coords, coords[1:]))]
        details[f"{a}-{b}"] = {"geometry": coords, "edges": edges, "gap": gap}
    return routes, details


def dataset():
    with closing(sqlite3.connect(":memory:")) as db:
        db.row_factory = sqlite3.Row
        db.executescript((ROOT / "sql/schema.sql").read_text())
        db.executemany("INSERT INTO cities VALUES (?, ?, ?, ?, ?)", CITIES)
        seed_places(db, "attractions", STOPS)
        seed_places(db, "hotels", STAYS)
        routes, details = build_network(db)
        assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        assert not db.execute("PRAGMA foreign_key_check").fetchall()
        assert len(routes) == len(CITIES) * (len(CITIES) - 1)
        tables = {name: [dict(row) for row in db.execute(
            f"SELECT {', '.join(fields)} FROM {name} ORDER BY id")]
            for name, fields in PUBLIC_COLUMNS.items()}
    return {"version": 1, "source": "synthetic_demo", "cities": tables["cities"],
            "attractions": tables["attraction_planning"], "hotels": tables["hotels"],
            "routes": routes, "details": details}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "tests/fixtures/synthetic-dataset.json")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    body = json.dumps(dataset(), indent=2, ensure_ascii=False, allow_nan=False) + "\n"
    if args.check:
        if args.output.read_text() != body:
            raise SystemExit("The public export differs from the generated snapshot.")
        print("Public dataset matches its deterministic export.")
    else:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(body)
        print("Wrote the synthetic public dataset.")


if __name__ == "__main__":
    main()
