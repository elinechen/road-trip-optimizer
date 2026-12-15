"""Compare the browser planner against the Python reference on shared inputs."""

from copy import deepcopy
from datetime import datetime
import json
from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))
from etl import dataset
from matching import Place, match
from reference import DataUnavailable, demo_price, plan, score_key

RELEASE_DATA = dataset()


def request(route=(7, 1, 9), **changes):
    data = dict(route=list(route), date="2027-02-15", start="14:00", next_start="09:00",
                mode="major", price_source="demo", budget="150", value="25", review="0.50",
                buffer=60, nights=1, max_drive="0", visits=[],
                offers=[dict(city=city, hotel=None, price=demo_price(city)) for city in route[1:]])
    data.update(changes)
    return data


def cases():
    return {
        "default": request(visits=[{"id": 701, "minutes": 30}, {"id": 704, "minutes": 30}]),
        "visit_override": request((7, 4, 1, 9), visits=[{"id": 401, "minutes": 47}], budget="300"),
        "budget_exact": request(budget="80"),
        "budget_short": request(budget="79.99"),
        "manual_price": request((7, 1), price_source="manual", budget="80.01", offers=[dict(city=1, hotel=101, price="80.01")]),
        "manual_custom": request((7, 1), price_source="manual", budget="25.99",
                                 offers=[dict(city=1, hotel=None, price="25.99", custom_name="  Local <b> Inn  ")]),
        "custom_conflicting_hotel": request((7, 1), price_source="manual",
                                            offers=[dict(city=1, hotel=101, price="80", custom_name="Example")]),
        "custom_bad_name": request((7, 1), price_source="manual",
                                   offers=[dict(city=1, hotel=None, price="80", custom_name=" ")]),
        "custom_in_demo_mode": request((7, 1), offers=[dict(city=1, hotel=None, price="80", custom_name="Example")]),
        "custom_name_too_long": request((7, 1), price_source="manual",
                                         offers=[dict(city=1, hotel=None, price="80", custom_name="X" * 101)]),
        "one_night": request((8, 4, 1, 9), nights=1, budget="500", mode="flexible"),
        "two_nights": request((8, 4, 1, 9), nights=2, budget="500", mode="flexible"),
        "three_nights": request((8, 4, 1, 9), nights=3, budget="500", mode="flexible"),
        "drive_limit_forward": request(mode="flexible", max_drive="2"),
        "drive_limit_reverse": request((9, 1, 7), mode="flexible", max_drive="8"),
        "winter_west": request((1, 9)),
        "winter_east": request((9, 1)),
        "summer_west": request((1, 9), date="2027-07-15"),
        "summer_east": request((9, 1), date="2027-07-15"),
        "dst_gap_input": request((9, 1), date="2027-03-14", start="02:30"),
        "dst_fold_input": request((9, 1), date="2027-11-07", start="01:30"),
        "dst_gap_candidate_isolated": request((7, 9, 1), date="2027-03-13", next_start="02:30"),
        "dst_fold_candidate_isolated": request((7, 9, 1), date="2027-11-06", next_start="01:30"),
        "midnight_overnight_order": request((9, 1, 3, 4), start="23:45", nights=3, budget="500", mode="flexible"),
        "midnight_same_offset": request((9, 1, 4), date="2027-07-15", start="22:45", max_drive="4", mode="flexible", offers=[dict(city=4, price=100)]),
        "midnight_cross_zone": request((9, 1, 4), start="22:45", max_drive="4", mode="flexible", offers=[dict(city=4, price=100)]),
        "after_dark_daylight": request((1, 9), start="19:00", mode="day"),
        "after_dark_major": request((1, 9), start="19:00", mode="major"),
        "after_dark_flexible": request((1, 9), start="19:00", mode="flexible"),
        "matrix_only_daylight": request((9, 1), mode="day"),
        "matrix_only_major": request((9, 1), mode="major"),
        "wrong_hotel_city": request((7, 1), offers=[dict(city=1, hotel=901, price=80)]),
        "invalid_date": request(date="2027-02-30"),
        "invalid_amount": request(budget="80.001"),
        "maximum_workload": request((7, 1, 9, 2, 3, 4, 5, 6, 8), nights=3, budget="500")
    }


def browser(data, inputs):
    raw = json.dumps(dict(data=data, items=[dict(input=item) for item in inputs]), allow_nan=False)
    return json.loads(subprocess.check_output(["node", str(ROOT / "tests/parity-runner.mjs")], input=raw, text=True))


def python_result(data, item):
    try:
        return {"result": plan(data, item)}
    except ValueError:
        return {"kind": "input"}
    except DataUnavailable:
        return {"kind": "data"}


