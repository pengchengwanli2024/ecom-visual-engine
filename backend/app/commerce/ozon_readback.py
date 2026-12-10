"""Independent Ozon Seller observations of a frozen listing's identity."""

from __future__ import annotations

import hashlib
from typing import Any
from urllib.parse import quote, urlsplit

import httpx

from app.commerce.listing_release import STATUS_CONFIRMED, Release, ReleaseError, digest, utc_now
from app.config import get_settings

PRODUCT_LIST = "/v3/product/info/list"
SALE_LIST = "/v3/product/list"
IMPORT_INFO = "/v1/product/import/info"
PICTURE_INFO = "/v2/product/pictures/info"


def positive_identifier(value: Any) -> str | None:
    if isinstance(value, bool) or not isinstance(value, (int, str)):
        return None
    candidate = str(value)
    if not candidate.isascii() or not candidate.isdigit() or len(candidate) > 20:
        return None
    return str(int(candidate)) if int(candidate) > 0 else None


def read_credentials(
    workspace_id: str,
    *,
    store_ref: str | None = None,
    market: str | None = None,
    settings: Any = None,
) -> tuple[str, str, str]:
    settings = settings if settings is not None else get_settings()
    client = str(getattr(settings, "listing_ozon_client_id", "") or "").strip()
    key = str(getattr(settings, "listing_ozon_api_key", "") or "").strip()
    if not client or not key:
        raise ReleaseError("listing_ozon_credentials_missing")
    owner = str(getattr(settings, "listing_write_workspace_id", "") or "").strip()
    store = str(getattr(settings, "listing_write_store_ref", "") or "").strip()
    platform = str(getattr(settings, "listing_write_platform", "") or "").strip().lower()
    region = str(getattr(settings, "listing_write_market", "") or "").strip().upper()
    if (
        not owner or workspace_id != owner or not store
        or (platform, region) != ("ozon", "RU")
        or (store_ref is not None and store_ref != store)
        or (market is not None and market != region)
    ):
        raise ReleaseError("listing_ozon_read_not_authorized")
    base = str(getattr(settings, "listing_ozon_base_url", "") or "https://api-seller.ozon.ru").strip().rstrip("/")
    production = str(getattr(settings, "app_env", "") or "").strip().lower() == "production"
    allowed_schemes = {"https"} if production else {"https", "http"}
    try:
        endpoint = urlsplit(base)
        valid_endpoint = (
            endpoint.scheme in allowed_schemes and endpoint.hostname
            and endpoint.username is None and not endpoint.query and not endpoint.fragment
        )
    except ValueError:
        valid_endpoint = False
    if not valid_endpoint:
        raise ReleaseError("listing_publisher_https_required")
    return client, key, base


def seller_scope_sha256(client_id: str, base: str) -> str:
    return digest([client_id.strip(), base.strip().rstrip("/")])


def _require_seller_scope(release: Release, credentials: tuple[str, str, str]) -> str:
    client_id, _, base = credentials
    scope = seller_scope_sha256(client_id, base)
    last_match = (release.readback or {}).get("last_match") or {}
    expected = (
        release.result.get("ozon_seller_scope_sha256")
        or (release.preparation or {}).get("ozon_seller_scope_sha256")
        or last_match.get("seller_scope_sha256")
    )
    if release.restored_submission_pending and not expected:
        raise ReleaseError("listing_ozon_restored_seller_scope_unknown")
    if expected and expected != scope:
        raise ReleaseError("listing_ozon_seller_scope_changed")
    return scope


def read_release_credentials(release: Release) -> tuple[str, str, str]:
    credentials = read_credentials(release.workspace_id, store_ref=release.store_ref, market=release.market)
    _require_seller_scope(release, credentials)
    return credentials


def _rows(document: Any) -> list[Any] | None:
    if not isinstance(document, dict):
        return None
    if "items" in document:
        entries = document["items"]
    else:
        result = document.get("result")
        entries = result.get("items") if isinstance(result, dict) else None
    return entries if isinstance(entries, list) else None


def record_product_id(record: dict[str, Any]) -> str | None:
    candidates = [positive_identifier(record[key]) for key in ("id", "product_id") if record.get(key) is not None]
    return candidates[0] if candidates and None not in candidates and len(set(candidates)) == 1 else None


