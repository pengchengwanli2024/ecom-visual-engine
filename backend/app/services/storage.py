import base64
import logging
import mimetypes
import re
import socket
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import quote, unquote, urlparse

import httpx
from botocore.exceptions import BotoCoreError, ClientError

from app.config import get_settings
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
        return unquote(parsed.path[len(MEDIA_PROXY_PREFIX):])
    public_base = urlparse(settings.s3_public_base_url)
    prefix = public_base.path.rstrip("/") + "/"
    if public_base.netloc and parsed.netloc == public_base.netloc and parsed.path.startswith(prefix):
        return unquote(parsed.path[len(prefix):])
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
    if url.startswith("/media/"):
        path = MEDIA_ROOT / Path(url).name
        if not path.is_file():
            return None
        content = path.read_bytes()
        return content if len(content) <= max_bytes else None
    loaded = await load_binary_ref(url, max_bytes=max_bytes)
    return loaded[0] if loaded else None


async def load_binary_ref(url: str, *, max_bytes: int = 12_000_000) -> tuple[bytes, str, str] | None:
    """读取本地媒体、data URL 或 http(s) 资源，失败时返回 None。"""
    if not url:
        return None
    if url.startswith("/media/"):
        path = MEDIA_ROOT / Path(url).name
        if not path.is_file():
            return None
        content = path.read_bytes()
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
        loaded = await load_object_bytes(key, max_bytes=max_bytes)
        if loaded is None:
            return None
        content, mime = loaded
        return content, mime, safe_filename(Path(key).name or "asset.bin")
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"}:
        return None
    try:
        async with httpx.AsyncClient(timeout=30.0, follow_redirects=True) as client:
            resp = await client.get(url)
            resp.raise_for_status()
    except Exception as exc:
        logger.info("skip unreadable asset %s: %s", url, exc)
        return None
    content = resp.content
    if len(content) > max_bytes:
        return None
    mime = resp.headers.get("content-type", "application/octet-stream").split(";")[0].strip()
    filename = safe_filename(Path(parsed.path).name or "asset.bin")
    return content, mime, filename



async def load_object_bytes(
    key: str, *, max_bytes: int = 200_000_000
) -> tuple[bytes, str] | None:
    """Read an object from the configured private bucket using its storage key."""
    try:
        async with _s3_client(read_timeout=10) as client:
            response = await client.get_object(Bucket=settings.s3_bucket_name, Key=key)
            body = response["Body"]
            async with body:
                if response.get("ContentLength", 0) > max_bytes:
                    return None
                content = await body.read()
    except (BotoCoreError, ClientError, OSError) as exc:
        logger.info("skip unreadable S3 object %s: %s", key, type(exc).__name__)
        return None
    if len(content) > max_bytes:
        return None
    return content, str(response.get("ContentType") or "application/octet-stream")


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
        logger.info("could not sign S3 object %s: %s", url, exc)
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
    key = f"uploads/{uuid.uuid4().hex}_{safe_filename(filename)}"
    if settings.app_env.strip().lower() == "production":
        return await put_bytes(workspace_object_prefix(workspace_id or current_workspace_id()) + key, content, content_type)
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
    key = f"{key_prefix}/{uuid.uuid4().hex}{ext}"
    if settings.app_env.strip().lower() == "production":
        return await put_bytes(workspace_object_prefix(current_workspace_id()) + key, content, mime)
    global _object_storage_down_at
    if not object_storage_reachable():
        return write_local_media(filename, content)
    try:
        return await put_bytes(key, content, mime)
    except Exception as exc:
        _object_storage_down_at = time.monotonic()
        logger.info("object storage unavailable, write local media: %s", exc)
        return write_local_media(filename, content)
