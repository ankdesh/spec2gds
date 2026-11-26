"""Serve the written guides and a video release on one HTTP listener."""

import argparse
import mimetypes
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RELEASE_FILES = ("index.html", "watch.html", "styles.css", "manifest.json")


def validate_video_release(release: Path | None) -> None:
    if release is None:
        return
    missing = [name for name in RELEASE_FILES if not (release / name).is_file()]
    if missing:
        raise ValueError(f"Invalid video release at {release}. Missing: {', '.join(missing)}.")


def create_app(release: Path | None = None):
    from starlette.applications import Starlette
    from starlette.responses import HTMLResponse, JSONResponse
    from starlette.routing import Mount, Route
    from starlette.staticfiles import StaticFiles

    validate_video_release(release)
    mimetypes.add_type("text/vtt", ".vtt")
    written = StaticFiles(directory=ROOT / "docs/tutorials", html=True)

    async def landing(_request):
        video = ('<p><a href="/videos/">Video tutorials</a></p>' if release is not None
                 else '<p>No video release is configured.</p>')
        return HTMLResponse(
            '<!doctype html><html lang="en"><meta charset="utf-8"><title>spec2hw tutorials</title>'
            '<main><h1>spec2hw tutorials</h1><p><a href="/tutorials/">Written tutorials</a></p>'
            f'{video}</main></html>'
        )

    async def health(_request):
        return JSONResponse({"status": "ok", "service": "tutorials"})

    routes = [Route("/", landing), Route("/health", health), Mount("/tutorials", app=written)]
    if release is not None:
        routes.extend([
            Mount("/videos/tutorials", app=written),
            Mount("/videos", app=StaticFiles(directory=release, html=True)),
        ])
    return Starlette(routes=routes)


def main() -> None:
    import uvicorn

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=6018)
    parser.add_argument("--video-release", type=Path)
    args = parser.parse_args()
    uvicorn.run(create_app(args.video_release), host=args.host, port=args.port)


if __name__ == "__main__":
    main()
