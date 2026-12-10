import asyncio
import base64
import logging
import mimetypes
import re
import socket
import time
import uuid
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote, unquote, urlparse

import httpx
from botocore.exceptions import (
    BotoCoreError,
    ClientError,
    ConnectionClosedError,
    ConnectTimeoutError,
    EndpointConnectionError,
    IncompleteReadError,
    ReadTimeoutError,
    ResponseStreamingError,
)

from app.config import get_settings
from app.request_logging import diagnostic_target
from app.workbench.workspaces import current_user_id, current_workspace_id

logger = logging.getLogger(__name__)
settings = get_settings()

MEDIA_ROOT = Path(__file__).resolve().parents[2] / "data" / "uploads"
_SAFE_NAME = re.compile(r"[^A-Za-z0-9._-]+")
_object_storage_down_at: float = 0.0
_OBJECT_STORAGE_RETRY_SECONDS = 30.0
MEDIA_PROXY_PREFIX = "/api/media/raw/"
WORKSPACE_OBJECT_PREFIX = "workspaces/"


@asynccontextmanager
async def _s3_client(*, read_timeout: int = 3):
    import aioboto3
    from botocore.config import Config

    async with aioboto3.Session().client(
        "s3",
        endpoint_url=settings.s3_endpoint_url,
        aws_access_key_id=settings.s3_access_key,
        aws_secret_access_key=settings.s3_secret_key,
        region_name="us-east-1",
        config=Config(connect_timeout=1, read_timeout=read_timeout, retries={"total_max_attempts": 1}),
    ) as client:
        yield client


async def object_storage_ready() -> bool:
    try:
        async with _s3_client() as client:
            await client.head_bucket(Bucket=settings.s3_bucket_name)
    except (BotoCoreError, ClientError, OSError, ValueError) as exc:
        logger.info("object storage bucket check failed: %s", type(exc).__name__)
        return False
    return True


def object_storage_reachable() -> bool:
    """MinIO 没启动时不要等 boto 的连接超时。进程内记住第一次失败。"""
    global _object_storage_down_at
    now = time.monotonic()
    # 失败后只冷却一段时间，不能永久闩锁：否则一次瞬时故障会让进程
    # 一直以为对象存储不可用（就绪探针会长期报 false）。
    if _object_storage_down_at and now - _object_storage_down_at < _OBJECT_STORAGE_RETRY_SECONDS:
        return False
    parsed = urlparse(settings.s3_endpoint_url)
    host = parsed.hostname
    if not host:
        _object_storage_down_at = time.monotonic()
        return False
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    try:
        with socket.create_connection((host, port), timeout=0.4):
            _object_storage_down_at = 0.0
            return True
    except OSError:
        _object_storage_down_at = now
        logger.info("object storage %s:%s unreachable, using local media", host, port)
        return False


def safe_filename(name: str) -> str:
    base = Path(name.replace("\\", "/")).name.strip()
    base = unquote(base)
    cleaned = _SAFE_NAME.sub("_", base).strip("._")
    if not cleaned or cleaned in {".", ".."}:
        return "upload.bin"
    return cleaned[:120]


def mime_for_content(filename: str, content: bytes) -> str:
    guessed = mimetypes.guess_type(filename)[0]
    if guessed:
        return guessed
    if content.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if content.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if content.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if content.startswith(b"RIFF") and content[8:12] == b"WEBP":
        return "image/webp"
    if content.startswith(b"\x1aE\xdf\xa3"):
        return "video/webm"
    return "application/octet-stream"


def join_public_url(base: str, key: str) -> str:
    return f"{base.rstrip('/')}/{key.lstrip('/')}"


def managed_object_key(url: str) -> str | None:
    parsed = urlparse(url)
    if not parsed.netloc and parsed.path.startswith(MEDIA_PROXY_PREFIX):
        key = unquote(parsed.path[len(MEDIA_PROXY_PREFIX):]).lstrip("/")
        return key or None
    public_base = urlparse(settings.s3_public_base_url)
    prefix = public_base.path.rstrip("/") + "/"
    if public_base.netloc and parsed.netloc == public_base.netloc and parsed.path.startswith(prefix):
        key = unquote(parsed.path[len(prefix):]).lstrip("/")
        return key or None
    return None


