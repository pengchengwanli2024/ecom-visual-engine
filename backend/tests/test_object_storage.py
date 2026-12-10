import asyncio
from base64 import b64decode
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock

import pytest
from botocore.exceptions import ClientError, EndpointConnectionError, ReadTimeoutError

from app.services import storage
from app.workbench import service
from app.workbench.workspaces import reset_workspace_context, set_workspace_context


def test_object_storage_readiness_requires_access_to_configured_bucket(monkeypatch):
    client = AsyncMock()
    client.head_bucket.side_effect = ClientError({"Error": {"Code": "403"}}, "HeadBucket")

    @asynccontextmanager
    async def s3_client(**kwargs):
        yield client

    monkeypatch.setattr(storage, "_s3_client", s3_client)

    assert asyncio.run(storage.object_storage_ready()) is False
    client.head_bucket.assert_awaited_once_with(Bucket=storage.settings.s3_bucket_name)
    client.head_bucket.side_effect = None
    assert asyncio.run(storage.object_storage_ready()) is True


def test_media_proxy_reads_signed_object_from_internal_s3_with_distinct_public_base(monkeypatch):
    monkeypatch.setattr(storage.settings, "s3_public_base_url", "https://assets.acme.test/path")
    monkeypatch.setattr(storage.settings, "s3_endpoint_url", "https://storage.acme.test")
    body = AsyncMock()
    body.__aenter__.return_value = body
    body.read.return_value = b"image"
    client = AsyncMock()
    client.get_object.return_value = {"Body": body, "ContentType": "image/png", "ContentLength": 5}

    @asynccontextmanager
    async def s3_client(**kwargs):
        yield client

    monkeypatch.setattr(storage, "_s3_client", s3_client)

    assert asyncio.run(storage.load_object_bytes("uploads/ab_cd.png")) == (b"image", "image/png")
    client.get_object.assert_awaited_once_with(Bucket=storage.settings.s3_bucket_name, Key="uploads/ab_cd.png")


def test_private_object_reads_only_requested_suffix(monkeypatch):
    body = AsyncMock()
    body.__aenter__.return_value = body
    body.read.return_value = b"tail"
    client = AsyncMock()
    client.get_object.return_value = {
        "Body": body,
        "ContentType": "video/mp4",
        "ContentLength": 4,
        "ContentRange": "bytes 996-999/1000",
    }

    @asynccontextmanager
    async def s3_client(**kwargs):
        yield client

    monkeypatch.setattr(storage, "_s3_client", s3_client)
    key = "workspaces/example/uploads/clip.mp4"

    result = asyncio.run(storage.read_private_object(key, byte_range="bytes=-4", max_bytes=4))

    assert result == storage.ObjectRead(b"tail", "video/mp4", "bytes 996-999/1000")
    client.get_object.assert_awaited_once_with(Bucket=storage.settings.s3_bucket_name, Key=key, Range="bytes=-4")
    client.head_object.assert_not_awaited()


def test_private_object_uses_object_length_for_unsatisfiable_range(monkeypatch):
    client = AsyncMock()
    client.get_object.side_effect = ClientError({"Error": {"Code": "InvalidRange"}}, "GetObject")
    client.head_object.return_value = {"ContentLength": 1000}

    @asynccontextmanager
    async def s3_client(**kwargs):
        yield client

    monkeypatch.setattr(storage, "_s3_client", s3_client)
    key = "workspaces/example/uploads/clip.mp4"

    with pytest.raises(storage.ObjectRangeNotSatisfiable) as error:
        asyncio.run(storage.read_private_object(key, byte_range="bytes=1000-"))

    assert error.value.total == 1000
    client.get_object.assert_awaited_once_with(Bucket=storage.settings.s3_bucket_name, Key=key, Range="bytes=1000-")
    client.head_object.assert_awaited_once_with(Bucket=storage.settings.s3_bucket_name, Key=key)


