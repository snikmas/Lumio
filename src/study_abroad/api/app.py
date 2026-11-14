"""Create the local HTTP service without connecting to external services."""

from fastapi import FastAPI

from study_abroad.config import Settings


def create_app(settings: Settings | None = None) -> FastAPI:
    app = FastAPI(title="Study Abroad CN", version="0.1.0")
    app.state.settings = settings if settings is not None else Settings()

    @app.get("/health", include_in_schema=False)
    def health() -> dict[str, str]:
        return {"status": "ok", "stage": "bootstrap"}

    return app
