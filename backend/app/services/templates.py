"""The template catalogue: a JSON file and its pictures in a private bucket,
handed to attested devices with short-lived links (plan/19).

The bucket is never public. The app asks `GET /v1/templates/catalog`, gets the
catalogue with a signed link on every picture, and downloads each picture once
(by its content hash), straight from Cloud Storage. Nothing here streams
pictures, so the one Cloud Run instance that also does image edits is not
loaded by them.

Signing is keyless: on Cloud Run the runtime service account signs through the
IAM Credentials API. That needs `roles/iam.serviceAccountTokenCreator` on the
service account itself — see plan/19 "Order of work", step 2.
"""

from __future__ import annotations

import asyncio
import contextlib
import copy
import json
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from typing import Any, Protocol

from app.errors import ApiError, ErrorCategory
from app.logging import get_logger

_log = get_logger(__name__)

CATALOG_OBJECT = "catalog.json"
#: Version 2 groups templates into categories. Version 1 (one flat `styles`
#: list) is still read everywhere, as a single category.
SCHEMA_VERSION = 2
ACCEPTED_VERSIONS = (1, 2)
#: Read the catalogue file at most this often; a publish shows within a minute.
CATALOG_CACHE_SECONDS = 60.0


class TemplateBlobStore(Protocol):
    """The bucket, as far as the app-facing catalogue needs it."""

    async def read_catalog(self) -> bytes: ...

    def sign(self, path: str, ttl: timedelta) -> str: ...


class CatalogueConflictError(Exception):
    """The catalogue changed since the editor loaded it."""


class StoreForbiddenError(Exception):
    """The backend may read the bucket but not write to it."""


class TemplateAdminStore(TemplateBlobStore, Protocol):
    """What the admin page's writes need on top of reading."""

    async def read_catalog_state(self) -> tuple[bytes | None, int]:
        """The catalogue file and its generation; `(None, 0)` when there is none."""
        ...

    async def write_catalog(self, data: bytes, expected_generation: int) -> int:
        """Replaces the catalogue only if it is still at `expected_generation`
        (0 means "must not exist yet"). Raises `CatalogueConflictError`
        otherwise. Returns the new generation."""
        ...

    async def put_asset(self, path: str, data: bytes, content_type: str) -> None: ...

    async def asset_exists(self, path: str) -> bool: ...


def is_safe_asset_path(path: object) -> bool:
    """A path under `assets/`, relative, with no way out of it."""
    if not isinstance(path, str) or not path.startswith("assets/") or "\\" in path:
        return False
    return all(part not in ("", ".", "..") for part in path.split("/"))


