import asyncio
import copy
import hashlib
import json
import logging
import re
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal, Protocol

import httpx

from app.config import get_settings
from app.services.gpu_lease import gpu_lease, lease_gpu

if TYPE_CHECKING:
    from app.services.comfy_dispatch import ComfyDispatch

logger = logging.getLogger(__name__)
settings = get_settings()
WORKFLOW_DIR = Path(__file__).resolve().parent.parent / "comfy" / "workflows"
PROMPT_CANCEL_TIMEOUT_SECONDS = 5.0
PROMPT_SUBMIT_TIMEOUT_SECONDS = 25.0
SERVERLESS_RUN_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,255}\Z")


class RenderReceiptError(ValueError):
    pass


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
    video_frames: int | None = None,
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
        "video_frames": video_frames,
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
            if (
                workflow_key == "wf_i2v_video" and isinstance(node, dict)
                and node.get("class_type") == "ResizeAndPadImage"
                and isinstance(node.get("inputs"), dict)
            ):
                node["inputs"]["target_width"] = width
                node["inputs"]["target_height"] = height
    if workflow_key == "wf_i2v_video" and camera_movement.strip():
        node_id, field = bindings["prompt"]
        video_prompt = raw_wf[node_id]["inputs"][field]
        if camera_movement.strip().casefold() not in video_prompt.casefold():
            raw_wf[node_id]["inputs"][field] = f"{video_prompt}\nCamera movement: {camera_movement.strip()}"
    return raw_wf


