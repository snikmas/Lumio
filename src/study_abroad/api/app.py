"""Create the local HTTP service without connecting to external services."""

from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import RedirectResponse
from fastapi.staticfiles import StaticFiles

from study_abroad.config import Settings


def create_app(settings: Settings | None = None) -> FastAPI:
    app = FastAPI(title="Study Abroad CN", version="0.1.0")
    app.state.settings = settings if settings is not None else Settings()

    @app.get("/health", include_in_schema=False)
    def health() -> dict[str, str]:
        return {"status": "ok", "stage": "bootstrap"}

    @app.get("/", include_in_schema=False)
    def workspace() -> RedirectResponse:
        return RedirectResponse("/workspace/")

    # Only packaged public assets are served. Runtime files and applicant records
    # remain outside this mount; the frontend currently uses opt-in UI examples.
    assets = Path(__file__).resolve().parents[1] / "clients" / "web" / "static"
    app.mount("/workspace", StaticFiles(directory=assets, html=True), name="workspace")

    return app
