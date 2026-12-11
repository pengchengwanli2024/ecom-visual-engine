"""画布试运行。代码节点仍只跑一条 return 表达式，HTTP 只访问公网。"""

from __future__ import annotations

import asyncio
import json
import os
import re
import time
from typing import Any
from urllib.parse import quote, urlparse

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.services.translator import (
    offline_translate,
    offline_translate_with_meta,
    translate_overlay,
    translate_overlay_with_meta,
)
from app.workbench.http_dispatch import HTTP_WRITE_TIMEOUT, finish_http_write, reserve_http_write
from app.workbench.sandbox import CodeRejected, run_return_expression
from app.workbench.shape import assert_public_http_url, now_iso

_KNOWN_LANGS = {"zh", "en", "ja", "de", "fr", "ar", "ru"}
_ENV_NAME = re.compile(r"^[A-Z0-9_]{3,64}$")
_TEMPLATE = re.compile(r"\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}")
_PATH_TOKEN = re.compile(r"([A-Za-z0-9_-]+)|\[(\d+)\]")
_PATH = re.compile(
    r"^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+|\[\d+\])*$"
)


class PublicFetch:
    def __init__(self, method: str, url: str, payload: dict) -> None:
        self.method = method
        self.url = url
        self.payload = payload


def _data(body: dict) -> dict:
    raw = body.get("nodeData")
    return raw if isinstance(raw, dict) else {}


def _upstream(body: dict) -> dict:
    raw = body.get("upstreamOutputs")
    return raw if isinstance(raw, dict) else {}


def _upstream_by_id(body: dict) -> dict:
    raw = body.get("upstreamOutputsById")
    return raw if isinstance(raw, dict) else {}


def _bindings(data: dict) -> list[dict]:
    raw = data.get("variableBindings")
    if not isinstance(raw, list):
        return []
    return [item for item in raw if isinstance(item, dict)]


def _path_value(value: Any, path: str) -> tuple[Any, bool]:
    normalized = path.strip()
    if normalized in {"", "$"}:
        return value, True
    if not _PATH.match(normalized):
        return None, False
    current = value
    for match in _PATH_TOKEN.finditer(normalized):
        key, index = match.group(1), match.group(2)
        if key is not None:
            if not isinstance(current, dict) or key not in current:
                return None, False
            current = current[key]
        elif index is not None:
            position = int(index)
            if not isinstance(current, list) or position >= len(current):
                return None, False
            current = current[position]
        else:
            return None, False
    return current, True


def _resolve_variable_bindings(
    data: dict,
    upstream_by_id: dict,
) -> tuple[dict[str, Any], list[str]]:
    resolved: dict[str, Any] = {}
    errors: list[str] = []
    for binding in _bindings(data):
        key = str(binding.get("key") or "").strip()
        source_id = str(binding.get("sourceNodeId") or "").strip()
        path = str(binding.get("path") or "").strip()
        required = bool(binding.get("required", True))
        if not key or not source_id:
            errors.append("变量映射缺少目标字段名或来源节点")
            continue
        if key in resolved:
            errors.append(f"变量「{key}」重复映射")
            continue
        if source_id not in upstream_by_id:
            if required:
                errors.append(f"变量「{key}」的来源节点没有可执行输出")
            continue
        value, found = _path_value(upstream_by_id[source_id], path)
        if not found:
            if required:
                errors.append(f"变量「{key}」无法读取字段「{path or '$'}」")
            continue
        resolved[key] = value
    return resolved, errors


def _resolved_scope(body: dict) -> tuple[dict, dict, dict[str, Any], list[str]]:
    data = dict(_data(body))
    upstream = _upstream(body)
    if isinstance(data.get("resolvedVariables"), dict):
        resolved = dict(data["resolvedVariables"])
        errors: list[str] = []
    else:
        resolved, errors = _resolve_variable_bindings(
            data, _upstream_by_id(body)
        )
        data["resolvedVariables"] = resolved
    return data, upstream, resolved, errors


def _display_value(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, str):
        return value
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, list):
        return "；".join(_display_value(item) for item in value)
    try:
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    except (TypeError, ValueError):
        return str(value)


def _sku(context: dict | None) -> dict:
    if not context:
        return {}
    sku = context.get("sku")
    return sku if isinstance(sku, dict) else {}


def _brand(context: dict | None) -> dict:
    if not context:
        return {}
    brand = context.get("brand")
    return brand if isinstance(brand, dict) else {}