def _product_receipt_id(release: Release) -> str | None:
    if not positive_identifier(release.result.get("ozon_import_task_id")):
        return None
    rows = _rows(release.result)
    if rows is not None and len(rows) == 1:
        row = rows[0]
        if (isinstance(row, dict) and row.get("offer_id") == release.offer_id
            and str(row.get("status") or "").lower() == "imported"):
            return positive_identifier(row.get("product_id"))
    return None


def match_identity(document: Any, release: Release) -> dict[str, Any]:
    rows = _rows(document)
    if rows is None:
        return {"status": "UNKNOWN", "reason": "unexpected_response"}
    if not rows:
        return {"status": "NOT_FOUND", "reason": "offer_not_returned"}
    if len(rows) != 1:
        return {"status": "AMBIGUOUS", "reason": "multiple_products_returned"}
    row = rows[0]
    if not isinstance(row, dict) or not isinstance(row.get("offer_id"), str) or not row["offer_id"]:
        return {"status": "UNKNOWN", "reason": "missing_offer_id"}
    identity = {"offer_id": row["offer_id"][:160], "product_id": record_product_id(row)}
    if row["offer_id"] != release.offer_id:
        return {"status": "MISMATCH", "reason": "offer_id_mismatch", **identity}
    if not identity["product_id"]:
        return {"status": "AMBIGUOUS", "reason": "product_id_missing_or_conflicting", **identity}

    last_match = (release.readback or {}).get("last_match") or {}
    confirmed = (release.result.get("resolution_evidence") or {}).get("identity") or {}
    confirmed_id = positive_identifier(release.external_ref) if release.status == STATUS_CONFIRMED else None
    expected_id = _product_receipt_id(release) or confirmed_id or last_match.get("product_id")
    if any(value and value != identity["product_id"] for value in (expected_id, confirmed_id)):
        return {"status": "MISMATCH", "reason": "product_id_mismatch", **identity}

    candidates = {positive_identifier(row.get("sku"))}
    sources = row.get("sources")
    if isinstance(sources, list):
        candidates.update(positive_identifier(item.get("sku")) for item in sources if isinstance(item, dict))
    candidates.discard(None)
    expected_sku = release.frozen.get("platform_sku")
    if expected_sku is not None:
        expected_sku = positive_identifier(expected_sku) or str(expected_sku)
    else:
        expected_sku = confirmed.get("platform_sku") or last_match.get("platform_sku")
    if expected_sku and candidates and expected_sku not in candidates:
        return {"status": "MISMATCH", "reason": "platform_sku_mismatch", **identity}
    if not candidates or (len(candidates) > 1 and not expected_sku):
        return {"status": "AMBIGUOUS", "reason": "platform_sku_missing_or_ambiguous", **identity}
    return {"status": "MATCHED", **identity, "platform_sku": expected_sku or next(iter(candidates))}


async def _post(
    client: httpx.AsyncClient,
    credentials: tuple[str, str, str],
    endpoint: str,
    body: dict[str, Any],
) -> httpx.Response:
    client_id, api_key, base = credentials
    return await client.post(
        base + endpoint, json=body,
        headers={"Client-Id": client_id, "Api-Key": api_key},
        follow_redirects=False,
    )


def _seller_sale_signals(product: dict[str, Any]) -> dict[str, Any]:
    statuses = product.get("statuses")
    moderation = statuses.get("moderate_status") if isinstance(statuses, dict) else None
    visibility = product.get("visibility_details")
    signals = {}
    if isinstance(moderation, str) and moderation.strip():
        signals["moderation_status"] = " ".join(moderation.split())[:60]
    if isinstance(visibility, dict):
        signals.update({key: visibility[key] for key in ("has_price", "has_stock") if isinstance(visibility.get(key), bool)})
    if product.get("is_archived") is True or product.get("is_autoarchived") is True:
        signals["archived"] = True
    return signals


def _match_sale_listing(document: Any, offer_id: str, product_id: str, signals: dict[str, Any]) -> dict[str, str]:
    result = document.get("result") if isinstance(document, dict) else None
    rows = result.get("items") if isinstance(result, dict) else None
    if not isinstance(rows, list):
        return {"status": "UNKNOWN", "reason": "unexpected_response"}
    total = result.get("total_items", result.get("total"))
    if total is not None and (type(total) is not int or total != len(rows)):
        return {"status": "UNKNOWN", "reason": "incomplete_list"}
    if not rows:
        if result.get("last_id") not in (None, ""):
            return {"status": "UNKNOWN", "reason": "incomplete_list"}
        return {"status": "NOT_IN_SALE"}
    if len(rows) != 1:
        return {"status": "UNKNOWN", "reason": "multiple_products_returned"}
    row = rows[0]
    if not isinstance(row, dict) or row.get("offer_id") != offer_id or record_product_id(row) != product_id:
        return {"status": "UNKNOWN", "reason": "product_identity_mismatch"}
    if (
        row.get("archived") is True or signals.get("archived") is True
        or signals.get("has_price") is False or signals.get("has_stock") is False
    ):
        return {"status": "UNKNOWN", "reason": "seller_signals_conflict"}
    return {"status": "IN_SALE"}


