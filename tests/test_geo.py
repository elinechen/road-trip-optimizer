"""Independent edge cases for the OSM routing and catalog transformations."""

import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/"geo"))
from model import attach_road_tags, build_catalog, haversine, normalize_route, read_road_tags

LOCK = json.loads((ROOT/"geo/sources.json").read_text())


def response():
    geom = [[-114.02, 35.0], [-114.01, 35.0], [-114.0, 35.0]]
    edge_distance = haversine(geom[0], geom[1])
    annotation = {"nodes":[41,42,43],"distance":[edge_distance]*2,"duration":[40,45]}
    return {
        "code":"Ok",
        "waypoints":[{"location":geom[0]},{"location":geom[-1]}],
        "routes":[{
            "distance":edge_distance*2, "duration":89.6,
            "geometry":{"type":"LineString","coordinates":geom},
            "legs":[{"annotation":annotation}]
        }],
    }



def place(id, typ, title, lon, lat, category="hotel", full_address=False):
    properties = {"@id":id,"@type":typ,"name":title,"tourism":category}
    if full_address:
        properties.update({"addr:street":"Example Avenue","addr:housenumber":"1"})
    return {"properties":properties,"geometry":{"type":"Point","coordinates":[lon,lat]}}


class Geometry(unittest.TestCase):
    def test_canonical_route_and_unknown_lighting(self):
        data = response()
        row, proof, edges = normalize_route(data, (-114.02, 35), (-114, 35), LOCK)
        tags = read_road_tags([
            "w9 v1 Thighway=motorway Nn41,n42",
            "w10 v1 Thighway=secondary,lit=yes Nn42,n43",
            "w11 v1 Thighway=secondary,lit=no Nn42,n43",
        ], set(edges))
        attach_road_tags(row, proof, edges, tags)
        self.assertAlmostEqual(row["gap"], 4.6)
        self.assertEqual(row["edges"][0][3:], ["major","unknown"])
        self.assertEqual(row["edges"][1][3:], ["other","unknown"])
        self.assertEqual(proof["edge_counts"]["conflicting_tags"], 1)

    def test_broken_annotation_does_not_claim_night_analysis(self):
        data = response()
        data["routes"][0]["legs"][0]["annotation"]["nodes"].pop()
        row, proof, pairs = normalize_route(data, (-114.02,35), (-114,35), LOCK)
        self.assertEqual(len(row["geometry"]), 3)
        self.assertFalse(row["edges"])
        self.assertIn("analysis_unavailable", proof)
        self.assertFalse(pairs)

    def test_mismatched_snap_and_outside_boundary_rejected(self):
        data = response()
        data["waypoints"][0]["location"] = [-114.3, 35]
        with self.assertRaisesRegex(ValueError, "snapped waypoints"):
            normalize_route(data, (-114.02,35), (-114,35), LOCK)
        data = response()
        data["routes"][0]["geometry"]["coordinates"][1] = [-119,35]
        with self.assertRaisesRegex(ValueError, "outside-corridor"):
            normalize_route(data, (-114.02,35), (-114,35), LOCK)

    def test_catalog_strip_area_dedup_and_unknown_address(self):
        points = [place(1,"node","Fixture Hotel",-115.17,36.12,full_address=True),
                  place(2,"way","Fixture Hotel",-115.17,36.12002,full_address=True),
                  place(3,"node","Fixture Hotel",-115.18,36.11),
                  place(4,"node","Excluded Bad Coordinates",-115.18,361.1),
                  place(5,"node","Fixture Overlook",-112.157,36.06,"viewpoint")]
        catalogs, proof = build_catalog(points,LOCK)
        self.assertEqual(len(catalogs["hotels"]),2)
        self.assertTrue(all(row["city"]==9 for row in catalogs["hotels"]))
        self.assertEqual(proof["duplicate_name_groups_kept_distinct"]["hotels"],1)
        self.assertEqual(proof["quality"]["lodging_without_full_street_address"],1)
        self.assertEqual(proof["quality"]["rejected_missing_name_coordinates_or_id"],1)
        self.assertEqual(catalogs["attractions"][0]["minutes"],30)
        self.assertFalse(proof["treasure_island_candidates"])


if __name__ == "__main__":
    unittest.main()
