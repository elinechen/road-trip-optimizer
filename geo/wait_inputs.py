"""Wait for the current acquisition checkpoint before starting the local build."""

import json
import os
from pathlib import Path
import sys
import time

from tasks import LOCK, LIMIT, atomic_json, observe

work = Path(sys.argv[1]).resolve()
need = set(item["region"] for item in json.loads(LOCK.read_text())["inputs"])
checkpoint = work / "supervisor.json"
while True:
    stats, free = observe(work)
    if free < LIMIT:
        atomic_json(checkpoint, {"status": "paused_disk", **stats})
        raise SystemExit("Paused before build because free space is below 20 GiB.")
    final = work / "inputs-verified.json"
    found = set(json.loads(final.read_text())) if final.exists() else set()
    if found == need and (work / "runtime-verified.json").exists():
        atomic_json(checkpoint, {"status": "building", **stats})
        os.execv(sys.executable, [sys.executable, "-B", str(Path(__file__).with_name("build.py")), str(work)])
    for f in (work / "checkpoints").glob("download-*.json"):
        if json.loads(f.read_text()).get("status") in ("failed", "paused"):
            atomic_json(checkpoint, {"status": "acquisition_interrupted", "checkpoint": f.name, **stats})
            raise SystemExit("A download was interrupted. Resume that acquisition before building.")
    atomic_json(checkpoint, {"status": "waiting_for_verified_inputs", "verified": sorted(found), **stats})
    time.sleep(12)