async def _observe_sale_listing(
    http: httpx.AsyncClient, credentials: tuple[str, str, str], offer_id: str, product_id: str,
    product: dict[str, Any],
) -> dict[str, Any]:
    signals = _seller_sale_signals(product)
    source_sha = None
    try:
        response = await _post(http, credentials, SALE_LIST, {
            "filter": {"product_id": [product_id], "visibility": "IN_SALE"}, "limit": 2, "last_id": "",
        })
        source_sha = hashlib.sha256(response.content).hexdigest()
        outcome = (_match_sale_listing(response.json(), offer_id, product_id, signals) if response.status_code == 200
                   else {"status": "UNKNOWN", "reason": "seller_api_error"})
    except httpx.HTTPError:
        outcome = {"status": "UNKNOWN", "reason": "seller_api_unavailable"}
    except ValueError:
        outcome = {"status": "UNKNOWN", "reason": "invalid_json"}
    return {**outcome, **signals, "source_ref": f"ozon:{SALE_LIST}?product_id={product_id}&visibility=IN_SALE",
            "source_sha256": source_sha, "observed_at": utc_now().isoformat()}


def picture_urls(values: list) -> list[str]:
    urls = {}
    for value in values:
        if isinstance(value, dict):
            value = value.get("file_name") or value.get("url")
        if not isinstance(value, str):
            continue
        url = value.strip()
        try:
            parsed = urlsplit(url)
            if parsed.scheme in {"http", "https"} and parsed.hostname:
                urls[url] = None
        except ValueError:
            continue
    return list(urls)


async def observe_pictures(
    release: Release, credentials: tuple[str, str, str], card: dict[str, Any],
) -> dict[str, Any]:
    manual = release.frozen.get("images_manual") is True
    planned = (release.preparation or {}).get("media") if manual else release.frozen.get("images")
    expected_count = len(planned) if isinstance(planned, list) and planned else None
    summary = {"status": "IDENTITY_REQUIRED", "expected_count": expected_count,
               "actual_count": None, "error_count": None, "product_id": None}
    latest = (release.readback or {}).get("latest") or {}
    scope = _require_seller_scope(release, credentials)
    product_id = positive_identifier(latest.get("product_id"))
    if (
        latest.get("status") != "MATCHED" or product_id is None
        or latest.get("preview_sha256") != release.preview_sha256
        or latest.get("seller_scope_sha256") != scope
    ):
        return summary
    summary["product_id"] = product_id
    if not card.get("found"):
        return {**summary, "status": "CARD_UNAVAILABLE"}
    if card.get("product_id_exact") != product_id:
        return {**summary, "status": "IDENTITY_MISMATCH"}

    summary.update(status="UNAVAILABLE", source_ref=f"ozon:{PICTURE_INFO}")
    try:
        async with httpx.AsyncClient(timeout=10) as http:
            response = await _post(http, credentials, PICTURE_INFO, {"product_id": [product_id]})
        summary.update(observed_at=utc_now().isoformat(), source_sha256=hashlib.sha256(response.content).hexdigest())
        rows = _rows(response.json()) if response.status_code == 200 else None
    except (httpx.HTTPError, ValueError):
        return summary
    row = rows[0] if isinstance(rows, list) and len(rows) == 1 else None
    if not isinstance(row, dict) or positive_identifier(row.get("product_id")) != product_id:
        return summary
    primary, photos, errors = (row.get(name, []) for name in ("primary_photo", "photo", "errors"))
    if not all(isinstance(values, list) for values in (primary, photos, errors)):
        return summary
    photo_count = len(picture_urls(primary + photos))
    if errors:
        status = "ERRORS"
    elif not photo_count:
        status = "NO_PHOTOS"
    elif expected_count is None:
        status = "OBSERVED"
    elif photo_count == expected_count:
        status = "COUNT_MATCHED"
    else:
        status = "COUNT_MISMATCH"
    return {**summary, "status": status, "actual_count": photo_count, "error_count": len(errors)}


