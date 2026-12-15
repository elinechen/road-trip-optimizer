"""Offline Python itinerary reference for the public snapshot."""

from datetime import date, datetime, time, timedelta
from decimal import Decimal, InvalidOperation
from itertools import combinations
from math import acos, cos, degrees, floor, pi, radians, sin, tan
from pathlib import Path
import argparse
import json
import re

from schedule import DataUnavailable, InvalidLocalTime, UTC, ZONES, allocate_drive, local_departure

CONTRACT = 2


def money(value):
    try:
        number = Decimal(str(value))
        if not number.is_finite() or not 0 <= number <= 100_000 or number != number.quantize(Decimal(".01")):
            raise ValueError
        return int(number * 100)
    except (InvalidOperation, ValueError, OverflowError):
        raise ValueError("Enter a nonnegative amount with up to two decimal places.") from None


def demo_price(city):
    return {1: 80, 9: 130}.get(city, 100)


def solar_minutes(day, latitude, longitude):
    """NOAA GML's published approximate sunrise/sunset, in minutes after UTC midnight of `day`."""
    year_days = (date(day.year + 1, 1, 1) - date(day.year, 1, 1)).days
    g = 2 * pi * (day.timetuple().tm_yday - 1) / year_days
    eq = 229.18 * (0.000075 + 0.001868*cos(g) - 0.032077*sin(g) - 0.014615*cos(2*g) - 0.040849*sin(2*g))
    dec = (0.006918 - 0.399912*cos(g) + 0.070257*sin(g) - 0.006758*cos(2*g)
           + 0.000907*sin(2*g) - 0.002697*cos(3*g) + 0.00148*sin(3*g))
    lat = radians(latitude)
    hour_angle = degrees(acos(cos(radians(90.833))/(cos(lat)*cos(dec)) - tan(lat)*tan(dec)))
    noon = 720 - 4*longitude - eq
    return noon-4*hour_angle, noon+4*hour_angle


def solar_windows(start, end, latitude, longitude):
    """Apply NOAA GML's published approximate sunrise/sunset formula."""
    phoenix = ZONES["Arizona"]
    day = start.astimezone(phoenix).date()
    while day <= end.astimezone(phoenix).date():
        rise, setting = solar_minutes(day, latitude, longitude)
        midnight = datetime.combine(day, time.min, UTC)
        yield (midnight + timedelta(minutes=rise), midnight + timedelta(minutes=setting))
        day += timedelta(days=1)


def exposure(start, seconds, gap, edge):
    end = start + timedelta(seconds=seconds)
    windows = list(solar_windows(start, end + timedelta(seconds=gap), edge["lat"], edge["lon"]))
    shifts = {0, gap}
    for window in windows:
        for event in window:
            for bound in (start, end):
                offset = (event - bound).total_seconds()
                if 0 < offset < gap:
                    shifts.add(offset)

    def night(shift):
        left = start + timedelta(seconds=shift)
        right = end + timedelta(seconds=shift)
        day = sum(max(0, (min(right, sunset) - max(left, sunrise)).total_seconds()) for sunrise, sunset in windows)
        return min(seconds, max(0, seconds - day))

    values = [night(shift) for shift in shifts]
    return night(0), min(values), max(values)


def road_analysis(detail, start, duration, mode):
    total = [0., 0., 0.]
    road = {k: [0., 0., 0.] for k in ("major", "other", "unknown")}
    lights = {k: 0. for k in ("yes", "no", "unknown")}
    elapsed = 0.
    gap = detail["gap"]
    all_day, all_night = True, True
    for stored in detail["edges"]:
        edge = dict(zip(("seconds", "lat", "lon", "road", "lighting"), stored)) if isinstance(stored, list) else stored
        estimate, low, high = exposure(start + timedelta(seconds=elapsed), edge["seconds"], gap, edge)
        elapsed += edge["seconds"]
        for sums in (total, road[edge["road"]]):
            sums[0] += estimate
            sums[1] += low
            sums[2] += high
        lights[edge["lighting"]] += estimate
        if gap:
            _, low, high = exposure(start, duration, 0, edge)
            all_day &= high < 1e-5
            all_night &= low >= duration - 1e-5
    gap_high = 0 if all_day else gap
    high = min(duration, total[2] + gap_high)
    low = min(high, total[1] + (gap if all_night else 0))
    review = road["other"][2] + road["unknown"][2] + gap_high
    verdict = "meets"
    if mode == "day":
        verdict = "outside" if low > 1e-5 else "unverified" if high > 1e-5 else "meets"
    elif mode == "major" and review > 1e-5:
        verdict = "review"
    return {"verdict": verdict, "night_bounds": [low, high], "review_seconds": review,
            "road_night": {k: v[0] for k, v in road.items()}, "lighting_unknown": lights["unknown"]}