def test_private_object_retries_a_temporary_body_read_failure_once(monkeypatch):
    body = AsyncMock()
    body.__aenter__.return_value = body
    body.read.side_effect = [ReadTimeoutError(endpoint_url="http://storage.test"), b"image"]
    client = AsyncMock()
    client.get_object.return_value = {"Body": body, "ContentType": "image/png", "ContentLength": 5}

    @asynccontextmanager
    async def s3_client(**kwargs):
        yield client

    monkeypatch.setattr(storage, "_s3_client", s3_client)
    result = asyncio.run(storage.load_object_bytes("workspaces/workspace_a/image.png"))
    assert result == (b"image", "image/png")
    assert client.get_object.await_count == 2
    assert body.__aexit__.await_count == 2


def test_strict_object_read_propagates_exhausted_transport_failures(monkeypatch):
    client = AsyncMock()
    client.get_object.side_effect = EndpointConnectionError(endpoint_url="http://storage.test")

    @asynccontextmanager
    async def s3_client(**kwargs):
        yield client

    monkeypatch.setattr(storage, "_s3_client", s3_client)
    tokens = set_workspace_context("tester", "workspace_a", "editor")
    try:
        with pytest.raises(storage.ObjectStorageUnavailable):
            asyncio.run(storage.load_binary_ref(
                "/api/media/raw/workspaces/workspace_a/image.png", raise_on_unavailable=True,
            ))
    finally:
        reset_workspace_context(tokens)
    assert client.get_object.await_count == 2


@pytest.mark.parametrize("code", ["NoSuchKey", "AccessDenied"])
def test_absent_or_inaccessible_object_is_not_retried(monkeypatch, code):
    client = AsyncMock()
    client.get_object.side_effect = ClientError({"Error": {"Code": code}}, "GetObject")

    @asynccontextmanager
    async def s3_client(**kwargs):
        yield client

    monkeypatch.setattr(storage, "_s3_client", s3_client)
    result = asyncio.run(storage.read_private_object("workspaces/workspace_a/image.png", raise_on_unavailable=True))
    assert result is None
    assert client.get_object.await_count == 1


def test_production_uses_scoped_keys_and_same_origin_browser_refs(monkeypatch):
    monkeypatch.setattr(storage.settings, "app_env", "production")
    monkeypatch.setattr(storage.settings, "s3_public_base_url", "https://assets.acme.test/media")
    put = AsyncMock(side_effect=lambda key, *_: f"https://assets.acme.test/media/{key}")
    read = AsyncMock()
    monkeypatch.setattr(storage, "put_bytes", put)
    monkeypatch.setattr(storage, "load_object_bytes", read)
    tokens = set_workspace_context("tester", "workspace_a", "editor")
    try:
        url = asyncio.run(storage.store_bytes("source.png", b"image", "image/png"))
        proxy = asyncio.run(storage.sign_media_ref(url))
        assert proxy.startswith("/api/media/raw/workspaces/workspace_a/uploads/")
        foreign = proxy.replace("/workspace_a/", "/workspace_b/")
        assert asyncio.run(storage.load_binary_ref(foreign)) is None
        read.assert_not_awaited()
    finally:
        reset_workspace_context(tokens)


def test_materialize_image_persists_bytes_and_keeps_existing_reference(tmp_path, monkeypatch):
    monkeypatch.setattr(storage.settings, "app_env", "development")
    monkeypatch.setattr(storage, "object_storage_reachable", lambda: False)
    monkeypatch.setattr(storage, "MEDIA_ROOT", tmp_path)
    encoded = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII="

    url = asyncio.run(service.materialize_url(f"data:image/png;base64,{encoded}", "refined"))

    assert url.startswith("/media/")
    assert (tmp_path / url.removeprefix("/media/")).read_bytes() == b64decode(encoded)
    assert asyncio.run(service.materialize_url(url)) == url


def test_materialize_object_rejects_reference_from_another_workspace(monkeypatch):
    monkeypatch.setattr(storage.settings, "s3_public_base_url", "https://assets.acme.test/media")
    tokens = set_workspace_context("tester", "workspace_a", "editor")
    try:
        owned = "/api/media/raw/workspaces/workspace_a/refined.png"
        assert asyncio.run(service.materialize_url(owned)) == (
            "https://assets.acme.test/media/workspaces/workspace_a/refined.png"
        )
        with pytest.raises(service.WorkbenchError) as error:
            asyncio.run(service.materialize_url(owned.replace("workspace_a", "workspace_b")))
        assert error.value.status == 404
    finally:
        reset_workspace_context(tokens)