class GcsTemplateStore:
    """The real bucket. Blocking client calls run in a thread."""

    def __init__(self, bucket_name: str) -> None:
        self._bucket_name = bucket_name
        self._client: Any = None
        self._credentials: Any = None
        self._lock = threading.Lock()

    def _ensure(self) -> Any:
        """The client and its credentials, built on first use from the
        environment (on Cloud Run: the runtime service account)."""
        if self._client is None:
            import google.auth
            from google.cloud import storage

            credentials, project = google.auth.default(
                scopes=["https://www.googleapis.com/auth/cloud-platform"]
            )
            self._credentials = credentials
            self._client = storage.Client(credentials=credentials, project=project)
            _install_pooled_signer()
        return self._client.bucket(self._bucket_name)

    async def read_catalog(self) -> bytes:
        def read() -> bytes:
            data: bytes = self._ensure().blob(CATALOG_OBJECT).download_as_bytes()
            return data

        return await asyncio.to_thread(read)

    async def read_catalog_state(self) -> tuple[bytes | None, int]:
        from google.api_core import exceptions as gexc

        def read() -> tuple[bytes | None, int]:
            blob = self._ensure().get_blob(CATALOG_OBJECT)
            if blob is None:
                return None, 0
            try:
                data: bytes = blob.download_as_bytes(if_generation_match=blob.generation)
            except gexc.PreconditionFailed:  # changed between the two calls
                raise CatalogueConflictError from None
            return data, int(blob.generation)

        return await asyncio.to_thread(read)

    async def write_catalog(self, data: bytes, expected_generation: int) -> int:
        from google.api_core import exceptions as gexc

        def write() -> int:
            blob = self._ensure().blob(CATALOG_OBJECT)
            blob.cache_control = "no-cache"
            try:
                blob.upload_from_string(
                    data, content_type="application/json", if_generation_match=expected_generation
                )
            except gexc.PreconditionFailed:
                raise CatalogueConflictError from None
            except gexc.Forbidden:
                raise StoreForbiddenError from None
            return int(blob.generation)

        return await asyncio.to_thread(write)

    async def put_asset(self, path: str, data: bytes, content_type: str) -> None:
        from google.api_core import exceptions as gexc

        def put() -> None:
            blob = self._ensure().blob(path)
            blob.cache_control = "public, max-age=31536000, immutable"
            try:
                # Content-addressed: the same path is the same bytes, so an
                # existing object is left alone rather than rewritten.
                blob.upload_from_string(data, content_type=content_type, if_generation_match=0)
            except gexc.PreconditionFailed:
                return
            except gexc.Forbidden:
                raise StoreForbiddenError from None

        await asyncio.to_thread(put)

    async def asset_exists(self, path: str) -> bool:
        def exists() -> bool:
            return bool(self._ensure().blob(path).exists())

        return await asyncio.to_thread(exists)

    def sign(self, path: str, ttl: timedelta) -> str:
        """A V4 signed GET link, signed by IAM on the service account's behalf
        (no key file). Blocking; the catalogue calls it from a thread."""
        import google.auth.transport.requests

        bucket = self._ensure()
        credentials = self._credentials
        with self._lock:  # signing runs on several threads; refresh once
            if not credentials.valid:
                credentials.refresh(google.auth.transport.requests.Request())
        url: str = bucket.blob(path).generate_signed_url(
            version="v4",
            expiration=ttl,
            method="GET",
            service_account_email=credentials.service_account_email,
            access_token=credentials.token,
        )
        return url


def iter_styles(manifest: dict[str, Any]) -> list[dict[str, Any]]:
    """Every template of a catalogue: across its categories, or the flat list of
    a version-1 catalogue."""
    categories = manifest.get("categories")
    if isinstance(categories, list):
        return [
            style
            for category in categories
            if isinstance(category, dict)
            for style in category.get("styles", [])
            if isinstance(style, dict)
        ]
    return [s for s in manifest.get("styles", []) if isinstance(s, dict)]


def _collect_assets(style: dict[str, Any], out: list[dict[str, Any]]) -> None:
    """Every picture of a template and its variants that may be signed. A path
    outside `assets/` is never signed (its `url` is removed), and the app drops
    a template whose picture has no link."""
    assets = style.get("assets")
    if isinstance(assets, dict):
        examples = assets.get("examples")
        many: list[Any] = examples if isinstance(examples, list) else []
        for asset in [assets.get("reference"), assets.get("card"), *many]:
            if not isinstance(asset, dict):
                continue
            if is_safe_asset_path(asset.get("path")):
                out.append(asset)
            else:
                asset.pop("url", None)
    for variant in style.get("variants") or []:
        if isinstance(variant, dict):
            _collect_assets(variant, out)


SIGN_WORKERS = 64


def _install_pooled_signer() -> None:
    """Makes the storage library's IAM signing calls share one connection pool.

    `google.cloud.storage._signing._sign_message` builds a new HTTP client for
    every link, so signing 500 templates meant about 1,000 fresh TLS
    handshakes to IAM, which on a small instance was the bottleneck (105 s,
    barely better with more threads). The replacement is the library's own
    function with a shared, pooled transport. A private API: if a library
    upgrade changes it, signing quietly keeps the library's own behaviour.
    """
    try:
        import base64 as _b64
        import http.client as _http

        import requests
        from google.auth.transport import requests as auth_requests
        from google.cloud.storage import _signing
        from requests.adapters import HTTPAdapter

        session = requests.Session()
        adapter = HTTPAdapter(pool_connections=4, pool_maxsize=SIGN_WORKERS)
        session.mount("https://", adapter)
        transport = auth_requests.Request(session=session)
        original = _signing._sign_message

        def pooled(
            message: Any,
            access_token: str,
            service_account_email: str,
            universe_domain: str = "googleapis.com",
        ) -> str:
            url = (
                f"https://iamcredentials.{universe_domain}/v1/projects/-/serviceAccounts/"
                f"{service_account_email}:signBlob?alt=json"
            )
            body = json.dumps(
                {
                    "payload": _b64.b64encode(
                        message if isinstance(message, bytes) else message.encode()
                    ).decode()
                }
            )
            headers = {
                "Authorization": "Bearer " + access_token,
                "Content-type": "application/json",
            }
            response = transport(url=url, method="POST", body=body, headers=headers)
            if response.status != _http.OK:
                # Throttled or refused: the library's own call retries with backoff.
                return str(original(message, access_token, service_account_email, universe_domain))
            return str(json.loads(response.data.decode("utf-8"))["signedBlob"])

        _signing._sign_message = pooled
    except Exception as exc:  # an optimisation; never stop the app
        _log.warning("templates.pooled_signer_unavailable", error=type(exc).__name__)