@dataclass
class RemoteRunState:
    phase: Literal["pending", "done", "failed"]
    output_url: str | None = None
    error: str | None = None
    terminal: bool = False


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
    statuses = {status, vendor_status.lower()}
    if statuses & {"pending", "queued", "starting", "running", "processing", "uploading"}:
        return RemoteRunState("pending")
    done = bool(statuses & {"success", "completed", "succeeded"})
    failed = bool(statuses & {"failed", "error", "cancel", "cancelled", "canceled"})
    if failed:
        message = str(payload.get("error") or data.get("failedReason") or data.get("msg") or "渲染失败或已取消")
        return RemoteRunState("failed", error=message, terminal=True)
    url = _first_url(payload)
    if done or (url and (payload.get("outputs") or data.get("results"))):
        if not url:
            return RemoteRunState("failed", error="完成但没有结果地址", terminal=done)
        return RemoteRunState("done", output_url=url, terminal=done)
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

    async def _save_output(self, http: httpx.AsyncClient, filename: str, subfolder: str) -> str:
        from app.services.storage import store_bytes

        # This response comes from the configured ComfyUI origin, which may be
        # private. Keep its output retrieval on that origin without redirects.
        async with http.stream(
            "GET", f"{self.base_url}/view",
            params={"filename": filename, "subfolder": subfolder, "type": "output"},
            follow_redirects=False,
        ) as response:
            response.raise_for_status()
            content = bytearray()
            async for chunk in response.aiter_bytes():
                content.extend(chunk)
                if len(content) > 80_000_000:
                    raise RuntimeError("渲染结果超过 80 MB")
            mime = response.headers.get("content-type", "application/octet-stream").split(";", 1)[0]
        if not content:
            raise RuntimeError("渲染服务返回空文件")
        return await store_bytes(filename, bytes(content), mime)

    async def _cancel_prompt(self, http: httpx.AsyncClient, prompt_id: str) -> None:
        try:
            # ComfyUI prompt IDs are UUIDs. Restrict the URL to a single job.
            job_id = uuid.UUID(str(prompt_id))
            async with asyncio.timeout(PROMPT_CANCEL_TIMEOUT_SECONDS):
                response = await http.post(
                    f"{self.base_url}/api/jobs/{job_id}/cancel",
                    follow_redirects=False,
                )
                response.raise_for_status()
                result = response.json()
            if not isinstance(result, dict) or not isinstance(result.get("cancelled"), bool):
                raise ValueError("Invalid job cancellation response")
        except (httpx.HTTPError, TimeoutError, TypeError, ValueError) as exc:
            logger.warning("ComfyUI job cancellation could not be confirmed (%s)", type(exc).__name__)
        else:
            logger.info("ComfyUI job %s cancellation dispatched=%s", job_id, result["cancelled"])

    async def _queued_dispatch_id(
        self, http: httpx.AsyncClient, dispatch: "ComfyDispatch", prompt_id: str | None,
    ) -> str | None:
        response = await http.get(f"{self.base_url}/queue", follow_redirects=False)
        response.raise_for_status()
        queue = response.json()
        matches = set()
        for key in ("queue_running", "queue_pending"):
            entries = queue.get(key) if isinstance(queue, dict) else None
            if not isinstance(entries, list):
                raise ValueError("Invalid ComfyUI queue response")
            for entry in entries:
                if not isinstance(entry, list) or len(entry) < 4 or not isinstance(entry[1], str):
                    raise ValueError("Invalid ComfyUI queue entry")
                extra = entry[3]
                if entry[1] in (prompt_id, dispatch.client_id) or (
                    isinstance(extra, dict) and extra.get("client_id") == dispatch.client_id
                ):
                    matches.add(str(uuid.UUID(entry[1])))
        if len(matches) > 1:
            raise ValueError("Multiple jobs matched one ComfyUI submission")
        return next(iter(matches), None)

    async def reconcile_dispatch(self, dispatch: "ComfyDispatch", prompt_id: str | None) -> None:
        http, owns = self._borrow(PROMPT_CANCEL_TIMEOUT_SECONDS)
        try:
            async with asyncio.timeout(20):
                queued_id = await self._queued_dispatch_id(http, dispatch, prompt_id)
                if queued_id:
                    await dispatch.accepted(queued_id)
                    await self._cancel_prompt(http, queued_id)
                    if await self._queued_dispatch_id(http, dispatch, queued_id):
                        return
                elif prompt_id is None:
                    # A slow submit may still be validating. Absence from the
                    # queue is conclusive only for a previously accepted job.
                    response = await http.get(
                        f"{self.base_url}/history/{dispatch.client_id}", follow_redirects=False,
                    )
                    response.raise_for_status()
                    history = response.json()
                    if not isinstance(history, dict) or dispatch.client_id not in history:
                        logger.warning("ComfyUI submission remains unconfirmed for task %s", dispatch.task_id)
                        return
                await dispatch.clear()
        finally:
            if owns:
                await http.aclose()

    async def verify_terminal_receipt(self, run_id: str, request_id: str) -> str:
        try:
            prompt_id = str(uuid.UUID(run_id))
        except ValueError as exc:
            raise RenderReceiptError("ComfyUI 任务号必须是 UUID") from exc
        http, owns = self._borrow(PROMPT_CANCEL_TIMEOUT_SECONDS)
        try:
            response = await http.get(f"{self.base_url}/history/{prompt_id}", follow_redirects=False)
            response.raise_for_status()
            history = response.json()
            entry = history.get(prompt_id) if isinstance(history, dict) else None
            if not isinstance(entry, dict):
                raise RenderReceiptError("ComfyUI 尚未返回该任务的结束记录")
            prompt = entry.get("prompt")
            if (
                not isinstance(prompt, list) or len(prompt) < 4 or prompt[1] != prompt_id
                or not isinstance(prompt[3], dict) or prompt[3].get("client_id") != request_id
            ):
                raise RenderReceiptError("ComfyUI 历史记录与原请求编号不匹配")
            status = entry.get("status")
            if isinstance(status, dict):
                if status.get("status_str") == "success" and status.get("completed") is True:
                    return "success"
                if status.get("status_str") == "error" and status.get("completed") is False:
                    return "error"
            raise RenderReceiptError("ComfyUI 尚未确认任务结束")
        finally:
            if owns:
                await http.aclose()

    async def submit_and_wait(
        self,
        workflow_payload: dict[str, Any],
        timeout_seconds: int = 180,
        *,
        persist: bool = True,
        dispatch: "ComfyDispatch | None" = None,
    ) -> str:
        async with gpu_lease("comfy", max(900, timeout_seconds + 120)):
            await lease_gpu("comfy", max(900, timeout_seconds + 120))
            http, owns = self._borrow(30.0)
            pending_submission = None
            prompt_id = None
            try:
                body = {"prompt": workflow_payload, "client_id": str(uuid.uuid4())}
                if dispatch:
                    if not await dispatch.begin(self.base_url):
                        raise RuntimeError("该任务已取消、已更换队列代次或有尚未核实的渲染提交")
                    body.update(client_id=dispatch.client_id, prompt_id=dispatch.client_id)

                async def submit():
                    async with asyncio.timeout(PROMPT_SUBMIT_TIMEOUT_SECONDS):
                        return await http.post(f"{self.base_url}/prompt", json=body, follow_redirects=False)

                pending_submission = asyncio.create_task(submit())
                resp = await asyncio.shield(pending_submission)
                if dispatch and resp.status_code == 400:
                    rejection = resp.json()
                    if isinstance(rejection, dict) and isinstance(rejection.get("node_errors"), dict) and rejection.get("error"):
                        await dispatch.clear()
                resp.raise_for_status()
                prompt_id = resp.json()["prompt_id"]
                if dispatch:
                    prompt_id = str(uuid.UUID(prompt_id))
                    await dispatch.accepted(prompt_id)
                deadline = time.monotonic() + timeout_seconds
                while True:
                    hist_resp = await http.get(f"{self.base_url}/history/{prompt_id}")
                    hist_resp.raise_for_status()
                    history = hist_resp.json()
                    if prompt_id in history:
                        record = history[prompt_id]
                        if dispatch:
                            await dispatch.clear()
                        outputs = record.get("outputs", {})
                        for node_out in outputs.values():
                            for media_key in ("images", "gifs", "videos"):
                                items = node_out.get(media_key, [])
                                if items:
                                    filename = items[0]["filename"]
                                    subfolder = items[0].get("subfolder", "")
                                    if persist:
                                        return await self._save_output(http, filename, subfolder)
                                    return str(httpx.URL(f"{self.base_url}/view", params={
                                        "filename": filename, "subfolder": subfolder, "type": "output",
                                    }))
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
                        await self._cancel_prompt(http, prompt_id)
                        raise TimeoutError(f"ComfyUI 任务超时 ({timeout_seconds}s)")
                    await asyncio.sleep(2)
            except asyncio.CancelledError:
                if prompt_id is None and pending_submission is not None:
                    # The prompt may already be queued while its receipt is in transit.
                    try:
                        async with asyncio.timeout(PROMPT_CANCEL_TIMEOUT_SECONDS):
                            resp = await pending_submission
                            resp.raise_for_status()
                            prompt_id = resp.json()["prompt_id"]
                    except (httpx.HTTPError, TimeoutError, KeyError, TypeError, ValueError) as exc:
                        logger.warning("ComfyUI job ID unavailable after cancellation (%s)", type(exc).__name__)
                if prompt_id is not None:
                    try:
                        if dispatch:
                            await dispatch.accepted(str(uuid.UUID(prompt_id)))
                    finally:
                        await self._cancel_prompt(http, prompt_id)
                raise
            finally:
                try:
                    await lease_gpu("llm")
                finally:
                    if owns:
                        await http.aclose()


