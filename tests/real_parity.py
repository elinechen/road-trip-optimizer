"""Compare both implementations on the reviewed geographic pack."""
import argparse
import json
from pathlib import Path

from test_parity import Parity, browser, cases, python_result, request


def run(data):
    shared = cases()
    first_hotels = {city: next((row["id"] for row in data["hotels"] if row["city"] == city), None)
                    for city in (1, 9)}
    for scenario in shared.values():
        for visit in scenario["visits"]:
            city = visit["id"] // 100
            visit["id"] = next(row["id"] for row in data["attractions"] if row["city"] == city)
        if len(scenario["visits"]) > 1:
            city = scenario["route"][0]
            for visit, row in zip(scenario["visits"], [a for a in data["attractions"] if a["city"] == city]):
                visit["id"] = row["id"]
        for offer in scenario["offers"]:
            if offer.get("hotel"):
                offer["hotel"] = first_hotels[offer["hotel"] // 100]
    city_ids = [row["id"] for row in data["cities"]]
    all_modes = {
        f"{a}-{b}-{mode}": request((a, b), mode=mode, start="22:45", budget="500", price_source="manual")
        for a in city_ids for b in city_ids if a != b for mode in ("day", "flexible", "major")
    }
    suite = {**shared, **all_modes}
    checks = Parity()
    actual = browser(data, suite.values())
    checks.assertEqual(len(suite), len(actual))
    for (name, scenario), result in zip(suite.items(), actual):
        checks.compare_results(python_result(data, scenario), result, name)
    return {"snapshot": data["snapshot"], "shared_cases": len(shared),
            "directed_route_preference_cases": len(all_modes), "matched": len(suite)}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("dataset", type=Path)
    args = cli.parse_args()
    data = json.loads(args.dataset.read_text())
    if data.get("source") != "osm_extract":
        cli.error("Pass a real geographic package built from the pinned extracts.")
    print(json.dumps(run(data), indent=2))


if __name__ == "__main__":
    main()
