from __future__ import annotations

from datetime import UTC, datetime

from app.config import Settings
from app.db.models import Edit, EditStatusValue
from app.observability.events import GenerationEvent


def _edit() -> Edit:
    now = datetime.now(UTC)
    return Edit(
        id="edit_1",
        device_id="device_private_1234",
        project_id="project_1",
        source_version_id="version_1",
        idempotency_key="idem_1",
        status=EditStatusValue.FAILED,
        stage=1,
        user_intent="private user prompt",
        mask_json={"private": "mask"},
        aspect_ratio="4:3",
        image_size="1K",
        quality="standard",
        credit_cost=1,
        credit_debited=True,
        credit_refunded=True,
        provider="gemini",
        provider_model="image-model",
        estimated_cost_usd=0.04,
        error_category="provider_timeout",
        created_at=now,
        updated_at=now,
        finished_at=now,
    )


def test_generation_projection_is_an_explicit_privacy_allow_list() -> None:
    document = GenerationEvent.from_edit(_edit(), environment="testing").document()

    assert document["account_id"] == "device_private_1234"
    assert document["status"] == "failed"
    assert "user_intent" not in document
    assert "mask_json" not in document
    assert "storage_key" not in document


def test_mongo_database_is_derived_from_runtime_environment() -> None:
    testing = Settings(env="ci", provider="mock")
    production = Settings(
        env="production",
        provider="gemini",
        gemini_api_key="test-key",
        jwt_signing_key="test-key",
        database_url="postgresql+asyncpg://user:pass@localhost/db",
        attest_enforce=True,
    )

    assert testing.mongodb_database == "photopilot_testing"
    assert production.mongodb_database == "photopilot_production"