class ServerlessReceiptError(RenderReceiptError):
    """The gateway did not establish the identity or termination of a run."""


class ServerlessComfyAdapter:
    """Execute the workbench's Serverless gateway protocol."""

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

    @property
    def dispatch_origin(self) -> str:
        account = hashlib.sha256(self.api_key.encode()).hexdigest()
        return f"serverless:{self.base_url}\n{account}"

    def _run_url(self, run_id: str) -> str:
        if not SERVERLESS_RUN_ID.fullmatch(run_id):
            raise ValueError("渲染任务 ID 格式无效")
        return f"{self.base_url}/api/run/{run_id}"

    def _accepted_id(self, response: httpx.Response) -> str:
        response.raise_for_status()
        run_id = parse_submit_id(response.json())
        self._run_url(run_id)
        return run_id

    async def _read_run_payload(self, http: httpx.AsyncClient, run_id: str) -> dict[str, Any]:
        response = await http.get(self._run_url(run_id), follow_redirects=False)
        response.raise_for_status()
        payload = response.json()
        if not isinstance(payload, dict):
            raise ValueError("渲染任务状态格式无效")
        return payload

    async def _read_run(self, http: httpx.AsyncClient, run_id: str) -> RemoteRunState:
        payload = await self._read_run_payload(http, run_id)
        try:
            returned_id = parse_submit_id(payload)
        except ValueError:
            returned_id = run_id
        if returned_id != run_id:
            raise ValueError("渲染任务回执编号不一致")
        return parse_run_state(payload)

    async def verify_terminal_receipt(self, run_id: str, request_id: str) -> str:
        if not SERVERLESS_RUN_ID.fullmatch(run_id):
            raise ServerlessReceiptError("远端任务号格式无效")
        http, owns = self._borrow()
        try:
            async with asyncio.timeout(15):
                payload = await self._read_run_payload(http, run_id)
                # A gateway must supply its stored receipt, with both original IDs.
                if payload.get("run_id") != run_id:
                    raise ServerlessReceiptError("网关未返回匹配的远端任务号")
                if payload.get("request_id") != request_id:
                    raise ServerlessReceiptError("网关未返回匹配的原请求编号")
                status = str(payload.get("status") or "").lower()
                if status not in {"success", "succeeded", "completed", "failed", "cancelled", "canceled"}:
                    raise ServerlessReceiptError("远端任务尚未确认结束")
                return status
        finally:
            if owns:
                await http.aclose()

    async def reconcile_dispatch(self, dispatch: "ComfyDispatch", run_id: str | None) -> None:
        if not run_id:
            return
        http, owns = self._borrow()
        try:
            async with asyncio.timeout(15):
                state = await self._read_run(http, run_id)
                if not state.terminal:
                    response = await http.post(f"{self._run_url(run_id)}/cancel", follow_redirects=False)
                    response.raise_for_status()
                    state = await self._read_run(http, run_id)
                if state.terminal:
                    await dispatch.clear()
        finally:
            if owns:
                await http.aclose()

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
        dispatch: "ComfyDispatch | None" = None,
    ) -> str:
        http, owns = self._borrow()
        pending_submission = None
        run_id = None
        try:
            body: dict[str, Any] = {
                "workflow": workflow_payload,
                "workflow_api": workflow_payload,
            }
            if self.api_key:
                body["apiKey"] = self.api_key
            headers = None
            if dispatch:
                if not await dispatch.begin(self.dispatch_origin):
                    raise RuntimeError("该任务已取消、已更换队列代次或有尚未核实的渲染提交")
                headers = {"X-Request-ID": dispatch.client_id}

            async def submit():
                async with asyncio.timeout(PROMPT_SUBMIT_TIMEOUT_SECONDS):
                    return await http.post(f"{self.base_url}/api/run", json=body, headers=headers, follow_redirects=False)

            pending_submission = asyncio.create_task(submit())
            run_id = self._accepted_id(await asyncio.shield(pending_submission))
            if dispatch:
                await dispatch.accepted(run_id)
            deadline = time.monotonic() + timeout_seconds
            while True:
                state = await self._read_run(http, run_id)
                if dispatch and state.terminal:
                    await dispatch.clear()
                if state.phase == "done" and state.output_url:
                    return await _maybe_persist(state.output_url, persist)
                if state.phase == "failed":
                    raise RuntimeError(state.error or "serverless 渲染失败")
                if time.monotonic() >= deadline:
                    break
                await asyncio.sleep(poll_interval)
        except asyncio.CancelledError:
            if dispatch and not run_id and pending_submission is not None:
                try:
                    async with asyncio.timeout(PROMPT_CANCEL_TIMEOUT_SECONDS):
                        run_id = self._accepted_id(await pending_submission)
                except (httpx.HTTPError, TimeoutError, TypeError, ValueError) as exc:
                    logger.warning("Serverless run ID unavailable after cancellation (%s)", type(exc).__name__)
            if dispatch and run_id:
                await dispatch.accepted(run_id)
            raise
        finally:
            if pending_submission is not None and not pending_submission.done():
                pending_submission.cancel()
                await asyncio.gather(pending_submission, return_exceptions=True)
            if owns:
                await http.aclose()
        raise TimeoutError(f"Serverless 渲染超时 ({timeout_seconds}s)")


