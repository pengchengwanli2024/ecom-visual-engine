"""Optional OpenTelemetry tracing shared by API and Worker."""

from __future__ import annotations

from fastapi import FastAPI

from app.config import get_settings

settings = get_settings()
_provider = None


def configure_telemetry(
    service_name: str,
    *,
    fastapi_app: FastAPI | None = None,
) -> None:
    global _provider
    if _provider is not None or not settings.otel_exporter_otlp_endpoint.strip():
        return

    from opentelemetry import trace
    from opentelemetry.exporter.otlp.proto.http.trace_exporter import (
        OTLPSpanExporter,
    )
    from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
    from opentelemetry.instrumentation.httpx import HTTPXClientInstrumentor
    from opentelemetry.sdk.resources import Resource
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor

    resource = Resource.create(
        {
            "service.name": service_name,
            "service.version": "0.1.0",
            "deployment.environment": settings.app_env,
        }
    )
    provider = TracerProvider(resource=resource)
    provider.add_span_processor(
        BatchSpanProcessor(
            OTLPSpanExporter(
                endpoint=settings.otel_exporter_otlp_endpoint.rstrip("/")
                + "/v1/traces"
            )
        )
    )
    trace.set_tracer_provider(provider)
    HTTPXClientInstrumentor().instrument()
    if fastapi_app is not None:
        FastAPIInstrumentor.instrument_app(
            fastapi_app,
            excluded_urls="api/health,api/ready,api/metrics",
        )
    _provider = provider


def shutdown_telemetry() -> None:
    global _provider
    if _provider is not None:
        _provider.force_flush(timeout_millis=3000)
        _provider.shutdown()
        _provider = None
