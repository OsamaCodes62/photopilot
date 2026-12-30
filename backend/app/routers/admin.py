"""`/v1/admin/*` — the operations dashboard's write surface.

Mounted only when `PHOTOPILOT_ADMIN_API_TOKEN` is set (see `install`), so an
environment that never configured it answers 404 rather than 401. The caller
is the dashboard's server-side proxy, never a browser or a phone: it holds the
token and names the signed-in operator in `X-Admin-Actor`, which every write
records in `admin_audit_events`.

Errors here are for an operator, not for the app's fixed user-facing copy
table (`app/errors.py`), so they are `{"error": "<plain sentence>"}` with the
HTTP status that fits — the same shape the ops API already returns.

Every admin response carries `X-PhotoPilot-Environment` (this process's
`PHOTOPILOT_ENV`), and `GET /v1/admin/whoami` returns it, so the dashboard
proxy can prove its "testing" slot really reaches the testing backend before
it forwards a write — a swapped URL fails closed instead of moving production
credits.
"""

from __future__ import annotations

import base64
import binascii
import hmac
from datetime import datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, FastAPI, Header, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from starlette.middleware.base import RequestResponseEndpoint

from app.config import Settings
from app.db.models import OwnerKind
from app.deps import ServicesDep, SessionDep, SettingsDep, StoreDep
from app.logging import get_logger
from app.routers.templates import template_store
from app.services import admin, template_admin, template_spec
from app.services.admin import AdminActionError, OwnerRef
from app.services.template_admin import TemplateAdminError
from app.services.templates import (
    PreviewLinks,
    StoreForbiddenError,
    TemplateAdminStore,
    is_safe_asset_path,
)

_log = get_logger(__name__)

router = APIRouter(prefix="/v1/admin", tags=["admin"])


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CreditAdjustment(_Strict):
    owner_kind: Literal["device", "user"]
    owner_id: str = Field(min_length=1, max_length=36)
    delta: int
    note: str = Field(min_length=3, max_length=280)
    idempotency_key: str = Field(pattern=r"^[A-Za-z0-9_-]{8,64}$")
    expected_balance: int | None = None


class AliasUpdate(_Strict):
    alias: str = Field(min_length=1, max_length=60)


class TagCreate(_Strict):
    owner_kind: Literal["device", "user"]
    owner_id: str = Field(min_length=1, max_length=36)
    label: str = Field(min_length=1, max_length=32)
    note: str | None = Field(default=None, max_length=280)


class StyleValidate(_Strict):
    style: dict[str, Any]


class StyleSave(_Strict):
    style: dict[str, Any]
    #: The `generation` the editor loaded. A save against any other is refused.
    expected_generation: int = Field(ge=0)
    #: Where a NEW template goes; an existing one keeps its place by default.
    position: Literal["start", "end", "keep"] = "keep"
    #: The category it belongs in. Omitted: an existing template stays where it
    #: is, a new one goes in the first category. Naming another moves it.
    category_id: str | None = None


class StyleOrder(_Strict):
    #: The category whose templates are being put in order.
    category_id: str
    ids: list[str] = Field(min_length=1, max_length=template_admin.MAX_STYLES)
    expected_generation: int = Field(ge=0)


class CategorySave(_Strict):
    category: dict[str, Any]
    expected_generation: int = Field(ge=0)
    position: Literal["start", "end", "keep"] = "keep"


class TrendingSave(_Strict):
    ids: list[str] = Field(max_length=template_admin.MAX_TRENDING)
    expected_generation: int = Field(ge=0)


class CategoryOrder(_Strict):
    ids: list[str] = Field(min_length=1, max_length=template_admin.MAX_CATEGORIES)
    expected_generation: int = Field(ge=0)


class PictureLinks(_Strict):
    paths: list[str] = Field(min_length=1, max_length=40)


class PictureUpload(_Strict):
    filename: str = Field(min_length=1, max_length=120)
    #: base64 of the file; at most 6 MB of picture.
    content_base64: str = Field(min_length=8, max_length=9_000_000)
    make_card: bool = True


class ComposePreview(_Strict):
    template: dict[str, Any]
    values: dict[str, str] = Field(default_factory=dict)


