from pathlib import Path

from fastapi.testclient import TestClient

from study_abroad.api.app import create_app
from study_abroad.config import Settings


def test_local_health_without_runtime_data_or_external_services(tmp_path: Path) -> None:
    data_dir = tmp_path / "workspace"
    settings = Settings(_env_file=None, environment="test", data_dir=data_dir)

    with TestClient(create_app(settings)) as client:
        response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "stage": "bootstrap"}
    assert not data_dir.exists()
