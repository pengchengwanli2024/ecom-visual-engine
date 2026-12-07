"""Visual production contracts for checklist, image sets, hash/rights, and review gates.

Reimplemented on the current FastAPI / Postgres / Redis / ARQ / xyflow stack,
against SKU columns and sku_artifacts that already exist. This module does not
submit to a marketplace, enqueue video, replace QC, or open a second ledger.

Video commerce/ops stays locked. VIDEO_COMMERCE_UNLOCKED is a constant False.
A configured serverless URL, a local sample, or an environment variable does
not unlock it.

evidence_class is only a media category: product_evidence, real_ugc, ai_ad,
showcase_video. Review gates and production checklists are documents and use
artifact_type. content_sha256 stores a hash of media bytes only. A document
with no media bytes leaves that column null; a JSON fingerprint is not a
content hash.

can_create_request means an image brief is complete enough to draft. It is
not generation_authorized and it is not executable. Both of those stay false.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
import re
from pathlib import Path
from typing import Any, get_args
from urllib.parse import urlsplit

from pydantic import ValidationError

from app.config import get_settings
from app.schemas import AspectRatio, MarketplaceProfile, ProductClaimEvidence
from app.services.ozon_product_image import dimensions_for_ratio, profile_to_meta

# Existing product / studio fields. Prep packages may only project onto these.
EXISTING_PRODUCT_FIELDS = frozenset(
    {
        "sku_code",
        "product_name",
        "selling_points",
        "source_images",
        "cutout_image_url",
        "competitor_images",
        "competitor_analysis",
        "claim_evidence",
        "delivery_checks",
        "marketplace_profile",
        "production_mode",
        "product_material_features",
        "target_lang",
        "extra_videos",
    }
)
CLAIM_FIELDS = frozenset({"claim", "evidence", "localized_claim", "status"})
LISTING_FIELDS = (
    "sku",
    "title",
    "description",
    "category_id",
    "price",
    "currency",
    "quantity",
    "image_refs",
)
IGNORED_LISTING_FIELDS = (
    "description",
    "category_id",
    "price",
    "currency",
    "quantity",
)
TARGET_LANGS = frozenset({"en", "zh", "ja", "fr", "de", "ar", "ru"})
PRODUCTION_MODES = frozenset({"image_only", "video_only", "image_and_video"})
ASPECTS = frozenset(get_args(AspectRatio))
MARKETPLACES = frozenset(get_args(MarketplaceProfile))
RIGHTS_STATUSES = frozenset({"unknown", "reference_only", "authorized", "self_owned"})
RIGHTS_WITH_PROOF = frozenset({"authorized", "self_owned"})
MEDIA_ROLES = frozenset({"original", "generated", "document"})
EVIDENCE_CLASSES = frozenset(
    {"product_evidence", "real_ugc", "ai_ad", "showcase_video"}
)
MEDIA_KINDS = frozenset({"image", "video"})
GATE_STATES = frozenset({"PASS", "FAIL", "BLOCKED", "HOLD"})
GATE_DECISIONS = frozenset({"rejected", "reviewed", "hold"})
REQUIRED_GATES = (
    "product_evidence",
    "media_rights",
    "image_set",
    "video_isolation",
)
IMAGE_FORMATS = (
    "product_main",
    "product_features",
    "product_detail",
    "usage_scene",
    "product_gallery",
    "detail_page",
)
VIDEO_FORMATS = ("ugc_video", "showcase_video")
VIDEO_EXTENSIONS = frozenset(
    {".mp4", ".webm", ".mov", ".m4v", ".mkv", ".avi", ".m3u8", ".mpg", ".mpeg"}
)
IMAGE_EXTENSIONS = frozenset(
    {
        ".png",
        ".jpg",
        ".jpeg",
        ".webp",
        ".gif",
        ".bmp",
        ".tif",
        ".tiff",
        ".heic",
        ".heif",
        ".avif",
    }
)
# Documents recorded on sku_artifacts. These names are artifact_type values,
# never evidence_class values.
DOCUMENT_ARTIFACT_TYPES = frozenset(
    {
        "review_gate",
        "production_checklist",
        "platform_image_set",
        "prep_package_receipt",
    }
)
SHA_RE = re.compile(r"[a-f0-9]{64}")
SET_MIN = 5
SET_MAX = 10
# Operator decision is still open. Do not read this from the environment.
VIDEO_COMMERCE_UNLOCKED = False


class VisualContractError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def canonical(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def digest(value: Any) -> str:
    return hashlib.sha256(canonical(value).encode("utf-8")).hexdigest()


def content_sha256(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def media_reference_kind(value: str) -> str:
    """Classify a URL or data reference as video, image, or unknown.

    unknown is not a confirmed image. Callers must not treat a false
    is_video_reference() result as proof that the address is an image.
    A product-evidence URL with no file extension and no attached bytes
    stays unknown and is held or rejected.
    """
    text = str(value or "").strip()
    if not text:
        return "unknown"
    lowered = text.lower()
    if lowered.startswith("data:video/") or lowered.startswith("video/"):
        return "video"
    if lowered.startswith("data:image/"):
        return "image"
    path = lowered
    if "://" in lowered or lowered.startswith("/"):
        path = urlsplit(lowered).path
    path = path.split("?", 1)[0].split("#", 1)[0]
    suffix = Path(path).suffix
    if suffix in VIDEO_EXTENSIONS:
        return "video"
    if suffix in IMAGE_EXTENSIONS:
        return "image"
    return "unknown"


def is_video_reference(value: str) -> bool:
    """True only when the reference is positively a video.

    False means "not a known video", which includes extensionless URLs.
    That is not a confirmed image. Use media_reference_kind() for the
    three-way boundary.
    """
    return media_reference_kind(value) == "video"


def is_confirmed_image_reference(value: str) -> bool:
    """True only when the path or data header names a known image type."""
    return media_reference_kind(value) == "image"


def _split_media_refs(values: list[Any]) -> tuple[list[Any], list[Any], list[Any]]:
    videos: list[Any] = []
    images: list[Any] = []
    unknown: list[Any] = []
    for item in values:
        kind = media_reference_kind(str(item))
        if kind == "video":
            videos.append(item)
        elif kind == "image":
            images.append(item)
        else:
            unknown.append(item)
    return videos, images, unknown


def _require_confirmed_image_url(value: str, *, field: str) -> str:
    """Product-evidence URLs without bytes must name an image type."""
    if is_video_reference(value):
        raise VisualContractError(
            "video_pollutes_product_evidence",
            f"{field}不能放入视频",
        )
    if not is_confirmed_image_reference(value):
        raise VisualContractError(
            "insufficient_evidence",
            f"{field}没有可识别的图片扩展名，也没有内容字节，不能确认为图片",
        )
    return value


def sniff_media_kind(raw: bytes) -> str:
    if raw.startswith(b"\x89PNG\r\n\x1a\n") or raw.startswith(b"\xff\xd8\xff"):
        return "image"
    if raw.startswith(b"GIF87a") or raw.startswith(b"GIF89a"):
        return "image"
    if raw.startswith(b"RIFF") and raw[8:12] == b"WEBP":
        return "image"
    if len(raw) >= 12 and raw[4:8] == b"ftyp":
        # HEIC/AVIF use an ftyp box. Other brands stay video.
        if raw[8:12] in {
            b"heic",
            b"heix",
            b"hevc",
            b"hevx",
            b"mif1",
            b"msf1",
            b"avif",
            b"avis",
        }:
            return "image"
        return "video"
    if raw.startswith(b"\x1a\x45\xdf\xa3"):
        return "video"
    if raw.startswith(b"RIFF") and raw[8:12] == b"AVI ":
        return "video"
    return "unknown"


def _data_url_bytes(value: str) -> bytes | None:
    text = value.strip()
    if not text.lower().startswith("data:") or "," not in text:
        return None
    header, payload = text.split(",", 1)
    if ";base64" not in header.lower():
        return None
    try:
        raw = base64.b64decode(payload, validate=True)
    except (binascii.Error, ValueError):
        return None
    if not raw or len(raw) > 15 * 1024 * 1024:
        return None
    return raw


def assert_folder_media_allowed(
    folder: str,
    raw_url: str,
    evidence_class: str | None = None,
) -> None:
    """Source, competitor, and logo folders are product evidence and stay images."""
    sniffed = _data_url_bytes(raw_url)
    if (
        folder in {"source", "competitor", "logo"}
        and sniffed is not None
        and sniff_media_kind(sniffed) == "video"
    ):
        raise VisualContractError(
            "video_pollutes_product_evidence",
            "视频字节不能写入货源图、竞品图或标识等产品证据",
        )
    if evidence_class == "product_evidence" and (
        folder == "video" or is_video_reference(raw_url)
    ):
        raise VisualContractError(
            "video_pollutes_product_evidence",
            "视频不能写入产品证据",
        )
    if folder in {"source", "competitor", "logo"} and is_video_reference(raw_url):
        raise VisualContractError(
            "video_pollutes_product_evidence",
            "视频不能写入货源图、竞品图或标识等产品证据",
        )
    if folder in {"source", "competitor", "logo"}:
        sniffed_kind = sniff_media_kind(sniffed) if sniffed is not None else None
        if sniffed_kind != "image" and media_reference_kind(raw_url) != "image":
            raise VisualContractError(
                "insufficient_evidence",
                "无扩展名且无内容字节的地址不能确认为产品图片",
            )
    if evidence_class == "real_ugc" and folder in {"source", "competitor", "logo"}:
        raise VisualContractError(
            "real_ugc_not_product_evidence",
            "真实 UGC 与产品证据分开存放",
        )
    if evidence_class == "ai_ad" and folder in {"source", "competitor", "logo"}:
        raise VisualContractError(
            "ai_ad_not_product_evidence",
            "AI 广告与产品证据、真实 UGC 分开存放",
        )


def planning_enqueue_ids(tasks: list[dict[str, Any]]) -> list[str]:
    """Planner may queue image tasks only. Video stays paused for human approval."""
    selected: list[str] = []
    for task in tasks:
        if task.get("task_type") == "video":
            continue
        if task.get("status") != "PENDING":
            continue
        task_id = str(task.get("id") or "")
        if task_id:
            selected.append(task_id)
    return selected


def _sha(value: Any, code: str) -> str:
    if not isinstance(value, str) or SHA_RE.fullmatch(value) is None:
        raise VisualContractError(code, "需要 64 位小写 sha256")
    return value


def _text(value: Any, maximum: int, *, allow_empty: bool = False) -> str:
    if not isinstance(value, str) or len(value) > maximum:
        raise VisualContractError("visual_invalid_text", "文本缺失或超长")
    if any(ord(char) < 32 and char not in "\n\t" for char in value):
        raise VisualContractError("visual_invalid_text", "文本含有控制字符")
    cleaned = value.strip()
    if not allow_empty and not cleaned:
        raise VisualContractError("visual_invalid_text", "文本不能为空")
    return cleaned


def _https_image(value: Any) -> str:
    if not isinstance(value, str):
        raise VisualContractError("listing_invalid_images", "图片地址必须是字符串")
    text = value.strip()
    if is_video_reference(text):
        raise VisualContractError(
            "video_pollutes_product_evidence",
            "准备包图片栏不能放入视频",
        )
    if not is_confirmed_image_reference(text):
        raise VisualContractError(
            "insufficient_evidence",
            "准备包图片地址没有可识别的图片扩展名，不能确认为产品图片",
        )
    try:
        parsed = urlsplit(text)
    except ValueError as exc:
        raise VisualContractError("listing_invalid_images", "图片地址无法解析") from exc
    if (
        parsed.scheme != "https"
        or not parsed.hostname
        or parsed.username
        or parsed.password
        or parsed.port not in (None, 443)
    ):
        raise VisualContractError("listing_invalid_images", "准备包图片只接受公开 HTTPS 图片")
    return text


def _decode_content(value: Any) -> bytes | None:
    if value in (None, ""):
        return None
    if not isinstance(value, str):
        raise VisualContractError("evidence_invalid_image_upload", "内容必须是 base64")
    try:
        raw = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise VisualContractError("evidence_invalid_image_upload", "内容不是有效 base64") from exc
    if not raw or len(raw) > 15 * 1024 * 1024:
        raise VisualContractError("evidence_invalid_image_upload", "内容为空或超过 15MB")
    return raw


def inspect_media_artifact(raw: dict[str, Any]) -> tuple[dict[str, Any], list[dict[str, str]]]:
    if not isinstance(raw, dict):
        raise VisualContractError("visual_artifact_invalid", "产物必须是对象")
    evidence_class = raw.get("evidence_class")
    media_role = raw.get("media_role")
    media_kind = raw.get("media_kind")
    rights_status = raw.get("rights_status")
    if evidence_class not in EVIDENCE_CLASSES:
        raise VisualContractError("visual_artifact_invalid", "证据类别不在契约内")
    if media_role not in MEDIA_ROLES:
        raise VisualContractError("visual_artifact_invalid", "素材角色不在契约内")
    if media_kind not in MEDIA_KINDS:
        raise VisualContractError("visual_artifact_invalid", "素材种类必须是 image 或 video")
    if rights_status not in RIGHTS_STATUSES:
        raise VisualContractError("evidence_invalid_rights", "权利状态不在契约内")
    url = _text(raw.get("url"), 500)
    label = _text(raw.get("label", ""), 200, allow_empty=True)
    rights_evidence = _text(raw.get("rights_evidence", ""), 1000, allow_empty=True)
    declared_sha = _sha(raw.get("content_sha256"), "evidence_image_hash_mismatch")
    raw_bytes = _decode_content(raw.get("content_base64"))
    verified = False
    resolved_kind = str(media_kind)
    url_kind = media_reference_kind(url)
    if raw_bytes is not None:
        actual = content_sha256(raw_bytes)
        if actual != declared_sha:
            raise VisualContractError("evidence_image_hash_mismatch", "内容哈希与申报不一致")
        sniffed = sniff_media_kind(raw_bytes)
        if sniffed == "unknown":
            raise VisualContractError("evidence_image_format_unsupported", "无法识别图片或视频内容")
        if sniffed != media_kind:
            if evidence_class == "product_evidence" and sniffed == "video":
                resolved_kind = "video"
            else:
                raise VisualContractError(
                    "visual_artifact_invalid",
                    "内容字节与申报的图片/视频种类不一致",
                )
        else:
            resolved_kind = sniffed
        verified = True
    elif evidence_class == "product_evidence" and (
        media_kind == "video" or url_kind == "video"
    ):
        resolved_kind = "video"
    elif url_kind == "video" and media_kind == "image":
        raise VisualContractError("visual_artifact_invalid", "地址是视频但申报为图片")
    elif evidence_class == "product_evidence" and url_kind != "image":
        # No media bytes and no image extension. Do not confirm this as an image.
        resolved_kind = "unknown"
    issues: list[dict[str, str]] = []
    if (
        evidence_class == "product_evidence"
        and raw_bytes is None
        and resolved_kind == "unknown"
    ):
        issues.append(
            {
                "code": "insufficient_evidence",
                "detail": "产品证据地址没有可识别的图片扩展名，也没有内容字节，不能确认为图片",
            }
        )
    if evidence_class == "product_evidence" and resolved_kind == "video":
        issues.append(
            {
                "code": "video_pollutes_product_evidence",
                "detail": "产品证据只接受图片，视频不能进入货源或商品证据",
            }
        )
    if evidence_class == "product_evidence" and media_role == "generated":
        issues.append(
            {
                "code": "ai_ad_not_product_evidence",
                "detail": "生成稿属于 AI 广告或展示稿，不能当作产品证据",
            }
        )
    if evidence_class == "real_ugc" and media_role != "original":
        issues.append(
            {
                "code": "real_ugc_not_product_evidence",
                "detail": "真实 UGC 必须是实拍来源，不能标成生成稿或产品证据",
            }
        )
    if evidence_class == "ai_ad" and media_role != "generated":
        issues.append(
            {
                "code": "ai_ad_not_product_evidence",
                "detail": "AI 广告必须标为生成稿，不能冒充实拍或产品证据",
            }
        )
    if evidence_class == "showcase_video" and (resolved_kind != "video" or media_role != "generated"):
        issues.append(
            {
                "code": "visual_artifact_invalid",
                "detail": "产品展示视频是生成视频，与真实 UGC 分开",
            }
        )
    if rights_status in RIGHTS_WITH_PROOF and not rights_evidence:
        issues.append(
            {
                "code": "rights_gap",
                "detail": "声明已授权或自有时必须提供权利依据",
            }
        )
    artifact = {
        "artifact_type": evidence_class,
        "url": url,
        "label": label,
        "content_sha256": declared_sha,
        "rights_status": rights_status,
        "rights_evidence": rights_evidence,
        "media_role": media_role,
        "evidence_class": evidence_class,
        "media_kind": resolved_kind,
        "bytes_verified": verified,
        "independently_verified": False,
        "metadata": {
            "content_sha256": declared_sha,
            "rights_status": rights_status,
            "rights_evidence": rights_evidence,
            "media_role": media_role,
            "evidence_class": evidence_class,
            "media_kind": resolved_kind,
            "bytes_verified": verified,
            "independently_verified": False,
        },
    }
    return artifact, issues


def assert_media_collection(artifacts: list[dict[str, Any]]) -> list[dict[str, str]]:
    issues: list[dict[str, str]] = []
    seen: dict[str, str] = {}
    for artifact in artifacts:
        fingerprint = artifact["content_sha256"]
        previous = seen.get(fingerprint)
        if previous and previous != artifact["evidence_class"]:
            issues.append(
                {
                    "code": "media_class_collision",
                    "detail": "同一内容哈希不能同时作为真实 UGC、AI 广告和产品证据",
                }
            )
        seen[fingerprint] = artifact["evidence_class"]
        if artifact["evidence_class"] == "product_evidence" and artifact["media_kind"] == "video":
            issues.append(
                {
                    "code": "video_pollutes_product_evidence",
                    "detail": "产品证据集合里出现了视频",
                }
            )
    return issues


def _issue_result(code: str, issues: list[dict[str, str]], artifacts: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "schema": "visual-review-gate-v1",
        "accepted": False,
        "code": code,
        "status": "HOLD" if code in {"insufficient_evidence", "rights_gap"} else "FAIL",
        "executable": False,
        "external_execution_allowed": False,
        "commerce_video_unlocked": False,
        "video_enqueued": False,
        "qc_final_acceptance_replaced": False,
        "issues": issues,
        "artifacts": artifacts,
    }


def _proofs(check: dict[str, Any]) -> list[dict[str, str]]:
    evidence = check.get("evidence") or []
    if not isinstance(evidence, list):
        raise VisualContractError("invalid_check", "门禁证据必须是列表")
    proofs: list[dict[str, str]] = []
    for item in evidence:
        if not isinstance(item, dict):
            raise VisualContractError("invalid_check", "门禁证据项必须是对象")
        ref = item.get("ref")
        if not isinstance(ref, str) or not ref.strip():
            continue
        sha = item.get("sha256")
        if isinstance(sha, str) and SHA_RE.fullmatch(sha):
            proofs.append({"ref": ref.strip(), "sha256": sha})
    return proofs


def evaluate_review_gate(payload: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise VisualContractError("review_gate_decision_invalid", "审阅门禁必须是对象")
    decision = payload.get("decision")
    if decision not in GATE_DECISIONS:
        raise VisualContractError("review_gate_decision_invalid", "决定只能是 rejected、reviewed 或 hold")
    raw_checks = payload.get("checks")
    raw_artifacts = payload.get("artifacts")
    if not isinstance(raw_checks, list) or not isinstance(raw_artifacts, list):
        raise VisualContractError("invalid_checks", "门禁检查和产物都必须是列表")
    artifacts: list[dict[str, Any]] = []
    issues: list[dict[str, str]] = []
    for raw in raw_artifacts:
        artifact, artifact_issues = inspect_media_artifact(raw)
        artifacts.append(artifact)
        issues.extend(artifact_issues)
    issues.extend(assert_media_collection(artifacts))
    if issues:
        code = issues[0]["code"]
        for preferred in (
            "video_pollutes_product_evidence",
            "media_class_collision",
            "visual_artifact_invalid",
            "ai_ad_not_product_evidence",
            "real_ugc_not_product_evidence",
            "insufficient_evidence",
            "rights_gap",
        ):
            if any(item["code"] == preferred for item in issues):
                code = preferred
                break
        result = _issue_result(code, issues, artifacts)
        if code == "rights_gap":
            result["status"] = "HOLD"
        return result

    checks: list[dict[str, Any]] = []
    gaps: list[dict[str, str]] = []
    seen: set[str] = set()
    for raw in raw_checks:
        if not isinstance(raw, dict):
            raise VisualContractError("invalid_check", "检查项必须是对象")
        ident = raw.get("id")
        state = raw.get("state")
        if not isinstance(ident, str) or not ident.strip() or ident in seen:
            raise VisualContractError("invalid_check_id", "检查项编号缺失或重复")
        if state not in GATE_STATES:
            raise VisualContractError("invalid_state", "检查状态必须是 PASS、FAIL、BLOCKED 或 HOLD")
        seen.add(ident)
        proofs = _proofs(raw)
        recorded = state
        if state == "PASS" and not proofs:
            recorded = "HOLD"
            gaps.append(
                {
                    "id": ident,
                    "status": "HOLD",
                    "reason": "insufficient_evidence",
                    "detail": "通过结论缺少带 sha256 的证据",
                }
            )
        elif state != "PASS":
            gaps.append(
                {
                    "id": ident,
                    "status": state,
                    "reason": str(raw.get("detail") or "missing detail"),
                    "detail": str(raw.get("detail") or "missing detail"),
                }
            )
        checks.append({"id": ident, "state": recorded, "evidence": proofs})

    if decision == "rejected":
        result = _issue_result("gate_rejected", issues + gaps, artifacts)
        result["checks"] = checks
        result["decision"] = decision
        return result
    if any(item["reason"] == "insufficient_evidence" for item in gaps):
        result = _issue_result("insufficient_evidence", issues + gaps, artifacts)
        result["checks"] = checks
        result["decision"] = decision
        return result
    rights_ready = bool(artifacts) and all(
        item["evidence_class"] != "product_evidence"
        or (
            item["rights_status"] in RIGHTS_WITH_PROOF and item["rights_evidence"]
        )
        for item in artifacts
    )
    rights_check = next((item for item in checks if item["id"] == "media_rights"), None)
    if rights_check and rights_check["state"] == "PASS" and not rights_ready:
        gaps.append(
            {
                "id": "media_rights",
                "status": "HOLD",
                "reason": "rights_gap",
                "detail": "产品证据尚未具备可核验的授权或自有依据",
            }
        )
        result = _issue_result("rights_gap", issues + gaps, artifacts)
        result["checks"] = checks
        result["decision"] = decision
        return result
    if decision == "hold" or gaps:
        code = "review_not_ready" if decision == "reviewed" else "gate_hold"
        result = _issue_result(code, issues + gaps, artifacts)
        result["status"] = "HOLD"
        result["checks"] = checks
        result["decision"] = decision
        return result
    missing = [ident for ident in REQUIRED_GATES if ident not in seen]
    if missing:
        result = _issue_result("review_checks_incomplete", issues, artifacts)
        result["status"] = "HOLD"
        result["missing"] = missing
        result["checks"] = checks
        result["decision"] = decision
        return result
    video_shas = [
        item["content_sha256"]
        for item in artifacts
        if item["media_kind"] == "video"
    ]
    isolation = next(item for item in checks if item["id"] == "video_isolation")
    cited = {item["sha256"] for item in isolation["evidence"]}
    if any(sha not in cited for sha in video_shas):
        result = _issue_result("video_not_isolated", issues, artifacts)
        result["status"] = "HOLD"
        result["checks"] = checks
        result["decision"] = decision
        return result
    accepted = {
        "schema": "visual-review-gate-v1",
        "accepted": True,
        "code": "gate_recorded",
        "status": "PASS",
        "decision": decision,
        "executable": False,
        "external_execution_allowed": False,
        "commerce_video_unlocked": False,
        "video_enqueued": False,
        "qc_final_acceptance_replaced": False,
        "checks": checks,
        "issues": [],
        "artifacts": artifacts,
        "independently_verified": False,
    }
    # The gate record has no media bytes. Do not attach a payload fingerprint
    # under content_sha256; that column is only a hash of media bytes.
    accepted.pop("content_sha256", None)
    return accepted


def _claims_from_product(product: dict[str, Any]) -> list[dict[str, Any]]:
    claims = product.get("claim_evidence") or []
    if not isinstance(claims, list):
        raise VisualContractError("visual_invalid_claims", "claim_evidence 必须是列表")
    normalized: list[dict[str, Any]] = []
    for item in claims:
        if not isinstance(item, dict) or set(item) - CLAIM_FIELDS:
            raise VisualContractError("visual_invalid_claims", "卖点证据含有未约定字段")
        try:
            model = ProductClaimEvidence.model_validate(
                {
                    "claim": str(item.get("claim") or ""),
                    "evidence": str(item.get("evidence") or "")[:1000],
                    "localized_claim": str(item.get("localized_claim") or ""),
                    "status": item.get("status") or "manual_review",
                }
            )
        except ValidationError as exc:
            raise VisualContractError(
                "visual_invalid_claims",
                "卖点证据状态不在现有契约内",
            ) from exc
        normalized.append(model.model_dump())
    return normalized


def _reject_unknown_product_fields(payload: dict[str, Any], allowed: frozenset[str]) -> None:
    extra = set(payload) - allowed
    if extra:
        raise VisualContractError(
            "prep_package_unknown_field",
            "准备包含有未在现有商品或产物契约中的字段: " + ",".join(sorted(extra)),
        )


def build_production_checklist(product: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(product, dict):
        raise VisualContractError("invalid_product", "商品资料必须是对象")
    _reject_unknown_product_fields(product, EXISTING_PRODUCT_FIELDS)
    name = str(product.get("product_name") or "").strip()
    if len(name) > 200:
        raise VisualContractError("invalid_product_name", "商品名称超过 200 字")
    claims = _claims_from_product(product)
    evidenced = [item for item in claims if item["claim"].strip() and item["evidence"].strip()]
    source_images = product.get("source_images") or []
    competitor_images = product.get("competitor_images") or []
    extra_videos = product.get("extra_videos") or []
    cutout = str(product.get("cutout_image_url") or "")
    if not isinstance(source_images, list) or not isinstance(competitor_images, list):
        raise VisualContractError("visual_invalid_images", "图片列表格式不正确")
    if not isinstance(extra_videos, list):
        raise VisualContractError("visual_invalid_images", "视频列表格式不正确")
    source_videos, image_sources, unknown_sources = _split_media_refs(source_images)
    competitor_videos, image_competitors, unknown_competitors = _split_media_refs(
        competitor_images
    )
    cutout_kind = media_reference_kind(cutout) if cutout else ""
    cutout_videos = [cutout] if cutout_kind == "video" else []
    cutout_unconfirmed = cutout_kind == "unknown"
    video_in_evidence = [*source_videos, *competitor_videos, *cutout_videos]
    design_ready = bool(
        str(product.get("competitor_analysis") or "").strip()
        and str(product.get("product_material_features") or "").strip()
    )
    checks: list[dict[str, Any]] = []

    def add(key: str, label: str, status: str, **extra: Any) -> None:
        checks.append({"key": key, "label": label, "status": status, **extra})

    add("product_name", "商品名称", "ready" if name else "missing")
    add(
        "product_facts",
        "卖点与资料依据",
        "ready" if evidenced else "missing",
        count=len(evidenced),
    )
    if video_in_evidence:
        image_status = "unavailable"
        image_error = "video_pollutes_product_evidence"
    elif image_sources:
        image_status = "ready"
        image_error = None
    elif unknown_sources or cutout_unconfirmed:
        # An extensionless URL is not a confirmed product image.
        image_status = "hold"
        image_error = "insufficient_evidence"
    else:
        image_status = "missing"
        image_error = None
    add(
        "product_image",
        "产品原图",
        image_status,
        error_code=image_error,
        video_refs=video_in_evidence,
        unconfirmed_refs=[*unknown_sources, *([cutout] if cutout_unconfirmed else [])],
    )
    if competitor_videos:
        reference_status = "unavailable"
    elif image_competitors:
        reference_status = "ready"
    elif unknown_competitors:
        reference_status = "hold"
    else:
        reference_status = "missing"
    add(
        "reference_media",
        "参考图",
        reference_status,
        count=len(image_competitors),
        error_code=(
            "video_pollutes_product_evidence"
            if competitor_videos
            else "insufficient_evidence"
            if unknown_competitors and not image_competitors
            else None
        ),
        video_refs=competitor_videos,
        unconfirmed_refs=unknown_competitors,
    )
    add(
        "design_direction",
        "参考拆解与设计方向",
        "ready" if design_ready else "missing",
    )
    add(
        "video_policy",
        "视频自动生产",
        "locked",
        commerce_video_unlocked=False,
        unclassified_video_count=len(extra_videos),
    )
    if video_in_evidence:
        image_block = "video_pollutes_product_evidence"
    elif not name or not evidenced:
        image_block = "creative_product_facts_required"
    elif not image_sources and (unknown_sources or cutout_unconfirmed):
        image_block = "insufficient_evidence"
    elif not image_sources:
        image_block = "creative_product_image_required"
    elif not design_ready:
        image_block = "creative_direction_required"
    else:
        image_block = None
    formats: dict[str, dict[str, Any]] = {}
    # can_create_request only means the image brief can be drafted.
    # It is not generation_authorized and it is not executable.
    for kind in IMAGE_FORMATS:
        formats[kind] = {
            "can_create_request": image_block is None,
            "generation_authorized": False,
            "executable": False,
            "error_code": image_block,
        }
    for kind in VIDEO_FORMATS:
        formats[kind] = {
            "can_create_request": False,
            "generation_authorized": False,
            "executable": False,
            "error_code": "video_commerce_locked",
        }
    return {
        "schema": "visual-production-checklist-v1",
        "checks": checks,
        "formats": formats,
        "generation_authorized": False,
        "executable": False,
        "commerce_video_unlocked": False,
        "fact_verification": "operator_provided_not_independently_verified",
        "asset_verification": "declared_hash_not_product_identity_verification",
        "video_isolated_from_product_evidence": not video_in_evidence,
        "real_ugc_separated_from_ai_ads": True,
        "external_execution_allowed": False,
    }


def plan_platform_image_set(
    profile_id: str,
    set_size: int = 6,
    aspect_ratio: str | None = None,
) -> dict[str, Any]:
    aliases = {
        "ozon_ru": "ozon_product_image",
        "ozon_product_image": "ozon_product_image",
        "general": "general",
    }
    if profile_id not in aliases:
        raise VisualContractError("creative_image_profile_unknown", "平台套图只接受已有的 Ozon 或通用档")
    profile = aliases[profile_id]
    if type(set_size) is not int or not SET_MIN <= set_size <= SET_MAX:
        raise VisualContractError("creative_image_set_size_invalid", "平台套图张数必须是 5 到 10 的整数")
    default_ratio = "3:4" if profile == "ozon_product_image" else "1:1"
    ratio = aspect_ratio or default_ratio
    if ratio not in ASPECTS:
        raise VisualContractError("creative_image_options_invalid", "画幅不在现有契约内")
    if profile == "ozon_product_image" and ratio != "3:4":
        raise VisualContractError(
            "creative_image_platform_ratio_invalid",
            "Ozon 商品套图使用现有 3:4 档",
        )
    width, height = dimensions_for_ratio(ratio) or (768, 768)
    slots: list[dict[str, Any]] = [
        {
            "slot": 1,
            "task_type": "main",
            "kind": "product_main",
            "label": "商品主图",
        }
    ]
    for index in range(2, set_size + 1):
        if index % 2 == 0:
            task_type, kind, label = "detail", "product_detail", "细节特写"
        else:
            task_type, kind, label = "scene", "usage_scene", "使用场景"
        slots.append(
            {
                "slot": index,
                "task_type": task_type,
                "kind": kind,
                "label": label,
            }
        )
    if any(slot["task_type"] == "video" for slot in slots):
        raise VisualContractError("creative_image_options_video_not_allowed", "平台套图不能包含视频")
    return {
        "schema": "visual-platform-image-set-v1",
        "profile_id": profile,
        "marketplace_profile": profile_to_meta(profile),
        "set_size": set_size,
        "aspect_ratio": ratio,
        "width": width,
        "height": height,
        "max_images": 30 if profile == "ozon_product_image" else None,
        "publication_approved": False,
        "slots": slots,
        "video_included": False,
        "generation_authorized": False,
        "executable": False,
        "external_execution_allowed": False,
        "note": "每张独立制作，不把整套拼成一张，也不写入上架账本",
    }


def _attribute_claims(attributes: Any) -> tuple[list[str], list[dict[str, Any]]]:
    if not isinstance(attributes, list) or len(attributes) > 100:
        raise VisualContractError("listing_invalid_attributes", "属性列表无效")
    points: list[str] = []
    claims: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in attributes:
        if not isinstance(row, dict) or set(row) != {"name", "value", "source_ref"}:
            raise VisualContractError("listing_invalid_attributes", "属性只能包含 name、value、source_ref")
        name = _text(row.get("name"), 1000)
        value = _text(row.get("value"), 1000, allow_empty=True)
        source_ref = _text(row.get("source_ref"), 1000, allow_empty=True)
        if name.casefold() in seen:
            raise VisualContractError("listing_invalid_attributes", "属性名重复")
        seen.add(name.casefold())
        claim_text = value or name
        if claim_text and claim_text not in points:
            points.append(claim_text)
        claims.append(
            ProductClaimEvidence(
                claim=claim_text,
                evidence=source_ref,
                localized_claim="",
                status="manual_review",
            ).model_dump()
        )
    return points, claims


def _project_listing_package(package: dict[str, Any]) -> dict[str, Any]:
    expected = package.get("expected_preview_sha256")
    preflight = package.get("preflight")
    if not isinstance(preflight, dict) or preflight.get("schema") != "commerce-listing-preparation-v1":
        raise VisualContractError("prep_package_schema_invalid", "准备包预检版本无法识别")
    if package.get("external_execution_allowed") is not False or preflight.get("external_execution_allowed") is not False:
        raise VisualContractError("prep_package_execution_forbidden", "准备包不能携带对外执行许可")
    if package.get("platform_submission") not in (None, "not_performed"):
        raise VisualContractError("prep_package_execution_forbidden", "准备包不是平台提交回执")
    preview_sha = _sha(preflight.get("preview_sha256"), "listing_preview_changed")
    if _sha(expected, "listing_preview_changed") != preview_sha:
        raise VisualContractError("listing_preview_changed", "准备包哈希与预检不一致")
    allowed_package = {
        "schema",
        "preflight",
        "expected_preview_sha256",
        "platform_submission",
        "platform_import_format",
        "contains_private_business_data",
        "external_execution_allowed",
    }
    _reject_unknown_product_fields(package, frozenset(allowed_package))
    payload = preflight.get("payload")
    if not isinstance(payload, dict):
        raise VisualContractError("listing_invalid_payload", "准备包缺少 payload")
    if set(payload) - {"ozon"} != {"fields", "language", "fulfillment", "rules_ref", "attributes"}:
        raise VisualContractError("listing_invalid_payload", "准备包 payload 字段与契约不一致")
    fields = payload.get("fields")
    if not isinstance(fields, dict) or set(fields) != set(LISTING_FIELDS):
        raise VisualContractError("prep_package_unknown_field", "准备包商品栏位与既有上架字段不一致")
    images = fields.get("image_refs")
    if not isinstance(images, list) or len(images) > 20:
        raise VisualContractError("listing_invalid_images", "图片列表无效")
    source_images = list(dict.fromkeys(_https_image(item) for item in images))
    points, claims = _attribute_claims(payload.get("attributes"))
    checks = preflight.get("checks")
    if not isinstance(checks, list):
        raise VisualContractError("prep_package_checks_required", "准备包缺少检查列表")
    delivery_checks: list[str] = []
    for row in checks:
        if not isinstance(row, dict) or not {"id", "status"} <= set(row):
            raise VisualContractError("invalid_check", "准备包检查项格式不正确")
        delivery_checks.append(f"{row['id']}:{row['status']}")
    language = str(payload.get("language") or "").strip().lower()
    target = preflight.get("target") if isinstance(preflight.get("target"), dict) else {}
    platform = str(target.get("platform") or "")
    product: dict[str, Any] = {
        "sku_code": _text(fields.get("sku"), 100, allow_empty=True)[:100],
        "product_name": _text(fields.get("title"), 200, allow_empty=True)[:200],
        "selling_points": points,
        "claim_evidence": claims,
        "delivery_checks": delivery_checks,
        "marketplace_profile": profile_to_meta(
            "ozon_product_image" if platform == "ozon" else "general"
        ),
    }
    if source_images:
        product["source_images"] = source_images
    if language in TARGET_LANGS:
        product["target_lang"] = language
    unknown = set(product) - EXISTING_PRODUCT_FIELDS
    if unknown:
        raise VisualContractError("prep_package_unknown_field", ",".join(sorted(unknown)))
    return {
        "schema": "visual-product-projection-v1",
        "source_schema": "commerce-private-listing-package-v1",
        "product": product,
        "ignored_listing_fields": list(IGNORED_LISTING_FIELDS),
        "listing_context": {
            "platform": platform,
            "store_ref": target.get("store_ref"),
            "market": target.get("market"),
            "preview_sha256": preview_sha,
        },
        "unmapped_language": None if language in TARGET_LANGS or not language else language,
        "external_execution_allowed": False,
        "video_enqueued": False,
        "commerce_video_unlocked": False,
        "qc_final_acceptance_replaced": False,
        "publication_approved": False,
    }


def _project_visual_package(package: dict[str, Any]) -> dict[str, Any]:
    allowed = {"schema", "product", "artifacts"}
    _reject_unknown_product_fields(package, frozenset(allowed))
    product_raw = package.get("product")
    if not isinstance(product_raw, dict):
        raise VisualContractError("invalid_product", "视觉准备包缺少 product")
    _reject_unknown_product_fields(product_raw, EXISTING_PRODUCT_FIELDS)
    product = dict(product_raw)
    if "claim_evidence" in product:
        product["claim_evidence"] = _claims_from_product(product)
    if "marketplace_profile" in product:
        if product["marketplace_profile"] not in MARKETPLACES:
            raise VisualContractError("creative_image_profile_unknown", "市场档不在现有契约内")
        product["marketplace_profile"] = profile_to_meta(product["marketplace_profile"])
    if "production_mode" in product and product["production_mode"] not in PRODUCTION_MODES:
        raise VisualContractError("visual_invalid_production_mode", "生产模式不在现有契约内")
    for key in ("source_images", "competitor_images", "extra_videos"):
        values = product.get(key)
        if values is None:
            continue
        if not isinstance(values, list):
            raise VisualContractError("visual_invalid_images", f"{key} 必须是列表")
        if key != "extra_videos":
            for item in values:
                _require_confirmed_image_url(str(item), field=key)
    cutout = product.get("cutout_image_url")
    if isinstance(cutout, str) and cutout.strip():
        _require_confirmed_image_url(cutout, field="cutout_image_url")
    artifacts = package.get("artifacts") or []
    if not isinstance(artifacts, list):
        raise VisualContractError("visual_artifact_invalid", "产物列表无效")
    inspected: list[dict[str, Any]] = []
    issues: list[dict[str, str]] = []
    for raw in artifacts:
        artifact, artifact_issues = inspect_media_artifact(raw)
        inspected.append(artifact)
        issues.extend(artifact_issues)
    issues.extend(assert_media_collection(inspected))
    blocking = next((item for item in issues if item["code"] != "rights_gap"), None)
    if blocking:
        raise VisualContractError(blocking["code"], blocking["detail"])
    return {
        "schema": "visual-product-projection-v1",
        "source_schema": "visual-prep-package-v1",
        "product": product,
        "artifacts": inspected,
        "rights_issues": [item for item in issues if item["code"] == "rights_gap"],
        "ignored_listing_fields": [],
        "external_execution_allowed": False,
        "video_enqueued": False,
        "commerce_video_unlocked": False,
        "qc_final_acceptance_replaced": False,
        "publication_approved": False,
    }


def apply_product_projection(product: dict[str, Any]) -> dict[str, Any]:
    """Map a projection onto existing SKU columns and studio meta.

    Empty values are omitted so a sparse package does not wipe stored evidence.
    """
    if not isinstance(product, dict):
        raise VisualContractError("invalid_product", "商品投影必须是对象")
    _reject_unknown_product_fields(product, EXISTING_PRODUCT_FIELDS)
    columns: dict[str, Any] = {}
    meta: dict[str, Any] = {}
    for key, limit in (("product_name", 200), ("sku_code", 100)):
        if product.get(key):
            columns[key] = _text(product[key], limit)[:limit]
    points = product.get("selling_points")
    if points is not None:
        if not isinstance(points, list) or any(not isinstance(item, str) for item in points):
            raise VisualContractError("visual_invalid_claims", "卖点必须是字符串列表")
        cleaned = [item.strip() for item in points if item.strip()]
        if cleaned:
            columns["selling_points"] = cleaned
    for key in ("source_images", "competitor_images"):
        if key not in product:
            continue
        values = product[key]
        if not isinstance(values, list):
            raise VisualContractError("visual_invalid_images", f"{key} 必须是列表")
        cleaned_urls = [
            _require_confirmed_image_url(str(item), field=key)
            for item in values
            if str(item).strip()
        ]
        if cleaned_urls:
            columns[key] = cleaned_urls
    if product.get("cutout_image_url"):
        cutout = product["cutout_image_url"]
        if not isinstance(cutout, str):
            raise VisualContractError("visual_invalid_images", "抠图地址必须是字符串")
        columns["cutout_image_url"] = _text(
            _require_confirmed_image_url(cutout, field="cutout_image_url"),
            500,
        )
    if product.get("competitor_analysis"):
        if not isinstance(product["competitor_analysis"], str):
            raise VisualContractError("visual_invalid_text", "竞品拆解必须是文本")
        columns["competitor_analysis"] = product["competitor_analysis"].strip()
    if product.get("claim_evidence"):
        meta["claim_evidence"] = _claims_from_product(product)
    for key in (
        "delivery_checks",
        "marketplace_profile",
        "product_material_features",
        "target_lang",
        "production_mode",
    ):
        if key in product and product[key] not in (None, "", []):
            meta[key] = product[key]
    if "extra_videos" in product:
        videos = product["extra_videos"]
        if not isinstance(videos, list):
            raise VisualContractError("visual_invalid_images", "extra_videos 必须是列表")
        cleaned_videos = [str(item) for item in videos if str(item).strip()]
        if cleaned_videos:
            meta["extra_videos"] = cleaned_videos
    return {"columns": columns, "meta": meta}


def receive_prep_package(package: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(package, dict):
        raise VisualContractError("prep_package_schema_invalid", "准备包必须是对象")
    schema = package.get("schema")
    if schema == "commerce-private-listing-package-v1":
        return _project_listing_package(package)
    if schema == "visual-prep-package-v1":
        return _project_visual_package(package)
    raise VisualContractError("prep_package_schema_invalid", "无法识别的准备包版本")


def video_serverless_capability(
    *,
    local_sample_paths: list[str] | None = None,
) -> dict[str, Any]:
    settings = get_settings()
    endpoint = (
        settings.comfyui_video_serverless_url or settings.comfyui_serverless_url
    ).strip()
    samples = [path for path in (local_sample_paths or []) if path]
    existing = [path for path in samples if Path(path).is_file()]
    return {
        "schema": "visual-video-serverless-capability-v1",
        "commerce_ops_unlocked": VIDEO_COMMERCE_UNLOCKED,
        "automatic_generation_allowed": False,
        "finished_video_accepted": False,
        "local_sample_count": len(existing),
        "local_samples_do_not_unlock_commerce_video": True,
        "endpoint_configured": bool(endpoint),
        "configured_endpoint_does_not_unlock": True,
        "render_mode": settings.comfyui_video_mode,
        "wired_into_commerce_flow": False,
        "replaces_qc_final_acceptance": False,
        "manual_pause_for_approval_remains": True,
        "missing": [
            "用户尚未决定先做图文试销，还是解锁自动视频",
            "Serverless 成片验收尚未完成；本地或样片不能代替",
            "同店铺同 SKU 的真实有效销量合同尚未作为自动视频前提",
            "素材权利、预算和发布审核仍需单独通过",
            "质检终验不由本门禁替代",
        ],
    }


def document_artifact_columns(artifact_type: str, payload: dict[str, Any]) -> dict[str, Any]:
    """Columns for a checklist, gate, image-set, or prep receipt.

    These rows are not media. artifact_type distinguishes them.
    evidence_class stays null: it only names product_evidence, real_ugc,
    ai_ad, or showcase_video. content_sha256 stays null because the row
    has no media bytes. A digest of the JSON payload is not written there.
    """
    if artifact_type in EVIDENCE_CLASSES:
        raise VisualContractError(
            "visual_artifact_invalid",
            "媒体证据不能当作无字节的文档记录写入",
        )
    stored = dict(payload)
    # Drop document-level copies so a payload fingerprint or a gate name
    # cannot be read back as a media hash or an evidence class.
    # Nested media artifacts keep their own content_sha256 and evidence_class.
    stored.pop("content_sha256", None)
    stored.pop("evidence_class", None)
    stored["artifact_type"] = artifact_type
    return {
        "artifact_type": artifact_type,
        "content_sha256": None,
        "rights_status": None,
        "rights_evidence": None,
        "media_role": None,
        "evidence_class": None,
        "meta_json": stored,
    }


def artifact_row(artifact: dict[str, Any]) -> dict[str, Any]:
    """Column values for the existing sku_artifacts row."""
    return {
        "artifact_type": artifact["artifact_type"],
        "url": artifact["url"],
        "label": artifact.get("label") or None,
        "content_sha256": artifact.get("content_sha256"),
        "rights_status": artifact.get("rights_status"),
        "rights_evidence": artifact.get("rights_evidence") or None,
        "media_role": artifact.get("media_role"),
        "evidence_class": artifact.get("evidence_class"),
        "meta_json": artifact.get("metadata") or {},
    }


def guard_relaxed_metadata(url: str, metadata: dict[str, Any]) -> dict[str, Any]:
    """Existing refined saves stay unchanged unless they opt into this contract."""
    keys = {
        "content_sha256",
        "rights_status",
        "rights_evidence",
        "media_role",
        "evidence_class",
        "media_kind",
    }
    if not any(key in metadata for key in keys):
        return metadata
    artifact, issues = inspect_media_artifact({**metadata, "url": url, "label": metadata.get("label") or ""})
    if issues:
        raise VisualContractError(issues[0]["code"], issues[0]["detail"])
    return {**metadata, **artifact["metadata"]}
