#!/usr/bin/env python3
"""Wire PhotoPilot's RevenueCat default offering to Google Play and App Store products.

Each package carries one product per store: the Play subscription
(`<id>:<basePlan>`) and, once setup_revenuecat_app_store.py has created it, the
App Store subscription with the bare id.

Requires a RevenueCat v2 secret API key with project configuration read/write
permissions for offerings, packages, and products. Pass it in
REVENUECAT_API_KEY, store it in mobile/.env.local, or use --api-key-stdin.
"""

from __future__ import annotations

import argparse
import getpass
import json
import os
from pathlib import Path
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any


API = "https://api.revenuecat.com/v2"
PROJECT_ID = "f3a08a20"
OFFERING_LOOKUP_KEY = "default"

DESIRED_PACKAGES = [
    {
        "lookup_key": "$rc_monthly",
        "display_name": "Monthly",
        "position": 1,
        "store_identifier": "photopilot_pro_monthly:monthly",
        "app_store_identifier": "photopilot_pro_monthly",
    },
    {
        "lookup_key": "quarterly",
        "display_name": "Quarterly",
        "position": 2,
        "store_identifier": "photopilot_pro_quarterly:quarterly",
        "app_store_identifier": "photopilot_pro_quarterly",
    },
    {
        "lookup_key": "$rc_annual",
        "display_name": "Yearly",
        "position": 3,
        "store_identifier": "photopilot_pro_yearly:yearly",
        "app_store_identifier": "photopilot_pro_yearly",
    },
]

DELETE_PACKAGE_LOOKUP_KEYS = {"$rc_lifetime", "lifetime"}


