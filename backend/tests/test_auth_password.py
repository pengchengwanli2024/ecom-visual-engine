import asyncio
import json

from starlette.requests import Request

from app.workbench import routes
from app.workbench.extras import set_password, verify_password


def _request() -> Request:
    return Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/api/auth/change-password",
            "scheme": "http",
            "server": ("testserver", 80),
            "client": ("127.0.0.1", 12345),
            "headers": [],
            "query_string": b"",
        }
    )


def _document() -> dict:
    document = {
        "users": [
            {
                "id": "user_admin",
                "email": "admin@example.com",
                "name": "Admin",
                "role": "admin",
                "status": "active",
            }
        ],
        "password_hashes": {},
    }
    set_password(document, "user_admin", "old-password")
    return document


def test_public_admin_claim_is_closed_in_production(monkeypatch) -> None:
    monkeypatch.setattr(routes.settings, "app_env", "production")

    def unexpected_load():
        raise AssertionError("Public requests must never initialize a production administrator")

    monkeypatch.setattr(routes, "load", unexpected_load)
    response = asyncio.run(routes.claim_admin({"password": "new-password"}, _request(), None))

    assert response.status_code == 403


def test_change_password_updates_hash_and_rotates_sessions(monkeypatch) -> None:
    document = _document()
    saved: list[dict] = []

    monkeypatch.setattr(routes, "current_user_id", lambda: "user_admin")
    monkeypatch.setattr(routes, "load", lambda: document)
    monkeypatch.setattr(routes, "save", lambda value: saved.append(value))

    async def replacement_session(session, user_id: str) -> str:
        assert session is None
        assert user_id == "user_admin"
        return "replacement-token"

    monkeypatch.setattr(routes, "replace_user_sessions", replacement_session)
    response = asyncio.run(
        routes.change_password(
            {
                "current_password": "old-password",
                "new_password": "new-password",
                "confirm_password": "new-password",
            },
            _request(),
            session=None,
        )
    )
    payload = json.loads(response.body)

    assert response.status_code == 200
    assert payload["token"] == "replacement-token"
    assert verify_password(
        "new-password", document["password_hashes"]["user_admin"]
    )
    assert not verify_password(
        "old-password", document["password_hashes"]["user_admin"]
    )
    assert saved == [document]


def test_change_password_rejects_wrong_current_password(monkeypatch) -> None:
    document = _document()
    saved: list[dict] = []

    monkeypatch.setattr(routes, "current_user_id", lambda: "user_admin")
    monkeypatch.setattr(routes, "load", lambda: document)
    monkeypatch.setattr(routes, "save", lambda value: saved.append(value))

    async def replacement_session(session, user_id: str) -> str:
        raise AssertionError("session must not rotate after a failed check")

    monkeypatch.setattr(routes, "replace_user_sessions", replacement_session)
    response = asyncio.run(
        routes.change_password(
            {
                "current_password": "wrong-password",
                "new_password": "new-password",
                "confirm_password": "new-password",
            },
            _request(),
            session=None,
        )
    )

    assert response.status_code == 401
    assert verify_password(
        "old-password", document["password_hashes"]["user_admin"]
    )
    assert saved == []