def _tasks(context: dict | None) -> list[dict]:
    if not context or not isinstance(context.get("tasks"), list):
        return []
    return [item for item in context["tasks"] if isinstance(item, dict)]


def _finish(
    node_type: str,
    status: str,
    summary: str,
    output: Any,
    started: float,
    branch: str | None = None,
    error: str | None = None,
) -> dict:
    result = {
        "nodeType": node_type,
        "status": status,
        "durationMs": max(1, int((time.perf_counter() - started) * 1000)),
        "summary": summary[:160],
        "output": output,
        "ranAt": now_iso(),
    }
    if branch:
        result["branch"] = branch
    if error:
        result["error"] = error
    return result


def _error(node_type: str, message: str, started: float) -> dict:
    return _finish(node_type, "error", message, {}, started, error=message)


def _fill(template: str, variables: dict[str, str]) -> str:
    def replace(match: re.Match[str]) -> str:
        key = match.group(1)
        return variables[key] if key in variables else match.group(0)

    return _TEMPLATE.sub(replace, template)


def _fill_url(template: str, variables: dict[str, str]) -> str:
    def replace(match: re.Match[str]) -> str:
        key = match.group(1)
        return quote(variables[key], safe="") if key in variables else match.group(0)

    return _TEMPLATE.sub(replace, template)


def _vars(
    context: dict | None,
    upstream: dict,
    resolved: dict[str, Any] | None = None,
) -> dict[str, str]:
    sku = _sku(context)
    brand = _brand(context)
    points = sku.get("selling_points") if isinstance(sku.get("selling_points"), list) else []
    variables = {
        "sku_code": str(sku.get("sku_code") or ""),
        "product_name": str(sku.get("product_name") or ""),
        "selling_points": "；".join(str(item) for item in points),
        "target_lang": str(sku.get("target_lang") or "zh"),
        "copy_style": str(sku.get("copy_style") or "luxury_minimal"),
        "brand_name": str(brand.get("name") or "默认品牌"),
        "brand_lighting": str(brand.get("lighting_style") or ""),
        "upstream": str(upstream)[:1500],
    }
    variables.update(
        {
            key: _display_value(value)
            for key, value in (resolved or {}).items()
        }
    )
    return variables


def _number(value: Any) -> float | None:
    if isinstance(value, bool) or value is None or value == "":
        return None
    if isinstance(value, (int, float)):
        return float(value)
    try:
        return float(str(value).strip())
    except ValueError:
        return None


def _compare(actual: Any, operator: str, expected_raw: str) -> bool:
    expected_text = expected_raw.strip()
    numeric_actual = 1.0 if actual is True else 0.0 if actual is False else _number(actual)
    numeric_expected = _number(expected_text) if expected_text else None
    both = actual not in ("", None) and numeric_actual is not None and numeric_expected is not None
    if operator == ">=":
        return numeric_actual >= numeric_expected if both else str(actual) >= expected_text
    if operator == "<=":
        return numeric_actual <= numeric_expected if both else str(actual) <= expected_text
    if operator == ">":
        return numeric_actual > numeric_expected if both else str(actual) > expected_text
    if operator == "<":
        return numeric_actual < numeric_expected if both else str(actual) < expected_text
    if operator in {"==", "==="}:
        if both:
            return numeric_actual == numeric_expected
        return str(actual or "").strip().lower() == expected_text.lower()
    if operator in {"!=", "!=="}:
        if both:
            return numeric_actual != numeric_expected
        return str(actual or "").strip().lower() != expected_text.lower()
    if operator == "contains":
        return expected_text.lower() in str(actual or "").lower()
    return bool(actual)


def _field_value(
    field: str,
    context: dict | None,
    upstream: dict,
    resolved: dict[str, Any] | None = None,
) -> Any:
    key = field.strip() or "qa_score"
    if key.startswith("vars."):
        key = key[5:]
    if resolved and key in resolved:
        return resolved[key]
    for value in upstream.values():
        if isinstance(value, dict) and key in value:
            return value[key]
    sku = _sku(context)
    tasks = _tasks(context)
    scored = [task for task in tasks if isinstance(task.get("qa_score"), (int, float))]
    average = round(sum(float(task["qa_score"]) for task in scored) / len(scored), 2) if scored else 0
    known = {
        "qa_score": average,
        "avg_qa": average,
        "completed_count": sum(1 for task in tasks if task.get("status") == "COMPLETED"),
        "failed_count": sum(1 for task in tasks if task.get("status") == "FAILED"),
        "total_tasks": len(tasks),
        "target_lang": sku.get("target_lang") or "zh",
        "copy_style": sku.get("copy_style") or "luxury_minimal",
        "production_mode": sku.get("production_mode") or "image_and_video",
        "sku_code": sku.get("sku_code") or "",
        "product_name": sku.get("product_name") or "",
        "has_competitor": bool(sku.get("competitor_images")),
    }
    if key in known:
        return known[key]
    return sku.get(key)


