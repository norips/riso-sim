"""Command line entry point: ``python -m risosim``."""

from __future__ import annotations

import argparse
import threading
import webbrowser


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="risosim", description="Run the RisoSim web server.")
    parser.add_argument("--host", default="127.0.0.1", help="interface to bind (use 0.0.0.0 to share on your network)")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--reload", action="store_true", help="restart on code changes (development)")
    parser.add_argument("--open", action="store_true", help="open the app in your web browser")
    args = parser.parse_args(argv)

    import uvicorn

    url = f"http://{'127.0.0.1' if args.host in ('0.0.0.0', '::') else args.host}:{args.port}"
    print(f"RisoSim running at {url}")
    if args.open:
        threading.Timer(1.0, webbrowser.open, args=(url,)).start()
    uvicorn.run("risosim.app:app", host=args.host, port=args.port, reload=args.reload)


if __name__ == "__main__":
    main()
