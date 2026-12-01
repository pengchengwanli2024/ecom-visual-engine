from types import SimpleNamespace

from app.workbench.service import WorkbenchError


def _too_large(length_header, limit):
    """与 main.enforce_workbench_access 中的判定保持一致。"""
    return bool(length_header and str(length_header).isdigit() and limit and int(length_header) > limit)


def test_content_length_guard_math():
    limit = 32 * 1024 * 1024
    assert _too_large(str(limit + 1), limit) is True
    assert _too_large(str(limit), limit) is False
    assert _too_large("", limit) is False
    assert _too_large("abc", limit) is False
    assert _too_large(str(limit + 1), 0) is False


def test_workbench_error_carries_status():
    exc = WorkbenchError(413, "文件超过 15MB")
    assert exc.status == 413
    assert "15MB" in exc.message
