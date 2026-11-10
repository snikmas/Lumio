"""Bootstrap commands. Interactive application work is implemented separately."""

import argparse

import uvicorn


def main() -> None:
    parser = argparse.ArgumentParser(prog="study-abroad")
    parser.add_argument("--version", action="version", version="%(prog)s 0.1.0")
    commands = parser.add_subparsers(dest="command", required=True)
    serve = commands.add_parser("serve", help="Start the local API")
    serve.add_argument("--port", type=int, default=8000)
    serve.add_argument("--reload", action="store_true", help="Reload code during development")
    args = parser.parse_args()

    if args.command == "serve":
        uvicorn.run(
            "study_abroad.api.app:create_app",
            factory=True,
            host="127.0.0.1",
            port=args.port,
            reload=args.reload,
        )