class RevenueCatApi:
    def __init__(self, api_key: str, dry_run: bool) -> None:
        self.api_key = api_key
        self.dry_run = dry_run

    def request(
        self,
        method: str,
        path_or_url: str,
        *,
        payload: dict[str, Any] | None = None,
        ok_404: bool = False,
    ) -> dict[str, Any] | None:
        url = path_or_url if path_or_url.startswith("http") else f"{API}{path_or_url}"
        body = json.dumps(payload).encode() if payload is not None else None
        if self.dry_run and method != "GET":
            print(f"dry-run: {method} {url} {json.dumps(payload or {}, sort_keys=True)}")
            return {}
        req = urllib.request.Request(
            url,
            data=body,
            method=method,
            headers={
                "Authorization": f"Bearer {self.api_key}",
                "Content-Type": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=30) as response:
                raw = response.read().decode()
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode()
            if ok_404 and exc.code == 404:
                return None
            raise RuntimeError(f"{method} {url} failed with {exc.code}: {detail}") from exc

    def get_list(self, path: str, *, params: dict[str, str] | None = None) -> list[dict[str, Any]]:
        params = dict(params or {})
        params.setdefault("limit", "100")
        items: list[dict[str, Any]] = []
        next_path: str | None = f"{path}?{urllib.parse.urlencode(params)}"
        while next_path:
            data = self.request("GET", next_path)
            if not data:
                break
            items.extend(data.get("items", []))
            next_page = data.get("next_page")
            next_path = str(next_page) if next_page else None
        return items

    def post_json(self, path: str, payload: dict[str, Any]) -> dict[str, Any] | None:
        return self.request("POST", path, payload=payload)

    def delete(self, path: str) -> dict[str, Any] | None:
        return self.request("DELETE", path)


def find_offering(api: RevenueCatApi) -> dict[str, Any]:
    offerings = api.get_list(
        f"/projects/{PROJECT_ID}/offerings",
        params={"expand": "items.package.product"},
    )
    for offering in offerings:
        if offering.get("lookup_key") == OFFERING_LOOKUP_KEY:
            return offering
    raise RuntimeError(f"RevenueCat offering not found: {OFFERING_LOOKUP_KEY}")


def find_products(api: RevenueCatApi) -> dict[str, dict[str, Any]]:
    """Play products keyed by store identifier, App Store ones as `app_store:<id>`
    (the credit packs share bare ids across stores, so the store is part of the key)."""
    apps = {str(app["id"]): app.get("type") for app in api.get_list(f"/projects/{PROJECT_ID}/apps")}
    products = api.get_list(f"/projects/{PROJECT_ID}/products")
    by_store_identifier: dict[str, dict[str, Any]] = {}
    for product in products:
        if not product.get("store_identifier"):
            continue
        app_type = apps.get(str(product.get("app_id")))
        if app_type == "play_store":
            by_store_identifier[str(product["store_identifier"])] = product
        elif app_type == "app_store":
            by_store_identifier[f"app_store:{product['store_identifier']}"] = product
    missing = [
        spec["store_identifier"]
        for spec in DESIRED_PACKAGES
        if spec["store_identifier"] not in by_store_identifier
    ]
    if missing:
        raise RuntimeError(
            "RevenueCat products are not imported yet: " + ", ".join(missing)
        )
    return by_store_identifier


def package_products(package: dict[str, Any]) -> list[dict[str, Any]]:
    raw_items = (package.get("products") or {}).get("items") or []
    products: list[dict[str, Any]] = []
    for item in raw_items:
        product = item.get("product")
        if isinstance(product, dict) and product.get("id"):
            products.append(product)
    return products


def create_package(api: RevenueCatApi, offering_id: str, spec: dict[str, Any]) -> dict[str, Any]:
    data = api.post_json(
        f"/projects/{PROJECT_ID}/offerings/{offering_id}/packages",
        {
            "lookup_key": spec["lookup_key"],
            "display_name": spec["display_name"],
            "position": spec["position"],
        },
    )
    print(f"created package: {spec['lookup_key']}")
    return data or {
        "id": f"dry-run:{spec['lookup_key']}",
        "lookup_key": spec["lookup_key"],
        "products": {"items": []},
    }


def ensure_package(
    api: RevenueCatApi,
    offering_id: str,
    packages_by_lookup: dict[str, dict[str, Any]],
    products_by_store_identifier: dict[str, dict[str, Any]],
    spec: dict[str, Any],
) -> None:
    package = packages_by_lookup.get(spec["lookup_key"])
    if not package:
        package = create_package(api, offering_id, spec)
    else:
        updates: dict[str, Any] = {}
        if package.get("display_name") != spec["display_name"]:
            updates["display_name"] = spec["display_name"]
        # Some RevenueCat list responses omit `position`; only rewrite it when
        # the API returned a concrete, different value.
        if package.get("position") is not None and package.get("position") != spec["position"]:
            updates["position"] = spec["position"]
        if updates:
            api.post_json(f"/projects/{PROJECT_ID}/packages/{package['id']}", updates)
            print(f"updated package: {spec['lookup_key']}")

    desired_products = [products_by_store_identifier[spec["store_identifier"]]]
    app_store_product = products_by_store_identifier.get(f"app_store:{spec['app_store_identifier']}")
    if app_store_product:
        desired_products.append(app_store_product)
    else:
        print(f"no App Store product yet for {spec['lookup_key']} (run setup_revenuecat_app_store.py)")
    desired_ids = {str(product["id"]) for product in desired_products}
    current_products = package_products(package)
    current_ids = {str(product["id"]) for product in current_products}
    old_ids = [product["id"] for product in current_products if str(product["id"]) not in desired_ids]
    missing = [product for product in desired_products if str(product["id"]) not in current_ids]

    if old_ids:
        api.post_json(
            f"/projects/{PROJECT_ID}/packages/{package['id']}/actions/detach_products",
            {"product_ids": old_ids},
        )
        print(f"detached old products from {spec['lookup_key']}: {', '.join(old_ids)}")

    if missing:
        api.post_json(
            f"/projects/{PROJECT_ID}/packages/{package['id']}/actions/attach_products",
            {
                "products": [
                    {"product_id": product["id"], "eligibility_criteria": "all"}
                    for product in missing
                ]
            },
        )
        names = ", ".join(str(product.get("store_identifier")) for product in missing)
        print(f"attached {names} to {spec['lookup_key']}")
    else:
        print(f"package already correct: {spec['lookup_key']}")


def delete_old_packages(api: RevenueCatApi, packages_by_lookup: dict[str, dict[str, Any]]) -> None:
    for lookup_key in sorted(DELETE_PACKAGE_LOOKUP_KEYS):
        package = packages_by_lookup.get(lookup_key)
        if not package:
            continue
        api.delete(f"/projects/{PROJECT_ID}/packages/{package['id']}")
        print(f"deleted package: {lookup_key}")


def load_local_env() -> None:
    """Load simple KEY=VALUE entries from the ignored mobile/.env.local file."""
    env_path = Path(__file__).resolve().parents[1] / ".env.local"
    if not env_path.exists():
        return
    for raw_line in env_path.read_text().splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, value = line.split("=", 1)
        name = name.strip()
        value = value.strip().strip('"').strip("'")
        if name and value and name not in os.environ:
            os.environ[name] = value


def api_key_from_args(args: argparse.Namespace) -> str:
    load_local_env()
    if args.api_key_stdin:
        return sys.stdin.readline().strip()
    if os.environ.get("REVENUECAT_API_KEY"):
        return os.environ["REVENUECAT_API_KEY"].strip()
    return getpass.getpass("RevenueCat v2 secret API key: ").strip()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--api-key-stdin", action="store_true")
    args = parser.parse_args()

    api_key = api_key_from_args(args)
    if not api_key:
        raise SystemExit("RevenueCat API key is required.")

    api = RevenueCatApi(api_key, args.dry_run)
    offering = find_offering(api)
    products_by_store_identifier = find_products(api)
    packages = api.get_list(
        f"/projects/{PROJECT_ID}/offerings/{offering['id']}/packages",
        params={"expand": "items.product"},
    )
    packages_by_lookup = {str(package.get("lookup_key")): package for package in packages}

    for spec in DESIRED_PACKAGES:
        ensure_package(
            api,
            str(offering["id"]),
            packages_by_lookup,
            products_by_store_identifier,
            spec,
        )

    # Refresh before deleting, because the run may have created packages.
    packages = api.get_list(
        f"/projects/{PROJECT_ID}/offerings/{offering['id']}/packages",
        params={"expand": "items.product"},
    )
    packages_by_lookup = {str(package.get("lookup_key")): package for package in packages}
    delete_old_packages(api, packages_by_lookup)
    print("RevenueCat default offering is wired to Google Play and App Store products.")


if __name__ == "__main__":
    main()
