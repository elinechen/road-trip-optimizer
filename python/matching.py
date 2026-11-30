"""Conservatively link two independent, authorized place catalogs."""

from collections import defaultdict
from dataclasses import dataclass
from math import atan2, cos, radians, sin, sqrt
import re
import unicodedata


@dataclass(frozen=True)
class Place:
    identifier: str
    name: str
    city: str
    street: str
    latitude: float
    longitude: float


def normalize(value):
    folded = unicodedata.normalize("NFKD", value.casefold())
    characters = "".join(c for c in folded if not unicodedata.combining(c))
    return " ".join(re.findall(r"[^\W_]+", characters, flags=re.UNICODE))


def meters(a, b):
    a_lat, b_lat = radians(a.latitude), radians(b.latitude)
    h = sin((a_lat - b_lat) / 2)**2 + cos(a_lat)*cos(b_lat)*sin(radians(a.longitude - b.longitude)/2)**2
    h = min(1, h)
    return 12_742_000 * atan2(sqrt(h), sqrt(1 - h))


def match(local, incoming, radius=250):
    """Classify a strict name, street, city, and distance match or defer it."""
    index = defaultdict(list)
    for place in incoming:
        key = tuple(normalize(part) for part in (place.city, place.name, place.street))
        if all(key):
            index[key].append(place)
    result = {}
    for place in local:
        key = tuple(normalize(part) for part in (place.city, place.name, place.street))
        matches = [candidate.identifier for candidate in index[key] if meters(place, candidate) <= radius]
        result[place.identifier] = ("matched", matches[0]) if len(matches) == 1 else (
            "ambiguous" if matches else "unmatched", None)
    return result