def require_admin(
    container: ServicesDep,
    authorization: Annotated[str, Header()] = "",
    x_admin_actor: Annotated[str, Header()] = "",
) -> str:
    """Constant-time bearer check; returns the operator's name for the audit
    trail. A missing actor is refused, not defaulted — an audit row that says
    "unknown" is the failure the trail exists to prevent."""
    expected = container.settings.admin_api_token
    scheme, _, token = authorization.partition(" ")
    if (
        expected is None
        or scheme.lower() != "bearer"
        or not hmac.compare_digest(token.encode(), expected.get_secret_value().encode())
    ):
        raise AdminActionError(401, "Unauthorized")
    actor = x_admin_actor.strip()
    if not actor or len(actor) > 160:
        raise AdminActionError(400, "X-Admin-Actor must name the operator.")
    return actor


AdminDep = Annotated[str, Depends(require_admin)]


def _json(body: Any, status_code: int = 200) -> JSONResponse:
    def default(value: Any) -> Any:
        return value.isoformat() if isinstance(value, datetime) else value

    return JSONResponse(
        content=_encode(body, default),
        status_code=status_code,
        headers={"Cache-Control": "no-store"},
    )


def _encode(value: Any, default: Any) -> Any:
    if isinstance(value, dict):
        return {key: _encode(item, default) for key, item in value.items()}
    if isinstance(value, list):
        return [_encode(item, default) for item in value]
    return default(value)


@router.get("/whoami")
async def whoami(actor: AdminDep, settings: SettingsDep) -> JSONResponse:
    return _json({"environment": settings.env, "actor": actor})


@router.get("/owners")
async def search_owners(actor: AdminDep, session: SessionDep, query: str = "") -> JSONResponse:
    return _json({"results": await admin.search(session, query[:320])})


@router.get("/directory")
async def owner_directory(
    actor: AdminDep,
    session: SessionDep,
    kind: Literal["all", "device", "user"] = "all",
    query: str = "",
    hardware: Literal["any", "device", "simulator", "unknown"] = "any",
    sort: Literal["last_seen", "created", "balance", "edits"] = "last_seen",
    order: Literal["asc", "desc"] = "desc",
    limit: int = 25,
    offset: int = 0,
) -> JSONResponse:
    return _json(
        await admin.directory(
            session,
            kind=kind,
            query=query[:320],
            hardware=hardware,
            sort=sort,
            descending=order == "desc",
            limit=limit,
            offset=offset,
        )
    )


@router.get("/owners/{kind}/{owner_id}")
async def owner_profile(
    kind: Literal["device", "user"],
    owner_id: str,
    actor: AdminDep,
    session: SessionDep,
    settings: SettingsDep,
) -> JSONResponse:
    return _json(await admin.profile(session, settings, OwnerRef(OwnerKind(kind), owner_id)))


@router.get("/edits/{edit_id}")
async def edit_content(edit_id: str, actor: AdminDep, session: SessionDep) -> JSONResponse:
    content = await admin.edit_content(session, edit_id, actor=actor)
    await session.commit()
    _log.info("admin.content_viewed", actor=actor, edit_id=edit_id)
    return _json(content)


@router.get("/edits/{edit_id}/images/{image_id}")
async def edit_image(
    edit_id: str, image_id: str, actor: AdminDep, session: SessionDep, store: StoreDep
) -> Response:
    data, content_type = await admin.edit_image(session, store, edit_id, image_id)
    return Response(
        content=data,
        media_type=content_type,
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )


@router.post("/credits/adjust")
async def adjust_credits(
    payload: CreditAdjustment, actor: AdminDep, session: SessionDep, settings: SettingsDep
) -> JSONResponse:
    owner = OwnerRef(OwnerKind(payload.owner_kind), payload.owner_id)
    result = await admin.adjust_credits(
        session,
        settings,
        owner,
        delta=payload.delta,
        note=payload.note.strip(),
        idempotency_key=payload.idempotency_key,
        actor=actor,
        expected_balance=payload.expected_balance,
    )
    await session.commit()
    _log.info(
        "admin.credit_adjustment",
        actor=actor,
        owner_kind=owner.kind,
        owner_id=owner.id,
        delta=payload.delta,
        replayed=result["replayed"],
    )
    return _json(result)