def ms(value):
    return round(value * 1000) / 1000


def light_runs(detail, start, duration):
    """Contract V2: the shift-0 night estimate as ordered day, night and unassessed runs.

    Each run is [state, from_s, to_s, from_pos, to_pos]: seconds after departure (1 ms
    resolution) and edge index plus fraction (1e-6), or None where time has no geometry.
    """
    totals = {"day": 0., "night": 0., "unassessed": 0.}
    runs = []

    def add(state, left, right, p0, p1):
        if not right > left:
            return
        totals[state] += (right - left).total_seconds()
        end = ms((right - start).total_seconds())
        if runs and runs[-1][0] == state:
            runs[-1][2], runs[-1][4] = end, p1
            return
        begin = runs[-1][2] if runs else ms((left - start).total_seconds())
        if end > begin:
            runs.append([state, begin, end, p0, p1])
        elif runs:
            runs[-1][2] = max(runs[-1][2], end)

    elapsed = 0.
    for index, stored in enumerate(detail["edges"]):
        edge = dict(zip(("seconds", "lat", "lon", "road", "lighting"), stored)) if isinstance(stored, list) else stored
        seconds = edge["seconds"]
        t0 = start + timedelta(seconds=elapsed)
        t1 = t0 + timedelta(seconds=seconds)

        def at(moment):
            return round(index + ((moment - t0).total_seconds() / seconds if seconds > 0 else 0), 6)

        cursor = t0
        for sunrise, sunset in solar_windows(t0, t1, edge["lat"], edge["lon"]):
            left, right = max(t0, sunrise), min(t1, sunset)
            if right > left:
                add("night", cursor, left, at(cursor), at(left))
                add("day", left, right, at(left), at(right))
                cursor = right
        add("night", cursor, t1, at(cursor), at(t1))
        elapsed += seconds
    add("unassessed", start + timedelta(seconds=elapsed), start + timedelta(seconds=duration), None, None)
    return {"basis": "estimate", "runs": runs, "day_seconds": totals["day"],
            "night_seconds": totals["night"], "unassessed_seconds": totals["unassessed"]}


def score_key(score):
    """Six-decimal integer sort key with JavaScript Math.round semantics (half rounds up)."""
    scaled = score * 1_000_000
    whole = floor(scaled)
    return whole + 1 if scaled - whole >= 0.5 else whole


def reasons_of(option):
    return ([code for code, failed in (("over_budget", not option["within_budget"]),
                                       ("over_daily_limit", not option["daily_ok"])) if failed]
            + {"outside": ["after_dark"], "unverified": ["dark_unverified"]}.get(option["status"], []))


def lookup(rows):
    return {row["id"]: row for row in rows}


def integer(value, low, high, label):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"{label} must be between {low} and {high}.")
    return value


def in_city(visits, ids, catalog):
    selected = {city: [] for city in ids}
    seen = set()
    for visit in visits:
        ident = visit["id"]
        minutes = integer(visit["minutes"], 1, 1440, "Visit duration")
        row = catalog.get(ident) if type(ident) is int else None
        if not row or ident in seen or row["city"] not in selected:
            raise ValueError("Choose unique attractions on the selected route.")
        seen.add(ident)
        selected[row["city"]].append(dict(row, minutes=minutes, source=row["source"] if minutes == row["minutes"] else "user_override"))
    return selected