def get_render_executor(
    task_type: str = "image",
    *,
    override_mode: str | None = None,
    stage: Literal["draft", "final"] | None = None,
) -> ComfyUIClient | ServerlessComfyAdapter | Any:
    if override_mode is not None and str(override_mode).strip():
        mode = str(override_mode).strip().lower()
    elif stage is not None:
        from app.services.cloud_media_executor import resolve_routed_mode

        routed_task: Literal["image", "video"] = "video" if task_type == "video" else "image"
        mode = resolve_routed_mode(routed_task, stage=stage, cfg=settings)
    else:
        raw_mode = (
            getattr(settings, "comfyui_video_mode", "serverless")
            if task_type == "video"
            else getattr(settings, "comfyui_mode", "local")
        )
        mode = str(raw_mode or "local").strip().lower()

    if mode == "offline":
        from app.services.preview import LocalPreviewExecutor

        return LocalPreviewExecutor()
    if mode == "serverless":
        video_url = str(getattr(settings, "comfyui_video_serverless_url", "") or "").strip()
        image_url = str(getattr(settings, "comfyui_serverless_url", "") or "").strip()
        base_url = (video_url or image_url) if task_type == "video" else image_url
        if not base_url:
            label = "视频" if task_type == "video" else "Serverless"
            raise RuntimeError(f"{label}渲染服务器尚未配置")
        video_key = str(getattr(settings, "comfyui_video_api_key", "") or "")
        image_key = str(getattr(settings, "comfyui_api_key", "") or "")
        api_key = (video_key or image_key) if task_type == "video" else image_key
        return ServerlessComfyAdapter(base_url, api_key)
    if mode == "local":
        return ComfyUIClient()

    if task_type != "video" and mode in {"nano_banana", "gemini_image"}:
        from app.services.cloud_media_executor import NanoBananaImageExecutor

        return NanoBananaImageExecutor(
            api_key=str(getattr(settings, "gemini_api_key", "") or ""),
            model=str(
                getattr(settings, "nano_banana_model", "gemini-nano-banana-3")
                or "gemini-nano-banana-3"
            ),
        )

    if task_type == "video" and mode in {"gemini_video", "kling_api", "seedance_api"}:
        from app.services.cloud_media_executor import CloudVideoExecutor

        if mode == "gemini_video":
            return CloudVideoExecutor(
                "gemini_video",
                api_key=str(getattr(settings, "gemini_api_key", "") or ""),
                model=str(
                    getattr(settings, "gemini_video_model", "gemini-omni-1.2-flash")
                    or "gemini-omni-1.2-flash"
                ),
            )
        if mode == "kling_api":
            return CloudVideoExecutor(
                "kling_api",
                api_key=str(getattr(settings, "kling_api_key", "") or ""),
                base_url=str(
                    getattr(settings, "kling_api_base_url", "https://api.klingai.com") or ""
                ),
                model=str(
                    getattr(settings, "kling_video_model", "kling-v2-master") or "kling-v2-master"
                ),
            )
        return CloudVideoExecutor(
            "seedance_api",
            api_key=str(getattr(settings, "seedance_api_key", "") or ""),
            base_url=str(getattr(settings, "seedance_api_base_url", "") or ""),
            model=str(
                getattr(settings, "seedance_video_model", "seedance-2.0") or "seedance-2.0"
            ),
        )

    return ComfyUIClient()


def configured_serverless_renderers() -> dict[str, ServerlessComfyAdapter]:
    renderers = {}
    for task_type in ("image", "video"):
        try:
            executor = get_render_executor(task_type)
        except RuntimeError:
            continue
        if isinstance(executor, ServerlessComfyAdapter):
            renderers[executor.dispatch_origin] = executor
    return renderers