def _require_sku(node_type: str, context: dict | None, started: float) -> dict | None:
    sku = _sku(context)
    if sku.get("id") or sku.get("sku_code"):
        return None
    return _error(node_type, "缺少当前 SKU，无法读取产品资料", started)


def _code_input(
    body: dict,
    context: dict | None,
    resolved: dict[str, Any] | None = None,
) -> dict:
    incoming = _upstream(body)
    sku = _sku(context)
    if not sku:
        return {**incoming, **(resolved or {}), "variables": resolved or {}}
    brand = _brand(context)
    return {
        **incoming,
        **(resolved or {}),
        "variables": resolved or {},
        "sku_code": sku.get("sku_code") or "",
        "product_name": sku.get("product_name") or "",
        "selling_points": sku.get("selling_points") or [],
        "target_lang": sku.get("target_lang") or "zh",
        "brand_name": brand.get("name") or "",
        "upstream": incoming,
    }


def _clean_prompt(text: str) -> str:
    prompt = " ".join(text.replace('"', " ").split())
    lowered = prompt.lower()
    if "no letters" not in lowered and "no watermark" not in lowered:
        prompt = f"{prompt}, empty safe area, no letters, no watermark".strip(" ,")
    return prompt[:700]


def _translate_parts(
    body: dict,
    context: dict | None,
    resolved: dict[str, Any] | None = None,
) -> tuple[str, str, str, str]:
    data = _data(body)
    sku = _sku(context)
    tasks = _tasks(context)
    lang = str(data.get("targetLang") or sku.get("target_lang") or "en")
    style = str(data.get("copyStyle") or sku.get("copy_style") or "luxury_minimal")
    primary = min(tasks, key=lambda task: int(task.get("slot_index") or 0)) if tasks else {}
    payload = primary.get("prompt_payload") if isinstance(primary.get("prompt_payload"), dict) else {}
    points = sku.get("selling_points") if isinstance(sku.get("selling_points"), list) else []
    values = resolved or {}
    title = str(
        values.get("title")
        or payload.get("overlay_copy_title")
        or sku.get("product_name")
        or ""
    )
    sub = str(
        values.get("sub")
        or payload.get("overlay_copy_sub")
        or " · ".join(str(item) for item in points[:2])
    )
    return title, sub, lang, style


def _translation_output(
    title: str,
    sub: str,
    lang: str,
    style: str,
    *,
    translated: bool | None = None,
    engine: str | None = None,
) -> dict:
    out: dict[str, Any] = {
        "title": title,
        "sub": sub,
        "lang": lang,
        "style": style,
        "direction": "rtl" if lang == "ar" else "ltr",
    }
    if translated is not None:
        out["translated"] = translated
    if engine is not None:
        out["engine"] = engine
    return out


def prepare_http(body: dict, context: dict | None, started: float) -> dict | PublicFetch:
    data, upstream, resolved, binding_errors = _resolved_scope(body)
    if binding_errors:
        return _error("httpNode", "；".join(binding_errors), started)
    method = str(data.get("method") or "POST").upper()
    if method not in {"GET", "POST", "PUT", "PATCH"}:
        method = "POST"
    endpoint = _fill_url(
        str(data.get("endpointUrl") or "").strip(),
        _vars(context, upstream, resolved),
    )
    if not endpoint:
        return _error("httpNode", "请先配置 HTTP 请求的目标 URL", started)
    host = (urlparse(endpoint).hostname or "").lower().rstrip(".")
    sku = _sku(context)
    preview = {
        "sku_code": sku.get("sku_code") or "",
        "product_name": sku.get("product_name") or "",
        "variables": resolved,
        "upstream": upstream,
    }
    if host == "example.com" or host.endswith(".example.com"):
        return _finish(
            "httpNode",
            "ok",
            f"模拟预览 ({method})，这是占位地址，还没有请求外部服务",
            {"dry_run": True, "method": method, "url": endpoint, "payload_preview": preview},
            started,
        )
    try:
        safe = assert_public_http_url(endpoint)
    except ValueError as exc:
        return _error("httpNode", str(exc), started)
    return PublicFetch(method, safe, preview)


