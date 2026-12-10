import logging

import pytest

from app import main  # Application setup installs the request log filters.


@pytest.mark.parametrize(("name", "template", "args", "expected"), [
    ("uvicorn.access", '%s - "%s %s HTTP/%s" %d',
     ("127.0.0.1:3000", "GET", "/api/media/raw/a.png?X-Amz-Signature=fixture-secret", "1.1", 206),
     'GET /api/media/raw/a.png HTTP/1.1" 206'),
    ("uvicorn.error", '%s - "WebSocket %s" [accepted]',
     ("127.0.0.1:3000", "/ws/tasks?token=fixture-secret"),
     'WebSocket /ws/tasks" [accepted]'),
    ("httpx", 'HTTP Request: %s %s "%s %d %s"',
     ("GET", "https://user:fixture-secret@example.test/object?download=fixture-secret", "HTTP/1.1", 400, "Bad Request"),
     'GET https://example.test/object "HTTP/1.1 400 Bad Request"'),
])
def test_request_logs_keep_the_path_and_status_without_query_or_credentials(name, template, args, expected):
    assert main.app is not None
    logger = logging.getLogger(name)
    record = logger.makeRecord(name, logging.INFO, __file__, 1, template, args, None)
    assert logger.filter(record)
    assert expected in record.getMessage()
    assert "fixture-secret" not in record.getMessage()
