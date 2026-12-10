"""Optional OpenTelemetry tracing shared by API and Worker."""

from __future__ import annotations

from fastapi import FastAPI
from starlette.datastructures import URL

from app.config import get_settings
from app.request_logging import diagnostic_target, protect_request_logs

settings = get_settings()
_provider = None


def _traces_endpoint(raw: str) -> str:
    cleaned = raw.strip().rstrip("/")
    if cleaned.endswith("/v1/traces"):
        return cleaned
    return f"{cleaned}/v1/traces"


def _trace_server_path(span, scope) -> None:
    if scope.get("query_string"):
        span.set_attribute("http.url", diagnostic_target(URL(scope=scope)))
        span.set_attribute("url.query", "")


def _trace_client_path(span, request) -> None:
    target = diagnostic_target(request.url)
    span.set_attribute("http.url", target)
    span.set_attribute("url.full", target)


async def _trace_async_client_path(span, request) -> None:
    _trace_client_path(span, request)


def configure_telemetry(
    service_name: str,
    *,
    fastapi_app: FastAPI | None = None,
) -> None:
    global _provider
    protect_request_logs()
    current = get_settings()
    raw_endpoint = current.otel_exporter_otlp_endpoint.strip()
    if _provider is not None or not raw_endpoint:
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
            "deployment.environment": current.app_env,
        }
    )
    provider = TracerProvider(resource=resource)
    provider.add_span_processor(
        BatchSpanProcessor(
            OTLPSpanExporter(endpoint=_traces_endpoint(raw_endpoint))
        )
    )
    trace.set_tracer_provider(provider)
    HTTPXClientInstrumentor().instrument(
        request_hook=_trace_client_path, async_request_hook=_trace_async_client_path,
    )
    if fastapi_app is not None:
        FastAPIInstrumentor.instrument_app(
            fastapi_app,
            excluded_urls="api/health,api/ready,api/metrics",
            server_request_hook=_trace_server_path,
            http_capture_headers_sanitize_fields=[".*"],
        )
    _provider = provider


def shutdown_telemetry() -> None:
    global _provider
    if _provider is not None:
        _provider.force_flush(timeout_millis=3000)
        _provider.shutdown()
        _provider = None
