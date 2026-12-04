from app.workbench.authz import required_write_role, role_allows
from starlette.responses import JSONResponse

from app.workbench.sessions import (
    hash_session_token,
    response_sets_session_cookie,
)


def test_write_role_policy_covers_content_and_admin_operations() -> None:
    assert required_write_role("GET", "/api/state") is None
    assert required_write_role("POST", "/api/auth/login") is None
    assert required_write_role("POST", "/api/auth/change-password") == "viewer"
    assert required_write_role("POST", "/api/skus/batch") == "editor"
    assert required_write_role("PATCH", "/api/tasks/task-1") == "editor"
    assert required_write_role("POST", "/api/users") == "admin"
    assert required_write_role("PATCH", "/api/engine/config") == "admin"
    assert required_write_role("POST", "/api/collab/comments") == "reviewer"
    assert required_write_role("POST", "/api/collab/presence") == "viewer"
    assert required_write_role("POST", "/api/commerce/unit-economics") == "viewer"
    assert required_write_role("POST", "/api/commerce/listing/freeze") == "editor"
    assert required_write_role("POST", "/api/commerce/collection-jobs") == "editor"
    assert (
        required_write_role("POST", "/api/commerce/listing/release-1/approve")
        == "reviewer"
    )
    assert (
        required_write_role("POST", "/api/commerce/listing/release-1/reject")
        == "reviewer"
    )
    assert (
        required_write_role("POST", "/api/maintenance/retention/cleanup")
        == "admin"
    )


def test_role_rank_allows_only_required_or_higher() -> None:
    assert role_allows("admin", "admin")
    assert role_allows("editor", "reviewer")
    assert not role_allows("reviewer", "editor")
    assert not role_allows("viewer", "editor")
    assert role_allows("viewer", "viewer")
    assert not role_allows(None, "editor")


def test_session_tokens_are_hashed_for_storage() -> None:
    token = "opaque-session-token"
    digest = hash_session_token(token)
    assert digest != token
    assert len(digest) == 64
    assert digest == hash_session_token(token)


def test_existing_session_cookie_response_is_not_overwritten() -> None:
    response = JSONResponse({"ok": True})
    assert not response_sets_session_cookie(response)
    response.set_cookie("ecom_session", "replacement-token")
    assert response_sets_session_cookie(response)
