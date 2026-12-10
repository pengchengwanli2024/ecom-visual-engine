"""User-defined HTTP tools ("plugins").

A plugin is a JSON file under plugins/ describing one endpoint; the agent can
call it by name. Nothing is executed locally, so the manifest stays declarative.
Calls require approval (see app.needs_approval) because they hit the network.
"""
from __future__ import annotations

import asyncio
import ipaddress
import json
import os
import re
import socket
import uuid
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlparse

import httpx

BASE_DIR = Path(__file__).resolve().parent
PLUGIN_DIR = Path(os.environ.get("HUB_PLUGIN_DIR", BASE_DIR / "plugins"))
PLACEHOLDER = re.compile(r"\{([a-zA-Z0-9_]+)\}")


class PluginError(RuntimeError):
    pass


def load_plugins() -> list[dict[str, Any]]:
    PLUGIN_DIR.mkdir(parents=True, exist_ok=True)
    out: list[dict[str, Any]] = []
    for path in sorted(PLUGIN_DIR.glob("*.json")):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            continue
        if not isinstance(data, dict) or not data.get("url"):
            continue
        data["slug"] = path.stem
        data.setdefault("name", path.stem)
        data.setdefault("method", "GET")
        data.setdefault("description", "")
        data.setdefault("when", "")
        data.setdefault("args", {})
        out.append(data)
    return out


def _fill(template: str, args: dict[str, Any]) -> str:
    def repl(match: re.Match) -> str:
        key = match.group(1)
        value = args.get(key, "")
        return quote(str(value), safe="")
    return PLACEHOLDER.sub(repl, template)


ALLOW_PRIVATE = os.environ.get("HUB_PLUGIN_ALLOW_PRIVATE", "0") == "1"


async def _public_host(host: str) -> bool:
    if not host:
        return False
    try:
        infos = await asyncio.get_running_loop().run_in_executor(None, lambda: socket.getaddrinfo(host, None))
    except Exception:
        return False
    for info in infos:
        try:
            ip = ipaddress.ip_address(info[4][0].split("%", 1)[0])
        except ValueError:
            return False
        if getattr(ip, "ipv4_mapped", None) is not None:
            ip = ip.ipv4_mapped
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            return False
    return True


async def call_plugin(plugin: dict[str, Any], args: dict[str, Any]) -> str:
    url = _fill(str(plugin.get("url") or ""), args)
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise PluginError("插件 URL 只支持 http(s)")
    if not ALLOW_PRIVATE and not await _public_host(parsed.hostname or ""):
        raise PluginError("插件不允许访问内网地址（可用 HUB_PLUGIN_ALLOW_PRIVATE=1 放开）")
    method = str(plugin.get("method") or "GET").upper()
    body = plugin.get("body") or ""
    headers = {"User-Agent": "InklingHub/1.0", "Accept": "application/json, text/plain, */*"}
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(connect=6.0, read=30.0, write=10.0, pool=5.0),
            follow_redirects=False,
        ) as client:
            if method == "POST":
                payload = None
                if body:
                    try:
                        payload = json.loads(_fill(str(body), args))
                    except Exception:
                        payload = {"text": _fill(str(body), args)}
                resp = await client.post(url, json=payload, headers=headers)
            else:
                resp = await client.get(url, headers=headers)
    except Exception as exc:
        raise PluginError("插件请求失败：%s" % exc) from exc
    text = resp.text[:4000]
    return "HTTP %d\n%s" % (resp.status_code, text)


def save_plugin(payload: dict[str, Any]) -> dict[str, Any]:
    name = str(payload.get("name") or "").strip()
    url = str(payload.get("url") or "").strip()
    if len(name) < 2:
        raise PluginError("插件名至少 2 字")
    if not url.startswith(("http://", "https://")):
        raise PluginError("URL 必须是 http(s)")
    args = payload.get("args") or {}
    if isinstance(args, str):
        try:
            args = json.loads(args)
        except Exception:
            raise PluginError("参数定义必须是 JSON 对象")
    if not isinstance(args, dict):
        raise PluginError("参数定义必须是对象")
    slug = "plugin-" + uuid.uuid4().hex[:8]
    data = {
        "name": name,
        "description": str(payload.get("description") or "").strip(),
        "when": str(payload.get("when") or "").strip(),
        "method": "POST" if str(payload.get("method") or "GET").upper() == "POST" else "GET",
        "url": url,
        "args": {str(k): str(v) for k, v in args.items()},
        "body": str(payload.get("body") or ""),
    }
    PLUGIN_DIR.mkdir(parents=True, exist_ok=True)
    (PLUGIN_DIR / (slug + ".json")).write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"slug": slug, "name": name}


def delete_plugin(slug: str) -> None:
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", slug):
        raise PluginError("非法插件名")
    path = PLUGIN_DIR / (slug + ".json")
    if not path.exists():
        raise PluginError("插件不存在")
    path.unlink()