@router.put("/aliases/{kind}/{owner_id}")
async def set_alias(
    kind: Literal["device", "user"],
    owner_id: str,
    payload: AliasUpdate,
    actor: AdminDep,
    session: SessionDep,
) -> JSONResponse:
    result = await admin.rename(
        session, OwnerRef(OwnerKind(kind), owner_id), alias=payload.alias, actor=actor
    )
    await session.commit()
    _log.info("admin.alias_changed", actor=actor, owner_kind=kind, owner_id=owner_id)
    return _json(result)


@router.get("/labels")
async def device_labels(actor: AdminDep, session: SessionDep, device_ids: str = "") -> JSONResponse:
    ids = [item for item in device_ids.split(",") if item][:200]
    return _json({"labels": await admin.labels_for_devices(session, ids)})


@router.get("/tags")
async def list_tags(actor: AdminDep, session: SessionDep) -> JSONResponse:
    return _json({"tags": await admin.list_tags(session)})


@router.post("/tags", status_code=201)
async def add_tag(payload: TagCreate, actor: AdminDep, session: SessionDep) -> JSONResponse:
    owner = OwnerRef(OwnerKind(payload.owner_kind), payload.owner_id)
    note = payload.note.strip() if payload.note else None
    tag = await admin.add_tag(session, owner, label=payload.label, note=note, actor=actor)
    await session.commit()
    _log.info("admin.tag_added", actor=actor, owner_kind=owner.kind, owner_id=owner.id)
    return _json(tag, 201)


@router.delete("/tags/{tag_id}")
async def remove_tag(tag_id: str, actor: AdminDep, session: SessionDep) -> JSONResponse:
    await admin.remove_tag(session, tag_id, actor=actor)
    await session.commit()
    _log.info("admin.tag_removed", actor=actor, tag_id=tag_id)
    return _json({"deleted": tag_id})


# ------------------------------------------------------------------ templates
#
# plan/19. The catalogue the app downloads, edited here. Everything a template
# can say (`GET /templates/vocabulary`) is checked with the app's own rules
# before it is saved, so the page cannot publish something the app would
# refuse. Writes replace catalog.json under a generation check.


def _store(request: Request, container: ServicesDep) -> TemplateAdminStore:
    store = template_store(request, container)
    if store is None:
        raise AdminActionError(
            503, "Templates are not configured on this backend (PHOTOPILOT_TEMPLATES_BUCKET)."
        )
    return store


def _forget_cache(request: Request) -> None:
    """The app-facing catalogue re-reads straight away, not after its minute."""
    catalogue = getattr(request.app.state, "template_catalogue", None)
    if catalogue is not None:
        catalogue.invalidate()


def _previews(request: Request, store: TemplateAdminStore) -> PreviewLinks:
    existing = getattr(request.app.state, "template_previews", None)
    if existing is None:
        existing = PreviewLinks(store)
        request.app.state.template_previews = existing
    assert isinstance(existing, PreviewLinks)
    return existing


def _card_path(style: dict[str, Any]) -> str:
    """The picture the list shows for a template: its card, else its reference."""
    assets = style["assets"]
    return str((assets.get("card") or assets["reference"])["path"])


@router.get("/templates/vocabulary")
async def template_vocabulary(actor: AdminDep) -> JSONResponse:
    return _json(template_spec.vocabulary())


@router.get("/templates")
async def list_templates(
    request: Request, container: ServicesDep, actor: AdminDep, links: int = 3
) -> JSONResponse:
    """The shelf. Only the first `links` templates come with a preview link, so
    the list is on screen at once; the page asks for the rest with
    `POST /templates/links` while it shows a loader."""
    store = _store(request, container)
    manifest, generation = await template_admin.load(store)
    styles = template_admin.all_styles(manifest)
    first = styles[: max(0, min(links, 12))]
    urls = await _previews(request, store).links([_card_path(s) for s in first])

    def shown(style: dict[str, Any]) -> dict[str, Any]:
        copy_ = {**style, "assets": {**style["assets"]}}
        key = "card" if "card" in copy_["assets"] else "reference"
        if _card_path(style) in urls:
            copy_["assets"][key] = {**copy_["assets"][key], "url": urls[_card_path(style)]}
        return copy_

    categories = [
        {**c, "styles": [shown(s) for s in c.get("styles", [])]} for c in manifest["categories"]
    ]
    return _json(
        {
            "catalogueId": manifest.get("catalogueId", ""),
            "generatedAt": manifest.get("generatedAt", ""),
            "generation": generation,
            "categories": categories,
            "trending": template_admin.trending_ids(manifest),
            "changes": manifest.get("changes", []),
        }
    )