def workspace_object_prefix(workspace_id: str) -> str:
    return f"{WORKSPACE_OBJECT_PREFIX}{workspace_id}/"


def decode_data_url(url: str) -> tuple[bytes, str] | None:
    if not url.startswith("data:"):
        return None
    header, _, payload = url.partition(",")
    mime = "application/octet-stream"
    if header.startswith("data:") and ";" in header:
        mime = header[5:].split(";", 1)[0] or mime
    try:
        return base64.b64decode(payload), mime
    except Exception:
        return None


async def load_media_bytes(url: str, *, max_bytes: int = 12_000_000) -> bytes | None:
    """读取 /media 本地文件、data URL 或 http 图片。"""
    loaded = await load_binary_ref(url, max_bytes=max_bytes)
    return loaded[0] if loaded else None


def _resolve_local_media_path(url: str) -> Path | None:
    rel = unquote(url[len("/media/"):]).split("?", 1)[0].split("#", 1)[0].lstrip("/")
    if not rel or ".." in rel.split("/") or "/" in rel or "\\" in rel:
        return None
    root = MEDIA_ROOT.resolve()
    candidate = (root / rel).resolve()
    if candidate.parent != root or not candidate.is_file():
        return None
    return candidate


async def load_binary_ref(
    url: str, *, max_bytes: int = 12_000_000, raise_on_unavailable: bool = False,
) -> tuple[bytes, str, str] | None:
    """读取本地媒体、data URL 或公网 http(s) 资源，防 SSRF 与超大响应，失败时返回 None。"""
    if not url:
        return None
    if url.startswith("/media/"):
        path = _resolve_local_media_path(url)
        if path is None:
            return None
        try:
            if path.stat().st_size > max_bytes:
                return None
            content = path.read_bytes()
        except OSError:
            return None
        if len(content) > max_bytes:
            return None
        mime = mime_for_content(path.name, content)
        return content, mime, safe_filename(path.name)
    data_ref = decode_data_url(url)
    if data_ref is not None:
        content, mime = data_ref
        if len(content) > max_bytes:
            return None
        ext = mime.split("/")[-1] or "bin"
        return content, mime, safe_filename(f"inline.{ext}")

    key = managed_object_key(url)
    if key is not None:
        if current_user_id() and key.startswith(WORKSPACE_OBJECT_PREFIX) and not key.startswith(
            workspace_object_prefix(current_workspace_id())
        ):
            return None
        loaded = await load_object_bytes(key, max_bytes=max_bytes, raise_on_unavailable=raise_on_unavailable)
        if loaded is None:
            return None
        content, mime = loaded
        return content, mime, safe_filename(Path(key).name or "asset.bin")
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"}:
        return None
    from urllib.parse import urljoin
    from app.workbench.shape import assert_public_http_url

    current_url = url
    try:
        async with httpx.AsyncClient(timeout=30.0, follow_redirects=False) as client:
            for _ in range(4):
                safe_url = assert_public_http_url(current_url)
                async with client.stream("GET", safe_url) as resp:
                    if resp.is_redirect and resp.headers.get("location"):
                        current_url = urljoin(safe_url, resp.headers["location"])
                        continue
                    resp.raise_for_status()
                    raw_len = resp.headers.get("content-length")
                    if raw_len and raw_len.isdigit() and int(raw_len) > max_bytes:
                        return None
                    chunks: list[bytes] = []
                    total = 0
                    async for chunk in resp.aiter_bytes():
                        total += len(chunk)
                        if total > max_bytes:
                            return None
                        chunks.append(chunk)
                    content = b"".join(chunks)
                    mime = resp.headers.get("content-type", "application/octet-stream").split(";")[0].strip()
                    filename = safe_filename(Path(urlparse(safe_url).path).name or "asset.bin")
                    return content, mime, filename
            return None
    except Exception as exc:
        logger.info("skip unreadable asset %s: %s", diagnostic_target(url), type(exc).__name__)
        return None



