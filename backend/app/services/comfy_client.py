import asyncio
import copy
import json
import logging
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal, Protocol

import httpx

from app.config import get_settings
from app.services.gpu_lease import gpu_lease, lease_gpu

logger = logging.getLogger(__name__)
settings = get_settings()
WORKFLOW_DIR = Path(__file__).resolve().parent.parent / "comfy" / "workflows"


def build_parameterized_workflow(
    workflow_key: str,
    *,
    image_path: str,
    prompt: str,
    negative_prompt: str = "text, watermark, logo, blurry, deformed",
    seed: int = 42,
    moodboard_path: str = "",
    camera_movement: str = "",
    mask_path: str = "",
    width: int | None = None,
    height: int | None = None,
    left: int | None = None,
    top: int | None = None,
    right: int | None = None,
    bottom: int | None = None,
) -> dict[str, Any]:
    """读取固化的 ComfyUI API JSON，按 _meta_bindings 注入参数后剥离元数据键。"""
    wf_file = WORKFLOW_DIR / f"{workflow_key}.json"
    if not wf_file.exists():
        raise FileNotFoundError(f"未找到固化的 ComfyUI 工作流模板: {wf_file}")

    raw_wf: dict[str, Any] = copy.deepcopy(json.loads(wf_file.read_text(encoding="utf-8")))
    bindings: dict[str, list[str]] = raw_wf.pop("_meta_bindings", {})
    replacements: dict[str, Any] = {
        "image_path": image_path,
        "prompt": prompt,
        "negative_prompt": negative_prompt,
        "seed": seed,
        "moodboard_path": moodboard_path,
        "camera_movement": camera_movement,
        "mask_path": mask_path,
        "width": width,
        "height": height,
        "left": left,
        "top": top,
        "right": right,
        "bottom": bottom,
    }
    for param_name, value in replacements.items():
        if value in {None, ""}:
            continue
        target = bindings.get(param_name)
        if target and len(target) == 2:
            node_id, input_field = target
            node = raw_wf.get(node_id)
            if isinstance(node, dict) and "inputs" in node:
                node["inputs"][input_field] = value
    if width and height:
        for node in raw_wf.values():
            if (
                isinstance(node, dict)
                and node.get("class_type") == "ImageScale"
                and isinstance(node.get("inputs"), dict)
            ):
                node["inputs"]["width"] = width
                node["inputs"]["height"] = height
    return raw_wf


@dataclass
class RemoteRunState:
    phase: Literal["pending", "done", "failed"]
    output_url: str | None = None
    error: str | None = None


def parse_submit_id(payload: dict[str, Any]) -> str:
    for key in ("run_id", "prompt_id", "id", "task_id"):
        if payload.get(key):
            return str(payload[key])
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    for key in ("taskId", "task_id", "id"):
        if data.get(key):
            return str(data[key])
    raise ValueError("无法解析渲染任务 ID")


def _first_url(payload: dict[str, Any]) -> str | None:
    outputs = payload.get("outputs")
    if isinstance(outputs, list):
        for item in outputs:
            if isinstance(item, dict) and item.get("url"):
                return str(item["url"])
    if isinstance(outputs, dict):
        for node_out in outputs.values():
            if not isinstance(node_out, dict):
                continue
            for media_key in ("images", "gifs", "videos"):
                items = node_out.get(media_key) or []
                if items and isinstance(items[0], dict):
                    if items[0].get("url"):
                        return str(items[0]["url"])
                    filename = items[0].get("filename")
                    if filename:
                        subfolder = items[0].get("subfolder", "")
                        return f"filename={filename}&subfolder={subfolder}"
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    results = data.get("results") or data.get("outputs") or []
    if isinstance(results, list):
        for item in results:
            if isinstance(item, dict) and (item.get("url") or item.get("fileUrl")):
                return str(item.get("url") or item.get("fileUrl"))
    for key in ("fileUrl", "url", "output_url"):
        if payload.get(key):
            return str(payload[key])
        if data.get(key):
            return str(data[key])
    return None