"""Signing is a network call to IAM, so a shelf of about fifty pictures signed
one after another took six seconds on the first request after a deploy. Signed
side by side it is a fraction of a second."""


async def sign_paths(paths: list[str], store: TemplateBlobStore, ttl: timedelta) -> dict[str, str]:
    """A signed link for each distinct path, signed concurrently."""
    unique = sorted(set(paths))
    if not unique:
        return {}
    loop = asyncio.get_running_loop()
    with ThreadPoolExecutor(max_workers=SIGN_WORKERS) as pool:
        urls = await asyncio.gather(
            *(loop.run_in_executor(pool, store.sign, p, ttl) for p in unique)
        )
    return dict(zip(unique, urls, strict=True))


async def sign_styles(
    styles: list[dict[str, Any]], store: TemplateBlobStore, ttl: timedelta
) -> None:
    """Puts a signed `url` on every picture of `styles`, in place."""
    assets: list[dict[str, Any]] = []
    for style in styles:
        if isinstance(style, dict):
            _collect_assets(style, assets)
    links = await sign_paths([str(a["path"]) for a in assets], store, ttl)
    for asset in assets:
        asset["url"] = links[str(asset["path"])]


class PreviewLinks:
    """Hour-long links for the admin page's thumbnails, signed on request and
    remembered, so the list can show its first rows at once and the rest as they
    are asked for, and reopening it signs nothing."""

    TTL = timedelta(hours=1)
    KEEP_SECONDS = 45 * 60.0

    def __init__(
        self, store: TemplateBlobStore, clock: Callable[[], float] = time.monotonic
    ) -> None:
        self._store = store
        self._clock = clock
        self._made: dict[str, tuple[float, str]] = {}

    async def links(self, paths: list[str]) -> dict[str, str]:
        now = self._clock()
        wanted = sorted({p for p in paths if is_safe_asset_path(p)})
        missing = [
            p for p in wanted if p not in self._made or now - self._made[p][0] > self.KEEP_SECONDS
        ]
        for path, url in (await sign_paths(missing, self._store, self.TTL)).items():
            self._made[path] = (now, url)
        return {p: self._made[p][1] for p in wanted}


def catalogue_for(state: Any, bucket: str | None, url_ttl_seconds: int) -> TemplateCatalogue | None:
    """The one bucket handle and catalogue per process, built on first use (or at
    startup, to warm them). Tests put their own on `state.template_store` /
    `state.template_catalogue`. `None` when no bucket is configured."""
    existing = getattr(state, "template_catalogue", None)
    if existing is not None:
        assert isinstance(existing, TemplateCatalogue)
        return existing
    store = getattr(state, "template_store", None)
    if store is None:
        if not bucket:
            return None
        store = GcsTemplateStore(bucket)
        state.template_store = store
    built = TemplateCatalogue(store, url_ttl_seconds=url_ttl_seconds)
    state.template_catalogue = built
    return built