@dataclass(frozen=True)
class ObjectRead:
    content: bytes
    content_type: str
    content_range: str | None


class ObjectRangeNotSatisfiable(ValueError):
    def __init__(self, total: int) -> None:
        self.total = total
        super().__init__(f"Requested byte range is outside the {total}-byte object")


class ObjectStorageUnavailable(RuntimeError):
    """A private object read could not finish because its storage is temporarily unavailable."""


def _is_temporary_read_failure(error: Exception) -> bool:
    if isinstance(error, ClientError):
        status = error.response.get("ResponseMetadata", {}).get("HTTPStatusCode")
        code = error.response.get("Error", {}).get("Code")
        return status in {429, 500, 502, 503, 504} or code in {"SlowDown", "RequestTimeout", "ServiceUnavailable"}
    return isinstance(error, (
        OSError, ConnectTimeoutError, ReadTimeoutError, EndpointConnectionError,
        ConnectionClosedError, ResponseStreamingError, IncompleteReadError,
    ))


async def read_private_object(
    key: str, *, byte_range: str | None = None, max_bytes: int = 200_000_000,
    raise_on_unavailable: bool = False,
) -> ObjectRead | None:
    """Read a private object or delegate a single byte range to object storage."""
    params = {"Bucket": settings.s3_bucket_name, "Key": key}
    for attempt in (1, 2):
        try:
            async with _s3_client(read_timeout=10) as client:
                if byte_range:
                    try:
                        response = await client.get_object(**params, Range=byte_range)
                    except ClientError as exc:
                        if exc.response.get("Error", {}).get("Code") != "InvalidRange" and (
                            exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode") != 416
                        ):
                            raise
                        metadata = await client.head_object(**params)
                        raise ObjectRangeNotSatisfiable(metadata["ContentLength"]) from exc
                else:
                    response = await client.get_object(**params)
                body = response["Body"]
                async with body:
                    if response.get("ContentLength", 0) > max_bytes:
                        return None
                    content = await body.read()
            if len(content) > max_bytes:
                return None
            return ObjectRead(
                content, str(response.get("ContentType") or "application/octet-stream"), response.get("ContentRange"),
            )
        except (BotoCoreError, ClientError, OSError) as exc:
            temporary = _is_temporary_read_failure(exc)
            if temporary and attempt == 1:
                await asyncio.sleep(0.15)
                continue
            if temporary:
                logger.warning("Private object read unavailable after %s attempts: %s", attempt, type(exc).__name__)
                if raise_on_unavailable:
                    raise ObjectStorageUnavailable from exc
            else:
                logger.info("skip unreadable S3 object %s: %s", key, type(exc).__name__)
            return None
    return None


async def load_object_bytes(
    key: str, *, max_bytes: int = 200_000_000, raise_on_unavailable: bool = False,
) -> tuple[bytes, str] | None:
    """Read the complete bytes of a configured private object."""
    result = await read_private_object(key, max_bytes=max_bytes, raise_on_unavailable=raise_on_unavailable)
    return (result.content, result.content_type) if result is not None else None


