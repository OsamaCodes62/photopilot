"""Bounded, asynchronous MongoDB generation projection.

Mongo is never on the edit request's critical path: ``emit`` only performs a
non-blocking queue write. Network failures drop a bounded batch and are logged;
Postgres remains authoritative and an observability outage never changes a
generation result or credit decision.
"""

from __future__ import annotations

import asyncio
from contextlib import suppress
from datetime import timedelta
from typing import Any

from pymongo import ASCENDING, DESCENDING, AsyncMongoClient, IndexModel, ReplaceOne
from pymongo.server_api import ServerApi

from app.config import Settings
from app.logging import get_logger
from app.observability.events import GenerationEvent, OperationalEventSink


class NoopOperationalEventSink:
    async def start(self) -> None:
        return None

    async def emit(self, event: GenerationEvent) -> None:
        del event

    async def close(self) -> None:
        return None


class MongoGenerationSink:
    def __init__(self, settings: Settings) -> None:
        assert settings.mongodb_uri is not None
        self._environment = settings.env
        self._retention_days = settings.mongodb_retention_days
        self._batch_size = settings.mongodb_batch_size
        self._queue: asyncio.Queue[GenerationEvent | None] = asyncio.Queue(
            maxsize=settings.mongodb_queue_size
        )
        self._client: AsyncMongoClient[dict[str, Any]] = AsyncMongoClient(
            settings.mongodb_uri.get_secret_value(),
            server_api=ServerApi("1", strict=True, deprecation_errors=True),
            serverSelectionTimeoutMS=5_000,
            maxPoolSize=10,
        )
        self._collection = self._client[settings.mongodb_database][
            settings.mongodb_generations_collection
        ]
        self._worker: asyncio.Task[None] | None = None

    async def start(self) -> None:
        if self._worker is None:
            self._worker = asyncio.create_task(self._run(), name="mongo-generation-sink")

    async def emit(self, event: GenerationEvent) -> None:
        if self._worker is None:
            return
        try:
            self._queue.put_nowait(event)
        except asyncio.QueueFull:
            get_logger().warning(
                "observability.mongo_queue_full",
                edit_id=event.edit_id,
                environment=self._environment,
            )

    async def close(self) -> None:
        worker = self._worker
        if worker is None:
            await self._client.close()
            return
        with suppress(asyncio.QueueFull):
            self._queue.put_nowait(None)
        try:
            await asyncio.wait_for(worker, timeout=5.0)
        except TimeoutError:
            worker.cancel()
            with suppress(asyncio.CancelledError):
                await worker
        finally:
            self._worker = None
            await self._client.close()

    async def _run(self) -> None:
        indexes_ready = False
        while True:
            first = await self._queue.get()
            if first is None:
                self._queue.task_done()
                break
            batch = [first]
            should_stop = False
            while len(batch) < self._batch_size:
                try:
                    item = self._queue.get_nowait()
                except asyncio.QueueEmpty:
                    break
                if item is None:
                    self._queue.task_done()
                    should_stop = True
                    break
                batch.append(item)

            try:
                if not indexes_ready:
                    await self._ensure_indexes()
                    indexes_ready = True
                operations = []
                for event in batch:
                    document = event.document()
                    document["expires_at"] = event.created_at + timedelta(days=self._retention_days)
                    operations.append(ReplaceOne({"_id": event.edit_id}, document, upsert=True))
                await self._collection.bulk_write(operations, ordered=False)
            except Exception as exc:  # Mongo failure must remain fail-open.
                get_logger().warning(
                    "observability.mongo_write_failed",
                    error=type(exc).__name__,
                    batch_size=len(batch),
                    environment=self._environment,
                )
            finally:
                for _ in batch:
                    self._queue.task_done()
            if should_stop:
                break

    async def _ensure_indexes(self) -> None:
        await self._collection.create_indexes(
            [
                IndexModel([("created_at", DESCENDING)], name="created_at_desc"),
                IndexModel(
                    [("status", ASCENDING), ("created_at", DESCENDING)],
                    name="status_created_at",
                ),
                IndexModel(
                    [
                        ("provider", ASCENDING),
                        ("provider_model", ASCENDING),
                        ("created_at", DESCENDING),
                    ],
                    name="provider_model_created_at",
                ),
                IndexModel(
                    [("account_id", ASCENDING), ("created_at", DESCENDING)],
                    name="account_created_at",
                ),
                IndexModel([("request_id", ASCENDING)], name="request_id"),
                IndexModel(
                    [("expires_at", ASCENDING)],
                    name="expires_at_ttl",
                    expireAfterSeconds=0,
                ),
            ]
        )


def build_event_sink(settings: Settings) -> OperationalEventSink:
    if settings.mongodb_uri is None:
        return NoopOperationalEventSink()
    return MongoGenerationSink(settings)
