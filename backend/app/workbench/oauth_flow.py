"""OAuth 只读环境变量里的密钥，令牌留在内存，不写入工作台文件。"""

from __future__ import annotations

import json
import os
import re
import time
import uuid
from typing import Any
from urllib.parse import urlencode, urlparse

import httpx
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.models import OAuthCredential, utc_now
from app.workbench.secure_tokens import decrypt_external_token, encrypt_external_token
from app.workbench.shape import assert_public_http_url
from app.workbench.workspaces import current_workspace_id

_PENDING: dict[str, dict[str, Any]] = {}
_PENDING_REDIS_PREFIX = "ecom:oauth:pending:"
_PENDING_TTL_SECONDS = 600
_SHOP = re.compile(r"^[a-z0-9][a-z0-9-]*\.myshopify\.com$")
_ENV_NAME = re.compile(r"^[A-Z0-9_]{3,64}$")
_OAUTH_DEFAULT_SECRET_ENVS = frozenset(
    {
        "GITHUB_CLIENT_SECRET",
        "NOTION_CLIENT_SECRET",
        "SHOPIFY_CLIENT_SECRET",
        "CUSTOM_OAUTH_CLIENT_SECRET",
    }
)
_OAUTH_SAFE_SECRET_PREFIXES = ("OAUTH_CUSTOM_SECRET_",)


def is_allowed_oauth_secret_env(env_name: str) -> bool:
    """只允许专用 OAuth 环境变量名，避免通过自定义 OAuth 配置外泄数据库/对象存储等系统密钥。"""
    cleaned = str(env_name or "").strip()
    if not _ENV_NAME.match(cleaned):
        return False
    if cleaned in _OAUTH_DEFAULT_SECRET_ENVS or cleaned.startswith(_OAUTH_SAFE_SECRET_PREFIXES):
        return True
    raw = str(getattr(get_settings(), "oauth_allowed_secret_env_vars", "") or "")
    extra = {item.strip() for item in raw.split(",") if item.strip()}
    return cleaned in extra


def _prune() -> None:
    now = time.time()
    stale = [key for key, item in _PENDING.items() if now - float(item["created"]) > _PENDING_TTL_SECONDS]
    for key in stale:
        _PENDING.pop(key, None)


def secret_ready(env_name: str) -> bool:
    if not is_allowed_oauth_secret_env(env_name):
        return False
    return bool(os.environ.get(env_name.strip(), "").strip())


async def save_pending_state(state: str, payload: dict[str, Any], redis_client: Any = None) -> None:
    _PENDING[state] = payload
    if redis_client is not None:
        try:
            await redis_client.set(
                f"{_PENDING_REDIS_PREFIX}{state}",
                json.dumps(payload),
                ex=_PENDING_TTL_SECONDS,
            )
        except Exception:
            pass


async def peek_pending_state(state: str, redis_client: Any = None) -> dict[str, Any] | None:
    _prune()
    if not state:
        return None
    if redis_client is not None:
        try:
            raw = await redis_client.get(f"{_PENDING_REDIS_PREFIX}{state}")
            if raw:
                if isinstance(raw, bytes):
                    raw = raw.decode("utf-8")
                data = json.loads(raw)
                if isinstance(data, dict):
                    return data
        except Exception:
            pass
    return _PENDING.get(state)


async def pop_pending_state(state: str, redis_client: Any = None) -> dict[str, Any] | None:
    _prune()
    if not state:
        return None
    local = _PENDING.pop(state, None)
    if redis_client is not None:
        try:
            key = f"{_PENDING_REDIS_PREFIX}{state}"
            raw = await redis_client.get(key)
            if raw:
                await redis_client.delete(key)
                if isinstance(raw, bytes):
                    raw = raw.decode("utf-8")
                data = json.loads(raw)
                if isinstance(data, dict):
                    return data
        except Exception:
            pass
    return local


async def session_snapshot(session: AsyncSession, provider: str) -> dict[str, Any]:
    item = (
        await session.execute(
            select(OAuthCredential).where(
                OAuthCredential.workspace_id == current_workspace_id(),
                OAuthCredential.provider == provider,
            )
        )
    ).scalar_one_or_none()
    if not item:
        return {"hasActiveSession": False, "accountLabel": ""}
    return {
        "hasActiveSession": True,
        "accountLabel": item.account_label or "已连接",
    }


async def disconnect(session: AsyncSession, provider: str) -> None:
    await session.execute(
        delete(OAuthCredential).where(
            OAuthCredential.workspace_id == current_workspace_id(),
            OAuthCredential.provider == provider,
        )
    )
    await session.commit()


async def pending_workspace_id_async(state: str, redis_client: Any = None) -> str | None:
    pending = await peek_pending_state(state, redis_client)
    return str(pending.get("workspace_id")) if pending else None