async def sign_media_ref(url: str) -> str:
    """Build a browser reference for a managed object."""
    if settings.app_env.strip().lower() == "production":
        key = managed_object_key(url)
        if key and key.startswith(WORKSPACE_OBJECT_PREFIX):
            return f"{MEDIA_PROXY_PREFIX}{quote(key)}"
    if not url or "X-Amz-Signature=" in url or not url.startswith(("http://", "https://")):
        return url
    parsed = urlparse(url)
    public_base = urlparse(settings.s3_public_base_url)
    prefix = public_base.path.rstrip("/") + "/"
    if (
        not public_base.hostname
        or parsed.hostname != public_base.hostname
        or parsed.port != public_base.port
        or not parsed.path.startswith(prefix)
    ):
        return url
    key = unquote(parsed.path[len(prefix) :])
    try:
        import aioboto3
        from botocore.config import Config

        session = aioboto3.Session()
        endpoint = f"{public_base.scheme}://{public_base.netloc}"
        async with session.client(
            "s3",
            endpoint_url=endpoint,
            aws_access_key_id=settings.s3_access_key,
            aws_secret_access_key=settings.s3_secret_key,
            region_name="us-east-1",
            config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
        ) as client:
            return await client.generate_presigned_url(
                "get_object",
                Params={"Bucket": settings.s3_bucket_name, "Key": key},
                ExpiresIn=settings.s3_signed_url_ttl_seconds,
            )
    except Exception as exc:
        logger.info("could not sign S3 object %s: %s", diagnostic_target(url), type(exc).__name__)
        return url


async def sign_media_refs(value):
    """Recursively replace managed object URLs in API-facing data."""
    if isinstance(value, str):
        return await sign_media_ref(value)
    if isinstance(value, list):
        return [await sign_media_refs(item) for item in value]
    if isinstance(value, tuple):
        return tuple([await sign_media_refs(item) for item in value])
    if isinstance(value, dict):
        return {key: await sign_media_refs(item) for key, item in value.items()}
    return value


async def put_bytes(key: str, content: bytes, content_type: str) -> str:
    async with _s3_client(read_timeout=5) as client:
        if settings.app_env.strip().lower() != "production":
            try:
                await client.head_bucket(Bucket=settings.s3_bucket_name)
            except ClientError as exc:
                if exc.response.get("Error", {}).get("Code") not in {"404", "NoSuchBucket"}:
                    raise
                await client.create_bucket(Bucket=settings.s3_bucket_name)
        await client.put_object(
            Bucket=settings.s3_bucket_name,
            Key=key,
            Body=content,
            ContentType=content_type or "application/octet-stream",
        )
    return join_public_url(settings.s3_public_base_url, key)


def write_local_media(filename: str, content: bytes) -> str:
    MEDIA_ROOT.mkdir(parents=True, exist_ok=True)
    stored = f"{uuid.uuid4().hex[:10]}_{safe_filename(filename)}"
    (MEDIA_ROOT / stored).write_bytes(content)
    return f"/media/{stored}"


async def store_bytes(filename: str, content: bytes, content_type: str, *, workspace_id: str | None = None) -> str:
    global _object_storage_down_at
    key = workspace_object_prefix(workspace_id or current_workspace_id()) + f"uploads/{uuid.uuid4().hex}_{safe_filename(filename)}"
    if settings.app_env.strip().lower() == "production":
        return await put_bytes(key, content, content_type)
    if not object_storage_reachable():
        return write_local_media(filename, content)
    try:
        return await put_bytes(key, content, content_type)
    except Exception as exc:
        _object_storage_down_at = time.monotonic()
        logger.info("object storage unavailable, write local media: %s", exc)
        return write_local_media(filename, content)


async def persist_remote_asset(source_url: str, *, key_prefix: str = "renders") -> str:
    loaded = await load_binary_ref(source_url, max_bytes=80_000_000)
    if loaded is None:
        raise RuntimeError("无法下载渲染结果")
    content, mime, filename = loaded
    ext = Path(filename).suffix
    if not ext:
        ext = mimetypes.guess_extension(mime) or ".bin"
        filename = f"render{ext}"
    key = workspace_object_prefix(current_workspace_id()) + f"{key_prefix}/{uuid.uuid4().hex}{ext}"
    if settings.app_env.strip().lower() == "production":
        return await put_bytes(key, content, mime)
    global _object_storage_down_at
    if not object_storage_reachable():
        return write_local_media(filename, content)
    try:
        return await put_bytes(key, content, mime)
    except Exception as exc:
        _object_storage_down_at = time.monotonic()
        logger.info("object storage unavailable, write local media: %s", exc)
        return write_local_media(filename, content)
