"""Monitored, resumable acquisition of the pinned Phase 3C inputs."""

import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import time

LOCK = Path(__file__).with_name("sources.json")
LIMIT = 20 * 1024 ** 3


def atomic_json(path, value):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(value, indent=2, sort_keys=True) + "\n")
    temp.replace(path)


def file_hash(path, method="sha256"):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, method).hexdigest()


def pressure():
    proc = subprocess.run(["/usr/bin/memory_pressure", "-Q"], capture_output=True, text=True, check=False)
    match = re.search(r"free percentage: (\d+)%", proc.stdout)
    return int(match[1]) if match else None


def observe(work):
    disk = shutil.disk_usage(work).free
    mem = pressure()
    return {"time": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "disk_free_gib": round(disk / 1024**3, 2), "memory_free_percent": mem}, disk


def monitor(args, target, work, env=None, heavy=False):
    point, disk = observe(work)
    if disk < LIMIT:
        raise RuntimeError(f"Paused before {target}: only {point['disk_free_gib']} GiB free")
    milestones = work / "checkpoints"
    milestones.mkdir(exist_ok=True)
    resources = milestones / f"{target}-resources.jsonl"
    log = milestones / f"{target}.log"
    status = milestones / f"{target}.json"
    started = time.monotonic()
    with log.open("ab") as output, resources.open("a") as stats:
        command = ["/usr/bin/time", "-l", *args] if heavy else args
        proc = subprocess.Popen(command, stdout=output, stderr=subprocess.STDOUT, env=env, start_new_session=True)
        low_memory = 0
        try:
            while True:
                point, disk = observe(work)
                point["elapsed_seconds"] = round(time.monotonic()-started, 2)
                stats.write(json.dumps(point) + "\n")
                stats.flush()
                atomic_json(status, {"step": target, "status": "running", "pid": proc.pid, **point})
                if proc.poll() is not None:
                    break
                low_memory = low_memory + 1 if point["memory_free_percent"] is not None and point["memory_free_percent"] < 6 else 0
                if disk < LIMIT or (heavy and low_memory >= 3):
                    raise RuntimeError(f"Resource pause in {target}: {point}")
                try:
                    proc.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    pass
        except BaseException:
            if proc.poll() is None:
                os.killpg(proc.pid, signal.SIGTERM)
                try:
                    proc.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    os.killpg(proc.pid, signal.SIGKILL)
                    proc.wait()
            atomic_json(status, {"step": target, "status": "paused", **point})
            raise
    atomic_json(status, {"step": target, "status": "succeeded" if not proc.returncode else "failed",
                         "returncode": proc.returncode, **point})
    if proc.returncode:
        raise RuntimeError(f"{target} failed. Inspect checkpoints/{target}.log")


def download(lock, work):
    inputs = work / "inputs"
    inputs.mkdir(exist_ok=True)
    result = {}
    for item in lock["inputs"]:
        path = inputs / item["file"]
        partial = inputs / (item["file"] + ".part")
        if not path.exists():
            if not partial.exists() or file_hash(partial, "md5") != item["publisher_md5"]:
                resume = ["--continue-at", "-"] if partial.exists() else []
                command = ["/usr/bin/curl", "--disable", "-fLsS", "--retry", "3",
                           "--max-time", "3600", "--proto", "=https", *resume, "--output", str(partial), item["url"]]
                monitor(command, f"download-{item['region']}", work)
            if file_hash(partial, "md5") != item["publisher_md5"]:
                partial.rename(partial.with_suffix(".bad-md5"))
                raise RuntimeError(f"Publisher checksum mismatch for {item['file']}")
            partial.replace(path)
        elif file_hash(path, "md5") != item["publisher_md5"]:
            raise RuntimeError(f"Refusing to use unverified existing file {item['file']}")
        result[item["region"]] = {**item, "sha256": file_hash(path), "bytes": path.stat().st_size}
        atomic_json(work / "inputs-verified.json", result)
        print("Verified", item["file"], flush=True)


def install_runtime(lock, work):
    environ = dict(os.environ)
    environ.update(HOMEBREW_NO_AUTO_UPDATE="1", HOMEBREW_NO_INSTALL_CLEANUP="1",
                   HOMEBREW_NO_ANALYTICS="1", HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK="1",
                   HOMEBREW_NO_ENV_HINTS="1")
    brew = "/opt/homebrew/bin/brew"
    basic = [brew, "info", "--json=v2", *lock["runtime"]]
    # Capture only public formula metadata.
    info = json.loads(subprocess.check_output(basic, env=environ))
    for item in info["formulae"]:
        expected = lock["runtime"][item["name"]]
        digest = item["bottle"]["stable"]["files"]["arm64_sequoia"]["sha256"]
        if (item["versions"]["stable"] != expected["version"] or item["revision"] != expected.get("revision", 0)
                or digest != expected["arm64_sequoia_sha256"]):
            raise RuntimeError(f"Homebrew metadata has drifted for {item['name']}. Refusing an implicit upgrade.")
    atomic_json(work / "brew-formulae.json", info)
    monitor([brew, "install", "--force-bottle", *lock["runtime"]], "brew-install", work, environ)
    from subprocess import check_output
    osrm_version = check_output(["/opt/homebrew/bin/osrm-routed", "--version"], text=True).strip()
    osmium_version = check_output(["/opt/homebrew/bin/osmium", "--version"], text=True).splitlines()[0]
    if lock["runtime"]["osrm-backend"]["version"] not in osrm_version or lock["runtime"]["osmium-tool"]["version"] not in osmium_version:
        raise RuntimeError("Installed runtime does not match the lock.")
    atomic_json(work / "runtime-verified.json", {"osrm": osrm_version, "osmium": osmium_version})
    print("Verified native OSRM and Osmium", flush=True)


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("task", choices=("download", "tools"))
    args.add_argument("work", type=Path)
    options = args.parse_args()
    work = options.work.resolve()
    if ".local-test" not in work.parts:
        args.error("Keep downloaded data and processing artifacts inside .local-test.")
    work.mkdir(exist_ok=True, parents=True)
    lock = json.loads(LOCK.read_text())
    (download if options.task == "download" else install_runtime)(lock, work)


if __name__ == "__main__":
    main()