class TemplateCatalogue:
    def __init__(
        self,
        store: TemplateBlobStore,
        *,
        url_ttl_seconds: int = 3600,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._store = store
        self._ttl = timedelta(seconds=url_ttl_seconds)
        self._clock = clock
        self._raw: dict[str, Any] | None = None
        self._raw_at = 0.0
        self._signed: dict[str, Any] | None = None
        self._signed_key: tuple[str, str] | None = None
        self._signed_at = 0.0
        self._lock = asyncio.Lock()
        self._refreshing: asyncio.Task[None] | None = None

    def invalidate(self) -> None:
        """Forget what was read and signed, so the next request sees a change
        the admin page just made. The signed copy keeps serving while a refresh
        signs the new one."""
        self._raw = None
        self._signed_at = float("-inf")
        if self._signed is not None:
            with contextlib.suppress(RuntimeError):  # no loop: the next request refreshes
                self.warm()

    async def _manifest(self) -> dict[str, Any]:
        now = self._clock()
        if self._raw is not None and now - self._raw_at < CATALOG_CACHE_SECONDS:
            return self._raw
        try:
            parsed = json.loads(await self._store.read_catalog())
        except Exception as exc:
            _log.warning("templates.catalog_unreadable", error=type(exc).__name__)
            if self._raw is not None:
                return self._raw  # a stale copy beats no shelf
            raise ApiError(
                ErrorCategory.PROVIDER_UNAVAILABLE, status_code=503, detail="catalogue unreadable"
            ) from exc
        if (
            not isinstance(parsed, dict)
            or parsed.get("schemaVersion") not in ACCEPTED_VERSIONS
            or not (
                isinstance(parsed.get("categories"), list) or isinstance(parsed.get("styles"), list)
            )
        ):
            _log.warning("templates.catalog_invalid")
            if self._raw is not None:
                return self._raw
            raise ApiError(ErrorCategory.INTERNAL, status_code=502, detail="catalogue invalid")
        self._raw, self._raw_at = parsed, now
        return parsed

    async def _sign_fresh(self) -> dict[str, Any]:
        """Reads the published catalogue and signs every picture. Callers hold
        the lock."""
        manifest = await self._manifest()
        key = (str(manifest.get("catalogueId", "")), str(manifest.get("generatedAt", "")))
        signed = copy.deepcopy(manifest)
        started = time.monotonic()
        await sign_styles(iter_styles(signed), self._store, self._ttl)
        _log.info(
            "templates.signed",
            catalogue=key[0],
            styles=len(iter_styles(signed)),
            sign_ms=int((time.monotonic() - started) * 1000),
        )
        signed["urlsExpireInSeconds"] = int(self._ttl.total_seconds() / 2)
        self._signed, self._signed_key, self._signed_at = signed, key, self._clock()
        return signed

    async def _signed_copy(self) -> dict[str, Any]:
        return self._signed if self._signed is not None else await self._sign_fresh()

    async def _refresh(self) -> None:
        async with self._lock:
            try:
                manifest = await self._manifest()
                key = (str(manifest.get("catalogueId", "")), str(manifest.get("generatedAt", "")))
                half = self._ttl.total_seconds() / 2
                if (
                    self._signed is not None
                    and self._signed_key == key
                    and self._clock() - self._signed_at < half
                ):
                    return  # nothing changed and the links are young
                await self._sign_fresh()
            except Exception as exc:  # the stale copy keeps serving
                _log.warning("templates.refresh_failed", error=type(exc).__name__)

    def warm(self) -> None:
        """Signs in the background, so no request waits for it. Safe to call
        often: one refresh runs at a time."""
        if self._refreshing is None or self._refreshing.done():
            self._refreshing = asyncio.get_running_loop().create_task(self._refresh())

    async def catalogue(self) -> dict[str, Any]:
        """The catalogue with a link on every picture. Signing is slow (36 s
        for 149 templates, one IAM call per picture), so a request never waits
        for it when a signed copy exists: that copy is served, and once it is
        older than half the link lifetime (links still valid) or an edit made
        it stale, a refresh runs in the background. Only the very first request
        after a start signs inline."""
        if self._signed is not None:
            now = self._clock()
            if (
                now - self._signed_at >= self._ttl.total_seconds() / 2
                or self._raw is None
                or now - self._raw_at >= CATALOG_CACHE_SECONDS
            ):
                self.warm()
            return self._signed
        async with self._lock:  # a request that queued behind the first signs nothing
            return await self._signed_copy()