def parse_run_state(payload: dict[str, Any]) -> RemoteRunState:
    status = str(payload.get("status") or "").lower()
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    vendor_status = str(data.get("taskStatus") or data.get("status") or "").upper()
    done = status in {"success", "completed", "succeeded"} or vendor_status in {"SUCCESS", "COMPLETED"}
    failed = status in {"failed", "error"} or vendor_status in {"FAILED", "ERROR"}
    url = _first_url(payload)
    if done or (url and (payload.get("outputs") or data.get("results"))):
        if not url:
            return RemoteRunState("failed", error="完成但没有结果地址")
        return RemoteRunState("done", output_url=url)
    if failed:
        message = str(payload.get("error") or data.get("failedReason") or data.get("msg") or "渲染失败")
        return RemoteRunState("failed", error=message)
    return RemoteRunState("pending")


class RenderExecutor(Protocol):
    async def upload_image(self, content: bytes, filename: str) -> str: ...

    async def submit_and_wait(
        self,
        workflow_payload: dict[str, Any],
        timeout_seconds: int = 180,
        *,
        persist: bool = True,
    ) -> str: ...


async def _maybe_persist(url: str, persist: bool) -> str:
    if not persist or url.startswith("filename="):
        return url
    try:
        from app.services.storage import persist_remote_asset

        return await persist_remote_asset(url)
    except Exception as exc:
        if settings.app_env.strip().lower() == "production":
            raise
        logger.info("keep origin render url after persist miss: %s", exc)
        return url


class ComfyUIClient:
    """本地 / 自建 ComfyUI：上传素材、提交 prompt、轮询 history。"""

    def __init__(self, base_url: str | None = None, http: httpx.AsyncClient | None = None) -> None:
        self.base_url = (base_url or settings.comfyui_base_url).rstrip("/")
        self._http = http

    def _borrow(self, timeout: float) -> tuple[httpx.AsyncClient, bool]:
        if self._http is not None:
            return self._http, False
        return httpx.AsyncClient(timeout=timeout), True

    async def upload_image(self, content: bytes, filename: str) -> str:
        http, owns = self._borrow(60.0)
        try:
            resp = await http.post(
                f"{self.base_url}/upload/image",
                files={"image": (filename, content, "application/octet-stream")},
                data={"overwrite": "true", "type": "input"},
            )
            resp.raise_for_status()
            body = resp.json()
            name = str(body.get("name") or filename)
            subfolder = str(body.get("subfolder") or "")
            return f"{subfolder}/{name}" if subfolder else name
        finally:
            if owns:
                await http.aclose()

    async def submit_and_wait(
        self,
        workflow_payload: dict[str, Any],
        timeout_seconds: int = 180,
        *,
        persist: bool = True,
    ) -> str:
        async with gpu_lease("comfy", max(900, timeout_seconds + 120)):
            await lease_gpu("comfy", max(900, timeout_seconds + 120))
            client_id = str(uuid.uuid4())
            http, owns = self._borrow(30.0)
            try:
                resp = await http.post(
                    f"{self.base_url}/prompt",
                    json={"prompt": workflow_payload, "client_id": client_id},
                )
                resp.raise_for_status()
                prompt_id = resp.json()["prompt_id"]
                deadline = time.monotonic() + timeout_seconds
                while True:
                    hist_resp = await http.get(f"{self.base_url}/history/{prompt_id}")
                    hist_resp.raise_for_status()
                    history = hist_resp.json()
                    if prompt_id in history:
                        record = history[prompt_id]
                        outputs = record.get("outputs", {})
                        for node_out in outputs.values():
                            for media_key in ("images", "gifs", "videos"):
                                items = node_out.get(media_key, [])
                                if items:
                                    filename = items[0]["filename"]
                                    subfolder = items[0].get("subfolder", "")
                                    view = (
                                        f"{self.base_url}/view?filename={filename}"
                                        f"&subfolder={subfolder}&type=output"
                                    )
                                    return await _maybe_persist(view, persist)
                        status = record.get("status")
                        status = status if isinstance(status, dict) else {}
                        if str(status.get("status_str") or "").lower() in {
                            "error",
                            "failed",
                        }:
                            message = "未知执行错误"
                            for event in status.get("messages") or []:
                                if (
                                    isinstance(event, list)
                                    and len(event) == 2
                                    and event[0] == "execution_error"
                                    and isinstance(event[1], dict)
                                ):
                                    message = str(
                                        event[1].get("exception_message")
                                        or event[1].get("message")
                                        or message
                                    )
                                    break
                            raise RuntimeError(f"ComfyUI 执行失败: {message}")
                        if status.get("completed"):
                            raise RuntimeError("ComfyUI 已完成但没有返回媒体输出")
                    if time.monotonic() >= deadline:
                        break
                    await asyncio.sleep(2)
            finally:
                await lease_gpu("llm")
                if owns:
                    await http.aclose()
        raise TimeoutError(f"ComfyUI 任务超时 ({timeout_seconds}s)")


