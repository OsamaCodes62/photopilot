"""Try the admin page's template editor locally, against the real backend code.

    uv run python scripts/dev_template_admin.py [--seed DIR] [--port 8001]

Runs the actual FastAPI app with an in-memory templates bucket (nothing touches
Google Cloud) and the admin API on. `--seed DIR` loads a folder written by
`mobile/scripts/publish-templates.js --out DIR` (catalog.json plus assets/) so
the page starts with the shipped shelf. Pictures are served from this process
at /dev-assets/..., standing in for signed bucket links.

Point the dashboard at it:

    OPS_TEST_BACKEND_URL=http://127.0.0.1:8001 \
    OPS_TEST_BACKEND_ADMIN_TOKEN=dev-admin-token-dev-admin-token-dev-admin \
    npm run dev          # in the dashboard's ops-dashboard/

For development only: it runs with the lifespan off and a throwaway database.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import tempfile
import time
from datetime import timedelta
from pathlib import Path
from typing import Any

import uvicorn
from fastapi import Request, Response
from pydantic import SecretStr

from app.config import Settings
from app.db.base import Base
from app.main import create_app
from app.services.templates import CatalogueConflictError

TOKEN = "dev-admin-token-dev-admin-token-dev-admin"  # noqa: S105 - local development only


class MemoryBucket:
    def __init__(self, base_url: str, sign_delay: float = 0.0) -> None:
        self.base_url = base_url
        self.sign_delay = sign_delay
        self.catalog: bytes | None = None
        self.generation = 0
        self.assets: dict[str, tuple[bytes, str]] = {}

    async def read_catalog(self) -> bytes:
        assert self.catalog is not None
        return self.catalog

    async def read_catalog_state(self) -> tuple[bytes | None, int]:
        return self.catalog, self.generation

    async def write_catalog(self, data: bytes, expected_generation: int) -> int:
        if expected_generation != self.generation:
            raise CatalogueConflictError
        self.catalog = data
        self.generation += 1
        return self.generation

    async def put_asset(self, path: str, data: bytes, content_type: str) -> None:
        self.assets.setdefault(path, (data, content_type))

    async def asset_exists(self, path: str) -> bool:
        return path in self.assets

    def sign(self, path: str, ttl: timedelta) -> str:
        time.sleep(self.sign_delay)  # stands in for the IAM round trip
        return f"{self.base_url}/dev-assets/{path}"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--seed", type=Path)
    parser.add_argument("--port", type=int, default=8001)
    parser.add_argument(
        "--sign-delay", type=float, default=0.0, help="seconds each picture link takes to sign"
    )
    args = parser.parse_args()

    # A throwaway SQLite database, so the dashboard's other sections (accounts,
    # tags) answer too. `ci` is the environment that allows it; the header the
    # dashboard checks is rewritten to "testing" below, which is the slot it is
    # pointed at.
    workdir = tempfile.mkdtemp(prefix="photopilot-dev-admin-")
    settings = Settings(
        env="ci",
        provider="mock",
        database_url=f"sqlite+aiosqlite:///{workdir}/dev.db",
        local_storage_dir=f"{workdir}/objects",
        admin_api_token=SecretStr(TOKEN),
        templates_bucket="in-memory",
    )
    app = create_app(settings)

    async def create_tables() -> None:
        async with app.state.services.engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)

    asyncio.run(create_tables())

    @app.middleware("http")
    async def pose_as_testing(request: Request, call_next: Any) -> Response:
        response: Response = await call_next(request)
        if "X-PhotoPilot-Environment" in response.headers:
            response.headers["X-PhotoPilot-Environment"] = "testing"
        return response

    bucket = MemoryBucket(f"http://127.0.0.1:{args.port}", args.sign_delay)
    app.state.template_store = bucket

    if args.seed:
        bucket.catalog = (args.seed / "catalog.json").read_bytes()
        bucket.generation = 1
        for file in (args.seed / "assets").rglob("*"):
            if file.is_file():
                key = file.relative_to(args.seed).as_posix()
                kind = {".webp": "image/webp", ".png": "image/png"}.get(file.suffix, "image/jpeg")
                bucket.assets[key] = (file.read_bytes(), kind)
        seeded = json.loads(bucket.catalog)
        shelf = (
            seeded["styles"]
            if "styles" in seeded
            else [s for c in seeded["categories"] for s in c["styles"]]
        )
        print(f"seeded {len(shelf)} templates, {len(bucket.assets)} pictures")

    @app.get("/dev-assets/{path:path}")
    async def dev_asset(path: str) -> Response:
        data, content_type = bucket.assets[path]
        return Response(data, media_type=content_type)

    uvicorn.run(app, host="127.0.0.1", port=args.port, lifespan="off", log_level="warning")


if __name__ == "__main__":
    main()
