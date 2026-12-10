"""Verify the configured OpenTelemetry pipeline using an isolated HTTP endpoint."""

from __future__ import annotations

import asyncio
import json
import os
from unittest.mock import patch

import httpx
from fastapi import FastAPI, Request
from opentelemetry.exporter.otlp.proto.http import trace_exporter
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

from app import telemetry
from app.config import get_settings


async def run() -> dict:
    app = FastAPI()
    exporter = InMemorySpanExporter()
    captured = asyncio.Queue()
    incoming = "trace-privacy-server-canary"
    outgoing = "trace-privacy-client-canary"
    header = "trace-privacy-header-canary"

    async def receive(reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
        try:
            request = await reader.readuntil(b"\r\n\r\n")
            await captured.put(request.splitlines()[0])
            writer.write(b"HTTP/1.1 206 Partial Content\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
            await writer.drain()
        finally:
            writer.close()

    async with await asyncio.start_server(receive, "127.0.0.1", 0) as server:
        host, port = server.sockets[0].getsockname()[:2]

        @app.get("/preview")
        async def preview(request: Request, signed: str):
            async with httpx.AsyncClient(trust_env=False) as client:
                upstream = await client.get(f"http://{host}:{port}/private-object", params={"signed": outgoing})
            return {"received": signed, "header": request.headers.get("x-fixture"), "upstream_status": upstream.status_code}

        with (
            patch.object(get_settings(), "otel_exporter_otlp_endpoint", "http://127.0.0.1:4318"),
            patch.object(trace_exporter, "OTLPSpanExporter", return_value=exporter),
            patch.dict(os.environ, {
                "OTEL_SEMCONV_STABILITY_OPT_IN": "http/dup",
                "OTEL_INSTRUMENTATION_HTTP_CAPTURE_HEADERS_SERVER_REQUEST": "x-fixture",
            }),
        ):
            telemetry.configure_telemetry("ecomflow-trace-acceptance", fastapi_app=app)
            try:
                async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://studio.test") as client:
                    response = await client.get("/preview", params={"signed": incoming}, headers={"x-fixture": header})
                assert response.json() == {"received": incoming, "header": header, "upstream_status": 206}
                assert (await captured.get()) == f"GET /private-object?signed={outgoing} HTTP/1.1".encode()
                telemetry._provider.force_flush(timeout_millis=3000)
                spans = exporter.get_finished_spans()
                encoded = "\n".join(span.to_json() for span in spans)
                canaries = (incoming, outgoing, header)
                unsafe_fields = [key for span in spans for key, value in span.attributes.items()
                                 if any(canary in str(value) for canary in canaries)]
                assert all(canary not in encoded for canary in canaries), unsafe_fields
                preview_span = next(span for span in spans if span.name == "GET /preview")
                object_span = next(span for span in spans if span.attributes.get("url.full", "").endswith("/private-object"))
                assert preview_span.attributes["url.path"] == "/preview"
                assert object_span.attributes["http.response.status_code"] == 206
                assert preview_span.context.trace_id == object_span.context.trace_id
            finally:
                telemetry.shutdown_telemetry()

    return {"incoming_query_intact": True, "outgoing_query_intact": True, "canaries_in_spans": 0,
            "server_and_client_spans_linked": True, "retained_status": 206}


if __name__ == "__main__":
    print(json.dumps(asyncio.run(run()), indent=2))