class Parity(unittest.TestCase):
    def compare_results(self, expected, seen, path=""):
        """Every field, including ranked, unranked and rank, must match exactly (numbers within .001)."""
        self.compare(expected, seen, path)
        if "result" in expected:
            result = expected["result"]
            self.assertEqual(result["recommendation"], (result["ranked"] or [None])[0], path)
            options = {o["key"]: o for o in result["options"]}
            self.assertEqual(sorted(result["ranked"] + result["unranked"]), sorted(options), path)
            for index, key in enumerate(result["ranked"]):
                self.assertEqual(options[key]["rank"], index + 1, path)
            self.assertTrue(all(options[key]["rank"] is None for key in result["unranked"]), path)

    def compare(self, expected, seen, path=""):
        if isinstance(expected, dict):
            self.assertEqual(set(expected), set(seen), path)
            for key, value in expected.items():
                self.compare(value, seen[key], path + "." + key)
        elif isinstance(expected, (list, tuple)):
            self.assertEqual(len(expected), len(seen), path)
            for index, value in enumerate(expected):
                self.compare(value, seen[index], f"{path}[{index}]")
        elif isinstance(expected, (int, float)) and not isinstance(expected, bool):
            self.assertAlmostEqual(expected, seen, delta=.001, msg=path)
        elif isinstance(expected, str) and "T" in expected and expected[0].isdigit() and expected.endswith(("-07:00", "-08:00")):
            a, b = map(datetime.fromisoformat, (expected, seen))
            self.assertEqual(a.utcoffset(), b.utcoffset(), path)
            self.assertAlmostEqual(a.timestamp(), b.timestamp(), delta=.001, msg=path)
        else:
            self.assertEqual(expected, seen, path)

    def test_shared_cases(self):
        inputs = cases()
        js = browser(RELEASE_DATA, inputs.values())
        self.assertEqual(len(js), len(inputs))
        for (name, item), actual in zip(inputs.items(), js):
            with self.subTest(name=name):
                self.compare_results(python_result(RELEASE_DATA, item), actual, name)

    def test_score_key_rounding(self):
        scores = [0, 80, 130.0000005, 887.4366666666665, 887.4366666666667, 1.0000015, 2.5000005,
                  0.49999999999999994e-6, 0.0000005, 50070.012937499996, 50070.0129375, 700000000.0000005]
        script = ("import { scoreKey } from './web/rules.mjs';"
                  "console.log(JSON.stringify(JSON.parse(process.argv[1]).map(scoreKey)))")
        seen = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", script, json.dumps(scores)],
                                                  cwd=ROOT, text=True))
        self.assertEqual([score_key(value) for value in scores], seen)

    def test_missing_route(self):
        missing = deepcopy(RELEASE_DATA)
        del missing["routes"]["7-1"]
        self.assertEqual(browser(missing, [request()]), [{"kind": "data"}])
        self.assertEqual(python_result(missing, request()), {"kind": "data"})

    def test_distinct_calendar_timezone_allocation(self):
        result = plan(RELEASE_DATA, cases()["midnight_cross_zone"])["options"][0]
        first = result["legs"][0]
        self.assertEqual(first["departure"][-6:], "-08:00")
        self.assertEqual(first["arrival"][-6:], "-07:00")
        self.assertEqual(result["daily_drives"]["2027-02-15"], 75*60)
        self.assertAlmostEqual(sum(result["daily_drives"].values()), sum(leg["seconds"] for leg in result["legs"]))

    def test_dataset_schema_and_reproducibility(self):
        data = RELEASE_DATA
        self.assertEqual(data, json.loads((ROOT / "tests/fixtures/synthetic-dataset.json").read_text()))
        city_ids = {city["id"] for city in data["cities"]}
        self.assertEqual(set(data["routes"]), {f"{a}-{b}" for a in city_ids for b in city_ids if a != b})
        for key, item in data["details"].items():
            self.assertEqual(len(item["edges"]), len(item["geometry"])-1)
            self.assertAlmostEqual(sum(edge["seconds"] for edge in item["edges"]) + item["gap"], data["routes"][key]["seconds"])
        self.assertEqual([len(data[k]) for k in ("cities", "hotels", "attractions")], [9, 27, 36])

    def test_synthetic_entity_match(self):
        a = Place("local-001", "Cañon Demo", "Kingman", "101 Demo Ave", 35.20, -114.05)
        b = Place("sample-561", "Canon Demo", "Kingman", "101 Demo Ave", 35.20, -114.05)
        c = Place("sample-122", "Canon Demo", "Tucson", "101 Demo Ave", 35.20, -114.05)
        d = Place("sample-221", "Canon Demo", "Kingman", "101 Demo Ave", 35.20, -114.05)
        self.assertEqual(match([a], [b, c])[a.identifier], ("matched", b.identifier))
        self.assertEqual(match([a], [c])[a.identifier], ("unmatched", None))
        self.assertEqual(match([a], [b, d])[a.identifier], ("ambiguous", None))


if __name__ == "__main__":
    unittest.main(verbosity=2)
