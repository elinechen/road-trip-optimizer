"""Serve the public assets and the Pages security headers on localhost."""

import argparse
from functools import partial
import json
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "web"
HEADERS = [tuple(line.strip().split(": ", 1)) for line in (ROOT / "_headers").read_text().splitlines()
           if line.startswith("  ")]
MANIFEST = json.loads((ROOT.parent / "release-manifest.json").read_text())
PATHS = {"/" + Path(path).relative_to("web").as_posix()
         for path in MANIFEST["cloudflare_pages"]["files"] if path != "web/_headers"} | {"/"}


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".mjs": "text/javascript"}

    def __init__(self, *args, private_snapshot=None, **kwargs):
        self.private_snapshot = private_snapshot
        super().__init__(*args, **kwargs)

    def end_headers(self):
        for name, value in HEADERS:
            self.send_header(name, value)
        super().end_headers()

    def send_head(self):
        port = self.server.server_port
        if self.headers.get("Host") not in {f"127.0.0.1:{port}", f"localhost:{port}"}:
            self.send_error(403)
            return None
        path = self.path.split("?", 1)[0]
        if path == "/data/dataset.json" and self.private_snapshot is not None:
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(self.private_snapshot)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            return BytesIO(self.private_snapshot)
        if path not in PATHS:
            self.send_error(404)
            return None
        return super().send_head()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--private-data", type=Path, help="Explicitly serve an ignored local QA snapshot on loopback.")
    parser.add_argument("--synthetic-fixture", action="store_true", help="Serve the isolated synthetic test fixture.")
    args = parser.parse_args()
    if args.private_data and args.synthetic_fixture:
        parser.error("Choose a real snapshot or the synthetic fixture.")
    data = None
    if args.private_data:
        path = args.private_data.resolve()
        if not path.is_relative_to(ROOT.parent / ".local-test"):
            parser.error("Keep the private QA snapshot inside .local-test.")
        data = path.read_bytes()
        if json.loads(data).get("source") not in {"private_osm_osrm", "osm_extract"}:
            parser.error("The private QA snapshot must identify its provenance.")
    if args.synthetic_fixture:
        data = (ROOT.parent / "tests/fixtures/synthetic-dataset.json").read_bytes()
    handler = partial(Handler, directory=str(ROOT), private_snapshot=data)
    with ThreadingHTTPServer(("127.0.0.1", args.port), handler) as server:
        print(f"http://127.0.0.1:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