_HTTP_NODE_SAFE_ENV_PREFIXES = ("ECOMFLOW_NODE_SECRET_", "CUSTOM_WEBHOOK_")
_HTTP_NODE_DEFAULT_ENV_VARS = frozenset({"CUSTOM_WEBHOOK_TOKEN"})


def is_allowed_http_auth_env(name: str) -> bool:
    """只允许显式白名单或专用前缀的环境变量被 HTTP 节点读取，防止外泄系统密钥。"""
    if not _ENV_NAME.match(name):
        return False
    if name in _HTTP_NODE_DEFAULT_ENV_VARS or name.startswith(_HTTP_NODE_SAFE_ENV_PREFIXES):
        return True
    from app.config import get_settings

    raw = str(getattr(get_settings(), "http_node_allowed_env_vars", "") or "")
    extra = {item.strip() for item in raw.split(",") if item.strip()}
    return name in extra


def _auth_headers(body: dict) -> dict[str, str]:
    headers = {
        "Accept": "application/json, text/plain;q=0.9",
        "User-Agent": "JaazStudio-Workflow/1.0",
    }
    name = str(_data(body).get("authEnvVar") or "").strip()
    if name:
        if not is_allowed_http_auth_env(name):
            raise ValueError(
                f"环境变量 {name} 不在 HTTP 节点允许列表内（需以 ECOMFLOW_NODE_SECRET_ / CUSTOM_WEBHOOK_ 开头或配置 HTTP_NODE_ALLOWED_ENV_VARS）"
            )
        token = os.environ.get(name)
        if token:
            headers["Authorization"] = f"Bearer {token}"
    return headers


async def _fetch_public(prepared: PublicFetch, headers: dict[str, str], started: float) -> dict:
    write_timeout = HTTP_WRITE_TIMEOUT if prepared.method != "GET" else None
    try:
        async with asyncio.timeout(write_timeout), httpx.AsyncClient(timeout=8, follow_redirects=False) as client:
            if prepared.method == "GET":
                response = await client.get(prepared.url, headers=headers)
            else:
                response = await client.request(prepared.method, prepared.url, headers=headers, json=prepared.payload)
    except (httpx.HTTPError, TimeoutError) as exc:
        result = _error("httpNode", f"公网请求失败：{exc.__class__.__name__}", started)
        if prepared.method != "GET":
            result["outcome_uncertain"] = True
        return result
    text = response.content[:2000].decode("utf-8", errors="replace")
    parsed: Any = text
    if response.headers.get("content-type", "").startswith("application/json"):
        try:
            parsed = json.loads(text)
        except ValueError:
            parsed = text
    if isinstance(parsed, (dict, list)):
        parsed = str(parsed)[:2000]
    summary = f"HTTP {response.status_code}"
    if response.is_redirect:
        summary = f"HTTP {response.status_code}，已停止在重定向前"
    result = _finish(
        "httpNode",
        "ok" if response.is_success else "error",
        summary,
        {"status": response.status_code, "ok": response.is_success, "url": prepared.url, "body": parsed},
        started,
        error=None if response.is_success else f"HTTP {response.status_code}",
    )
    if prepared.method != "GET" and not response.is_success:
        result["outcome_uncertain"] = True
    return result


async def _run_http_node(
    body: dict, prepared: PublicFetch, started: float, session: AsyncSession | None, workflow_run_id: str | None,
    retry_http_request_id: str | None,
) -> dict:
    try:
        headers = _auth_headers(body)
    except ValueError as exc:
        return _error("httpNode", str(exc), started)
    if prepared.method == "GET":
        return await _fetch_public(prepared, headers, started)
    if not get_settings().workflow_http_writes_enabled:
        return _error("httpNode", "恢复环境已暂停 HTTP 写入，请先核对接收端记录", started)
    if session is None or not body.get("skuId"):
        return _error("httpNode", "HTTP 写入必须绑定商品和发送记录", started)

    receipt, reserved = await reserve_http_write(
        sku_id=str(body["skuId"]), node_id=str(body.get("nodeId") or ""), run_id=workflow_run_id,
        method=prepared.method, url=prepared.url, retry_id=retry_http_request_id,
    )
    if receipt is None:
        return _error("httpNode", "原核对记录已被使用或与本次请求不匹配", started)
    if not reserved:
        result = _error("httpNode", f"HTTP 写入结果待核对，原请求编号 {receipt.id}", started)
    else:
        headers.update({"Content-Type": "application/json", "Idempotency-Key": receipt.id})
        result = await _fetch_public(prepared, headers, started)
        await finish_http_write(session, receipt.id, confirmed=result["status"] == "ok")
    result["http_request_id"] = receipt.id
    if result["status"] == "error":
        result["outcome_uncertain"] = True
        result["summary"] = f"HTTP 写入结果待核对，原请求编号 {receipt.id}"
    return result