@router.put("/trending")
async def save_trending(
    payload: TrendingSave, request: Request, container: ServicesDep, actor: AdminDep
) -> JSONResponse:
    """Picks the templates of Home's Trending row, in order."""
    store = _store(request, container)
    generation = await template_admin.save_trending(
        store, payload.ids, expected_generation=payload.expected_generation, actor=actor
    )
    _forget_cache(request)
    _log.info("admin.trending_saved", actor=actor, count=len(payload.ids), generation=generation)
    return _json({"trending": payload.ids, "generation": generation})


@router.post("/templates/links")
async def template_links(
    payload: PictureLinks, request: Request, container: ServicesDep, actor: AdminDep
) -> JSONResponse:
    """Preview links for these picture paths (at most 40 a call; only paths under
    assets/). Remembered, so asking again is free."""
    store = _store(request, container)
    bad = [p for p in payload.paths if not is_safe_asset_path(p)]
    if bad:
        raise TemplateAdminError(422, "Only paths under assets/ can be previewed.", bad[:5])
    return _json({"links": await _previews(request, store).links(payload.paths)})


async def _run_signing(fn: Any, *args: Any) -> Any:
    import asyncio

    return await asyncio.to_thread(fn, *args)


@router.post("/templates/validate")
async def validate_template(payload: StyleValidate, actor: AdminDep) -> JSONResponse:
    style = payload.style
    problems = template_admin.style_problems(style)
    result: dict[str, Any] = {"ok": not problems, "problems": problems}
    template = style.get("template")
    if isinstance(template, dict) and not template_admin.template_shape_problems(template):
        result["requires"] = template_spec.capabilities_used_by(template)
        result["worstCasePromptLength"] = template_spec.worst_case_prompt_length(template)
        result["promptLimit"] = template_spec.MAX_PROMPT_LENGTH
    return _json(result)


@router.post("/templates/compose")
async def compose_preview(payload: ComposePreview, actor: AdminDep) -> JSONResponse:
    """The sentence the model would get for a filled-in form — the editor's
    live preview of what the vocabulary means."""
    problems = template_admin.template_shape_problems(payload.template)
    if problems:
        raise TemplateAdminError(
            422, "This template has problems the app would not accept.", problems
        )
    idea = payload.template["ideas"][0]
    text = template_spec.compose_text(
        idea["segments"], payload.values, payload.template.get("inputs")
    )
    return _json({"text": text, "length": len(text)})