async def observe(
    release: Release, credentials: tuple[str, str, str], actor_id: str,
    *, client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    scope = _require_seller_scope(release, credentials)
    http = client or httpx.AsyncClient(timeout=15)
    source_sha = None
    observed_at = None
    try:
        response = await _post(http, credentials, PRODUCT_LIST, {"offer_id": [release.offer_id]})
        observed_at = utc_now().isoformat()
        source_sha = hashlib.sha256(response.content).hexdigest()
        try:
            if response.status_code != 200:
                identity = {"status": "UNKNOWN", "reason": "seller_api_error"}
            else:
                payload = response.json()
                identity = match_identity(payload, release)
        except ValueError:
            identity = {"status": "UNKNOWN", "reason": "invalid_json"}
        if identity["status"] == "MATCHED":
            identity["availability"] = await _observe_sale_listing(
                http, credentials, release.offer_id, identity["product_id"], _rows(payload)[0],
            )
    except httpx.HTTPError:
        identity = {"status": "UNKNOWN", "reason": "seller_api_unavailable"}
    finally:
        if client is None:
            await http.aclose()
    return {
        **identity,
        "release_id": release.id,
        "preview_sha256": release.preview_sha256,
        "requested_offer_id": release.offer_id,
        "seller_scope_sha256": scope,
        "source_ref": f"ozon:{PRODUCT_LIST}?offer_id={quote(release.offer_id, safe='')}",
        "source_version": "v3",
        "source_sha256": source_sha,
        "observed_at": observed_at or utc_now().isoformat(),
        "observed_by": actor_id,
    }


async def verify_failed_import(
    release: Release, credentials: tuple[str, str, str],
    *, client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    # Only accept a task already recorded by the direct publisher. A human-entered
    # task ID may refer to an earlier import of the same merchant offer.
    task_id = positive_identifier(release.result.get("ozon_import_task_id"))
    if not task_id:
        raise ReleaseError("listing_ozon_failed_receipt_required")
    http = client or httpx.AsyncClient(timeout=15)
    try:
        response = await _post(http, credentials, IMPORT_INFO, {"task_id": int(task_id)})
        rows = _rows(response.json()) if response.status_code == 200 else None
    except (httpx.HTTPError, ValueError) as exc:
        raise ReleaseError("listing_ozon_failed_receipt_required") from exc
    finally:
        if client is None:
            await http.aclose()
    row = rows[0] if rows is not None and len(rows) == 1 else None
    if (
        not isinstance(row, dict) or row.get("offer_id") != release.offer_id
        or row.get("status") != "failed"
        or isinstance(row.get("product_id"), bool) or row.get("product_id") not in (None, 0, "0")
    ):
        raise ReleaseError("listing_ozon_failed_receipt_required")
    return {
        "source_ref": f"ozon:{IMPORT_INFO}?task_id={task_id}",
        "source_sha256": hashlib.sha256(response.content).hexdigest(),
        "observed_at": utc_now().isoformat(),
        "offer_id": release.offer_id,
        "status": "failed",
    }


async def validate_resolution(release: Release, status: str, external_ref: str) -> dict[str, Any] | None:
    if release.platform != "ozon":
        return None
    credentials = read_credentials(
        release.workspace_id, store_ref=release.store_ref, market=release.market,
    )
    scope = _require_seller_scope(release, credentials)
    readback = release.readback or {}
    latest = readback.get("latest") or {}
    if (
        latest.get("release_id") != release.id
        or latest.get("preview_sha256") != release.preview_sha256
        or latest.get("requested_offer_id") != release.offer_id
        or latest.get("seller_scope_sha256") != scope
        or not latest.get("source_sha256")
    ):
        raise ReleaseError("listing_ozon_readback_required")
    if status == STATUS_CONFIRMED:
        if latest.get("status") != "MATCHED":
            raise ReleaseError("listing_ozon_readback_required")
        receipt_product = _product_receipt_id(release)
        if external_ref != latest.get("product_id") or (receipt_product and external_ref != receipt_product):
            raise ReleaseError("listing_ozon_product_id_mismatch")
        return {"identity": latest}
    if latest.get("status") != "NOT_FOUND" or readback.get("last_match"):
        raise ReleaseError("listing_ozon_rejection_evidence_required")
    return {"identity": latest, "failed_import": await verify_failed_import(release, credentials)}
