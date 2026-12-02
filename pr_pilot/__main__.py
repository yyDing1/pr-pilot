from __future__ import annotations

import argparse

import uvicorn


def main() -> None:
    parser = argparse.ArgumentParser(description="Launch PR Pilot")
    parser.add_argument(
        "--host",
        default="127.0.0.1",
        help="Bind host (default: 127.0.0.1 loopback only; do not expose PTY server to untrusted networks)",
    )
    parser.add_argument("--port", type=int, default=8765, help="Bind port (default: 8765)")
    args = parser.parse_args()
    uvicorn.run("pr_pilot.app:app", host=args.host, port=args.port)


if __name__ == "__main__":
    main()
