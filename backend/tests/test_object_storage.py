import asyncio
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock

from botocore.exceptions import ClientError

from app.services import storage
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