def pending_workspace_id(state: str) -> str | None:
    _prune()
    pending = _PENDING.get(state)
    return str(pending.get("workspace_id")) if pending else None


def _allowed_app_hosts() -> set[str]:
    cfg = get_settings()
    hosts: set[str] = {"127.0.0.1", "localhost"}
    domain = str(getattr(cfg, "app_domain", "") or "").strip().lower()
    if domain:
        hosts.add(domain)
    for origin in str(getattr(cfg, "cors_origins", "") or "").split(","):
        parsed = urlparse(origin.strip())
        if parsed.hostname:
            hosts.add(parsed.hostname.lower())
    return hosts


def safe_app_origin(origin: str) -> str:
    parsed = urlparse(origin.strip())
    host = (parsed.hostname or "").lower()
    if parsed.scheme not in {"http", "https"} or not host:
        raise ValueError("回调地址无效")
    cfg = get_settings()
    is_local = host in {"127.0.0.1", "localhost"} or host.endswith(".local")
    if not is_local and host not in _allowed_app_hosts():
        raise ValueError("授权回调地址不在允许的工作台域名内")
    if cfg.app_env.strip().lower() == "production" and not is_local and parsed.scheme != "https":
        raise ValueError("生产环境授权回调必须使用 HTTPS")
    return origin.rstrip("/")


def _config_secret(config: dict) -> str:
    env_name = str(config.get("secret_env_var") or "").strip()
    if not is_allowed_oauth_secret_env(env_name):
        raise ValueError("OAuth 密钥环境变量名不在允许的白名单中")
    secret = os.environ.get(env_name, "").strip()
    if not config.get("client_id") or not secret:
        raise ValueError(f"请先填写 Client ID，并在环境变量 {env_name or '密钥'} 中设置密钥")
    return secret


def begin_authorize(provider: str, config: dict | None, origin: str) -> dict:
    _prune()
    if not config:
        raise ValueError("没有这个连接")
    app_origin = safe_app_origin(origin)
    redirect_uri = f"{app_origin}/api/oauth/callback"
    secret = _config_secret(config)
    del secret
    state = uuid.uuid4().hex
    client_id = str(config["client_id"])
    scopes = str(config.get("scopes") or "")
    if provider == "github":
        query = urlencode(
            {
                "client_id": client_id,
                "redirect_uri": redirect_uri,
                "scope": scopes or "read:user",
                "state": state,
            }
        )
        url = f"https://github.com/login/oauth/authorize?{query}"
    elif provider == "notion":
        query = urlencode(
            {
                "client_id": client_id,
                "response_type": "code",
                "owner": "user",
                "redirect_uri": redirect_uri,
                "state": state,
            }
        )
        url = f"https://api.notion.com/v1/oauth/authorize?{query}"
    elif provider == "shopify":
        shop = str(config.get("shop_domain") or "").strip().lower()
        if not _SHOP.match(shop):
            raise ValueError("Shopify 店铺域名需要是 xxx.myshopify.com")
        query = urlencode(
            {
                "client_id": client_id,
                "scope": scopes or "read_products",
                "redirect_uri": redirect_uri,
                "state": state,
            }
        )
        url = f"https://{shop}/admin/oauth/authorize?{query}"
    elif provider == "custom":
        auth_url = assert_public_http_url(str(config.get("auth_url") or ""))
        token_url = assert_public_http_url(str(config.get("token_url") or ""))
        if get_settings().app_env.strip().lower() == "production" and (
            not auth_url.startswith("https://") or not token_url.startswith("https://")
        ):
            raise ValueError("生产环境自定义 OAuth 地址必须使用 HTTPS")
        parsed = urlparse(auth_url)
        query = urlencode(
            {
                "client_id": client_id,
                "redirect_uri": redirect_uri,
                "response_type": "code",
                "scope": scopes,
                "state": state,
            }
        )
        joiner = "&" if parsed.query else "?"
        url = f"{auth_url}{joiner}{query}"
    else:
        raise ValueError("不支持这个授权方")
    pending_payload = {
        "provider": provider,
        "created": time.time(),
        "redirect": redirect_uri,
        "workspace_id": current_workspace_id(),
    }
    _PENDING[state] = pending_payload
    return {"url": url, "redirectUri": redirect_uri, "provider": provider, "state": state, "_pending": pending_payload}


