"""Entry point: `uv run acs-worker` or `python -m acs_worker`. Configuration comes from the environment."""
from __future__ import annotations

import argparse
import json
import logging
import sys

from . import PROTOCOL_VERSION, __version__
from .config import ConfigError, Settings


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="acs-worker", description="AI Creative Studio local inference worker")
    parser.add_argument("--check", action="store_true", help="print the resolved configuration and profile inventory, then exit")
    parser.add_argument("--version", action="version", version=f"acs-worker {__version__} (protocol {PROTOCOL_VERSION})")
    args = parser.parse_args(argv)

    try:
        settings = Settings.from_env()
    except ConfigError as exc:
        print(f"acs-worker: {exc}", file=sys.stderr)
        return 2

    logging.basicConfig(
        level=getattr(logging, settings.log_level.upper(), logging.INFO),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
        stream=sys.stderr,
    )

    if args.check:
        from .profiles import ProfileRegistry

        registry = ProfileRegistry(settings)
        report = {
            "home": str(settings.home),
            "bind": f"{settings.host}:{settings.port}",
            "tokenConfigured": bool(settings.token),
            "mockEnabled": settings.enable_mock,
            "profilesDir": str(settings.profiles_dir),
            "ffprobe": settings.ffprobe,
            "profiles": [
                {"profileKey": p.key, "enabled": p.enabled, "installed": not registry.missing(p), "missing": registry.missing(p)}
                for p in registry.profiles.values()
            ],
            "problems": registry.problems,
        }
        print(json.dumps(report, indent=2, ensure_ascii=False))
        return 0

    import uvicorn

    from .app import create_app

    if not settings.token:
        logging.getLogger("acs_worker").warning("running WITHOUT a bearer token (ACS_LOCAL_INFERENCE_ALLOW_NO_TOKEN=true)")
    app = create_app(settings)
    uvicorn.run(
        app,
        host=settings.host,
        port=settings.port,
        log_level=settings.log_level if settings.log_level in ("critical", "error", "warning", "info", "debug", "trace") else "info",
        access_log=False,
        timeout_graceful_shutdown=5,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
