"""Server-side receipt reconciliation after purchases and restores."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException

from app.deps import DeviceDep, ServicesDep, SessionDep, UserDep
from app.services import purchases

router = APIRouter(prefix="/v1/purchases", tags=["purchases"])


@router.get("/config")
async def config(device_id: DeviceDep, container: ServicesDep) -> dict[str, bool | list[str]]:
    settings = container.settings
    return {
        "ready": settings.revenuecat_server_api_key is not None,
        #: Order is the order the paywall renders them in: packs first, then
        #: subscriptions shortest-to-longest. The client no longer infers
        #: *kind* from position in this list (it reads the product id), so
        #: reordering here is a presentation change and nothing more.
        "products": [
            settings.revenuecat_credit_pack_5_id,
            settings.revenuecat_credit_pack_20_id,
            settings.revenuecat_pro_weekly_id,
            settings.revenuecat_pro_monthly_id,
            settings.revenuecat_pro_quarterly_id,
            settings.revenuecat_pro_yearly_id,
        ],
    }


@router.post("/sync")
async def sync(
    user_id: UserDep, session: SessionDep, container: ServicesDep
) -> dict[str, int | bool]:
    """Accounts spec decisions #3(e)/#9: this is the one endpoint that turns a
    store receipt into credits, so it is the one endpoint that must be
    unreachable while anonymous. `UserDep` enforces that server-side — a
    modified or bypassed client presenting a device token here gets 401, not
    a resolvable (but wrong) balance.
    """
    try:
        balance, subscribed = await purchases.sync_purchases(session, user_id, container.settings)
        await session.commit()
    except ValueError as exc:
        raise HTTPException(503, "Store purchases are not configured") from exc
    return {"credits": balance, "subscribed": subscribed}