class ServerlessComfyAdapter:
    """RunningHub / ComfyDeploy 风格的 REST 执行器。"""

    def __init__(
        self,
        base_url: str | None = None,
        api_key: str | None = None,
        http: httpx.AsyncClient | None = None,
    ) -> None:
        resolved = base_url or settings.comfyui_serverless_url or settings.comfyui_base_url
        self.base_url = resolved.rstrip("/")
        self.api_key = api_key if api_key is not None else settings.comfyui_api_key
        self._http = http

    def _borrow(self) -> tuple[httpx.AsyncClient, bool]:
        if self._http is not None:
            return self._http, False
        headers: dict[str, str] = {}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        return httpx.AsyncClient(timeout=40.0, headers=headers), True

    async def upload_image(self, content: bytes, filename: str) -> str:
        http, owns = self._borrow()
        try:
            resp = await http.post(
                f"{self.base_url}/api/upload",
                files={"image": (filename, content, "application/octet-stream")},
            )
            resp.raise_for_status()
            body = resp.json()
            data = body.get("data") if isinstance(body.get("data"), dict) else {}
            return str(body.get("url") or body.get("name") or data.get("url") or data.get("fileName") or filename)
        finally:
            if owns:
                await http.aclose()

    async def submit_and_wait(
        self,
        workflow_payload: dict[str, Any],
        timeout_seconds: int = 180,
        *,
        persist: bool = True,
        poll_interval: float = 2.0,
    ) -> str:
        http, owns = self._borrow()
        try:
            body: dict[str, Any] = {
                "workflow": workflow_payload,
                "workflow_api": workflow_payload,
            }
            if self.api_key:
                body["apiKey"] = self.api_key
            resp = await http.post(f"{self.base_url}/api/run", json=body)
            resp.raise_for_status()
            run_id = parse_submit_id(resp.json())
            deadline = time.monotonic() + timeout_seconds
            while True:
                poll = await http.get(f"{self.base_url}/api/run/{run_id}")
                poll.raise_for_status()
                state = parse_run_state(poll.json())
                if state.phase == "done" and state.output_url:
                    return await _maybe_persist(state.output_url, persist)
                if state.phase == "failed":
                    raise RuntimeError(state.error or "serverless 渲染失败")
                if time.monotonic() >= deadline:
                    break
                await asyncio.sleep(poll_interval)
        finally:
            if owns:
                await http.aclose()
        raise TimeoutError(f"Serverless 渲染超时 ({timeout_seconds}s)")


def get_render_executor(task_type: str = "image") -> ComfyUIClient | ServerlessComfyAdapter | Any:
    mode = (
        settings.comfyui_video_mode.lower()
        if task_type == "video"
        else settings.comfyui_mode.lower()
    )
    if mode == "offline":
        from app.services.preview import LocalPreviewExecutor

        return LocalPreviewExecutor()
    if mode == "serverless":
        video_url = settings.comfyui_video_serverless_url.strip()
        base_url = (
            video_url or settings.comfyui_serverless_url.strip()
            if task_type == "video"
            else settings.comfyui_serverless_url.strip()
        )
        if not base_url:
            label = "视频" if task_type == "video" else "Serverless"
            raise RuntimeError(f"{label}渲染服务器尚未配置")
        api_key = (
            settings.comfyui_video_api_key or settings.comfyui_api_key
            if task_type == "video"
            else settings.comfyui_api_key
        )
        return ServerlessComfyAdapter(base_url, api_key)
    return ComfyUIClient()
