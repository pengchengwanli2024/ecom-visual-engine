"""OAuth 只读环境变量里的密钥，令牌留在内存，不写入工作台文件。"""

from __future__ import annotations

import os
import re
import time
import uuid
from typing import Any
from urllib.parse import urlencode, urlparse

import httpx
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import OAuthCredential, utc_now
from app.workbench.secure_tokens import decrypt_external_token, encrypt_external_token
from app.workbench.shape import assert_public_http_url
from app.workbench.workspaces import current_workspace_id

_PENDING: dict[str, dict[str, Any]] = {}
_SHOP = re.compile(r"^[a-z0-9][a-z0-9-]*\.myshopify\.com$")


def _prune() -> None:
    now = time.time()
    stale = [key for key, item in _PENDING.items() if now - float(item["created"]) > 600]
    for key in stale:
        _PENDING.pop(key, None)


def secret_ready(env_name: str) -> bool:
    return bool(os.environ.get(env_name, "").strip())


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


def pending_workspace_id(state: str) -> str | None:
    _prune()
    pending = _PENDING.get(state)
    return str(pending.get("workspace_id")) if pending else None


def safe_app_origin(origin: str) -> str:
    parsed = urlparse(origin.strip())
    host = (parsed.hostname or "").lower()
    if parsed.scheme not in {"http", "https"} or not host:
        raise ValueError("回调地址无效")
    if host not in {"127.0.0.1", "localhost"} and not host.endswith(".local"):
        raise ValueError("授权回调只能回到本机工作台")
    return origin.rstrip("/")


def _config_secret(config: dict) -> str:
    env_name = str(config.get("secret_env_var") or "")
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
        assert_public_http_url(str(config.get("token_url") or ""))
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
    _PENDING[state] = {
        "provider": provider,
        "created": time.time(),
        "redirect": redirect_uri,
        "workspace_id": current_workspace_id(),
    }
    return {"url": url, "redirectUri": redirect_uri, "provider": provider}


async def finish_callback(
    code: str,
    state: str,
    configs: list[dict],
    session: AsyncSession,
) -> str:
    _prune()
    pending = _PENDING.pop(state, None)
    if not pending or not code:
        raise ValueError("授权状态已过期，请重新发起")
    provider = str(pending["provider"])
    workspace_id = str(pending.get("workspace_id") or current_workspace_id())
    config = next((item for item in configs if item.get("provider") == provider), None)
    if not config:
        raise ValueError("授权配置不存在")
    secret = os.environ.get(str(config.get("secret_env_var") or ""), "").strip()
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
