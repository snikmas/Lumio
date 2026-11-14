"""Preview the frontend locally without loading settings or opening applicant data.

Run: uv run python -m study_abroad.clients.web
"""

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Open the local frontend with isolated UI examples."
    )
    parser.add_argument("--port", type=int, default=8768, help="Loopback port (default: 8768)")
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error("port must be between 0 and 65535")
    assets = Path(__file__).resolve().parent / "static"
    handler = partial(SimpleHTTPRequestHandler, directory=str(assets))
    try:
        with ThreadingHTTPServer(("127.0.0.1", args.port), handler) as server:
            print(f"Frontend preview: http://127.0.0.1:{server.server_port}/", flush=True)
            print("Examples only; real records and assistant are not connected. Ctrl+C to stop.")
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass
    except OSError as exc:
        parser.exit(1, f"Cannot start frontend preview: {exc}\n")


if __name__ == "__main__":
    main()
