#!/usr/bin/env python3
"""Create PhotoPilot's App Store app and products in RevenueCat.

Idempotent: creates the RevenueCat App Store app for the iOS bundle id, the
same five product ids Google Play uses (iOS ids have no base-plan suffix),
and attaches the subscriptions to the `photopilot_pro` entitlement. Wiring the
products into the default offering is setup_revenuecat_offering.py's job.

The products only become purchasable once App Store Connect has products with
exactly these ids (see docs/PLAY-BILLING.md, "App Store products").

Uses the same RevenueCat v2 key as setup_revenuecat_offering.py.
"""

from __future__ import annotations

import argparse

from setup_revenuecat_offering import PROJECT_ID, RevenueCatApi, api_key_from_args

BUNDLE_ID = "com.example.photopilot"
APP_NAME = "PhotoPilot (App Store)"
ENTITLEMENT_LOOKUP_KEY = "photopilot_pro"

PRODUCTS = [
    {"store_identifier": "photopilot_pro_monthly", "type": "subscription", "display_name": "Pro Monthly"},
    {"store_identifier": "photopilot_pro_quarterly", "type": "subscription", "display_name": "Pro Quarterly"},
    {"store_identifier": "photopilot_pro_yearly", "type": "subscription", "display_name": "Pro Yearly"},
    {"store_identifier": "photopilot_credits_5", "type": "consumable", "display_name": "50 Credits"},
    {"store_identifier": "photopilot_credits_20", "type": "consumable", "display_name": "200 Credits"},
]


def ensure_app(api: RevenueCatApi) -> str:
    for app in api.get_list(f"/projects/{PROJECT_ID}/apps"):
        if app.get("type") == "app_store" and (app.get("app_store") or {}).get("bundle_id") == BUNDLE_ID:
            print(f"app already exists: {app['id']}")
            return str(app["id"])
    created = api.post_json(
        f"/projects/{PROJECT_ID}/apps",
        {"name": APP_NAME, "type": "app_store", "app_store": {"bundle_id": BUNDLE_ID}},
    )
    app_id = str((created or {}).get("id", "dry-run:app"))
    print(f"created app: {app_id}")
    return app_id


def ensure_products(api: RevenueCatApi, app_id: str) -> dict[str, str]:
    existing = {
        str(p["store_identifier"]): str(p["id"])
        for p in api.get_list(f"/projects/{PROJECT_ID}/products", params={"app_id": app_id})
        if p.get("app_id") == app_id
    }
    ids: dict[str, str] = {}
    for spec in PRODUCTS:
        sid = spec["store_identifier"]
        if sid in existing:
            ids[sid] = existing[sid]
            print(f"product already exists: {sid}")
            continue
        created = api.post_json(f"/projects/{PROJECT_ID}/products", {"app_id": app_id, **spec})
        ids[sid] = str((created or {}).get("id", f"dry-run:{sid}"))
        print(f"created product: {sid}")
    return ids


def ensure_entitlement(api: RevenueCatApi, product_ids: dict[str, str]) -> None:
    entitlements = api.get_list(
        f"/projects/{PROJECT_ID}/entitlements", params={"expand": "items.product"}
    )
    entitlement = next((e for e in entitlements if e.get("lookup_key") == ENTITLEMENT_LOOKUP_KEY), None)
    if entitlement is None:
        raise RuntimeError(f"RevenueCat entitlement not found: {ENTITLEMENT_LOOKUP_KEY}")
    attached = {
        str((item.get("product") or item).get("id"))
        for item in (entitlement.get("products") or {}).get("items", [])
    }
    wanted = [
        product_ids[s["store_identifier"]]
        for s in PRODUCTS
        if s["type"] == "subscription" and product_ids[s["store_identifier"]] not in attached
    ]
    if not wanted:
        print("entitlement already has the App Store subscriptions")
        return
    api.post_json(
        f"/projects/{PROJECT_ID}/entitlements/{entitlement['id']}/actions/attach_products",
        {"product_ids": wanted},
    )
    print(f"attached {len(wanted)} App Store subscriptions to {ENTITLEMENT_LOOKUP_KEY}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--api-key-stdin", action="store_true")
    args = parser.parse_args()
    api = RevenueCatApi(api_key_from_args(args), args.dry_run)

    app_id = ensure_app(api)
    product_ids = ensure_products(api, app_id)
    ensure_entitlement(api, product_ids)
    print("RevenueCat App Store app, products and entitlement are set up.")


if __name__ == "__main__":
    main()
