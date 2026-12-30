"""Fail-open operational projections for the private dashboard."""

from app.observability.events import GenerationEvent, OperationalEventSink
from app.observability.mongo import MongoGenerationSink, NoopOperationalEventSink, build_event_sink

__all__ = [
    "GenerationEvent",
    "MongoGenerationSink",
    "NoopOperationalEventSink",
    "OperationalEventSink",
    "build_event_sink",
]
