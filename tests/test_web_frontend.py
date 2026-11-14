from pathlib import Path

from fastapi.testclient import TestClient

from study_abroad.api.app import create_app
from study_abroad.config import Settings


def client_for(tmp_path: Path) -> TestClient:
    return TestClient(create_app(Settings(_env_file=None, environment="test", data_dir=tmp_path)))


def test_frontend_is_packaged_and_does_not_initialize_private_storage(tmp_path: Path) -> None:
    workspace = tmp_path / "unused-data"
    with client_for(workspace) as client:
        response = client.get("/")
        assert response.status_code == 200
        assert response.url.path == "/workspace/"
        assert '<html lang="zh-CN">' in response.text
        assert 'src="./app.js"' in response.text
        for filename in [
            "app.js",
            "model.js",
            "sample.js",
            "components.js",
            "styles.css",
            "mark.svg",
        ]:
            asset = client.get(f"/workspace/{filename}")
            assert asset.status_code == 200
        assert client.get("/health").json() == {"status": "ok", "stage": "bootstrap"}
    assert not workspace.exists()


def test_static_mount_cannot_serve_application_source_or_private_files(tmp_path: Path) -> None:
    with client_for(tmp_path) as client:
        for path in [
            "/workspace/%2e%2e/%2e%2e/api/app.py",
            "/workspace/%2e%2e/__init__.py",
            "/workspace/data/workspace.sqlite3",
            "/workspace/.env",
        ]:
            assert client.get(path).status_code == 404


def test_frontend_does_not_expose_fake_mutation_endpoints(tmp_path: Path) -> None:
    with client_for(tmp_path) as client:
        assert client.post("/workspace/", json={"action": "save"}).status_code == 405
        assert client.post("/api/applications", json={}).status_code == 404