@router.post("/templates/assets", status_code=201)
async def upload_template_picture(
    payload: PictureUpload, request: Request, container: ServicesDep, actor: AdminDep
) -> JSONResponse:
    store = _store(request, container)
    try:
        data = base64.b64decode(payload.content_base64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise TemplateAdminError(400, "The picture was not valid base64.") from exc
    assets = await template_admin.upload_picture(
        store, payload.filename, data, make_card=payload.make_card
    )
    _log.info("admin.template_picture", actor=actor, path=assets["reference"]["path"])
    preview = {k: dict(v) for k, v in assets.items()}

    def add_links() -> None:
        for picture in preview.values():
            picture["url"] = store.sign(picture["path"], timedelta(hours=1))

    await _run_signing(add_links)
    return _json(preview, 201)


@router.put("/templates/{style_id}")
async def save_template(
    style_id: str,
    payload: StyleSave,
    request: Request,
    container: ServicesDep,
    actor: AdminDep,
) -> JSONResponse:
    if payload.style.get("id") != style_id:
        raise TemplateAdminError(400, "The id in the address and in the template must match.")
    store = _store(request, container)
    saved, generation = await template_admin.save_style(
        store,
        payload.style,
        expected_generation=payload.expected_generation,
        actor=actor,
        position=payload.position,
        category_id=payload.category_id,
    )
    _forget_cache(request)
    _log.info("admin.template_saved", actor=actor, template=style_id, generation=generation)
    return _json({"style": saved, "generation": generation})


@router.delete("/templates/{style_id}")
async def delete_template(
    style_id: str,
    expected_generation: int,
    request: Request,
    container: ServicesDep,
    actor: AdminDep,
) -> JSONResponse:
    store = _store(request, container)
    generation = await template_admin.delete_style(
        store, style_id, expected_generation=expected_generation, actor=actor
    )
    _forget_cache(request)
    _log.info("admin.template_deleted", actor=actor, template=style_id, generation=generation)
    return _json({"deleted": style_id, "generation": generation})


@router.put("/templates-order")
async def reorder_templates(
    payload: StyleOrder, request: Request, container: ServicesDep, actor: AdminDep
) -> JSONResponse:
    store = _store(request, container)
    generation = await template_admin.reorder(
        store,
        payload.category_id,
        payload.ids,
        expected_generation=payload.expected_generation,
        actor=actor,
    )
    _forget_cache(request)
    _log.info("admin.templates_reordered", actor=actor, generation=generation)
    return _json({"generation": generation})


@router.put("/categories/{category_id}")
async def save_category(
    category_id: str,
    payload: CategorySave,
    request: Request,
    container: ServicesDep,
    actor: AdminDep,
) -> JSONResponse:
    if payload.category.get("id") != category_id:
        raise TemplateAdminError(400, "The id in the address and in the category must match.")
    store = _store(request, container)
    saved, generation = await template_admin.save_category(
        store,
        payload.category,
        expected_generation=payload.expected_generation,
        actor=actor,
        position=payload.position,
    )
    _forget_cache(request)
    _log.info("admin.category_saved", actor=actor, category=category_id, generation=generation)
    return _json({"category": saved, "generation": generation})


@router.delete("/categories/{category_id}")
async def delete_category(
    category_id: str,
    expected_generation: int,
    request: Request,
    container: ServicesDep,
    actor: AdminDep,
) -> JSONResponse:
    store = _store(request, container)
    generation = await template_admin.delete_category(
        store, category_id, expected_generation=expected_generation, actor=actor
    )
    _forget_cache(request)
    _log.info("admin.category_deleted", actor=actor, category=category_id, generation=generation)
    return _json({"deleted": category_id, "generation": generation})


@router.put("/categories-order")
async def reorder_categories(
    payload: CategoryOrder, request: Request, container: ServicesDep, actor: AdminDep
) -> JSONResponse:
    store = _store(request, container)
    generation = await template_admin.reorder_categories(
        store, payload.ids, expected_generation=payload.expected_generation, actor=actor
    )
    _forget_cache(request)
    return _json({"generation": generation})


def install(app: FastAPI, settings: Settings) -> None:
    if settings.admin_api_token is None:
        return

    @app.exception_handler(AdminActionError)
    async def _admin_error(request: Request, exc: Exception) -> JSONResponse:
        assert isinstance(exc, AdminActionError)
        return _json({"error": exc.message}, exc.status_code)

    @app.exception_handler(TemplateAdminError)
    async def _template_error(request: Request, exc: Exception) -> JSONResponse:
        assert isinstance(exc, TemplateAdminError)
        body: dict[str, Any] = {"error": exc.message}
        if exc.problems:
            body["problems"] = exc.problems
        return _json(body, exc.status_code)

    @app.exception_handler(StoreForbiddenError)
    async def _store_forbidden(request: Request, exc: Exception) -> JSONResponse:
        return _json(
            {
                "error": "The backend can read the templates bucket but not change it. "
                "Give its service account Storage Object Admin on the bucket."
            },
            503,
        )

    @app.middleware("http")
    async def _environment_header(request: Request, call_next: RequestResponseEndpoint) -> Response:
        response = await call_next(request)
        if request.url.path.startswith(router.prefix):
            response.headers["X-PhotoPilot-Environment"] = settings.env
        return response

    app.include_router(router)