def plan(data, input):
    cities, attractions, hotels = (lookup(data[key]) for key in ("cities", "attractions", "hotels"))
    route = input["route"]
    if not isinstance(route, list) or not 2 <= len(route) <= 9 or any(type(i) is not int or i not in cities for i in route) or len(set(route)) != len(route):
        raise ValueError("Choose 2–9 distinct cities in travel order.")
    day = date.fromisoformat(input["date"])
    integer(day.year, 2000, 2100, "Travel year")
    start_clock = time.fromisoformat(input["start"])
    next_clock = time.fromisoformat(input["next_start"])
    mode, source = input["mode"], input["price_source"]
    if mode not in ("day", "major", "flexible") or source not in ("demo", "manual"):
        raise ValueError("Choose a driving preference and lodging price source.")
    nights = integer(input.get("nights", 1), 1, 3, "Overnight count")
    buffer = integer(input["buffer"], 0, 360, "Local buffer")
    limit = money(input.get("max_drive", 0)) / 100 * 3600
    if limit > 86_400:
        raise ValueError("The daily driving limit must be between 0 and 24 hours.")
    budget, value, review = (money(input[k]) for k in ("budget", "value", "review"))
    if not isinstance(input["visits"], list) or len(input["visits"]) > 60 or not isinstance(input["offers"], list) or not 1 <= len(input["offers"]) <= 8:
        raise ValueError("Choose up to 60 attractions and 1–8 overnight options.")
    visits = in_city(input["visits"], route, attractions)
    offered = {}
    for offer in input["offers"]:
        city, hotel, price = offer["city"], offer.get("hotel"), money(offer["price"])
        if type(city) is not int or city not in route[1:] or city in offered:
            raise ValueError("Choose one overnight option per city after departure.")
        if hotel is not None and (type(hotel) is not int or hotel not in hotels or hotels[hotel]["city"] != city):
            raise ValueError("The hotel must belong to the overnight city.")
        if source == "demo" and price != demo_price(city)*100:
            raise ValueError("Use the fixed fictional city prices in demo mode.")
        custom_name = None
        if "custom_name" in offer:
            supplied_name = offer["custom_name"]
            custom_name = supplied_name.strip() if isinstance(supplied_name, str) else ""
            if (source != "manual" or hotel is not None or not custom_name
                    or len(custom_name.encode("utf-16-le", errors="surrogatepass")) > 200
                    or re.search(r"[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]", custom_name)):
                raise ValueError("Enter a custom hotel name of 1–100 characters with a manual price.")
        offered[city] = (hotel, price, custom_name)
    candidate_cities = [i for i in route[1:] if i in offered]
    if len(candidate_cities) < nights:
        raise ValueError("Select at least one candidate city per requested night.")

    def zone(city):
        return ZONES[cities[city]["state"]]

    def stamp(instant, city):
        return instant.astimezone(zone(city)).isoformat()

    first = local_departure(day, start_clock, zone(route[0]))
    evaluation_cache = {}
    lights, light_index = [], {}
    last_instant = first

    def drive(a, b, instant):
        key = f"{a}-{b}"
        row = data["routes"].get(key)
        if row is None:
            raise DataUnavailable("A required route is unavailable.")
        finish = instant + timedelta(seconds=row["seconds"])
        detail = data["details"].get(key)
        if detail and (detail.get("seconds", row["seconds"]) != row["seconds"] or detail.get("meters", row["meters"]) != row["meters"]):
            raise DataUnavailable("Route detail does not match the distance or time estimate.")
        analysis_available = bool(detail and detail["edges"])
        if analysis_available:
            cache_key = (key, instant)
            if cache_key not in evaluation_cache:
                evaluation_cache[cache_key] = road_analysis(detail, instant, row["seconds"], mode)
            analysis = evaluation_cache[cache_key]
        else:
            analysis = {"verdict": "meets" if mode == "flexible" else "unverified",
                        "night_bounds": None, "road_night": None, "lighting_unknown": None,
                        "review_seconds": row["seconds"]}
        if (key, instant) not in light_index:
            light_index[(key, instant)] = len(lights)
            light = (light_runs(detail, instant, row["seconds"]) if analysis_available else
                     {"basis": "none", "runs": [["unassessed", 0, ms(row["seconds"]), None, None]],
                      "day_seconds": 0, "night_seconds": 0, "unassessed_seconds": row["seconds"]})
            lights.append(dict(leg=key, departure=stamp(instant, a), **light))
        return dict(row, key=key, origin=a, destination=b, departure=stamp(instant, a),
                    arrival=stamp(finish, b), coverage="detailed" if analysis_available else ("geometry_only" if detail else "matrix_only"), **analysis,
                    light=light_index[(key, instant)]), finish

    options, rejected = [], []
    for chosen in combinations(candidate_cities, nights):
        key = "-".join(map(str, chosen))
        instant, section = first, 0
        schedule, legs, stays = [], [], []
        section_drive = [0.] * (nights+1)
        daily = {}

        def event(kind, city, name, **fields):
            schedule.append(dict(day=section+1, kind=kind, city=city, time=stamp(instant, city), name=name, **fields))

        try:
            for index, city in enumerate(route):
                if index:
                    a = route[index-1]
                    if a in chosen:
                        stay_date = instant.astimezone(zone(a)).date()
                        instant = local_departure(stay_date + timedelta(days=1), next_clock, zone(a))
                        section += 1
                        event("start", a, "Resume trip")
                    leg, arrival = drive(a, city, instant)
                    leg["day"] = section+1
                    legs.append(leg)
                    section_drive[section] += leg["seconds"]
                    event("drive", a, f"{cities[a]['name']} → {cities[city]['name']}", minutes=leg["seconds"]/60, arrival=leg["arrival"])
                    allocate_drive(daily, instant, arrival, zone(a))
                    instant = arrival
                for visit in visits[city]:
                    event("visit", city, visit["name"], minutes=visit["minutes"], source=visit["source"])
                    instant += timedelta(minutes=visit["minutes"])
                if visits[city] and buffer:
                    event("buffer", city, "Local transfers and breaks", minutes=buffer)
                    instant += timedelta(minutes=buffer)
                if city in chosen:
                    hotel, cost, custom_name = offered[city]
                    name = custom_name or (hotels[hotel]["name"] if hotel is not None else f"Stay in {cities[city]['name']}")
                    stays.append(dict(city=city, hotel=hotel, name=name, price_cents=cost, arrival=stamp(instant, city)))
                    event("stay", city, name)
        except InvalidLocalTime as exc:
            rejected.append(dict(key=key, cities=list(chosen), reason=str(exc), code="invalid_local_time"))
            continue
        last_instant = max(last_instant, instant)
        verdicts = {leg["verdict"] for leg in legs}
        status = ("outside" if "outside" in verdicts else
                  "unverified" if mode == "day" and "unverified" in verdicts else
                  "review" if mode == "major" and verdicts & {"review", "unverified"} else "meets")
        price = sum(stay["price_cents"] for stay in stays)
        daily_ok = not limit or all(seconds <= limit + .000001 for seconds in daily.values())
        eligible = price <= budget and daily_ok and status not in ("outside", "unverified")
        later = sum(section_drive[1:])
        time_penalty = later * value / 360_000
        review_penalty = sum(leg["review_seconds"] for leg in legs) * review / 6000 if mode == "major" else 0
        options.append(dict(key=key, stays=stays, daily_ok=daily_ok, daily_drives=daily, day_drives=section_drive,
                            price_cents=price, within_budget=price <= budget, eligible=eligible, status=status,
                            score=price/100+time_penalty+review_penalty, time_penalty=time_penalty, review_penalty=review_penalty,
                            arrival=stays[0]["arrival"], finish=stamp(instant, route[-1]), drive_today=section_drive[0], drive_tomorrow=later,
                            unassessed_seconds=sum(leg["seconds"] for leg in legs if leg["night_bounds"] is None),
                            legs=legs, timeline=schedule))
    used = sorted({leg["light"] for option in options for leg in option["legs"]})
    remap = {index: position for position, index in enumerate(used)}
    for option in options:
        for leg in option["legs"]:
            leg["light"] = remap[leg["light"]]
    lights = [lights[index] for index in used]

    def order(option):
        return option["status"] != "meets", score_key(option["score"]), option["key"]

    ranked = [option["key"] for option in sorted((o for o in options if o["eligible"]), key=order)]
    unranked = [option["key"] for option in sorted((o for o in options if not o["eligible"]), key=order)]
    for option in options:
        option["rank"] = ranked.index(option["key"]) + 1 if option["eligible"] else None
        option["reasons"] = reasons_of(option)
    phoenix = ZONES["Arizona"]
    sun = []
    for city in route:
        days, current = [], first.astimezone(phoenix).date()
        while current <= last_instant.astimezone(phoenix).date():
            midnight = datetime.combine(current, time.min, UTC)
            events = [midnight + timedelta(milliseconds=round(minutes * 60_000))
                      for minutes in solar_minutes(current, cities[city]["lat"], cities[city]["lon"])]
            days.append([current.isoformat(), *(stamp(event, city) for event in events)])
            current += timedelta(days=1)
        sun.append(dict(city=city, days=days))
    return dict(route=route, options=options, rejected=rejected, recommendation=ranked[0] if ranked else None,
                price_source=source, contract=CONTRACT, ranked=ranked, unranked=unranked, lights=lights, sun=sun)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("request", type=Path)
    parser.add_argument("--data", type=Path, default=Path(__file__).resolve().parents[1] / "tests/fixtures/synthetic-dataset.json")
    args = parser.parse_args()
    print(json.dumps(plan(json.loads(args.data.read_text()), json.loads(args.request.read_text())), indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
