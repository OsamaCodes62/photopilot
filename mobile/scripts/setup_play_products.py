#!/usr/bin/env python3
"""Create PhotoPilot Google Play products with the Android Publisher API.

Requires:
  mobile/credentials/google-play-service-account.json

The service account must have Play Console app access for PhotoPilot, including
store-presence/product permissions. The script is idempotent where Google Play
allows it: existing products are reported and skipped.
"""

from __future__ import annotations

import argparse
import base64
import json
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any


PACKAGE_NAME = "com.example.photopilot"
API = "https://androidpublisher.googleapis.com/androidpublisher/v3"
SCOPE = "https://www.googleapis.com/auth/androidpublisher"
REGIONS_VERSION = "2022/02"

SUBSCRIPTIONS = [
    {
        "product_id": "photopilot_pro_quarterly",
        "base_plan_id": "quarterly",
        "title": "PhotoPilot Pro Quarterly",
        "description": "PhotoPilot Pro with quarterly credits.",
        "billing_period": "P3M",
        "usd": "20.99",
    },
    {
        "product_id": "photopilot_pro_yearly",
        "base_plan_id": "yearly",
        "title": "PhotoPilot Pro Yearly",
        "description": "PhotoPilot Pro with yearly credits.",
        "billing_period": "P1Y",
        "usd": "71.99",
    },
]

ONE_TIME_PRODUCTS = [
    {
        "sku": "photopilot_credits_5",
        "title": "PhotoPilot 50 Credits",
        "description": "Adds 50 PhotoPilot credits.",
        "usd_micros": "1990000",
    },
    {
        "sku": "photopilot_credits_20",
        "title": "PhotoPilot 200 Credits",
        "description": "Adds 200 PhotoPilot credits.",
        "usd_micros": "5990000",
    },
]


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def money(value: str) -> dict[str, Any]:
    units, _, cents = value.partition(".")
    nanos = int((cents + "000000000")[:9])
    return {"currencyCode": "USD", "units": units, "nanos": nanos}


def eur_money(value: str) -> dict[str, Any]:
    units, _, cents = value.partition(".")
    nanos = int((cents + "000000000")[:9])
    return {"currencyCode": "EUR", "units": units, "nanos": nanos}


class PlayApi:
    def __init__(self, key_path: Path) -> None:
        self.token = self._mint_token(key_path)

    def _mint_token(self, key_path: Path) -> str:
        cred = json.loads(key_path.read_text())
        now = int(time.time())
        header = {"alg": "RS256", "typ": "JWT"}
        payload = {
            "iss": cred["client_email"],
            "scope": SCOPE,
            "aud": "https://oauth2.googleapis.com/token",
            "iat": now,
            "exp": now + 3600,
        }
        signing_input = ".".join(
            [
                b64url(json.dumps(header, separators=(",", ":")).encode()),
                b64url(json.dumps(payload, separators=(",", ":")).encode()),
            ]
        )
        with tempfile.NamedTemporaryFile("w", delete=False) as key_file:
            key_file.write(cred["private_key"])
            private_key_path = key_file.name
        signature = subprocess.check_output(
            ["openssl", "dgst", "-sha256", "-sign", private_key_path],
            input=signing_input.encode(),
        )
        assertion = f"{signing_input}.{b64url(signature)}"
        body = urllib.parse.urlencode(
            {
                "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
                "assertion": assertion,
            }
        ).encode()
        response = self.request(
            "POST",
            "https://oauth2.googleapis.com/token",
            body=body,
            auth=False,
            content_type="application/x-www-form-urlencoded",
        )
        return str(response["access_token"])

    def request(
        self,
        method: str,
        url: str,
        *,
        body: bytes | None = None,
        auth: bool = True,
        content_type: str = "application/json",
    ) -> dict[str, Any]:
        headers = {"Content-Type": content_type}
        if auth:
            headers["Authorization"] = f"Bearer {self.token}"
        req = urllib.request.Request(url, data=body, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=30) as response:
                raw = response.read().decode()
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode()
            raise RuntimeError(f"{method} {url} failed with {exc.code}: {detail}") from exc

    def get_json(self, path: str) -> dict[str, Any]:
        return self.request("GET", f"{API}{path}")

    def post_json(self, path: str, payload: dict[str, Any]) -> dict[str, Any]:
        return self.request("POST", f"{API}{path}", body=json.dumps(payload).encode())