def execute_node(body: dict, context: dict | None = None) -> dict:
    started = time.perf_counter()
    node_type = str(body.get("nodeType") or "")
    data, upstream, resolved, binding_errors = _resolved_scope(body)
    if binding_errors:
        return _error(node_type or "customNode", "；".join(binding_errors), started)
    sku = _sku(context)
    brand = _brand(context)
    tasks = _tasks(context)

    if node_type == "triggerNode":
        missing = _require_sku(node_type, context, started)
        if missing:
            return missing
        mode = str(data.get("triggerMode") or "manual")
        return _finish(
            node_type,
            "ok",
            f"已触发 · {sku.get('sku_code') or 'SKU'}",
            {
                "trigger_mode": mode,
                "cron": str(data.get("cronExpr") or "0 9 * * *") if mode == "schedule" else None,
                "sku_id": sku.get("id"),
                "sku_code": sku.get("sku_code"),
                "product_name": sku.get("product_name"),
                "triggered_at": now_iso(),
            },
            started,
        )

    if node_type == "sourceNode":
        missing = _require_sku(node_type, context, started)
        if missing:
            return missing
        images = sku.get("source_images") if isinstance(sku.get("source_images"), list) else []
        points = sku.get("selling_points") if isinstance(sku.get("selling_points"), list) else []
        return _finish(
            node_type,
            "ok",
            f"{len(images)} 张原图 · {len(points)} 条卖点",
            {
                "contract_version": 1,
                "port_kind": "image",
                "sku_code": sku.get("sku_code"),
                "product_name": sku.get("product_name"),
                "selling_points": points,
                "source_images": images,
                "competitor_images": sku.get("competitor_images") or [],
                "target_lang": sku.get("target_lang") or "zh",
            },
            started,
        )

    if node_type == "brandNode":
        missing = _require_sku(node_type, context, started)
        if missing:
            return missing
        if brand.get("name"):
            output = {
                "contract_version": 1,
                "port_kind": "brand",
                "brand_id": brand.get("id"),
                "name": brand.get("name"),
                "palette": brand.get("color_palette") or {},
                "lighting_style": brand.get("lighting_style") or "",
                "camera_lens": brand.get("camera_lens") or "",
                "negative_prompts": brand.get("negative_prompts") or "",
            }
            summary = f"已注入 {brand['name']}"
        else:
            output = {"name": "未绑定品牌"}
            summary = "未绑定品牌基因"
        return _finish(node_type, "ok", summary, output, started)

    if node_type == "plannerNode":
        missing = _require_sku(node_type, context, started)
        if missing:
            return missing
        source_payload = next(
            (
                value
                for value in upstream.values()
                if isinstance(value, dict) and "source_images" in value
            ),
            None,
        )
        brand_payload = next(
            (
                value
                for value in upstream.values()
                if isinstance(value, dict)
                and ("brand_id" in value or "palette" in value)
            ),
            None,
        )
        if source_payload is None:
            return _error(node_type, "Planner 缺少上游 image 端口数据", started)
        if brand_payload is None:
            return _error(node_type, "Planner 缺少上游 brand 端口数据", started)
        if not tasks:
            return _error(
                node_type,
                "当前 SKU 尚未生成生产计划，请先执行 VLM 策划",
                started,
            )
        task_contracts = [
            {
                "task_id": task.get("id"),
                "node_id": task.get("node_id"),
                "task_type": task.get("task_type"),
                "title": task.get("title"),
                "status": task.get("status"),
                "prompt_payload": task.get("prompt_payload") or {},
            }
            for task in tasks
        ]
        return _finish(
            node_type,
            "ok",
            f"已合并图像与品牌契约，输出 {len(task_contracts)} 个任务",
            {
                "contract_version": 1,
                "port_kind": "plan",
                "sku": {
                    "id": sku.get("id"),
                    "sku_code": sku.get("sku_code"),
                    "product_name": sku.get("product_name"),
                    "source_images": source_payload.get("source_images") or [],
                    "competitor_images": source_payload.get("competitor_images") or [],
                },
                "brand": brand_payload,
                "tasks": task_contracts,
            },
            started,
        )

    if node_type == "conditionNode":
        field = str(data.get("field") or "qa_score")
        operator = str(data.get("operator") or ">=")
        expected = str(data.get("value") if data.get("value") is not None else "8.0")
        actual = _field_value(field, context, upstream, resolved)
        matched = _compare(actual, operator, expected)
        branch = "true-out" if matched else "false-out"
        return _finish(
            node_type,
            "ok",
            f"{'TRUE' if matched else 'FALSE'} · {field}={actual} {operator} {expected}",
            {"matched": matched, "branch": branch, "field": field, "operator": operator, "expected": expected, "actual": actual},
            started,
            branch=branch,
        )

    if node_type == "mergeNode":
        mode = str(data.get("mergeMode") or "combine")
        entries = list(upstream.items())
        if mode == "append":
            merged: Any = [{"sourceId": key, "value": value} for key, value in entries]
        else:
            merged = {}
            for key, value in entries:
                if isinstance(value, dict):
                    merged.update(value)
                else:
                    merged[key] = value
        return _finish(
            node_type,
            "ok",
            f"已聚合 {len(entries)} 条上游分支 ({mode})",
            {"mode": mode, "branch_count": len(entries), "merged": merged},
            started,
        )

    if node_type == "codeNode":
        code = str(data.get("codeBody") or "return { ...input };")
        try:
            output = run_return_expression(
                code, _code_input(body, context, resolved)
            )
        except CodeRejected as exc:
            return _error(node_type, str(exc), started)
        summary = f"返回 {len(output)} 个字段" if isinstance(output, dict) else f"返回：{str(output)[:48]}"
        return _finish(node_type, "ok", summary, output, started)

    if node_type == "httpNode":
        prepared = prepare_http(body, context, started)
        if isinstance(prepared, dict):
            return prepared
        return _error(node_type, "公网地址需要由工作台发起请求", started)

    if node_type == "translateNode":
        title, sub, lang, style = _translate_parts(body, context, resolved)
        did_translate = False
        if lang in _KNOWN_LANGS:
            title, t_did = offline_translate_with_meta(title, lang)  # type: ignore[arg-type]
            sub, s_did = offline_translate_with_meta(sub, lang)  # type: ignore[arg-type]
            did_translate = t_did or s_did
        return _finish(
            node_type,
            "ok",
            f"{lang.upper()} · {title[:28]}",
            _translation_output(
                title, sub, lang, style, translated=did_translate, engine="offline_lexicon"
            ),
            started,
        )

    if node_type == "exportNode":
        missing = _require_sku(node_type, context, started)
        if missing:
            return missing
        provider = str(data.get("exportProvider") or "shopify")
        ready = [task for task in tasks if task.get("output_url")]
        return _finish(
            node_type,
            "ok",
            f"已整理 {len(ready)} 项本机资产清单，还没有同步到外部店铺",
            {
                "provider": provider,
                "synced": False,
                "sku_code": sku.get("sku_code"),
                "product_name": sku.get("product_name"),
                "target_lang": sku.get("target_lang") or "zh",
                "ready_assets_count": len(ready),
                "assets": [
                    {
                        "slot": task.get("slot_index"),
                        "type": task.get("task_type"),
                        "title": task.get("title"),
                        "qa_score": task.get("qa_score"),
                        "url": task.get("output_url"),
                    }
                    for task in ready
                ],
                "note": "这是本机清单。店铺同步要等授权完成后再做。",
            },
            started,
        )

    if node_type == "groupNode":
        return _finish(
            node_type,
            "ok",
            "节点组容器已跳过（非执行节点）",
            {"group": True, "skipped": True},
            started,
        )

    if node_type == "selectionGateNode":
        upstream_by_id = _upstream_by_id(body)
        tasks_by_id = {str(t.get("id") or ""): t for t in tasks if t.get("id")}
        tasks_by_node = {str(t.get("node_id") or ""): t for t in tasks if t.get("node_id")}
        candidates: list[dict[str, Any]] = []
        seen_keys: set[str] = set()
        for src_id, val in upstream_by_id.items():
            if not isinstance(val, dict):
                continue
            task_id = str(val.get("enqueued_task_id") or val.get("task_id") or "")
            task_row = tasks_by_id.get(task_id) or tasks_by_node.get(src_id)
            if task_row and not task_id:
                task_id = str(task_row.get("id") or "")
            image_url = (
                val.get("output_url")
                or val.get("image_url")
                or (task_row.get("output_url") if task_row else None)
            )
            if not image_url and isinstance(val.get("source_images"), list) and val["source_images"]:
                image_url = val["source_images"][0]
            key = f"{src_id}:{task_id}"
            if key in seen_keys:
                continue
            seen_keys.add(key)
            candidates.append(
                {
                    "node_id": src_id,
                    "task_id": task_id or None,
                    "label": (task_row.get("title") if task_row else None) or src_id,
                    "image_url": image_url,
                    "output_url": image_url,
                    "score": task_row.get("qa_score") if task_row else None,
                }
            )
        if not candidates and tasks:
            for task_row in tasks:
                if task_row.get("task_type") == "video":
                    continue
                if task_row.get("output_url"):
                    nid = str(task_row.get("node_id") or task_row.get("id"))
                    candidates.append(
                        {
                            "node_id": nid,
                            "task_id": task_row.get("id"),
                            "label": task_row.get("title") or nid,
                            "image_url": task_row.get("output_url"),
                            "output_url": task_row.get("output_url"),
                            "score": task_row.get("qa_score"),
                        }
                    )
        try:
            top_k = max(1, int(data.get("topK") or 1))
        except (TypeError, ValueError):
            top_k = 1
        task_contracts = [
            {
                "task_id": task.get("id"),
                "node_id": task.get("node_id"),
                "task_type": task.get("task_type"),
                "title": task.get("title"),
                "status": task.get("status"),
                "prompt_payload": task.get("prompt_payload") or {},
            }
            for task in tasks
        ]
        result = _finish(
            node_type,
            "ok",
            f"选优检查点：收集到 {len(candidates)} 个候选（Top {top_k} 放行）",
            {
                "contract_version": 1,
                "port_kind": "plan",
                "pause_for_selection": True,
                "top_k": top_k,
                "candidates": candidates,
                "tasks": task_contracts,
            },
            started,
        )
        result["pause_for_selection"] = True
        return result

    if node_type in {"promptNode", "llmNode", "customNode"}:
        variables = _vars(context, upstream, resolved)
        template = str(
            data.get("userTemplate")
            or data.get("promptText")
            or "商品「{{product_name}}」，卖点「{{selling_points}}」，品牌「{{brand_name}}」。"
        )
        prompt = _clean_prompt(_fill(template, variables))
        return _finish(node_type, "ok", "已整理成不含文字的画面描述", {"prompt": prompt}, started)

    return _error(node_type or "customNode", "这个节点没有可在本机试运行的动作", started)