async def finish_callback(
    code: str,
    state: str,
    configs: list[dict],
    session: AsyncSession,
    *,
    redis_client: Any = None,
) -> str:
    pending = await pop_pending_state(state, redis_client)
    if not pending or not code:
        raise ValueError("授权状态已过期，请重新发起")
    provider = str(pending["provider"])
    workspace_id = str(pending.get("workspace_id") or current_workspace_id())
    config = next((item for item in configs if item.get("provider") == provider), None)
    if not config:
        raise ValueError("授权配置不存在")
    secret = _config_secret(config)
    client_id = str(config.get("client_id") or "")
    redirect_uri = str(pending["redirect"])
    account = "已连接"
    async with httpx.AsyncClient(timeout=12, follow_redirects=False) as client:
        if provider == "github":
            token_res = await client.post(
                "https://github.com/login/oauth/access_token",
                json={
                    "client_id": client_id,
                    "client_secret": secret,
                    "code": code,
                    "redirect_uri": redirect_uri,
                },
                headers={"Accept": "application/json"},
            )
            token = str(token_res.json().get("access_token") or "")
            if not token:
                raise ValueError("GitHub 没有返回访问令牌")
            user_res = await client.get(
                "https://api.github.com/user",
                headers={"Authorization": f"Bearer {token}", "User-Agent": "JaazStudio/1.0", "Accept": "application/vnd.github+json"},
            )
            login = str(user_res.json().get("login") or "")
            if login:
                account = f"@{login}"
        elif provider == "notion":
            token_res = await client.post(
                "https://api.notion.com/v1/oauth/token",
                json={
                    "grant_type": "authorization_code",
                    "code": code,
                    "redirect_uri": redirect_uri,
                },
                auth=(client_id, secret),
            )
            payload = token_res.json()
            token = str(payload.get("access_token") or "")
            if not token:
                raise ValueError("Notion 没有返回访问令牌")
            owner = payload.get("owner") if isinstance(payload.get("owner"), dict) else {}
            user = owner.get("user") if isinstance(owner.get("user"), dict) else {}
            account = str(user.get("name") or payload.get("workspace_name") or account)
        elif provider == "shopify":
            shop = str(config.get("shop_domain") or "").strip().lower()
            if not _SHOP.match(shop):
                raise ValueError("Shopify 店铺域名无效")
            token_res = await client.post(
                f"https://{shop}/admin/oauth/access_token",
                json={"client_id": client_id, "client_secret": secret, "code": code},
            )
            token = str(token_res.json().get("access_token") or "")
            if not token:
                raise ValueError("Shopify 没有返回访问令牌")
            account = shop
        else:
            token_url = assert_public_http_url(str(config.get("token_url") or ""))
            token_res = await client.post(
                token_url,
                data={
                    "grant_type": "authorization_code",
                    "code": code,
                    "redirect_uri": redirect_uri,
                    "client_id": client_id,
                    "client_secret": secret,
                },
            )
            token = str(token_res.json().get("access_token") or "")
            if not token:
                raise ValueError("授权服务没有返回访问令牌")
    credential = (
        await session.execute(
            select(OAuthCredential).where(
                OAuthCredential.workspace_id == workspace_id,
                OAuthCredential.provider == provider,
            )
        )
    ).scalar_one_or_none()
    if credential is None:
        credential = OAuthCredential(
            workspace_id=workspace_id,
            provider=provider,
            encrypted_token=encrypt_external_token(token),
            account_label=account,
            updated_at=utc_now(),
        )
        session.add(credential)
    else:
        credential.encrypted_token = encrypt_external_token(token)
        credential.account_label = account
        credential.updated_at = utc_now()
    await session.commit()
    return account


async def sync_provider(
    session: AsyncSession,
    provider: str,
    sku: dict,
    tasks: list[dict],
) -> dict:
    credential = (
        await session.execute(
            select(OAuthCredential).where(
                OAuthCredential.workspace_id == current_workspace_id(),
                OAuthCredential.provider == provider,
            )
        )
    ).scalar_one_or_none()
    if not credential:
        return {"ok": False, "message": "还没有授权会话，请先完成登录"}
    token = decrypt_external_token(credential.encrypted_token)
    account = credential.account_label or "已连接"
    if provider != "github":
        return {
            "ok": True,
            "message": f"{account} 已连接。清单留在本地素材库，没有把文件推到外部。",
        }
    lines = [f"# {sku.get('sku_code')} {sku.get('product_name')}", ""]
    for task in tasks:
        if task.get("output_url"):
            lines.append(f"- {task.get('title')}: {task.get('output_url')}")
    body = "\n".join(lines) or "没有可同步的成图"
    async with httpx.AsyncClient(timeout=12, follow_redirects=False) as client:
        response = await client.post(
            "https://api.github.com/gists",
            headers={
                "Authorization": f"Bearer {token}",
                "Accept": "application/vnd.github+json",
                "User-Agent": "JaazStudio/1.0",
            },
            json={
                "description": f"Jaaz {sku.get('sku_code')}",
                "public": False,
                "files": {"jaaz-assets.md": {"content": body[:20000]}},
            },
        )
    if response.status_code >= 400:
        return {"ok": False, "message": f"GitHub 同步返回 {response.status_code}"}
    url = str(response.json().get("html_url") or "")
    return {"ok": True, "message": "已写成一条非公开 Gist", "syncedUrl": url}
