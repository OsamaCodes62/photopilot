"""An `ApiError`'s `detail` is for the log and never for the response. It only
helps if it is logged: a rejected attestation used to be a bare 401 with no
reason anywhere."""

from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import errors
from app.errors import ApiError, ErrorCategory, install_exception_handlers


class _Recorder:
    def __init__(self) -> None:
        self.entries: list[dict[str, Any]] = []

    def warning(self, event: str, **fields: Any) -> None:
        self.entries.append({"event": event, **fields})


@pytest.fixture
def recorder(monkeypatch: pytest.MonkeyPatch) -> _Recorder:
    # Replaced rather than captured: structlog's global config is cached by
    # earlier tests, which makes `capture_logs` order-dependent.
    rec = _Recorder()
    monkeypatch.setattr(errors, "_log", rec)
    return rec


def _app() -> FastAPI:
    app = FastAPI()
    install_exception_handlers(app)

    @app.get("/rejected")
    def rejected() -> None:
        raise ApiError(ErrorCategory.UNAUTHORIZED, detail="attestation rejected: device check")

    @app.get("/plain")
    def plain() -> None:
        raise ApiError(ErrorCategory.UNAUTHORIZED)

    return app


def test_detail_is_logged_but_not_returned(recorder: _Recorder) -> None:
    client = TestClient(_app())
    response = client.get("/rejected")
    assert response.status_code == 401
    assert "device check" not in response.text
    entries = recorder.entries
    assert len(entries) == 1
    assert entries[0]["detail"] == "attestation rejected: device check"
    assert entries[0]["route"] == "GET /rejected"


def test_error_without_detail_logs_nothing(recorder: _Recorder) -> None:
    client = TestClient(_app())
    client.get("/plain")
    assert recorder.entries == []
