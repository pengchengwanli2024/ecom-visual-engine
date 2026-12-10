"""Keep paths and status codes in diagnostics without logging URL credentials."""

import logging
from urllib.parse import urlsplit, urlunsplit


def diagnostic_target(value: object) -> str:
    target = str(value).partition("?")[0].partition("#")[0]
    if not target.lower().startswith(("http://", "https://")):
        return target
    try:
        parts = urlsplit(target)
    except ValueError:
        return "[invalid URL]"
    return urlunsplit((parts.scheme, parts.netloc.rsplit("@", 1)[-1], parts.path, "", ""))


class _RequestTargetFilter(logging.Filter):
    def __init__(self, message_prefix: str, target_index: int) -> None:
        super().__init__()
        self.message_prefix = message_prefix
        self.target_index = target_index

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        index = self.target_index
        if isinstance(record.msg, str) and record.msg.startswith(self.message_prefix) and isinstance(args, tuple) and len(args) > index:
            record.args = (*args[:index], diagnostic_target(args[index]), *args[index + 1:])
        return True


def protect_request_logs() -> None:
    # Uvicorn logs HTTP and WebSocket handshakes through different loggers.
    for name, prefix, index in (
        ("uvicorn.access", '%s - "%s %s HTTP/', 2),
        ("uvicorn.error", '%s - "WebSocket %s"', 1),
        ("httpx", "HTTP Request: %s %s", 1),
    ):
        logger = logging.getLogger(name)
        if not any(isinstance(filter_, _RequestTargetFilter) for filter_ in logger.filters):
            logger.addFilter(_RequestTargetFilter(prefix, index))
