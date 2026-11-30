"""Civil-time rules shared by the V5 remediation and the Python reference."""

from datetime import datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

UTC = timezone.utc
ZONES = {"Arizona": ZoneInfo("America/Phoenix"), "Nevada": ZoneInfo("America/Los_Angeles")}


class InvalidLocalTime(ValueError):
    """A local clock reading resolves to zero or two instants."""


class DataUnavailable(RuntimeError):
    """The trip cannot be evaluated with the available network data."""


def local_departure(day, clock, zone):
    naive = datetime.combine(day, clock)
    candidates = set()
    for fold in (0, 1):
        instant = naive.replace(tzinfo=zone, fold=fold).astimezone(UTC)
        if instant.astimezone(zone).replace(tzinfo=None) == naive:
            candidates.add(instant)
    if len(candidates) != 1:
        raise InvalidLocalTime("This local time is skipped or repeated by daylight saving time.")
    return candidates.pop()


def allocate_drive(daily, start, end, zone):
    """Split actual elapsed time at midnight in the leg's origin time zone."""
    cursor = start.astimezone(UTC)
    end = end.astimezone(UTC)
    while cursor < end:
        day = cursor.astimezone(zone).date()
        boundary = local_departure(day + timedelta(days=1), time.min, zone)
        stop = min(end, boundary)
        name = day.isoformat()
        daily[name] = daily.get(name, 0) + (stop - cursor).total_seconds()
        cursor = stop
