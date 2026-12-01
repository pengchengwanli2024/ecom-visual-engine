from types import SimpleNamespace

from app.workbench.login_limiter import client_ip, login_rate_keys


class _Headers(dict):
    def get(self, key, default=""):
        return dict.get(self, key.lower(), default)


def _req(peer: str, xff: str | None = None):
    headers = _Headers()
    if xff:
        headers["x-forwarded-for"] = xff
    return SimpleNamespace(client=SimpleNamespace(host=peer), headers=headers)


def test_forwarded_for_is_ignored_by_default():
    """直连部署时，伪造 X-Forwarded-For 不能改变限流桶。"""
    req = _req("203.0.113.7", "10.0.0.1")
    assert client_ip(req) == "203.0.113.7"
    assert client_ip(_req("203.0.113.7", "10.0.0.2")) == "203.0.113.7"


def test_rotating_forwarded_for_keeps_the_same_bucket():
    a = login_rate_keys(_req("203.0.113.7", "10.0.0.1"), "victim@example.com")
    b = login_rate_keys(_req("203.0.113.7", "10.0.0.2"), "victim@example.com")
    assert a[1] == b[1]
    assert a[2] == b[2]


def test_forwarded_for_is_used_when_explicitly_trusted():
    req = _req("127.0.0.1", "198.51.100.9")
    assert client_ip(req, trust_forwarded_for=True) == "198.51.100.9"
    keys = login_rate_keys(req, "a@b.test", trust_forwarded_for=True)
    assert keys[0] == "198.51.100.9"


def test_missing_client_still_yields_a_key():
    req = SimpleNamespace(client=None, headers=_Headers())
    assert client_ip(req) == "unknown"
    assert login_rate_keys(req, "a@b.test")[2].startswith("ecom:auth:login:ip:")