async def run_canvas_node(
    body: dict, context: dict | None = None, *, session: AsyncSession | None = None, workflow_run_id: str | None = None,
    retry_http_request_id: str | None = None,
) -> dict:
    started = time.perf_counter()
    node_type = str(body.get("nodeType") or "")
    if node_type == "httpNode":
        prepared = prepare_http(body, context, started)
        if isinstance(prepared, dict):
            return prepared
        return await _run_http_node(body, prepared, started, session, workflow_run_id, retry_http_request_id)
    if node_type == "translateNode":
        _, _, resolved, binding_errors = _resolved_scope(body)
        if binding_errors:
            return _error(node_type, "；".join(binding_errors), started)
        title, sub, lang, style = _translate_parts(body, context, resolved)
        did_translate = False
        engine = "offline_lexicon"
        if lang in _KNOWN_LANGS:
            res = await translate_overlay_with_meta(
                title, sub, lang, copy_style=style  # type: ignore[arg-type]
            )
            title = str(res["title"])
            sub = str(res["sub"])
            did_translate = bool(res["translated"])
            engine = str(res["engine"])
        return _finish(
            node_type,
            "ok",
            f"{lang.upper()} · {title[:28]}",
            _translation_output(
                title, sub, lang, style, translated=did_translate, engine=engine
            ),
            started,
        )
    return execute_node(body, context)