def create_subscription(api: PlayApi, spec: dict[str, str]) -> None:
    product_id = spec["product_id"]
    get_path = f"/applications/{PACKAGE_NAME}/subscriptions/{product_id}"
    try:
        existing = api.get_json(get_path)
        print(f"subscription exists: {product_id}")
        base_plans = {plan.get("basePlanId"): plan for plan in existing.get("basePlans", [])}
        if base_plans.get(spec["base_plan_id"], {}).get("state") != "ACTIVE":
            activate_base_plan(api, product_id, spec["base_plan_id"])
        return
    except RuntimeError as exc:
        if "404" not in str(exc):
            raise

    payload = {
        "packageName": PACKAGE_NAME,
        "productId": product_id,
        "listings": [
            {
                "languageCode": "en-US",
                "title": spec["title"],
                "description": spec["description"],
                "benefits": [
                    "AI photo editing credits",
                    "Exports without the PhotoPilot watermark",
                ],
            }
        ],
        "basePlans": [
            {
                "basePlanId": spec["base_plan_id"],
                "regionalConfigs": [
                    {
                        "regionCode": "US",
                        "newSubscriberAvailability": True,
                        "price": money(spec["usd"]),
                    }
                ],
                "otherRegionsConfig": {
                    "usdPrice": money(spec["usd"]),
                    "eurPrice": eur_money(spec["usd"]),
                    "newSubscriberAvailability": True,
                },
                "autoRenewingBasePlanType": {
                    "billingPeriodDuration": spec["billing_period"],
                    "gracePeriodDuration": "P7D",
                    "resubscribeState": "RESUBSCRIBE_STATE_ACTIVE",
                    "prorationMode": "SUBSCRIPTION_PRORATION_MODE_CHARGE_ON_NEXT_BILLING_DATE",
                },
            }
        ],
    }
    query = urllib.parse.urlencode(
        {
            "productId": product_id,
            "regionsVersion.version": REGIONS_VERSION,
        }
    )
    api.post_json(f"/applications/{PACKAGE_NAME}/subscriptions?{query}", payload)
    print(f"created subscription: {product_id}")
    activate_base_plan(api, product_id, spec["base_plan_id"])


def activate_base_plan(api: PlayApi, product_id: str, base_plan_id: str) -> None:
    api.post_json(
        f"/applications/{PACKAGE_NAME}/subscriptions/{product_id}/basePlans/{base_plan_id}:activate",
        {},
    )
    print(f"activated base plan: {product_id}/{base_plan_id}")


def create_one_time_product(api: PlayApi, spec: dict[str, str]) -> None:
    sku = spec["sku"]
    try:
        existing = api.get_json(f"/applications/{PACKAGE_NAME}/oneTimeProducts/{sku}")
        print(f"one-time product exists: {sku}")
        options = {
            option.get("purchaseOptionId"): option
            for option in existing.get("purchaseOptions", [])
        }
        if options.get("buy", {}).get("state") != "ACTIVE":
            activate_purchase_option(api, sku, "buy")
        return
    except RuntimeError as exc:
        if "404" not in str(exc):
            raise
    payload = {
        "packageName": PACKAGE_NAME,
        "productId": sku,
        "listings": [
            {
                "languageCode": "en-US",
                "title": spec["title"],
                "description": spec["description"],
            }
        ],
        "taxAndComplianceSettings": {
            "isTokenizedDigitalAsset": False,
        },
        "purchaseOptions": [
            {
                "purchaseOptionId": "buy",
                "regionalPricingAndAvailabilityConfigs": [
                    {
                        "regionCode": "US",
                        "availability": "AVAILABLE",
                        "price": micros_to_money(spec["usd_micros"], "USD"),
                    }
                ],
                "newRegionsConfig": {
                    "usdPrice": micros_to_money(spec["usd_micros"], "USD"),
                    "eurPrice": micros_to_money(spec["usd_micros"], "EUR"),
                    "availability": "AVAILABLE",
                },
                "buyOption": {
                    "legacyCompatible": True,
                    "multiQuantityEnabled": False,
                },
                "taxAndComplianceSettings": {},
            }
        ],
    }
    query = urllib.parse.urlencode(
        {
            "allowMissing": "true",
            "regionsVersion.version": REGIONS_VERSION,
            "updateMask": "listings,taxAndComplianceSettings,purchaseOptions",
        }
    )
    api.request(
        "PATCH",
        f"{API}/applications/{PACKAGE_NAME}/onetimeproducts/{sku}?{query}",
        body=json.dumps(payload).encode(),
    )
    print(f"created one-time product: {sku}")
    activate_purchase_option(api, sku, "buy")


def micros_to_money(micros: str, currency: str) -> dict[str, Any]:
    value = int(micros)
    units = value // 1_000_000
    nanos = (value % 1_000_000) * 1_000
    return {"currencyCode": currency, "units": str(units), "nanos": nanos}


def activate_purchase_option(api: PlayApi, product_id: str, purchase_option_id: str) -> None:
    api.post_json(
        f"/applications/{PACKAGE_NAME}/oneTimeProducts/{product_id}/purchaseOptions:batchUpdateStates",
        {
            "requests": [
                {
                    "activatePurchaseOptionRequest": {
                        "packageName": PACKAGE_NAME,
                        "productId": product_id,
                        "purchaseOptionId": purchase_option_id,
                    }
                }
            ]
        },
    )
    print(f"activated purchase option: {product_id}/{purchase_option_id}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--credentials",
        default="credentials/google-play-service-account.json",
        help="Path relative to mobile/ or absolute path to the service account JSON.",
    )
    args = parser.parse_args()
    key_path = Path(args.credentials)
    if not key_path.is_absolute():
        key_path = Path(__file__).resolve().parents[1] / key_path
    if not key_path.exists():
        raise SystemExit(f"Missing credentials: {key_path}")

    api = PlayApi(key_path)
    print("authenticated with Google Play")

    for spec in SUBSCRIPTIONS:
        create_subscription(api, spec)
    for spec in ONE_TIME_PRODUCTS:
        create_one_time_product(api, spec)


if __name__ == "__main__":
    main()
