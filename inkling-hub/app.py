"""Inkling Hub - web chat + OpenAI-compatible gateway for the local Inkling model."""
from __future__ import annotations

import array
import array
import asyncio
import base64
import math
import math
import hashlib
import json
import os
import re
import secrets
import shutil
import sqlite3
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Any, AsyncIterator, Optional
from urllib.parse import urlparse

import httpx
from fastapi import Depends, FastAPI, HTTPException, Request, Response, UploadFile, File, Query

import comfy as comfytool
import plugins as plugintool
import web as webtool
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DATA_DIR = Path(os.environ.get("HUB_DATA_DIR", BASE_DIR / "data"))
UPLOAD_DIR = DATA_DIR / "uploads"
DB_PATH = DATA_DIR / "hub.sqlite3"

LLAMA_BASE = os.environ.get("HUB_LLAMA_BASE", "http://127.0.0.1:8080").rstrip("/")
COMFY_BASE = os.environ.get("HUB_COMFY_BASE", "http://127.0.0.1:8188").rstrip("/")
COMFY_ENABLED = os.environ.get("HUB_COMFY_ENABLED", "0") != "0"
HUB_PUBLIC_URL = os.environ.get("HUB_PUBLIC_URL", "http://127.0.0.1:8096").rstrip("/")
MODEL_ID = os.environ.get("HUB_MODEL_ID", "inkling-2-mini")
MODEL_LABEL = os.environ.get("HUB_MODEL_LABEL", "Inkling-2-Mini")
COOKIE = "hub_session"
SESSION_TTL = 30 * 24 * 3600
MAX_IMAGES = 4
MAX_IMAGE_BYTES = 8 * 1024 * 1024
HISTORY_CHAR_BUDGET = 24000
MIME = {
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".webp": "image/webp", ".gif": "image/gif",
    ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime",
}
UPLOAD_NAME = re.compile(r"[0-9a-f]{32}.(png|jpg|jpeg|webp|gif|mp4|webm|mov)")


# ---------------------------------------------------------------- storage
def connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=30, check_same_thread=False, isolation_level=None)
    conn.row_factory = sqlite3.Row
    # journal_mode is set once in init_storage: issuing it per connection takes an
    # exclusive lock and shows up as "database is locked" under concurrent agent runs.
    conn.execute("PRAGMA busy_timeout=30000")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


@contextmanager
def db(readonly: bool = False):
    """Write blocks take the lock up front (BEGIN IMMEDIATE); reads stay lock-free.

    WAL lets readers and one writer coexist, but a read-then-write upgrade inside a
    transaction fails with SQLITE_BUSY without waiting. Writers therefore open with
    IMMEDIATE so concurrent agent runs queue on busy_timeout instead of erroring;
    read-only callers skip the transaction entirely so auth and listings never block.
    """
    conn = connect()
    try:
        if not readonly:
            deadline = time.time() + 10.0
            while True:
                try:
                    conn.execute("BEGIN IMMEDIATE")
                    break
                except sqlite3.OperationalError as exc:
                    if "locked" not in str(exc).lower() or time.time() > deadline:
                        raise
                    time.sleep(0.05)
        yield conn
        if not readonly:
            conn.execute("COMMIT")
    except Exception:
        try:
            conn.execute("ROLLBACK")
        except sqlite3.Error:
            pass
        raise
    finally:
        conn.close()


SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at REAL NOT NULL,
  last_login_at REAL,
  disabled INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at REAL NOT NULL,
  expires_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '新对话',
  created_at REAL NOT NULL,
  updated_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  reasoning TEXT NOT NULL DEFAULT '',
  images TEXT NOT NULL DEFAULT '[]',
  sources TEXT NOT NULL DEFAULT '[]',
  created_at REAL NOT NULL,
  tokens INTEGER
);
CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  created_at REAL NOT NULL,
  last_used_at REAL,
  revoked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'fact',
  content TEXT NOT NULL,
  norm TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'auto',
  created_at REAL NOT NULL,
  last_used_at REAL,
  use_count INTEGER NOT NULL DEFAULT 0,
  vector BLOB
);
CREATE TABLE IF NOT EXISTS knowledge (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  url TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  bytes INTEGER NOT NULL DEFAULT 0,
  created_at REAL NOT NULL,
  last_used_at REAL,
  use_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS knowledge_chunks (
  id TEXT PRIMARY KEY,
  knowledge_id TEXT NOT NULL REFERENCES knowledge(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  ord INTEGER NOT NULL,
  text TEXT NOT NULL,
  vector BLOB,
  created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chunk_kb ON knowledge_chunks(knowledge_id);
CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  args TEXT NOT NULL DEFAULT '',
  decision TEXT NOT NULL DEFAULT '',
  ok INTEGER NOT NULL DEFAULT 1,
  detail TEXT NOT NULL DEFAULT '',
  created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_events(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS prompt_memory (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'image',
  style TEXT NOT NULL DEFAULT 'product',
  original TEXT NOT NULL,
  enhanced TEXT NOT NULL,
  uses INTEGER NOT NULL DEFAULT 1,
  rating INTEGER NOT NULL DEFAULT 0,
  created_at REAL NOT NULL,
  updated_at REAL NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_prompt_memory_key ON prompt_memory(user_id, kind, original);
CREATE TABLE IF NOT EXISTS user_settings (
  user_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);
CREATE TABLE IF NOT EXISTS films (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  product TEXT NOT NULL DEFAULT '',
  aspect TEXT NOT NULL DEFAULT '16:9',
  status TEXT NOT NULL DEFAULT 'draft',
  url TEXT NOT NULL DEFAULT '',
  created_at REAL NOT NULL,
  updated_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS film_shots (
  id TEXT PRIMARY KEY,
  film_id TEXT NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  title TEXT NOT NULL,
  image_prompt TEXT NOT NULL,
  video_prompt TEXT NOT NULL,
  image_url TEXT NOT NULL DEFAULT '',
  clip_url TEXT NOT NULL DEFAULT '',
  approved INTEGER NOT NULL DEFAULT 0,
  created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_film_shots ON film_shots(film_id, idx);
CREATE TABLE IF NOT EXISTS design_drafts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  spec TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposed',
  last_prompt TEXT NOT NULL DEFAULT '',
  last_url TEXT NOT NULL DEFAULT '',
  created_at REAL NOT NULL,
  updated_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_draft_conv ON design_drafts(conversation_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS image_sets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  product TEXT NOT NULL DEFAULT '',
  style TEXT NOT NULL DEFAULT 'product',
  status TEXT NOT NULL DEFAULT 'draft',
  created_at REAL NOT NULL,
  updated_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS image_set_items (
  id TEXT PRIMARY KEY,
  set_id TEXT NOT NULL REFERENCES image_sets(id) ON DELETE CASCADE,
  slot TEXT NOT NULL,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  params TEXT NOT NULL DEFAULT '{}',
  url TEXT NOT NULL DEFAULT '',
  approved INTEGER NOT NULL DEFAULT 0,
  rating INTEGER NOT NULL DEFAULT 0,
  created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_set_items ON image_set_items(set_id, slot);
CREATE TABLE IF NOT EXISTS prompt_recipes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'image',
  style TEXT NOT NULL DEFAULT 'product',
  spec TEXT NOT NULL DEFAULT '',
  prompt TEXT NOT NULL,
  params TEXT NOT NULL DEFAULT '{}',
  rating INTEGER NOT NULL DEFAULT 0,
  uses INTEGER NOT NULL DEFAULT 0,
  approved INTEGER NOT NULL DEFAULT 1,
  created_at REAL NOT NULL,
  updated_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_recipes_user ON prompt_recipes(user_id, kind, style, rating DESC);
CREATE TABLE IF NOT EXISTS generations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'image',
  url TEXT NOT NULL,
  filename TEXT NOT NULL DEFAULT '',
  seed INTEGER NOT NULL DEFAULT 0,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  prompt_original TEXT NOT NULL DEFAULT '',
  prompt_used TEXT NOT NULL DEFAULT '',
  created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_generations_user ON generations(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at REAL NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_workspace_name ON workspaces(user_id, name);
CREATE TABLE IF NOT EXISTS trace_events (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  step INTEGER NOT NULL,
  action TEXT NOT NULL,
  args TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trace_conv ON trace_events(conversation_id, step);
CREATE TABLE IF NOT EXISTS comfy_config (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 1,
  style TEXT NOT NULL DEFAULT 'product',
  width INTEGER NOT NULL DEFAULT 1024,
  height INTEGER NOT NULL DEFAULT 1024,
  steps INTEGER NOT NULL DEFAULT 6,
  enhance INTEGER NOT NULL DEFAULT 1,
  updated_at REAL NOT NULL DEFAULT 0
);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  content,
  message_id UNINDEXED,
  conversation_id UNINDEXED,
  user_id UNINDEXED,
  created_at UNINDEXED,
  tokenize = 'trigram'
);
CREATE INDEX IF NOT EXISTS idx_conv_user ON conversations(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_mem_user ON memories(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS subagent_tasks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  prompt TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  result TEXT NOT NULL DEFAULT '',
  steps TEXT NOT NULL DEFAULT '{}',
  created_at REAL NOT NULL,
  finished_at REAL
);
CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  interval_seconds INTEGER NOT NULL,
  next_run_at REAL NOT NULL,
  last_run_at REAL,
  last_status TEXT NOT NULL DEFAULT '',
  last_result TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_subagent_user ON subagent_tasks(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_kb_user ON knowledge(user_id, created_at DESC);
"""


def _ensure_columns(conn: sqlite3.Connection) -> None:
    cols = {row[1] for row in conn.execute("PRAGMA table_info(conversations)")}
    for name, ddl in (
        ("pinned", "ALTER TABLE conversations ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0"),
        ("workspace", "ALTER TABLE conversations ADD COLUMN workspace TEXT NOT NULL DEFAULT ''"),
    ):
        if name not in cols:
            conn.execute(ddl)
    ws_cols = {row[1] for row in conn.execute("PRAGMA table_info(workspaces)")}
    if "sort" not in ws_cols:
        conn.execute("ALTER TABLE workspaces ADD COLUMN sort INTEGER NOT NULL DEFAULT 0")


def init_storage() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    # executescript() commits implicitly, so this path must NOT run inside db()
    # (which opens with BEGIN IMMEDIATE). Plain connection + autocommit here.
    conn = connect()
    try:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.executescript(SCHEMA)
        _ensure_columns(conn)
        columns = {row[1] for row in conn.execute("PRAGMA table_info(messages)")}
        if "sources" not in columns:
            conn.execute("ALTER TABLE messages ADD COLUMN sources TEXT NOT NULL DEFAULT '[]'")
        mem_columns = {row[1] for row in conn.execute("PRAGMA table_info(memories)")}
        if "vector" not in mem_columns:
            conn.execute("ALTER TABLE memories ADD COLUMN vector BLOB")
        backfill_fts(conn)
    finally:
        conn.close()


# ---------------------------------------------------------------- session full-text search
def index_message(conn: sqlite3.Connection, message_id: str, conversation_id: str,
                  user_id: str, content: str) -> None:
    if not content:
        return
    try:
        conn.execute(
            "INSERT INTO messages_fts(content, message_id, conversation_id, user_id, created_at) "
            "VALUES(?,?,?,?,?)",
            (content, message_id, conversation_id, user_id, time.time()),
        )
    except sqlite3.OperationalError:
        pass


def backfill_fts(conn: sqlite3.Connection) -> None:
    try:
        rows = conn.execute(
            "SELECT m.id, m.conversation_id, c.user_id, m.content FROM messages m "
            "JOIN conversations c ON c.id = m.conversation_id "
            "WHERE m.content <> '' AND NOT EXISTS (SELECT 1 FROM messages_fts f WHERE f.message_id = m.id)"
        ).fetchall()
    except sqlite3.OperationalError:
        return
    for row in rows:
        index_message(conn, row["id"], row["conversation_id"], row["user_id"], row["content"])


def search_sessions(user_id: str, query: str, limit: int = 20) -> list[dict]:
    query = (query or "").strip()
    if len(query) < 2:
        return []
    limit = max(1, min(int(limit), 50))
    with db(readonly=True) as conn:
        try:
            if len(query) >= 3:
                rows = conn.execute(
                    "SELECT f.message_id, f.conversation_id, f.created_at, "
                    "snippet(messages_fts, 0, '[', ']', '…', 18) AS snip, c.title "
                    "FROM messages_fts f JOIN conversations c ON c.id = f.conversation_id "
                    "WHERE messages_fts MATCH ? AND f.user_id = ? "
                    "ORDER BY rank LIMIT ?",
                    ('"' + query.replace('"', '""') + '"', user_id, limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT m.id AS message_id, m.conversation_id, m.created_at, substr(m.content,1,160) AS snip, c.title "
                    "FROM messages m JOIN conversations c ON c.id = m.conversation_id "
                    "WHERE m.content LIKE ? AND c.user_id = ? "
                    "ORDER BY m.created_at DESC LIMIT ?",
                    ("%" + query + "%", user_id, limit),
                ).fetchall()
        except sqlite3.OperationalError:
            return []
    return [
        {
            "message_id": row["message_id"],
            "conversation_id": row["conversation_id"],
            "title": row["title"],
            "snippet": row["snip"],
            "created_at": row["created_at"],
        }
        for row in rows
    ]


# ---------------------------------------------------------------- security
def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 240000)
    return "pbkdf2$240000$%s$%s" % (salt.hex(), dk.hex())


def verify_password(password: str, stored: str) -> bool:
    try:
        algo, iters, salt_hex, dk_hex = stored.split("$")
        if algo != "pbkdf2":
            return False
        dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), int(iters))
        return secrets.compare_digest(dk.hex(), dk_hex)
    except Exception:
        return False


def sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def new_session(user_id: str) -> str:
    token = secrets.token_urlsafe(32)
    now = time.time()
    with db() as conn:
        conn.execute(
            "INSERT INTO sessions(token_hash, user_id, created_at, expires_at) VALUES(?,?,?,?)",
            (sha(token), user_id, now, now + SESSION_TTL),
        )
        conn.execute("DELETE FROM sessions WHERE expires_at < ?", (now,))
    return token


def user_from_request(request: Request) -> Optional[sqlite3.Row]:
    token = request.cookies.get(COOKIE)
    if not token:
        return None
    with db(readonly=True) as conn:
        row = conn.execute(
            "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id "
            "WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled = 0",
            (sha(token), time.time()),
        ).fetchone()
    return row


def require_user(request: Request) -> sqlite3.Row:
    user = user_from_request(request)
    if user is None:
        raise HTTPException(status_code=401, detail="未登录或会话已过期")
    return user


def require_api_key(request: Request) -> sqlite3.Row:
    raw = request.headers.get("authorization", "")
    key = raw[7:].strip() if raw.lower().startswith("bearer ") else request.headers.get("x-api-key", "").strip()
    if not key:
        raise HTTPException(status_code=401, detail="缺少 API Key")
    with db() as conn:
        row = conn.execute(
            "SELECT u.*, k.id AS key_id FROM api_keys k JOIN users u ON u.id = k.user_id "
            "WHERE k.key_hash = ? AND k.revoked = 0 AND u.disabled = 0",
            (sha(key),),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=401, detail="API Key 无效或已撤销")
        conn.execute("UPDATE api_keys SET last_used_at = ? WHERE id = ?", (time.time(), row["key_id"]))
    return row


# ---------------------------------------------------------------- models
class Credentials(BaseModel):
    email: str
    password: str
    invite_code: str = ""


class ChatIn(BaseModel):
    conversation_id: Optional[str] = None
    content: str = ""
    images: list[str] = []
    temperature: float = 0.7
    max_tokens: int = 1600
    thinking: bool = True
    web: bool = False
    memory: bool = True
    skills: bool = True


class KeyIn(BaseModel):
    name: str = "默认密钥"


class RenameIn(BaseModel):
    title: str


# ---------------------------------------------------------------- app
app = FastAPI(title="Inkling Hub", docs_url=None, redoc_url=None)


@app.on_event("startup")
async def _startup() -> None:
    init_storage()
    for name in (
        "hub_chat_requests", "hub_agent_requests", "hub_tool_calls",
        "hub_search_requests", "hub_fetch_requests",
        "hub_approvals_allowed", "hub_approvals_denied",
        "hub_audit_events", "hub_concurrency_rejected", "hub_schedule_skipped",
    ):
        METRICS.setdefault(name, 0.0)
    asyncio.create_task(schedule_loop())


def sse(obj: dict) -> str:
    return "data: " + json.dumps(obj, ensure_ascii=False) + "\n\n"


def public_user(row: sqlite3.Row) -> dict:
    return {"id": row["id"], "email": row["email"], "created_at": row["created_at"]}


def image_data_url(url: str) -> Optional[str]:
    name = os.path.basename(url or "")
    if not re.fullmatch(r"[0-9a-f]{32}\.(png|jpg|jpeg|webp|gif)", name):
        return None
    path = UPLOAD_DIR / name
    if not path.exists():
        return None
    mime = MIME.get(path.suffix.lower(), "image/png")
    return "data:%s;base64,%s" % (mime, base64.b64encode(path.read_bytes()).decode("ascii"))


# ---------------------------------------------------------------- metrics
METRICS: dict[str, float] = {}


def metric(name: str, delta: float = 1) -> None:
    METRICS[name] = METRICS.get(name, 0.0) + delta


@app.get("/metrics")
def metrics_endpoint(request: Request) -> Response:
    configured = os.environ.get("HUB_METRICS_TOKEN", "").strip()
    if configured:
        auth = request.headers.get("authorization") or ""
        provided = auth[7:].strip() if auth.lower().startswith("bearer ") else (request.headers.get("x-metrics-token") or "").strip()
        if not hmac.compare_digest(provided, configured):
            return Response("unauthorized\n", status_code=401, media_type="text/plain")
    elif not request.client or request.client.host not in {"127.0.0.1", "::1"}:
        return Response("metrics token required\n", status_code=401, media_type="text/plain")
    lines: list[str] = []
    for name, value in sorted(METRICS.items()):
        lines.append("# TYPE %s counter" % name)
        lines.append("%s %s" % (name, int(value) if float(value).is_integer() else value))
    gauges: dict[str, float] = {}
    try:
        with db(readonly=True) as conn:
            gauges["hub_users"] = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
            gauges["hub_conversations"] = conn.execute("SELECT COUNT(*) FROM conversations").fetchone()[0]
            gauges["hub_knowledge_docs"] = conn.execute("SELECT COUNT(*) FROM knowledge").fetchone()[0]
            gauges["hub_knowledge_chunks"] = conn.execute("SELECT COUNT(*) FROM knowledge_chunks").fetchone()[0]
            gauges["hub_memories"] = conn.execute("SELECT COUNT(*) FROM memories").fetchone()[0]
            gauges["hub_schedules_enabled"] = conn.execute("SELECT COUNT(*) FROM schedules WHERE enabled = 1").fetchone()[0]
            gauges["hub_subagent_tasks"] = conn.execute("SELECT COUNT(*) FROM subagent_tasks").fetchone()[0]
    except sqlite3.Error:
        pass
    gauges["hub_pending_approvals"] = float(len(APPROVALS))
    for name, value in sorted(gauges.items()):
        lines.append("# TYPE %s gauge" % name)
        lines.append("%s %s" % (name, value))
    return Response("\n".join(lines) + "\n", media_type="text/plain; version=0.0.4")


# ---------------------------------------------------------------- sandbox / audit / concurrency
FETCH_ALLOWLIST = [h.strip().lower() for h in os.environ.get("HUB_FETCH_ALLOWLIST", "").split(",") if h.strip()]
USER_RUNNING: dict[str, int] = {}
GLOBAL_RUNNING = [0]
USER_MAX_RUNNING = int(os.environ.get("HUB_USER_MAX_RUNNING", "2"))
GLOBAL_MAX_RUNNING = int(os.environ.get("HUB_GLOBAL_MAX_RUNNING", "4"))


class ConcurrencyExceeded(RuntimeError):
    pass


def acquire_run(user_id: str) -> None:
    if GLOBAL_RUNNING[0] >= GLOBAL_MAX_RUNNING or USER_RUNNING.get(user_id, 0) >= USER_MAX_RUNNING:
        metric("hub_concurrency_rejected")
        raise ConcurrencyExceeded("并发任务已达上限，请稍后再试")
    GLOBAL_RUNNING[0] += 1
    USER_RUNNING[user_id] = USER_RUNNING.get(user_id, 0) + 1


def release_run(user_id: str) -> None:
    GLOBAL_RUNNING[0] = max(0, GLOBAL_RUNNING[0] - 1)
    left = USER_RUNNING.get(user_id, 0) - 1
    if left <= 0:
        USER_RUNNING.pop(user_id, None)
    else:
        USER_RUNNING[user_id] = left


def check_tool_args(name: str, action: dict) -> tuple[bool, str]:
    """Sandbox boundary for agent tool arguments (length, scheme, optional domain allowlist)."""
    if name == "search":
        query = str(action.get("query") or "").strip()
        if not query or len(query) > 200:
            return False, "检索词为空或超过 200 字"
    elif name == "fetch":
        url = str(action.get("url") or "").strip()
        if not url.startswith(("http://", "https://")) or len(url) > 2000:
            return False, "只允许 http(s) 链接且长度不超过 2000"
        host = (urlparse(url).hostname or "").lower()
        if FETCH_ALLOWLIST and not any(host == h or host.endswith("." + h) for h in FETCH_ALLOWLIST):
            return False, "该域名不在 HUB_FETCH_ALLOWLIST 内"
    elif name == "save_knowledge":
        body = str(action.get("text") or "")
        if not (20 <= len(body) <= 20000):
            return False, "知识正文需 20–20000 字"
    elif name == "remember":
        body = str(action.get("text") or "").strip()
        if not (4 <= len(body) <= 240):
            return False, "记忆内容需 4–240 字"
    elif name == "skill":
        if len(str(action.get("name") or "").strip()) > 80:
            return False, "技能名过长"
    return True, ""


def audit(user_id: str, tool: str, args: dict, decision: str, ok: bool, detail: str = "") -> None:
    try:
        with db() as conn:
            conn.execute(
                "INSERT INTO audit_events(id, user_id, tool, args, decision, ok, detail, created_at) "
                "VALUES(?,?,?,?,?,?,?,?)",
                (uuid.uuid4().hex, user_id, tool, json.dumps(args, ensure_ascii=False)[:800],
                 decision, 1 if ok else 0, (detail or "")[:300], time.time()),
            )
        metric("hub_audit_events")
    except sqlite3.Error:
        pass


# ---------------------------------------------------------------- approvals (fail-closed)
APPROVALS: dict[str, dict] = {}
APPROVAL_TIMEOUT = float(os.environ.get("HUB_APPROVAL_TIMEOUT", "120"))


def trace_add(conversation_id: str, step: int, action: str, args: dict) -> None:
    try:
        with db() as conn:
            conn.execute(
                "INSERT INTO trace_events(id, conversation_id, step, action, args, summary, created_at) "
                "VALUES(?,?,?,?,?,?,?)",
                (uuid.uuid4().hex, conversation_id, step, action,
                 json.dumps(args, ensure_ascii=False)[:2000], "", time.time()),
            )
    except Exception:
        pass


def trace_summary(conversation_id: str, step: int, summary: str) -> None:
    try:
        with db() as conn:
            conn.execute(
                "UPDATE trace_events SET summary = ? WHERE conversation_id = ? AND step = ? "
                "AND id = (SELECT id FROM trace_events WHERE conversation_id = ? AND step = ? "
                "ORDER BY created_at DESC LIMIT 1)",
                (summary[:2000], conversation_id, step, conversation_id, step),
            )
    except Exception:
        pass


def needs_approval(tool_name: str, mode: str = "") -> bool:
    """Hermes 38b408d0 semantics: writes need a human; nobody present means deny."""
    mode = (mode or os.environ.get("HUB_APPROVAL_MODE", "write")).lower()
    if mode == "off":
        return False
    if tool_name in ("save_knowledge", "plugin"):
        return True
    if mode == "all" and tool_name in ("remember", "fetch"):
        return True
    return False


class ApprovalIn(BaseModel):
    decision: str


# ---------------------------------------------------------------- embedding
COMFY_UI = os.environ.get("HUB_COMFY_BASE", "http://127.0.0.1:8188").rstrip("/")
EMBED_BASE = os.environ.get("HUB_EMBED_BASE", "http://127.0.0.1:8098").rstrip("/")


def to_blob(vector: list[float]) -> bytes:
    return array.array("f", vector).tobytes()


def from_blob(blob: Optional[bytes]) -> list[float]:
    if not blob:
        return []
    arr = array.array("f")
    arr.frombytes(blob)
    return arr.tolist()


def cosine(a: list[float], b: list[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


async def embed_texts(texts: list[str]) -> list[Optional[list[float]]]:
    """Local embedding service (Qwen3-Embedding-0.6B on CPU). None per item on failure."""
    if not texts:
        return []
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=3.0, read=60.0, write=10.0, pool=5.0)) as client:
            resp = await client.post(
                EMBED_BASE + "/v1/embeddings",
                json={"input": texts, "model": "qwen3-embed"},
            )
        if resp.status_code >= 400:
            return [None] * len(texts)
        data = resp.json().get("data") or []
        out: list[Optional[list[float]]] = [None] * len(texts)
        for item in data:
            index = int(item.get("index", 0))
            if 0 <= index < len(out):
                out[index] = item.get("embedding")
        return out
    except Exception:
        return [None] * len(texts)


async def embed_one(text: str) -> Optional[list[float]]:
    result = await embed_texts([text])
    return result[0] if result else None


# ---------------------------------------------------------------- skills (DSH skill shape)
SKILLS_DIR = BASE_DIR / "skills"
SKILLS_DIR.mkdir(parents=True, exist_ok=True)


def parse_skill(path: Path) -> Optional[dict]:
    try:
        text = path.read_text(encoding="utf-8")
    except Exception:
        return None
    meta: dict[str, str] = {}
    body = text
    if text.startswith("---"):
        parts = text.split("---", 2)
        if len(parts) >= 3:
            for line in parts[1].strip().splitlines():
                if ":" in line:
                    key, value = line.split(":", 1)
                    meta[key.strip().lower()] = value.strip()
            body = parts[2].strip()
    return {
        "slug": path.stem,
        "name": meta.get("name") or path.stem,
        "description": meta.get("description", ""),
        "when": meta.get("when", ""),
        "body": body,
    }


def load_skills() -> list[dict]:
    out: list[dict] = []
    for path in sorted(SKILLS_DIR.glob("*.md")):
        skill = parse_skill(path)
        if skill:
            out.append(skill)
    return out


def match_skills(query: str, limit: int = 2) -> list[dict]:
    q = tokens(query)
    if not q:
        return []
    scored: list[tuple[int, dict]] = []
    for skill in load_skills():
        keys = tokens(skill["name"] + " " + skill["description"] + " " + skill["when"])
        score = len(q & keys)
        if score > 0:
            scored.append((score, skill))
    scored.sort(key=lambda item: item[0], reverse=True)
    return [skill for _, skill in scored[:limit]]




# ---------------------------------------------------------------- memory + knowledge
CJK_RE = re.compile(r"[\u4e00-\u9fa5]")


def tokens(text: str) -> set[str]:
    low = (text or "").lower()
    words = set(re.findall(r"[a-z0-9]{2,}", low))
    chars = CJK_RE.findall(low)
    grams = {"".join(chars[i:i + 2]) for i in range(len(chars) - 1)}
    return words | grams


def norm_text(text: str) -> str:
    return re.sub(r"[\s\W_]+", "", (text or "").lower())[:200]


def chunk_text(text: str, size: int = 800) -> list[str]:
    parts = [p.strip() for p in re.split(r"\n{2,}|(?<=[。！？.!?])\s+", text or "") if p.strip()]
    chunks: list[str] = []
    buf = ""
    for part in parts:
        if len(buf) + len(part) + 1 <= size:
            buf = (buf + "\n" + part).strip() if buf else part
        else:
            if buf:
                chunks.append(buf)
            buf = part[:size]
    if buf:
        chunks.append(buf)
    return chunks[:80]


async def insert_memory(user_id: str, kind: str, content: str, source: str) -> Optional[str]:
    """Insert a memory row and store its embedding (falls back to NULL when the embed service is down)."""
    norm = norm_text(content)
    if not norm:
        return None
    memory_id = uuid.uuid4().hex
    with db() as conn:
        if conn.execute("SELECT 1 FROM memories WHERE user_id = ? AND norm = ?", (user_id, norm)).fetchone():
            return None
        conn.execute(
            "INSERT INTO memories(id, user_id, kind, content, norm, source, created_at) VALUES(?,?,?,?,?,?,?)",
            (memory_id, user_id, (kind or "fact")[:20], content[:240], norm, source, time.time()),
        )
    vector = await embed_one(content)
    if vector:
        with db() as conn:
            conn.execute("UPDATE memories SET vector = ? WHERE id = ?", (to_blob(vector), memory_id))
    return memory_id


async def index_knowledge(knowledge_id: str, user_id: str, text: str) -> int:
    parts = chunk_text(text)
    if not parts:
        return 0
    vectors = await embed_texts(parts)
    with db() as conn:
        conn.execute("DELETE FROM knowledge_chunks WHERE knowledge_id = ?", (knowledge_id,))
        for ordinal, (part, vector) in enumerate(zip(parts, vectors)):
            conn.execute(
                "INSERT INTO knowledge_chunks(id, knowledge_id, user_id, ord, text, vector, created_at) "
                "VALUES(?,?,?,?,?,?,?)",
                (uuid.uuid4().hex, knowledge_id, user_id, ordinal, part,
                 to_blob(vector) if vector else None, time.time()),
            )
    return len(parts)


async def retrieve_context(user_id: str, query: str) -> tuple[list[dict], list[dict]]:
    """Hybrid recall: cosine over Qwen3 embeddings + character-bigram overlap (lexical)."""
    q = tokens(query)
    qvec = await embed_one(query) if query else None
    use_vec = qvec is not None
    try:
        return await _retrieve_context_inner(user_id, query, q, qvec, use_vec)
    except sqlite3.OperationalError:
        metric("hub_retrieval_degraded")
        return [], []


async def _retrieve_context_inner(
    user_id: str, query: str, q: set[str], qvec: Optional[list[float]], use_vec: bool
) -> tuple[list[dict], list[dict]]:
    with db() as conn:
        mems = conn.execute(
            "SELECT * FROM memories WHERE user_id = ? ORDER BY created_at DESC LIMIT 200", (user_id,)
        ).fetchall()
        chunk_rows = conn.execute(
            "SELECT kc.*, k.title, k.url FROM knowledge_chunks kc JOIN knowledge k ON k.id = kc.knowledge_id "
            "WHERE kc.user_id = ? LIMIT 4000",
            (user_id,),
        ).fetchall()
        docs = conn.execute("SELECT * FROM knowledge WHERE user_id = ? LIMIT 100", (user_id,)).fetchall()

    missing = {doc["id"] for doc in docs} - {row["knowledge_id"] for row in chunk_rows}
    if missing:
        for doc in docs:
            if doc["id"] in missing:
                await index_knowledge(doc["id"], user_id, doc["text"])
        with db() as conn:
            chunk_rows = conn.execute(
                "SELECT kc.*, k.title, k.url FROM knowledge_chunks kc JOIN knowledge k ON k.id = kc.knowledge_id "
                "WHERE kc.user_id = ? LIMIT 4000",
                (user_id,),
            ).fetchall()

    scored: list[tuple[float, float, sqlite3.Row]] = []
    for row in mems:
        lex = len(q & tokens(row["content"])) / (len(q) or 1)
        sim = 0.0
        if use_vec:
            vec = from_blob(row["vector"])
            if not vec:
                vec = await embed_one(row["content"]) or []
                if vec:
                    with db() as conn:
                        conn.execute("UPDATE memories SET vector = ? WHERE id = ?", (to_blob(vec), row["id"]))
            sim = cosine(qvec, vec)
        score = (0.65 * sim + 0.35 * lex + min(row["use_count"] or 0, 5) * 0.02) if use_vec else lex
        scored.append((score, row["created_at"], row))
    scored.sort(key=lambda item: (item[0], item[1]), reverse=True)
    picked = [row for score, _, row in scored if score > 0][:5]
    if len(picked) < 3:
        seen = {row["id"] for row in picked}
        for _, _, row in scored:
            if row["id"] not in seen:
                picked.append(row)
                seen.add(row["id"])
            if len(picked) >= 3:
                break

    hits: list[tuple[float, sqlite3.Row]] = []
    for row in chunk_rows:
        lex = len(q & tokens(row["text"])) / (len(q) or 1)
        sim = 0.0
        if use_vec:
            vec = from_blob(row["vector"])
            if not vec:
                vec = await embed_one(row["text"]) or []
                if vec:
                    with db() as conn:
                        conn.execute("UPDATE knowledge_chunks SET vector = ? WHERE id = ?", (to_blob(vec), row["id"]))
            sim = cosine(qvec, vec)
        score = (0.65 * sim + 0.35 * lex) if use_vec else lex
        # 经验阈值：相关问句余弦 >= 0.35，无关问句约 0.22；关键词命中单独放行
        if use_vec:
            if sim < 0.35 and lex < 0.25:
                continue
        elif lex <= 0.05:
            continue
        hits.append((score, row))
    hits.sort(key=lambda item: item[0], reverse=True)
    chunks: list[dict] = []
    used_docs: set[str] = set()
    for score, row in hits:
        if row["knowledge_id"] in used_docs:
            continue
        used_docs.add(row["knowledge_id"])
        chunks.append({
            "id": row["knowledge_id"], "title": row["title"], "url": row["url"],
            "text": row["text"], "score": round(score, 3),
        })
        if len(chunks) >= 3:
            break
    now = time.time()
    if picked:
        with db() as conn:
            for row in picked:
                conn.execute(
                    "UPDATE memories SET last_used_at = ?, use_count = use_count + 1 WHERE id = ?",
                    (now, row["id"]),
                )
    return [dict(row) for row in picked], chunks


MEMORY_PROMPT = (
    "从下面这段对话里提取值得长期记住的用户信息：身份、偏好、正在做的项目、明确的要求或约定。"
    "只输出 JSON 数组，每项形如 {\"kind\":\"fact\",\"content\":\"...\"}，kind 取 fact/preference/profile，最多 3 条；"
    "没有值得记住的就输出 []。不要记录一次性问题、密码、密钥、手机号等敏感信息。\n\n"
)


async def extract_memories(user_id: str, question: str, answer: str) -> None:
    """Ask the model once, in the background, what is worth remembering from this turn."""
    text = (question or "")[:1500] + "\n\n助手回答：" + (answer or "")[:1500]
    payload = {
        "model": MODEL_ID,
        "messages": [
            {"role": "system", "content": MEMORY_PROMPT},
            {"role": "user", "content": text},
        ],
        "max_tokens": 400,
        "temperature": 0,
        "chat_template_kwargs": {"enable_thinking": False},
    }
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=5.0, read=90.0, write=10.0, pool=5.0)) as client:
            resp = await client.post(LLAMA_BASE + "/v1/chat/completions", json=payload)
        if resp.status_code >= 400:
            return
        content = (resp.json()["choices"][0]["message"].get("content") or "").strip()
        match = re.search(r"\[[\s\S]*\]", content)
        if not match:
            return
        items = json.loads(match.group(0))
        if not isinstance(items, list):
            return
    except Exception:
        return
    for item in items[:3]:
        if not isinstance(item, dict):
            continue
        body = str(item.get("content") or "").strip()
        kind = str(item.get("kind") or "fact").strip()[:20]
        if len(body) < 4 or len(body) > 240:
            continue
        await insert_memory(user_id, kind, body, "auto")


# ---------------------------------------------------------------- auth api
LOGIN_ATTEMPTS: dict[str, list[float]] = {}
LOGIN_WINDOW = 900.0
LOGIN_MAX_FAILURES = 5


def check_registration(body: Credentials) -> None:
    mode = os.environ.get("HUB_REGISTRATION", "open").lower()
    if mode == "closed":
        raise HTTPException(status_code=403, detail="当前不开放注册")
    if mode == "invite":
        expected = os.environ.get("HUB_INVITE_CODE", "").strip()
        if not expected or (body.invite_code or "").strip() != expected:
            raise HTTPException(status_code=403, detail="邀请码不正确")


@app.post("/api/auth/register")
def register(body: Credentials, response: Response) -> dict:
    check_registration(body)
    email = body.email.strip().lower()
    password = body.password
    if not re.fullmatch(r"[^@\s]{1,64}@[^@\s]{1,190}", email):
        raise HTTPException(status_code=400, detail="邮箱格式不正确")
    if len(password) < 8:
        raise HTTPException(status_code=400, detail="密码至少 8 位")
    if len(password) > 200:
        raise HTTPException(status_code=400, detail="密码过长")
    now = time.time()
    with db() as conn:
        if conn.execute("SELECT 1 FROM users WHERE email = ?", (email,)).fetchone():
            raise HTTPException(status_code=409, detail="该邮箱已注册")
        user_id = uuid.uuid4().hex
        conn.execute(
            "INSERT INTO users(id, email, password_hash, created_at, last_login_at) VALUES(?,?,?,?,?)",
            (user_id, email, hash_password(password), now, now),
        )
    token = new_session(user_id)
    is_https = request.url.scheme == "https" or (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip().lower() == "https"
    response.set_cookie(COOKIE, token, max_age=SESSION_TTL, httponly=True, secure=is_https, samesite="lax", path="/")
    with db() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    return {"user": public_user(row)}


@app.post("/api/auth/login")
def login(body: Credentials, request: Request, response: Response) -> dict:
    email = body.email.strip().lower()
    client_ip = request.client.host if request.client else "unknown"
    rate_key = email + "|" + client_ip
    now = time.time()
    attempts = [t for t in LOGIN_ATTEMPTS.get(rate_key, []) if now - t < LOGIN_WINDOW]
    if len(attempts) >= LOGIN_MAX_FAILURES:
        raise HTTPException(status_code=429, detail="尝试过于频繁，请 15 分钟后再试")
    with db() as conn:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
        if row is None or not verify_password(body.password, row["password_hash"]):
            attempts.append(now)
            LOGIN_ATTEMPTS[rate_key] = attempts
            raise HTTPException(status_code=401, detail="邮箱或密码错误")
        if row["disabled"]:
            raise HTTPException(status_code=403, detail="账号已禁用")
        conn.execute("UPDATE users SET last_login_at = ? WHERE id = ?", (time.time(), row["id"]))
    LOGIN_ATTEMPTS.pop(rate_key, None)
    token = new_session(row["id"])
    is_https = request.url.scheme == "https" or (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip().lower() == "https"
    response.set_cookie(COOKIE, token, max_age=SESSION_TTL, httponly=True, secure=is_https, samesite="lax", path="/")
    return {"user": public_user(row)}


@app.post("/api/auth/logout")
def logout(request: Request, response: Response) -> dict:
    token = request.cookies.get(COOKIE)
    if token:
        with db() as conn:
            conn.execute("DELETE FROM sessions WHERE token_hash = ?", (sha(token),))
    response.delete_cookie(COOKIE, path="/")
    return {"ok": True}


@app.get("/api/auth/me")
def me(request: Request) -> dict:
    user = user_from_request(request)
    return {"user": public_user(user) if user else None}


# ---------------------------------------------------------------- uploads
@app.post("/api/uploads")
async def upload(request: Request, file: UploadFile = File(...), user: sqlite3.Row = Depends(require_user)) -> dict:
    ext = Path(file.filename or "image.png").suffix.lower()
    if ext not in MIME:
        raise HTTPException(status_code=400, detail="仅支持 png/jpg/webp/gif")
    data = await file.read(MAX_IMAGE_BYTES + 1)
    if len(data) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="图片超过 8MB")
    name = uuid.uuid4().hex + ext
    (UPLOAD_DIR / name).write_bytes(data)
    return {"url": "/api/uploads/" + name}


@app.get("/api/uploads/{name}")
def get_upload(name: str, user: sqlite3.Row = Depends(require_user)):
    if not UPLOAD_NAME.fullmatch(name):
        raise HTTPException(status_code=404)
    path = UPLOAD_DIR / name
    if not path.exists():
        raise HTTPException(status_code=404)
    return FileResponse(path)


# ---------------------------------------------------------------- conversations
def record_generation(user_id: str, result: dict) -> None:
    try:
        with db() as conn:
            conn.execute(
                "INSERT INTO generations(id, user_id, kind, url, filename, seed, width, height, "
                "prompt_original, prompt_used, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                (uuid.uuid4().hex, user_id, result.get("kind", "image"), result.get("url", ""),
                 result.get("filename", ""), int(result.get("seed") or 0),
                 int(result.get("width") or 0), int(result.get("height") or 0),
                 result.get("prompt_original", "")[:500], result.get("prompt_used", "")[:1500], time.time()),
            )
    except Exception:
        pass


@app.get("/api/generations")
def api_generations(limit: int = 24, user: sqlite3.Row = Depends(require_user)) -> dict:
    limit = max(1, min(limit, 60))
    with db(readonly=True) as conn:
        rows = conn.execute(
            "SELECT id, kind, url, seed, width, height, prompt_original, created_at FROM generations "
            "WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
            (user["id"], limit),
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


class InjectIn(BaseModel):
    prompt: str
    width: Optional[int] = None
    height: Optional[int] = None
    steps: Optional[int] = None
    style: Optional[str] = None
    enhance: Optional[bool] = None


@app.post("/api/comfy/inject")
async def api_comfy_inject(body: InjectIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    cfg = comfy_config(user["id"])
    if not cfg["enabled"]:
        raise HTTPException(status_code=409, detail="ComfyUI 已关闭，请先打开开关")
    style = body.style if body.style in comfytool.STYLE_PRESETS else cfg["style"]
    try:
        result = await comfytool.submit_image(
            body.prompt,
            width=body.width or cfg["width"],
            height=body.height or cfg["height"],
            steps=body.steps or cfg["steps"],
            style=style,
            enhance=cfg["enhance"] if body.enhance is None else body.enhance,
            examples=prompt_examples(user["id"], "image", style),
        )
        record_generation(user["id"], result)
        return result
    except comfytool.ComfyError as exc:
        raise HTTPException(status_code=503, detail=str(exc))


class ComfyThemeIn(BaseModel):
    theme: str


@app.post("/api/comfy/theme")
async def api_comfy_theme(body: ComfyThemeIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    mode = "light" if body.theme == "light" else "dark"
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.post(COMFY_UI + "/settings", json={"Comfy.ColorPalette": mode})
        return {"ok": resp.status_code < 400, "theme": mode}
    except Exception as exc:
        raise HTTPException(status_code=503, detail="ComfyUI 主题同步失败：%s" % exc)


class WorkspaceIn(BaseModel):
    name: str


@app.get("/api/workspaces")
def api_workspaces(user: sqlite3.Row = Depends(require_user)) -> dict:
    with db(readonly=True) as conn:
        rows = conn.execute(
            "SELECT id, name, created_at, sort FROM workspaces WHERE user_id = ? ORDER BY sort, created_at",
            (user["id"],),
        ).fetchall()
        counts = {r[0]: r[1] for r in conn.execute(
            "SELECT workspace, COUNT(*) FROM conversations WHERE user_id = ? GROUP BY workspace",
            (user["id"],),
        ).fetchall()}
    return {"items": [dict(r, count=counts.get(r["name"], 0)) for r in rows], "counts": counts}


@app.post("/api/workspaces")
def api_workspace_create(body: WorkspaceIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    name = body.name.strip()[:40]
    if not name:
        raise HTTPException(status_code=400, detail="分组名不能为空")
    with db() as conn:
        row = conn.execute("SELECT id FROM workspaces WHERE user_id = ? AND name = ?", (user["id"], name)).fetchone()
        if row:
            return {"id": row["id"], "name": name, "existed": True}
        wid = uuid.uuid4().hex
        conn.execute("INSERT INTO workspaces(id, user_id, name, created_at) VALUES(?,?,?,?)",
                     (wid, user["id"], name, time.time()))
    return {"id": wid, "name": name, "existed": False}


class WorkspaceOrderIn(BaseModel):
    ids: list[str]


@app.patch("/api/workspaces/order")
def api_workspace_order(body: WorkspaceOrderIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    with db() as conn:
        owned = {r[0] for r in conn.execute("SELECT id FROM workspaces WHERE user_id = ?", (user["id"],)).fetchall()}
        if not set(body.ids).issubset(owned):
            raise HTTPException(status_code=400, detail="包含不属于你的分组")
        for index, wid in enumerate(body.ids):
            conn.execute("UPDATE workspaces SET sort = ? WHERE id = ? AND user_id = ?", (index, wid, user["id"]))
    return {"ok": True, "order": body.ids}


@app.patch("/api/workspaces/{workspace_id}")
def api_workspace_rename(workspace_id: str, body: WorkspaceIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    name = body.name.strip()[:40]
    if not name:
        raise HTTPException(status_code=400, detail="分组名不能为空")
    with db() as conn:
        row = conn.execute("SELECT name FROM workspaces WHERE id = ? AND user_id = ?", (workspace_id, user["id"])).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="分组不存在")
        old = row["name"]
        conn.execute("UPDATE workspaces SET name = ? WHERE id = ?", (name, workspace_id))
        conn.execute("UPDATE conversations SET workspace = ? WHERE user_id = ? AND workspace = ?",
                     (name, user["id"], old))
    return {"id": workspace_id, "name": name, "old": old}


@app.delete("/api/workspaces/{workspace_id}")
def api_workspace_delete(workspace_id: str, user: sqlite3.Row = Depends(require_user)) -> dict:
    with db() as conn:
        row = conn.execute("SELECT name FROM workspaces WHERE id = ? AND user_id = ?", (workspace_id, user["id"])).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="分组不存在")
        conn.execute("UPDATE conversations SET workspace = '' WHERE user_id = ? AND workspace = ?",
                     (user["id"], row["name"]))
        conn.execute("DELETE FROM workspaces WHERE id = ?", (workspace_id,))
    return {"ok": True}


class ConversationPatch(BaseModel):
    title: Optional[str] = None
    pinned: Optional[bool] = None
    workspace: Optional[str] = None


@app.get("/api/conversations/{conv_id}/trace")
def api_conversation_trace(conv_id: str, user: sqlite3.Row = Depends(require_user)) -> dict:
    with db(readonly=True) as conn:
        conv = conn.execute("SELECT id FROM conversations WHERE id = ? AND user_id = ?", (conv_id, user["id"])).fetchone()
        if conv is None:
            raise HTTPException(status_code=404, detail="对话不存在")
        rows = conn.execute(
            "SELECT step, action, args, summary, created_at FROM trace_events WHERE conversation_id = ? ORDER BY step, created_at",
            (conv_id,),
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


@app.patch("/api/conversations/{conv_id}")
def api_conversation_patch(conv_id: str, body: ConversationPatch, user: sqlite3.Row = Depends(require_user)) -> dict:
    fields, values = [], []
    if body.title is not None:
        title = body.title.strip()[:120] or "新对话"
        fields.append("title = ?"); values.append(title)
    if body.pinned is not None:
        fields.append("pinned = ?"); values.append(1 if body.pinned else 0)
    if body.workspace is not None:
        ws_name = body.workspace.strip()[:40]
        fields.append("workspace = ?"); values.append(ws_name)
        if ws_name:
            with db() as conn:
                if not conn.execute("SELECT 1 FROM workspaces WHERE user_id = ? AND name = ?", (user["id"], ws_name)).fetchone():
                    conn.execute("INSERT INTO workspaces(id, user_id, name, created_at) VALUES(?,?,?,?)",
                                 (uuid.uuid4().hex, user["id"], ws_name, time.time()))
    if not fields:
        raise HTTPException(status_code=400, detail="没有要修改的字段")
    values.extend([conv_id, user["id"]])
    with db() as conn:
        cur = conn.execute("UPDATE conversations SET " + ", ".join(fields) + " WHERE id = ? AND user_id = ?", values)
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="对话不存在")
        row = conn.execute("SELECT * FROM conversations WHERE id = ?", (conv_id,)).fetchone()
    return {"conversation": dict(row)}


@app.get("/api/conversations")
def list_conversations(user: sqlite3.Row = Depends(require_user)) -> dict:
    with db() as conn:
        rows = conn.execute(
            "SELECT id, title, created_at, updated_at, pinned, workspace FROM conversations WHERE user_id = ? "
            "ORDER BY updated_at DESC LIMIT 200",
            (user["id"],),
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


@app.post("/api/conversations")
def create_conversation(user: sqlite3.Row = Depends(require_user)) -> dict:
    now = time.time()
    conv_id = uuid.uuid4().hex
    with db() as conn:
        conn.execute(
            "INSERT INTO conversations(id, user_id, title, created_at, updated_at) VALUES(?,?,?,?,?)",
            (conv_id, user["id"], "新对话", now, now),
        )
    return {"id": conv_id, "title": "新对话", "created_at": now, "updated_at": now}


@app.get("/api/conversations/{conv_id}")
def get_conversation(conv_id: str, user: sqlite3.Row = Depends(require_user)) -> dict:
    with db() as conn:
        conv = conn.execute(
            "SELECT * FROM conversations WHERE id = ? AND user_id = ?", (conv_id, user["id"])
        ).fetchone()
        if conv is None:
            raise HTTPException(status_code=404, detail="对话不存在")
        rows = conn.execute(
            "SELECT id, role, content, reasoning, images, sources, created_at FROM messages "
            "WHERE conversation_id = ? ORDER BY created_at ASC",
            (conv_id,),
        ).fetchall()
    return {"id": conv["id"], "title": conv["title"], "messages": [
        {**dict(r), "images": json.loads(r["images"] or "[]"), "sources": json.loads(r["sources"] or "[]")}
        for r in rows
    ]}


@app.delete("/api/conversations/{conv_id}")
def delete_conversation(conv_id: str, user: sqlite3.Row = Depends(require_user)) -> dict:
    with db() as conn:
        conn.execute("DELETE FROM conversations WHERE id = ? AND user_id = ?", (conv_id, user["id"]))
    return {"ok": True}


# ---------------------------------------------------------------- chat
def build_history(conn: sqlite3.Connection, conv_id: str, current_images: list[str]) -> list[dict]:
    rows = conn.execute(
        "SELECT role, content, images, created_at FROM messages WHERE conversation_id = ? "
        "ORDER BY created_at DESC LIMIT 40",
        (conv_id,),
    ).fetchall()
    rows = list(reversed(rows))
    budget = HISTORY_CHAR_BUDGET
    picked: list[dict] = []
    for idx, row in enumerate(rows):
        text = row["content"] or ""
        if len(text) > budget:
            text = text[:budget]
        budget -= len(text)
        picked.append({"role": row["role"], "content": text})
        if budget <= 0:
            picked = picked[-8:]
            break
    if picked and picked[-1]["role"] == "user":
        imgs = [image_data_url(u) for u in current_images[:MAX_IMAGES]]
        imgs = [i for i in imgs if i]
        if imgs:
            parts: list[dict] = []
            if picked[-1]["content"]:
                parts.append({"type": "text", "text": picked[-1]["content"]})
            for url in imgs:
                parts.append({"type": "image_url", "image_url": {"url": url}})
            picked[-1]["content"] = parts
    return picked


WEB_SYSTEM = (
    "你可以看到联网检索得到的资料。回答时优先依据资料，并用 [1] [2] 这样的编号标注来源；"
    "资料不足或与问题无关时直接说明，不要编造资料里没有的事实。"
)

WEB_EMPTY_SYSTEM = (
    "本次联网检索没有抓到可用资料（可能是网络不可达或被反爬拦截）。"
    "请明确告诉用户这次没有检索到资料，不要编造链接、价格或数据。"
)


async def gather_web_context(query: str) -> tuple[list[dict], str]:
    """Search the web, fetch the best pages, return (sources, context)."""
    try:
        found = await asyncio.wait_for(webtool.search(query, 6), timeout=20)
    except Exception:
        return [], ""
    rows = [row for row in found.get("results", []) if row.get("url")][:4]
    if not rows:
        return [], ""

    async def load(row: dict) -> Optional[dict]:
        try:
            page = await webtool.fetch(row["url"], 5000)
        except Exception:
            return None
        if not page.get("ok"):
            return None
        return {
            "title": page.get("title") or row["title"],
            "url": row["url"],
            "domain": row.get("domain") or "",
            "text": page["text"],
        }

    try:
        loaded = await asyncio.wait_for(
            asyncio.gather(*[load(row) for row in rows]), timeout=25
        )
    except Exception:
        loaded = []
    docs = [doc for doc in loaded if doc][:3]
    if not docs:
        parts: list[str] = []
        sources: list[dict] = []
        for index, row in enumerate(rows[:3], 1):
            parts.append("[%d] %s (%s)\n%s" % (index, row["title"], row["url"], row.get("snippet", "")))
            sources.append({"title": row["title"], "url": row["url"], "domain": row.get("domain", "")})
        return sources, "以下是检索结果摘要：\n" + "\n\n".join(parts)
    parts = []
    sources = []
    for index, doc in enumerate(docs, 1):
        parts.append("[%d] %s (%s)\n%s" % (index, doc["title"], doc["url"], doc["text"]))
        sources.append({"title": doc["title"], "url": doc["url"], "domain": doc["domain"]})
    return sources, "以下是联网检索到的资料：\n\n" + "\n\n".join(parts)


@app.post("/api/chat")
async def chat(body: ChatIn, user: sqlite3.Row = Depends(require_user)) -> StreamingResponse:
    metric("hub_chat_requests")
    content = (body.content or "").strip()
    images = [u for u in body.images if isinstance(u, str)][:MAX_IMAGES]
    if not content and not images:
        raise HTTPException(status_code=400, detail="消息为空")

    with db() as conn:
        conv_id = body.conversation_id
        if conv_id:
            conv = conn.execute(
                "SELECT * FROM conversations WHERE id = ? AND user_id = ?", (conv_id, user["id"])
            ).fetchone()
            if conv is None:
                raise HTTPException(status_code=404, detail="对话不存在")
        else:
            conv_id = uuid.uuid4().hex
            title = (content or "图片对话").replace("\n", " ")[:40]
            now = time.time()
            conn.execute(
                "INSERT INTO conversations(id, user_id, title, created_at, updated_at) VALUES(?,?,?,?,?)",
                (conv_id, user["id"], title, now, now),
            )
        user_msg_id = uuid.uuid4().hex
        conn.execute(
            "INSERT INTO messages(id, conversation_id, role, content, images, created_at) VALUES(?,?,?,?,?,?)",
            (user_msg_id, conv_id, "user", content, json.dumps(images), time.time()),
        )
        index_message(conn, user_msg_id, conv_id, user["id"], content)
        conn.execute("UPDATE conversations SET updated_at = ? WHERE id = ?", (time.time(), conv_id))
        history = build_history(conn, conv_id, images)

    director_reply = await maybe_director(user["id"], content, conv_id)
    if director_reply:
        with db() as conn:
            assistant_id = uuid.uuid4().hex
            conn.execute(
                "INSERT INTO messages(id, conversation_id, role, content, images, created_at) VALUES(?,?,?,?,?,?)",
                (assistant_id, conv_id, "assistant", director_reply, "[]", time.time()),
            )
            index_message(conn, assistant_id, conv_id, user["id"], director_reply)
            conn.execute("UPDATE conversations SET updated_at = ? WHERE id = ?", (time.time(), conv_id))
        cached_reply = director_reply

        async def director_stream() -> AsyncIterator[bytes]:
            yield sse({"type": "start", "conversation_id": conv_id}).encode()
            yield sse({"type": "delta", "text": cached_reply}).encode()
            yield sse({"type": "done", "tokens": 0}).encode()

        return StreamingResponse(director_stream(), media_type="text/event-stream", headers={
            "Cache-Control": "no-cache", "X-Accel-Buffering": "no",
        })

    memories: list[dict] = []
    knowledge: list[dict] = []
    if content and body.memory:
        memories, knowledge = await retrieve_context(user["id"], content)
    context_parts: list[str] = []
    if memories:
        context_parts.append("关于这个用户的长期记忆（自然地使用，不要逐条复述）：")
        context_parts.extend("- " + item["content"] for item in memories)
    if knowledge:
        context_parts.append("知识库中与当前问题相关的片段（引用时标注 [K1] [K2]）：")
        for index, item in enumerate(knowledge, 1):
            context_parts.append(
                "[K%d] %s (%s)\n%s" % (index, item["title"], item["url"], item["text"][:1500])
            )
    skills: list[dict] = []
    if content and body.skills:
        skills = match_skills(content, 2)
    if skills:
        context_parts.append("以下是相关的工作流技能，请按步骤执行：")
        for skill in skills:
            context_parts.append("### " + skill["name"] + "\n" + skill["body"][:3000])
    if context_parts:
        history = [{"role": "system", "content": "\n".join(context_parts)}] + history

    sources: list[dict] = []
    if body.web and content:
        sources, context = await gather_web_context(content)
        if not context:
            history = [{"role": "system", "content": WEB_EMPTY_SYSTEM}] + history
        if context:
            history = [{"role": "system", "content": WEB_SYSTEM}] + history
            last = history[-1]
            if last["role"] == "user":
                if isinstance(last["content"], list):
                    last["content"].insert(0, {"type": "text", "text": context + "\n\n问题：" + content})
                else:
                    last["content"] = context + "\n\n问题：" + last["content"]

    payload: dict[str, Any] = {
        "model": MODEL_ID,
        "messages": history,
        "stream": True,
        "temperature": max(0.0, min(2.0, float(body.temperature))),
        "max_tokens": max(64, min(8192, int(body.max_tokens))),
        "chat_template_kwargs": {"enable_thinking": bool(body.thinking)},
    }

    async def generate() -> AsyncIterator[str]:
        answer: list[str] = []
        think: list[str] = []
        tokens: Optional[int] = None
        yield sse({"type": "start", "conversation_id": conv_id, "user_message_id": user_msg_id})
        if sources:
            yield sse({"type": "sources", "items": sources})
        if memories or knowledge or skills:
            yield sse({
                "type": "context",
                "memories": len(memories),
                "knowledge": [{"title": item["title"], "url": item["url"]} for item in knowledge],
                "skills": [item["name"] for item in skills],
            })
        timeout = httpx.Timeout(connect=10.0, read=900.0, write=30.0, pool=10.0)
        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                async with client.stream("POST", LLAMA_BASE + "/v1/chat/completions", json=payload) as resp:
                    if resp.status_code >= 400:
                        detail = (await resp.aread()).decode("utf-8", "replace")[:500]
                        yield sse({"type": "error", "message": "模型服务返回 %s: %s" % (resp.status_code, detail)})
                        return
                    async for line in resp.aiter_lines():
                        if not line or not line.startswith("data:"):
                            continue
                        chunk = line[5:].strip()
                        if chunk == "[DONE]":
                            break
                        try:
                            data = json.loads(chunk)
                        except Exception:
                            continue
                        if data.get("usage"):
                            tokens = data["usage"].get("total_tokens")
                        for choice in data.get("choices") or []:
                            delta = choice.get("delta") or {}
                            if delta.get("reasoning_content"):
                                think.append(delta["reasoning_content"])
                                yield sse({"type": "reasoning", "text": delta["reasoning_content"]})
                            if delta.get("content"):
                                answer.append(delta["content"])
                                yield sse({"type": "delta", "text": delta["content"]})
        except Exception as exc:  # network failure, timeout, cancellation
            yield sse({"type": "error", "message": "连接模型失败：%s" % exc})
            return
        finally:
            text = "".join(answer)
            reasoning = "".join(think)
            if text or reasoning:
                with db() as conn:
                    asst_id = uuid.uuid4().hex
                    conn.execute(
                        "INSERT INTO messages(id, conversation_id, role, content, reasoning, sources, created_at, tokens) "
                        "VALUES(?,?,?,?,?,?,?,?)",
                        (asst_id, conv_id, "assistant", text, reasoning, json.dumps(sources, ensure_ascii=False), time.time(), tokens),
                    )
                    index_message(conn, asst_id, conv_id, user["id"], text)
                    conn.execute("UPDATE conversations SET updated_at = ? WHERE id = ?", (time.time(), conv_id))
                if content and body.memory:
                    asyncio.create_task(extract_memories(user["id"], content, "".join(answer)))
        yield sse({"type": "done", "tokens": tokens})

    return StreamingResponse(generate(), media_type="text/event-stream", headers={
        "Cache-Control": "no-cache",
        "X-Accel-Buffering": "no",
    })


# ---------------------------------------------------------------- api keys
@app.get("/api/keys")
def list_keys(user: sqlite3.Row = Depends(require_user)) -> dict:
    with db() as conn:
        rows = conn.execute(
            "SELECT id, name, prefix, created_at, last_used_at, revoked FROM api_keys "
            "WHERE user_id = ? ORDER BY created_at DESC",
            (user["id"],),
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


@app.post("/api/keys")
def create_key(body: KeyIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    with db() as conn:
        active = conn.execute(
            "SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ? AND revoked = 0", (user["id"],)
        ).fetchone()["n"]
        if active >= 20:
            raise HTTPException(status_code=400, detail="最多 20 个有效密钥")
        raw = "sk-ink-" + secrets.token_urlsafe(24)
        name = (body.name or "默认密钥").strip()[:40]
        key_id = uuid.uuid4().hex
        conn.execute(
            "INSERT INTO api_keys(id, user_id, name, prefix, key_hash, created_at) VALUES(?,?,?,?,?,?)",
            (key_id, user["id"], name, raw[:12], sha(raw), time.time()),
        )
    return {"id": key_id, "name": name, "key": raw, "prefix": raw[:12]}


@app.delete("/api/keys/{key_id}")
def revoke_key(key_id: str, user: sqlite3.Row = Depends(require_user)) -> dict:
    with db() as conn:
        conn.execute("UPDATE api_keys SET revoked = 1 WHERE id = ? AND user_id = ?", (key_id, user["id"]))
    return {"ok": True}


# ---------------------------------------------------------------- OpenAI compatible gateway
def openai_error(status: int, message: str) -> JSONResponse:
    return JSONResponse(
        status_code=status,
        content={"error": {"message": message, "type": "invalid_request_error", "code": status}},
    )


@app.get("/v1/models")
def v1_models(user: sqlite3.Row = Depends(require_api_key)) -> dict:
    return {"object": "list", "data": [{
        "id": MODEL_ID, "object": "model", "created": int(time.time()), "owned_by": "inkling-hub",
    }]}


@app.post("/v1/chat/completions")
async def v1_chat(request: Request, user: sqlite3.Row = Depends(require_api_key)):
    try:
        body = await request.json()
    except Exception:
        return openai_error(400, "请求体不是合法 JSON")
    if not isinstance(body, dict):
        return openai_error(400, "请求体必须是 JSON 对象")
    body["model"] = MODEL_ID
    stream = bool(body.get("stream"))
    body["stream"] = stream
    headers = {"Content-Type": "application/json"}
    timeout = httpx.Timeout(connect=10.0, read=900.0, write=30.0, pool=10.0)
    if not stream:
        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                resp = await client.post(LLAMA_BASE + "/v1/chat/completions", json=body, headers=headers)
            return JSONResponse(status_code=resp.status_code, content=resp.json(), headers={"X-Hub-User": user["email"]})
        except Exception as exc:
            return openai_error(502, "上游模型不可用：%s" % exc)

    async def passthrough() -> AsyncIterator[bytes]:
        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                async with client.stream("POST", LLAMA_BASE + "/v1/chat/completions", json=body, headers=headers) as resp:
                    if resp.status_code >= 400:
                        detail = (await resp.aread()).decode("utf-8", "replace")
                        yield ("data: " + json.dumps({"error": {"message": detail, "code": resp.status_code}}) + "\n\n").encode()
                        return
                    async for chunk in resp.aiter_raw():
                        yield chunk
        except Exception as exc:
            yield ("data: " + json.dumps({"error": {"message": str(exc)}}) + "\n\n").encode()

    return StreamingResponse(passthrough(), media_type="text/event-stream", headers={
        "Cache-Control": "no-cache", "X-Accel-Buffering": "no", "X-Hub-User": user["email"],
    })


# ---------------------------------------------------------------- design director
DIRECTOR_SYSTEM = """你是电商视觉导演。把用户的设计需求转成 JSON，只输出 JSON。
字段：
{"intent": true/false,           // 用户是否在要求出图/做视频/做套装
 "kind": "image" | "image_set" | "film",
 "product": "产品描述（越具体越好）",
 "platform": "amazon" | "ozon" | "tiktok" | "generic",
 "style": "product",
 "quick": true/false,             // 用户是否说快检/先看看
 "slots": ["main","lifestyle"],   // 套装要生成的图位，单图留空
 "shots": [0,1],                  // 广告片镜号，单图/套装留空
 "prompt": "英文提示词（kind=image 时必填，单图直接可用）",
 "questions": ["向用户确认的问题"]}
如果用户只是在闲聊或在描述需求但还没让你出图，intent 可设为 true 但 kind 仍按需求推断、prompt 留空、questions 写清要确认的点。
"""
CONFIRM_WORDS = ("可以", "开始", "确认", "就这样", "按这个", "执行", "做吧", "出图", "生成吧")
REMEMBER_WORDS = ("记住", "认可", "满意", "就这个", "保存配方", "存配方")


async def director_llm(messages: list[dict], max_tokens: int = 900) -> dict:
    payload = {
        "model": MODEL_ID,
        "messages": messages,
        "temperature": 0.2,
        "max_tokens": max_tokens,
        "response_format": {"type": "json_object"},
    }
    async with httpx.AsyncClient(timeout=180.0) as client:
        resp = await client.post(LLAMA_BASE + "/v1/chat/completions", json=payload)
        if resp.status_code >= 400:
            return {}
        content = resp.json()["choices"][0]["message"].get("content") or "{}"
    try:
        return json.loads(content)
    except Exception:
        return {}


def draft_get(conv_id: str) -> Optional[dict]:
    if not conv_id:
        return None
    with db(readonly=True) as conn:
        row = conn.execute(
            "SELECT * FROM design_drafts WHERE conversation_id = ? ORDER BY updated_at DESC LIMIT 1",
            (conv_id,),
        ).fetchone()
    return dict(row) if row else None


def draft_put(user_id: str, conv_id: str, kind: str, spec: dict, status: str = "proposed",
              last_prompt: str = "", last_url: str = "") -> str:
    now = time.time()
    with db() as conn:
        row = conn.execute(
            "SELECT id FROM design_drafts WHERE conversation_id = ? ORDER BY updated_at DESC LIMIT 1",
            (conv_id,),
        ).fetchone()
        if row:
            conn.execute(
                "UPDATE design_drafts SET kind = ?, spec = ?, status = ?, last_prompt = ?, last_url = ?, updated_at = ? WHERE id = ?",
                (kind, json.dumps(spec, ensure_ascii=False), status, last_prompt[:2000], last_url, now, row["id"]),
            )
            return row["id"]
        did = uuid.uuid4().hex
        conn.execute(
            "INSERT INTO design_drafts(id, user_id, conversation_id, kind, spec, status, last_prompt, last_url, created_at, updated_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?)",
            (did, user_id, conv_id, kind, json.dumps(spec, ensure_ascii=False), status, last_prompt[:2000], last_url, now, now),
        )
        return did


def director_plan_text(spec: dict) -> str:
    questions = spec.get("questions") or []
    kind_names = {"image": "单图", "image_set": "套装", "film": "广告片"}
    lines = ["我理解的需求：", "- 类型：%s" % kind_names.get(spec.get("kind") or "image", "单图"),
             "- 产品：%s" % (spec.get("product") or "未描述"),
             "- 平台：%s" % (spec.get("platform") or "generic")]
    if kind_names.get(spec.get("kind")) == "套装":
        lines.append("- 图位：%s" % ", ".join(spec.get("slots") or ["main", "lifestyle"]))
    if questions:
        lines.append("")
        lines.append("确认几点：")
        lines.extend("%d. %s" % (i + 1, q) for i, q in enumerate(questions[:6]))
    lines.append("")
    lines.append("没问题的话回复「可以，开始」，我就直接出图。")
    return "\n".join(lines)


async def director_execute(user_id: str, draft: dict, content: str = "") -> str:
    spec = json.loads(draft["spec"] or "{}")
    cfg = comfy_config(user_id)
    kind = spec.get("kind") or "image"
    quick = bool(spec.get("quick"))
    width = 512 if quick else 1024
    steps = 2 if quick else 6
    if not cfg["enabled"]:
        return "ComfyUI 当前是关闭状态，先在设置里打开再试。"
    if kind == "image_set":
        product = spec.get("product") or ""
        name = "%s套装" % ((spec.get("platform") or "").upper() or "产品")
        slots = list(spec.get("slots") or ["main", "lifestyle"])
        if "全部" in content or "7张" in content or "七张" in content:
            slots = [slot for slot, _t, _p in SET_SLOTS]
        set_id = uuid.uuid4().hex
        now = time.time()
        with db() as conn:
            conn.execute(
                "INSERT INTO image_sets(id, user_id, name, product, style, status, created_at, updated_at) VALUES(?,?,?,?,?,'draft',?,?)",
                (set_id, user_id, name, product, cfg["style"], now, now),
            )
            for slot, title, template in SET_SLOTS:
                conn.execute(
                    "INSERT INTO image_set_items(id, set_id, slot, title, prompt, params, created_at) VALUES(?,?,?,?,?,?,?)",
                    (uuid.uuid4().hex, set_id, slot, title, template.replace("{product}", product),
                     json.dumps({"width": width, "height": width, "steps": steps}), now),
                )
        results = await generate_set_items(user_id, set_id, slots, width, width, steps)
        lines = ["套装「%s」已生成 %d 张：" % (name, len(results))]
        for r in results:
            lines.append("- %s：![%s](%s)" % (r["slot"], r["slot"], r["url"]))
        first_prompt = ""
        with db(readonly=True) as conn:
            row = conn.execute("SELECT prompt FROM image_set_items WHERE set_id = ? AND slot = ?", (set_id, results[0]["slot"] if results else "main")).fetchone()
            first_prompt = row["prompt"] if row else ""
        draft_put(user_id, draft["conversation_id"], kind, spec, status="executed",
                  last_prompt=first_prompt, last_url=results[0]["url"] if results else "")
        lines.append("")
        lines.append("说「这张可以，记住」我就把这套里满意的图存成配方。")
        return "\n".join(lines)
    if kind == "film":
        product = spec.get("product") or ""
        film_id = uuid.uuid4().hex
        now = time.time()
        with db() as conn:
            conn.execute(
                "INSERT INTO films(id, user_id, name, product, aspect, status, created_at, updated_at) VALUES(?,?,?,?,?,'draft',?,?)",
                (film_id, user_id, "%s广告片" % ((spec.get("platform") or "").upper() or "产品"), product, "16:9", now, now),
            )
            for i, (slot, title, image_tpl, video_tpl) in enumerate(FILM_SHOTS):
                conn.execute(
                    "INSERT INTO film_shots(id, film_id, idx, title, image_prompt, video_prompt, created_at) VALUES(?,?,?,?,?,?,?)",
                    (uuid.uuid4().hex, film_id, i, title, image_tpl.replace("{product}", product),
                     video_tpl.replace("{product}", product), now),
                )
        indexes = spec.get("shots") or [0]
        results = await generate_film_shots(user_id, film_id, indexes, width)
        lines = ["广告片分镜已生成 %d 镜：" % len(results)]
        for r in results:
            lines.append("- 镜%d %s：%s" % (r["idx"], r["title"], r["clip_url"]))
        lines.append("")
        lines.append("要合成成片回复「合成」，我调 ffmpeg 拼成一条。")
        draft_put(user_id, draft["conversation_id"], kind, {**spec, "film_id": film_id}, status="executed",
                  last_prompt=results[0]["clip_url"] if results else "")
        return "\n".join(lines)
    # single image
    prompt = (spec.get("prompt") or "").strip()
    if not prompt:
        prompt = spec.get("product") or ""
    result = await comfytool.generate_image(
        prompt, width, width, steps, style=cfg["style"], enhance=cfg["enhance"],
        examples=prompt_examples(user_id, "image", cfg["style"]),
    )
    remember_prompt(user_id, "image", cfg["style"], result["prompt_original"], result["prompt_used"])
    record_generation(user_id, result)
    draft_put(user_id, draft["conversation_id"], kind, spec, status="executed",
              last_prompt=result["prompt_used"], last_url=result["url"])
    return "已经出图：\n\n![生成图](%s)\n\n提示词：%s\n\n满意的话回复「记住，叫 <名字>」，我把它存成配方。" % (
        result["url"], result["prompt_used"][:300])


async def director_approve_item(user_id: str, draft: dict, index: int, content: str) -> str:
    spec = json.loads(draft["spec"] or "{}")
    set_name = "%s套装" % ((spec.get("platform") or "").upper() or "产品")
    with db(readonly=True) as conn:
        row = conn.execute(
            "SELECT i.*, s.name AS set_name, s.style AS set_style FROM image_set_items i "
            "JOIN image_sets s ON s.id = i.set_id WHERE s.user_id = ? AND s.name = ? "
            "ORDER BY i.rowid LIMIT 1 OFFSET ?",
            (user_id, set_name, max(0, index)),
        ).fetchone()
    if row is None or not row["url"]:
        return "没找到第 %d 张已生成的图。" % (index + 1)
    name = ""
    m = re.search(r"叫\s*([^\s，,。]+)", content)
    if m:
        name = m.group(1)
    name = name or ("%s-%s" % (set_name, row["slot"]))
    recipe = save_recipe(
        user_id, name, row["prompt"], kind="image", style=row["set_style"],
        spec={"set": row["set_name"], "slot": row["slot"]},
        params=json.loads(row["params"] or "{}"),
    )
    with db() as conn:
        conn.execute("UPDATE image_set_items SET approved = 1 WHERE id = ?", (row["id"],))
    draft_put(user_id, draft["conversation_id"], draft["kind"], spec, status="remembered",
              last_prompt=row["prompt"], last_url=row["url"])
    return "已把第 %d 张（%s）存成配方「%s」，下次说「用%s出图」直接复用。" % (index + 1, row["slot"], recipe["name"], recipe["name"])


async def director_remember(user_id: str, draft: dict, content: str) -> str:
    spec = json.loads(draft["spec"] or "{}")
    name = ""
    m = re.search(r"叫\s*([^\s，,。]+)", content)
    if m:
        name = m.group(1)
    if not name:
        name = "%s-%s" % ((spec.get("platform") or "通用").upper(), spec.get("product") or "配方")
        name = name[:60]
    recipe = save_recipe(
        user_id, name, draft["last_prompt"], kind="image", style="product",
        spec={"product": spec.get("product"), "platform": spec.get("platform")},
        params={"width": 512 if spec.get("quick") else 1024},
    )
    draft_put(user_id, draft["conversation_id"], draft["kind"], spec, status="remembered",
              last_prompt=draft["last_prompt"], last_url=draft["last_url"])
    return "已记住配方「%s」，下次说「用%s出图」直接复用。" % (recipe["name"], recipe["name"])


async def maybe_director(user_id: str, content: str, conv_id: str) -> str:
    text = (content or "").strip()
    draft = draft_get(conv_id)
    if draft and draft["status"] == "executed" and draft["kind"] == "film" and "合成" in text:
        spec = json.loads(draft["spec"] or "{}")
        film_id = spec.get("film_id")
        if film_id:
            out = concat_film(user_id, film_id)
            return "成片已合成：%s\n\n预览：![广告片](%s)" % (out["url"], out["url"])
    if draft and draft["status"] == "executed" and draft["kind"] == "image_set":
        import re as _re
        m = _re.search(r"第\s*(\d+)\s*张", text)
        if m and any(w in text for w in REMEMBER_WORDS + ("可以", "认可")):
            spec = json.loads(draft["spec"] or "{}")
            idx = int(m.group(1)) - 1
            return await director_approve_item(user_id, draft, idx, text)
    if draft and draft["status"] == "executed" and any(w in text for w in REMEMBER_WORDS) and draft["last_prompt"]:
        try:
            return await director_remember(user_id, draft, text)
        except Exception as exc:
            return "存配方失败：%s" % exc
    if draft and draft["status"] == "proposed" and any(w in text for w in CONFIRM_WORDS):
        try:
            return await director_execute(user_id, draft, text)
        except Exception as exc:
            return "执行失败：%s" % exc
    history = []
    if draft:
        history.append({"role": "assistant", "content": director_plan_text(json.loads(draft["spec"] or "{}"))})
    spec = await director_llm(
        [{"role": "system", "content": DIRECTOR_SYSTEM}] + history +
        [{"role": "user", "content": text}]
    )
    if not spec.get("intent"):
        return ""
    draft_put(user_id, conv_id, spec.get("kind") or "image", spec, status="proposed")
    return director_plan_text(spec)


# ---------------------------------------------------------------- agent loop
# Absorbed from two MIT-licensed upstream projects; see docs/AGENT_ABSORPTION.md
# and third_party/upstream.json (pinned commits + watched paths).
#   deepseek-harness: packages/core/agent, packages/core/tools, packages/compaction
#   hermes-agent:     tools/, agent/ (JSON action protocol, memory curation)
AGENT_PROTOCOL = """你是一个会使用工具的助手。每次只输出一个 JSON 对象，不要输出别的文字。

可用动作：
{"action":"search","query":"检索词"}          // 联网搜索
{"action":"fetch","url":"https://..."}        // 抓取一个网页正文
{"action":"kb","query":"关键词"}              // 检索用户知识库
{"action":"remember","text":"要记住的事"}      // 写入长期记忆
{"action":"skill","name":"技能名"}            // 加载一个工作流技能
{"action":"save_knowledge","title":"标题","text":"正文"}  // 写入知识库（需要用户确认）
{"action":"generate_image","prompt":"画面描述","width":1024,"height":1024}  // 调 ComfyUI 出图
{"action":"generate_image","recipe":"配方名"}                  // 直接复用已认可的配方
{"action":"save_recipe","name":"配方名","prompt":"最终英文提示词","style":"product"}  // 记住这次认可的提示词
{"action":"generate_video","prompt":"运镜/动作描述"}         // 调 ComfyUI 生成视频（较慢）
{"action":"plugin","name":"插件名","args":{}}   // 调用用户自定义插件（需要确认）
{"action":"final"}                            // 资料够了，准备作答

规则：
1. 最多 5 步；能直接回答就用 final；
2. 联网问题先用 search，再按需 fetch 最相关的一两条；
3. 不要重复同样的检索；不要编造没抓到的内容；
4. 输出必须是合法 JSON，不能带注释、Markdown 或解释。
"""


GEN_IMAGE_LINE = '{"action":"generate_image","prompt":"画面描述","width":1024,"height":1024}  // 调 ComfyUI 出图'
GEN_VIDEO_LINE = '{"action":"generate_video","prompt":"运镜/动作描述"}         // 调 ComfyUI 生成视频（较慢）'


def agent_protocol(user_id: str) -> str:
    cfg = comfy_config(user_id)
    if cfg["enabled"]:
        return AGENT_PROTOCOL
    proto = AGENT_PROTOCOL.replace(GEN_IMAGE_LINE + "\n", "").replace(GEN_VIDEO_LINE + "\n", "")
    return proto + "\n注意：ComfyUI 已关闭，本轮不要生成图片或视频。\n"


async def agent_action(messages: list[dict], max_tokens: int = 700, model: str = "") -> Optional[dict]:
    payload = {
        "model": model or MODEL_ID,
        "messages": messages,
        "max_tokens": max_tokens,
        "temperature": 0,
        "response_format": {"type": "json_object"},
        "chat_template_kwargs": {"enable_thinking": False},
    }
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=8.0, read=120.0, write=10.0, pool=5.0)) as client:
            resp = await client.post(LLAMA_BASE + "/v1/chat/completions", json=payload)
        if resp.status_code >= 400:
            return None
        message = resp.json()["choices"][0]["message"]
        text = (message.get("content") or "").strip() or (message.get("reasoning_content") or "").strip()
    except Exception:
        return None
    match = re.search(r"\{[\s\S]*\}", text)
    if not match:
        return None
    try:
        parsed = json.loads(match.group(0))
    except Exception:
        return None
    return parsed if isinstance(parsed, dict) else None


async def run_agent_tool(user_id: str, action: dict, sources: list[dict]) -> tuple[str, str]:
    """Sandbox-check, execute, and audit one agent action."""
    name = str(action.get("action") or "").lower() or "unknown"
    metric("hub_tool_calls")
    metric("hub_tool_%s" % name)
    allowed, reason = check_tool_args(name, action)
    if not allowed:
        audit(user_id, name, action, "rejected", False, reason)
        return "参数不合规：%s" % reason, "参数不合规"
    try:
        observation, summary = await _run_tool(user_id, action, sources)
    except Exception as exc:
        audit(user_id, name, action, "error", False, str(exc))
        return "工具执行失败：%s" % exc, "工具执行失败"
    audit(user_id, name, action, "executed", True, summary)
    return observation, summary


async def _run_tool(user_id: str, action: dict, sources: list[dict]) -> tuple[str, str]:
    name = str(action.get("action") or "").lower()
    if name == "search":
        query = str(action.get("query") or "").strip()[:200]
        if not query:
            return "检索词为空", "search 跳过"
        try:
            found = await asyncio.wait_for(webtool.search(query, 5), timeout=25)
        except Exception as exc:
            return "检索失败：%s" % exc, "search 失败"
        rows = found.get("results") or []
        for row in rows:
            if row["url"] not in {s["url"] for s in sources}:
                sources.append({"title": row["title"], "url": row["url"], "domain": row["domain"]})
        text = "\n".join("[%d] %s (%s)\n%s" % (i, r["title"], r["url"], r.get("snippet", ""))
                         for i, r in enumerate(rows, 1)) or "没有检索到结果"
        return text[:3000], "search 返回 %d 条" % len(rows)
    if name == "fetch":
        url = str(action.get("url") or "").strip()
        try:
            page = await webtool.fetch(url, 4000)
        except Exception as exc:
            return "抓取失败：%s" % exc, "fetch 失败"
        if not page.get("ok"):
            return "页面无法读取（状态 %s，blocked=%s）" % (page.get("status"), page.get("blocked")), "fetch 被拦截"
        if page["url"] not in {s["url"] for s in sources}:
            sources.append({"title": page.get("title") or url, "url": page["url"], "domain": urlparse(page["url"]).hostname or ""})
        return ("标题：%s\n%s" % (page.get("title") or url, page["text"]))[:4000], "fetch 取到 %d 字" % page.get("chars", 0)
    if name == "kb":
        query = str(action.get("query") or "").strip()[:200]
        _, chunks = await retrieve_context(user_id, query)
        if not chunks:
            return "知识库里没有相关片段", "kb 无命中"
        text = "\n\n".join("[K%d] %s\n%s" % (i, c["title"], c["text"][:1200]) for i, c in enumerate(chunks, 1))
        return text, "kb 命中 %d 段" % len(chunks)
    if name == "remember":
        text = str(action.get("text") or "").strip()[:240]
        if len(text) < 4:
            return "内容太短", "remember 跳过"
        await insert_memory(user_id, "fact", text, "agent")
        return "已记住：%s" % text, "remember 已写入"
    if name in ("generate_image", "generate_video"):
        tool_cfg = comfy_config(user_id)
        if not tool_cfg["enabled"]:
            return "ComfyUI 已关闭，请在输入框下方打开 ComfyUI 开关。", "生成跳过（ComfyUI 关闭）"
    if name == "save_recipe":
        try:
            saved = save_recipe(
                user_id,
                str(action.get("name") or "").strip(),
                str(action.get("prompt") or "").strip(),
                kind=str(action.get("kind") or "image"),
                style=str(action.get("style") or "product"),
                spec=action.get("spec") if isinstance(action.get("spec"), dict) else {},
                params=action.get("params") if isinstance(action.get("params"), dict) else {},
            )
        except ValueError as exc:
            return "保存失败：%s" % exc, "save_recipe 失败"
        return ("已记住配方「%s」。下次说「用%s出图」即可直接复用。" % (saved["name"], saved["name"])), "配方已保存"
    if name == "generate_image":
        recipe = find_recipe(user_id, str(action.get("recipe") or ""))
        if recipe:
            cfg = comfy_config(user_id)
            params = {}
            try:
                params = json.loads(recipe.get("params") or "{}")
            except Exception:
                params = {}
            result = await comfytool.generate_image(
                recipe["prompt"],
                width=int(params.get("width") or cfg["width"]),
                height=int(params.get("height") or cfg["height"]),
                steps=int(params.get("steps") or cfg["steps"]),
                seed=int(params["seed"]) if params.get("seed") else None,
                style=recipe.get("style") or cfg["style"],
                enhance=False,
            )
            with db() as conn:
                conn.execute("UPDATE prompt_recipes SET uses = uses + 1, updated_at = ? WHERE id = ?", (time.time(), recipe["id"]))
            record_generation(user_id, result)
            markdown = "![生成图](%s)" % result["url"]
            return ("已用配方「%s」出图：%s\n最终回答用这个 Markdown：%s" % (recipe["name"], result["url"], markdown)), "配方出图完成"
        prompt = str(action.get("prompt") or "").strip()
        if len(prompt) < 4:
            return "提示词太短", "generate_image 跳过"
        try:
            cfg = comfy_config(user_id)
            examples = prompt_examples(user_id, "image", cfg["style"])
            result = await comfytool.generate_image(
                prompt,
                width=int(action.get("width") or cfg["width"]),
                height=int(action.get("height") or cfg["height"]),
                steps=int(action.get("steps") or cfg["steps"]),
                seed=int(action["seed"]) if action.get("seed") is not None else None,
                style=cfg["style"],
                enhance=cfg["enhance"],
                examples=examples,
            )
            remember_prompt(user_id, "image", cfg["style"], result["prompt_original"], result["prompt_used"])
            record_generation(user_id, result)
        except comfytool.ComfyError as exc:
            return "出图失败：%s" % exc, "generate_image 失败"
        except Exception as exc:
            return "出图异常：%s" % exc, "generate_image 异常"
        markdown = "![生成图](%s)" % result["url"]
        summary = (
            "已生成图片：" + result["url"]
            + "，尺寸 " + str(result["width"]) + "x" + str(result["height"])
            + "，seed=" + str(result["seed"])
            + "。实际提示词：" + result["prompt_used"][:300]
            + "。最终回答里用这个 Markdown 展示：" + markdown
        )
        return summary, "出图完成"
    if name == "plugin":
        wanted = str(action.get("name") or "").strip()
        candidates = plugintool.load_plugins()
        plugin = next(
            (p for p in candidates if p["slug"] == wanted or p["name"] == wanted),
            None,
        )
        if plugin is None:
            names = "、".join(p["name"] for p in candidates) or "（还没有插件）"
            return "没有找到插件：%s。可用：%s" % (wanted, names), "plugin 未命中"
        call_args = action.get("args") or {}
        if not isinstance(call_args, dict):
            return "args 必须是对象", "plugin 参数错误"
        try:
            text = await plugintool.call_plugin(plugin, call_args)
        except plugintool.PluginError as exc:
            return "插件调用失败：%s" % exc, "plugin 失败"
        return text[:3000], "plugin %s 已调用" % plugin["name"]
    if name == "generate_video":
        prompt = str(action.get("prompt") or "").strip()
        if len(prompt) < 4:
            return "提示词太短", "generate_video 跳过"
        image_path = str(action.get("image_path") or "").strip()
        if image_path.startswith("/api/uploads/"):
            image_path = str(UPLOAD_DIR / image_path.rsplit("/", 1)[-1])
        try:
            cfg = comfy_config(user_id)
            examples = prompt_examples(user_id, "video", cfg["style"])
            result = await comfytool.generate_video(
                prompt,
                image_path=image_path,
                seed=int(action["seed"]) if action.get("seed") is not None else None,
                style=cfg["style"],
                enhance=cfg["enhance"],
                examples=examples,
            )
            remember_prompt(user_id, "video", cfg["style"], result["prompt_original"], result["prompt_used"])
            record_generation(user_id, result)
        except comfytool.ComfyError as exc:
            return "生成视频失败：%s" % exc, "generate_video 失败"
        except Exception as exc:
            return "生成视频异常：%s" % exc, "generate_video 异常"
        markdown = "![生成视频](%s)" % result["url"]
        return (
            "已生成视频：" + result["url"]
            + "。实际运镜提示词：" + result["prompt_used"][:300]
            + "。最终回答里用这个 Markdown 展示：" + markdown
        ), "视频生成完成"
    if name == "save_knowledge":
        text = str(action.get("text") or "").strip()
        if len(text) < 20:
            return "内容太短，至少 20 字", "save_knowledge 跳过"
        title = str(action.get("title") or "未命名文档").strip()[:160]
        text = text[:20000]
        knowledge_id = uuid.uuid4().hex
        with db() as conn:
            conn.execute(
                "INSERT INTO knowledge(id, user_id, title, url, text, bytes, created_at) VALUES(?,?,?,?,?,?,?)",
                (knowledge_id, user_id, title, "", text, len(text.encode("utf-8")), time.time()),
            )
        chunks = await index_knowledge(knowledge_id, user_id, text)
        return "已写入知识库：%s（%d 字，%d 段）" % (title, len(text), chunks), "知识库已更新"
    if name == "skill":
        wanted = str(action.get("name") or action.get("query") or "").strip()
        found = [s for s in load_skills() if wanted and (wanted in s["name"] or wanted == s["slug"])]
        if not found:
            found = match_skills(wanted, 1)
        if not found:
            return "没有找到这个技能", "skill 未命中"
        return ("技能：%s\n%s" % (found[0]["name"], found[0]["body"]))[:4000], "已加载技能 %s" % found[0]["name"]
    return "未知动作：%s" % name, "未知动作"


@app.post("/api/agent")
async def agent_chat(body: ChatIn, user: sqlite3.Row = Depends(require_user)) -> StreamingResponse:
    metric("hub_agent_requests")
    content = (body.content or "").strip()
    if not content:
        raise HTTPException(status_code=400, detail="消息为空")
    try:
        acquire_run(user["id"])
    except ConcurrencyExceeded as exc:
        raise HTTPException(status_code=429, detail=str(exc))
    with db() as conn:
        conv_id = body.conversation_id
        if conv_id:
            conv = conn.execute(
                "SELECT * FROM conversations WHERE id = ? AND user_id = ?", (conv_id, user["id"])
            ).fetchone()
            if conv is None:
                raise HTTPException(status_code=404, detail="对话不存在")
        else:
            conv_id = uuid.uuid4().hex
            now = time.time()
            conn.execute(
                "INSERT INTO conversations(id, user_id, title, created_at, updated_at) VALUES(?,?,?,?,?)",
                (conv_id, user["id"], content.replace("\n", " ")[:40], now, now),
            )
        agent_user_id = uuid.uuid4().hex
        conn.execute(
            "INSERT INTO messages(id, conversation_id, role, content, images, created_at) VALUES(?,?,?,?,?,?)",
            (agent_user_id, conv_id, "user", content, "[]", time.time()),
        )
        index_message(conn, agent_user_id, conv_id, user["id"], content)
        conn.execute("UPDATE conversations SET updated_at = ? WHERE id = ?", (time.time(), conv_id))
        history = build_history(conn, conv_id, [])
    memories, _ = await retrieve_context(user["id"], content)

    async def run() -> AsyncIterator[str]:
        sources: list[dict] = []
        trace: list[dict] = []
        observations: list[str] = []
        answer: list[str] = []
        yield sse({"type": "start", "conversation_id": conv_id})
        if memories:
            yield sse({"type": "context", "memories": len(memories), "knowledge": []})
        user_settings = get_user_settings(user["id"])
        user_mode = user_settings.get("approval_mode") or "write"
        plan_messages = [{"role": "system", "content": agent_protocol(user["id"])}]
        catalog = load_skills()
        if catalog:
            plan_messages.append({
                "role": "system",
                "content": "可用技能（需要时用 action=skill 加载）：\n"
                           + "\n".join("- %s：%s" % (s["name"], s["description"]) for s in catalog),
            })
        plugins = plugintool.load_plugins()
        if plugins:
            plan_messages.append({
                "role": "system",
                "content": "可用插件（需要时用 action=plugin 调用）：\n"
                           + "\n".join(
                               "- %s：%s 参数 %s" % (p["name"], p["description"], json.dumps(p.get("args") or {}, ensure_ascii=False))
                               for p in plugins
                           ),
            })
        if memories:
            plan_messages.append({"role": "system", "content": "用户长期记忆：\n" + "\n".join("- " + m["content"] for m in memories)})
        plan_messages.extend(history[:8])
        for step in range(1, 6):
            action = await agent_action(plan_messages, model=user_settings.get("model") or MODEL_ID)
            if not action:
                # 模型没按协议输出时，至少先做一次检索，别空手作答
                action = {"action": "search", "query": content[:120]} if step == 1 else None
                if not action:
                    break
            name = str(action.get("action") or "").lower()
            step_args = {k: v for k, v in action.items() if k != "action"}
            yield sse({"type": "step", "n": step, "action": name, "args": step_args})
            if name != "final":
                trace_add(conv_id, step, name, step_args)
            if name == "final":
                break
            if needs_approval(name, user_mode):
                approval_id = uuid.uuid4().hex
                event = asyncio.Event()
                APPROVALS[approval_id] = {"event": event, "decision": None, "user_id": user["id"]}
                yield sse({
                    "type": "approval", "id": approval_id, "tool": name,
                    "args": {k: v for k, v in action.items() if k != "action"},
                })
                try:
                    await asyncio.wait_for(event.wait(), timeout=APPROVAL_TIMEOUT)
                except asyncio.TimeoutError:
                    pass
                record = APPROVALS.pop(approval_id, {})
                if record.get("decision") != "allow":
                    yield sse({"type": "observation", "n": step, "summary": "审批未通过（fail-closed）"})
                    trace.append({"step": step, "action": name, "summary": "审批未通过"})
                    trace_summary(conv_id, step, "审批未通过")
                    observations.append("步骤 %d（%s）被拒绝或超时，操作已取消。" % (step, name))
                    plan_messages.append({"role": "assistant", "content": json.dumps(action, ensure_ascii=False)})
                    plan_messages.append({"role": "user", "content": "用户未批准该操作，不要重试同一操作。\n\n继续：输出下一步 JSON。"})
                    continue
            observation, summary = await run_agent_tool(user["id"], action, sources)
            yield sse({"type": "observation", "n": step, "summary": summary})
            trace.append({"step": step, "action": name, "summary": summary})
            trace_summary(conv_id, step, summary)
            observations.append("步骤 %d（%s）结果：\n%s" % (step, name, observation[:2500]))
            plan_messages.append({"role": "assistant", "content": json.dumps(action, ensure_ascii=False)})
            plan_messages.append({"role": "user", "content": "工具结果：\n" + observation[:2500] + "\n\n继续：输出下一步 JSON。"})

        final_messages: list[dict] = [{
            "role": "system",
            "content": (
                "基于下面这些工具结果回答用户问题。用 [1] [2] 标注来源编号；工具结果里没有的信息不要编造；"
                "如果资料不足以回答，直接说明缺什么。"
            ),
        }]
        if observations:
            final_messages.append({"role": "system", "content": "\n\n".join(observations)[:12000]})
        final_messages.extend(history[-6:])
        payload = {
            "model": MODEL_ID,
            "messages": final_messages,
            "stream": True,
            "temperature": max(0.0, min(2.0, float(body.temperature))),
            "max_tokens": max(512, min(4096, int(body.max_tokens))),
            "chat_template_kwargs": {"enable_thinking": False},
        }
        tokens = None
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(connect=10.0, read=900.0, write=30.0, pool=10.0)) as client:
                async with client.stream("POST", LLAMA_BASE + "/v1/chat/completions", json=payload) as resp:
                    if resp.status_code >= 400:
                        detail = (await resp.aread()).decode("utf-8", "replace")[:300]
                        yield sse({"type": "error", "message": "模型返回 %s：%s" % (resp.status_code, detail)})
                        return
                    async for line in resp.aiter_lines():
                        if not line.startswith("data:"):
                            continue
                        chunk = line[5:].strip()
                        if chunk == "[DONE]":
                            break
                        try:
                            data = json.loads(chunk)
                        except Exception:
                            continue
                        if data.get("usage"):
                            tokens = data["usage"]["total_tokens"]
                        for choice in data.get("choices") or []:
                            delta = (choice.get("delta") or {}).get("content")
                            if delta:
                                answer.append(delta)
                                yield sse({"type": "delta", "text": delta})
        except Exception as exc:
            yield sse({"type": "error", "message": "连接模型失败：%s" % exc})
            return
        finally:
            text = "".join(answer)
            if text:
                with db() as conn:
                    agent_asst_id = uuid.uuid4().hex
                    conn.execute(
                        "INSERT INTO messages(id, conversation_id, role, content, reasoning, sources, created_at, tokens) "
                        "VALUES(?,?,?,?,?,?,?,?)",
                        (agent_asst_id, conv_id, "assistant", text, "", json.dumps(sources, ensure_ascii=False), time.time(), tokens),
                    )
                    index_message(conn, agent_asst_id, conv_id, user["id"], text)
                    conn.execute("UPDATE conversations SET updated_at = ? WHERE id = ?", (time.time(), conv_id))
                if body.memory:
                    asyncio.create_task(extract_memories(user["id"], content, text))
        yield sse({"type": "done", "tokens": tokens, "trace": trace, "sources": sources})
        release_run(user["id"])

    return StreamingResponse(run(), media_type="text/event-stream", headers={
        "Cache-Control": "no-cache",
        "X-Accel-Buffering": "no",
    })


# ---------------------------------------------------------------- skills api
class SkillIn(BaseModel):
    name: str
    when: str = ""
    description: str = ""
    body: str


@app.get("/api/skills")
def api_list_skills(user: sqlite3.Row = Depends(require_user)) -> dict:
    return {"items": [
        {"slug": s["slug"], "name": s["name"], "description": s["description"], "when": s["when"]}
        for s in load_skills()
    ]}


@app.get("/api/skills/{slug}")
def api_get_skill(slug: str, user: sqlite3.Row = Depends(require_user)) -> dict:
    for skill in load_skills():
        if skill["slug"] == slug:
            return skill
    raise HTTPException(status_code=404, detail="技能不存在")


@app.post("/api/skills")
def api_create_skill(body: SkillIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    name = (body.name or "").strip()
    content = (body.body or "").strip()
    if len(name) < 2 or len(content) < 10:
        raise HTTPException(status_code=400, detail="技能名至少 2 字、正文至少 10 字")
    slug = "skill-" + uuid.uuid4().hex[:8]
    text = "---\nname: %s\ndescription: %s\nwhen: %s\n---\n\n%s\n" % (
        name, (body.description or "").strip(), (body.when or "").strip(), content,
    )
    (SKILLS_DIR / (slug + ".md")).write_text(text, encoding="utf-8")
    return {"slug": slug, "name": name}


@app.delete("/api/skills/{slug}")
def api_delete_skill(slug: str, user: sqlite3.Row = Depends(require_user)) -> dict:
    path = SKILLS_DIR / (slug + ".md")
    if not path.exists():
        raise HTTPException(status_code=404, detail="技能不存在")
    path.unlink()
    return {"ok": True}


# ---------------------------------------------------------------- subagents
class SubagentIn(BaseModel):
    prompt: str


async def agent_final(messages: list[dict], max_tokens: int = 1600, model: str = "") -> str:
    """Non-streaming conclusion. This model always emits reasoning first, so retry with more room."""
    for budget in (max_tokens, max_tokens * 2):
        payload = {
            "model": MODEL_ID,
            "messages": messages,
            "max_tokens": budget,
            "temperature": 0.3,
            "chat_template_kwargs": {"enable_thinking": False},
        }
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(connect=8.0, read=300.0, write=10.0, pool=5.0)) as client:
                resp = await client.post(LLAMA_BASE + "/v1/chat/completions", json=payload)
            if resp.status_code >= 400:
                continue
            text = (resp.json()["choices"][0]["message"].get("content") or "").strip()
            if text:
                return text
        except Exception:
            continue
    return ""


async def run_agent_task(user_id: str, prompt: str, interactive: bool = False) -> tuple[str, list[dict], list[dict]]:
    """Independent agent run (subagent / cron). interactive=False means approvals fail closed."""
    sources: list[dict] = []
    trace: list[dict] = []
    observations: list[str] = []
    plan: list[dict] = [{"role": "system", "content": agent_protocol(user["id"])}]
    mode = get_user_settings(user["id"]).get("approval_mode") or "write"
    catalog = load_skills()
    if catalog:
        plan.append({
            "role": "system",
            "content": "可用技能（需要时用 action=skill 加载）：\n"
                       + "\n".join("- %s：%s" % (s["name"], s["description"]) for s in catalog),
        })
    plan.append({"role": "user", "content": prompt[:2000]})
    answer = ""
    try:
        for step in range(1, 5):
            action = await agent_action(plan)
            if not action:
                break
            name = str(action.get("action") or "").lower()
            if name == "final":
                break
            if needs_approval(name, mode) and not interactive:
                observation, summary = "无人确认，操作按 fail-closed 取消", "审批 fail-closed"
            else:
                observation, summary = await run_agent_tool(user_id, action, sources)
            trace.append({"step": step, "action": name, "summary": summary})
            observations.append("步骤 %d（%s）结果：\n%s" % (step, name, observation[:2000]))
            plan.append({"role": "assistant", "content": json.dumps(action, ensure_ascii=False)})
            plan.append({"role": "user", "content": "工具结果：\n" + observation[:2000] + "\n\n继续：输出下一步 JSON。"})
        final_messages = [{
            "role": "system",
            "content": "你是子代理，只输出结论。基于工具结果作答，用 [1][2] 标注来源；资料不足就说明缺什么，不要编造。",
        }]
        if observations:
            final_messages.append({"role": "system", "content": "\n\n".join(observations)[:10000]})
        final_messages.append({"role": "user", "content": prompt[:2000]})
        answer = await agent_final(final_messages, model=get_user_settings(user["id"]).get("model") or MODEL_ID)
    except Exception as exc:
        trace.append({"step": 0, "action": "error", "summary": str(exc)[:200]})
    return answer, trace, sources


async def run_subagent(user_id: str, task_id: str, prompt: str) -> None:
    answer, trace, sources = await run_agent_task(user_id, prompt, interactive=False)
    with db() as conn:
        conn.execute(
            "UPDATE subagent_tasks SET status = ?, result = ?, steps = ?, finished_at = ? WHERE id = ?",
            ("done" if answer else "failed", answer, json.dumps({"trace": trace, "sources": sources}, ensure_ascii=False),
             time.time(), task_id),
        )
    release_run(user_id)


@app.post("/api/subagents")
async def api_create_subagent(body: SubagentIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    prompt = (body.prompt or "").strip()
    if len(prompt) < 4:
        raise HTTPException(status_code=400, detail="任务描述太短")
    try:
        acquire_run(user["id"])
    except ConcurrencyExceeded as exc:
        raise HTTPException(status_code=429, detail=str(exc))
    task_id = uuid.uuid4().hex
    with db() as conn:
        conn.execute(
            "INSERT INTO subagent_tasks(id, user_id, prompt, status, created_at) VALUES(?,?,?,?,?)",
            (task_id, user["id"], prompt[:2000], "running", time.time()),
        )
    asyncio.create_task(run_subagent(user["id"], task_id, prompt))
    return {"id": task_id, "status": "running"}


@app.post("/api/approvals/{approval_id}")
def api_approval(
    approval_id: str,
    body: ApprovalIn,
    user: sqlite3.Row = Depends(require_user),
) -> dict:
    record = APPROVALS.get(approval_id)
    if not record or record.get("user_id") != user["id"]:
        raise HTTPException(status_code=404, detail="审批不存在或已过期")
    record["decision"] = "allow" if (body.decision or "").lower() == "allow" else "deny"
    metric("hub_approvals_allowed" if record["decision"] == "allow" else "hub_approvals_denied")
    record["event"].set()
    return {"ok": True, "decision": record["decision"]}


@app.get("/api/subagents")
def api_list_subagents(user: sqlite3.Row = Depends(require_user)) -> dict:
    with db() as conn:
        rows = conn.execute(
            "SELECT id, prompt, status, result, created_at, finished_at FROM subagent_tasks "
            "WHERE user_id = ? ORDER BY created_at DESC LIMIT 20",
            (user["id"],),
        ).fetchall()
    return {"items": [dict(row) for row in rows]}


@app.get("/api/subagents/{task_id}")
def api_get_subagent(task_id: str, user: sqlite3.Row = Depends(require_user)) -> dict:
    with db() as conn:
        row = conn.execute(
            "SELECT * FROM subagent_tasks WHERE id = ? AND user_id = ?", (task_id, user["id"])
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="任务不存在")
    return dict(row)


# ---------------------------------------------------------------- schedules
class ScheduleIn(BaseModel):
    name: str = ""
    prompt: str
    interval_minutes: int = 60


class SchedulePatch(BaseModel):
    enabled: bool


async def run_schedule(row: dict) -> None:
    try:
        answer, trace, sources = await run_agent_task(row["user_id"], row["prompt"], interactive=False)
    except Exception as exc:
        answer, trace = "", [{"step": 0, "error": str(exc)[:300]}]
    status = "done" if answer else "failed"
    metric("hub_schedule_runs_%s" % status)
    detail = answer or ("无结论；执行轨迹：" + json.dumps(trace, ensure_ascii=False)[:1500])
    with db() as conn:
        conn.execute(
            "UPDATE schedules SET last_status = ?, last_result = ? WHERE id = ?",
            (status, detail[:4000], row["id"]),
        )
    release_run(row["user_id"])


async def schedule_loop() -> None:
    while True:
        try:
            now = time.time()
            with db() as conn:
                due = conn.execute(
                    "SELECT * FROM schedules WHERE enabled = 1 AND next_run_at <= ? LIMIT 5", (now,)
                ).fetchall()
                for row in due:
                    conn.execute(
                        "UPDATE schedules SET next_run_at = ?, last_run_at = ? WHERE id = ?",
                        (now + int(row["interval_seconds"]), now, row["id"]),
                    )
            for row in due:
                try:
                    acquire_run(row["user_id"])
                except ConcurrencyExceeded:
                    metric("hub_schedule_skipped")
                    continue
                asyncio.create_task(run_schedule(dict(row)))
        except Exception:
            pass
        await asyncio.sleep(30)


@app.get("/api/schedules")
def api_list_schedules(user: sqlite3.Row = Depends(require_user)) -> dict:
    with db() as conn:
        rows = conn.execute(
            "SELECT id, name, prompt, interval_seconds, next_run_at, last_run_at, last_status, last_result, enabled "
            "FROM schedules WHERE user_id = ? ORDER BY created_at DESC LIMIT 50",
            (user["id"],),
        ).fetchall()
    return {"items": [dict(row) for row in rows]}


@app.post("/api/schedules")
def api_create_schedule(body: ScheduleIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    prompt = (body.prompt or "").strip()
    if len(prompt) < 4:
        raise HTTPException(status_code=400, detail="任务描述太短")
    minutes = max(5, min(int(body.interval_minutes or 60), 7 * 24 * 60))
    now = time.time()
    schedule_id = uuid.uuid4().hex
    with db() as conn:
        conn.execute(
            "INSERT INTO schedules(id, user_id, name, prompt, interval_seconds, next_run_at, created_at) "
            "VALUES(?,?,?,?,?,?,?)",
            (schedule_id, user["id"], (body.name or prompt[:30])[:60], prompt[:2000], minutes * 60, now + minutes * 60, now),
        )
    return {"id": schedule_id, "interval_minutes": minutes}


@app.patch("/api/schedules/{schedule_id}")
def api_patch_schedule(
    schedule_id: str, body: SchedulePatch, user: sqlite3.Row = Depends(require_user)
) -> dict:
    with db() as conn:
        cur = conn.execute(
            "UPDATE schedules SET enabled = ? WHERE id = ? AND user_id = ?",
            (1 if body.enabled else 0, schedule_id, user["id"]),
        )
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="任务不存在")
    return {"ok": True, "enabled": body.enabled}


@app.delete("/api/schedules/{schedule_id}")
def api_delete_schedule(schedule_id: str, user: sqlite3.Row = Depends(require_user)) -> dict:
    with db() as conn:
        conn.execute("DELETE FROM schedules WHERE id = ? AND user_id = ?", (schedule_id, user["id"]))
    return {"ok": True}


# ---------------------------------------------------------------- memory + knowledge api
class MemoryIn(BaseModel):
    content: str
    kind: str = "fact"


class KnowledgeIn(BaseModel):
    title: str = ""
    text: str = ""
    url: str = ""


@app.get("/api/memories")
def list_memories(user: sqlite3.Row = Depends(require_user)) -> dict:
    with db() as conn:
        rows = conn.execute(
            "SELECT id, kind, content, source, created_at, last_used_at, use_count FROM memories "
            "WHERE user_id = ? ORDER BY created_at DESC LIMIT 300",
            (user["id"],),
        ).fetchall()
    return {"items": [dict(row) for row in rows]}


@app.post("/api/memories")
async def add_memory(body: MemoryIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    content = (body.content or "").strip()
    if len(content) < 2:
        raise HTTPException(status_code=400, detail="内容太短")
    memory_id = await insert_memory(user["id"], body.kind or "fact", content, "manual")
    if memory_id is None:
        raise HTTPException(status_code=409, detail="这条已经记过了")
    return {"id": memory_id, "content": content}


@app.delete("/api/memories/{memory_id}")
def delete_memory(memory_id: str, user: sqlite3.Row = Depends(require_user)) -> dict:
    with db() as conn:
        conn.execute("DELETE FROM memories WHERE id = ? AND user_id = ?", (memory_id, user["id"]))
    return {"ok": True}


@app.get("/api/knowledge")
def list_knowledge(user: sqlite3.Row = Depends(require_user)) -> dict:
    with db() as conn:
        rows = conn.execute(
            "SELECT id, title, url, bytes, created_at, use_count FROM knowledge "
            "WHERE user_id = ? ORDER BY created_at DESC LIMIT 200",
            (user["id"],),
        ).fetchall()
    return {"items": [dict(row) for row in rows]}


@app.post("/api/knowledge")
async def add_knowledge(body: KnowledgeIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    title = (body.title or "").strip()
    text = (body.text or "").strip()
    url = (body.url or "").strip()
    if url and not text:
        try:
            page = await webtool.fetch(url, 60000)
        except webtool.FetchError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        if not page.get("ok"):
            raise HTTPException(status_code=400, detail="抓取失败或页面被反爬拦截，可直接粘贴正文")
        text = page.get("text") or ""
        title = title or page.get("title") or url
        url = page.get("final_url") or url
    if not text:
        raise HTTPException(status_code=400, detail="内容为空")
    text = text[:400000]
    knowledge_id = uuid.uuid4().hex
    with db() as conn:
        conn.execute(
            "INSERT INTO knowledge(id, user_id, title, url, text, bytes, created_at) VALUES(?,?,?,?,?,?,?)",
            (knowledge_id, user["id"], (title or "未命名文档")[:160], url[:1000], text, len(text.encode("utf-8")), time.time()),
        )
    chunks = await index_knowledge(knowledge_id, user["id"], text)
    return {"id": knowledge_id, "title": title or "未命名文档", "chars": len(text), "chunks": chunks}


@app.get("/api/knowledge/{knowledge_id}")
def get_knowledge(knowledge_id: str, user: sqlite3.Row = Depends(require_user)) -> dict:
    with db(readonly=True) as conn:
        row = conn.execute(
            "SELECT id, title, url, text, bytes, created_at FROM knowledge WHERE id = ? AND user_id = ?",
            (knowledge_id, user["id"]),
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="文档不存在")
    data = dict(row)
    data["text"] = data["text"][:20000]
    return data


@app.delete("/api/knowledge/{knowledge_id}")
def delete_knowledge(knowledge_id: str, user: sqlite3.Row = Depends(require_user)) -> dict:
    with db() as conn:
        conn.execute("DELETE FROM knowledge WHERE id = ? AND user_id = ?", (knowledge_id, user["id"]))
    return {"ok": True}


DEFAULT_SETTINGS = {
    "default_web": False,
    "default_agent": False,
    "default_thinking": True,
    "comfy_default_on": True,
    "prompt_examples": 3,
    "approval_mode": "write",
    "comfy_theme_sync": True,
    "model": "inkling-2-mini-uncensored",
}
MODEL_CHOICES = ["inkling-2-mini-uncensored", "inkling-2-mini"]


def model_for(user_id: str) -> str:
    value = get_user_settings(user_id).get("model")
    return value if value in MODEL_CHOICES else MODEL_CHOICES[0]


def get_user_settings(user_id: str) -> dict:
    values = dict(DEFAULT_SETTINGS)
    with db(readonly=True) as conn:
        rows = conn.execute("SELECT key, value FROM user_settings WHERE user_id = ?", (user_id,)).fetchall()
    for row in rows:
        if row["key"] not in values:
            continue
        try:
            values[row["key"]] = json.loads(row["value"])
        except Exception:
            pass
    return values


def save_user_settings(user_id: str, patch: dict) -> dict:
    current = get_user_settings(user_id)
    with db() as conn:
        for key, value in patch.items():
            if key not in DEFAULT_SETTINGS:
                continue
            current[key] = value
            conn.execute(
                "INSERT INTO user_settings(user_id, key, value) VALUES(?,?,?) "
                "ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value",
                (user_id, key, json.dumps(value)),
            )
    return current


def remember_prompt(user_id: str, kind: str, style: str, original: str, enhanced: str) -> None:
    original = (original or "").strip()[:500]
    enhanced = (enhanced or "").strip()[:1500]
    if len(original) < 2 or len(enhanced) < 10 or original == enhanced:
        return
    now = time.time()
    with db() as conn:
        row = conn.execute(
            "SELECT id FROM prompt_memory WHERE user_id = ? AND kind = ? AND original = ?",
            (user_id, kind, original),
        ).fetchone()
        if row:
            conn.execute(
                "UPDATE prompt_memory SET uses = uses + 1, enhanced = ?, style = ?, updated_at = ? WHERE id = ?",
                (enhanced, style, now, row["id"]),
            )
        else:
            conn.execute(
                "INSERT INTO prompt_memory(id, user_id, kind, style, original, enhanced, uses, rating, created_at, updated_at) "
                "VALUES(?,?,?,?,?,?,1,0,?,?)",
                (uuid.uuid4().hex, user_id, kind, style, original, enhanced, now, now),
            )


def save_recipe(user_id: str, name: str, prompt: str, kind: str = "image", style: str = "product",
                spec: dict | None = None, params: dict | None = None) -> dict:
    name = (name or "").strip()[:80] or "未命名配方"
    prompt = (prompt or "").strip()
    if len(prompt) < 10:
        raise ValueError("提示词太短")
    now = time.time()
    with db() as conn:
        row = conn.execute(
            "SELECT id FROM prompt_recipes WHERE user_id = ? AND name = ? AND kind = ?",
            (user_id, name, kind),
        ).fetchone()
        rid = row["id"] if row else uuid.uuid4().hex
        if row:
            conn.execute(
                "UPDATE prompt_recipes SET prompt = ?, style = ?, spec = ?, params = ?, approved = 1, updated_at = ? WHERE id = ?",
                (prompt[:2000], style, json.dumps(spec or {}, ensure_ascii=False), json.dumps(params or {}), now, rid),
            )
        else:
            conn.execute(
                "INSERT INTO prompt_recipes(id, user_id, name, kind, style, spec, prompt, params, rating, uses, approved, created_at, updated_at) "
                "VALUES(?,?,?,?,?,?,?,?,0,0,1,?,?)",
                (rid, user_id, name, kind, style, json.dumps(spec or {}, ensure_ascii=False), prompt[:2000],
                 json.dumps(params or {}), now, now),
            )
    return {"id": rid, "name": name, "kind": kind, "style": style, "prompt": prompt,
            "spec": spec or {}, "params": params or {}}


def find_recipe(user_id: str, key: str) -> dict | None:
    key = (key or "").strip()
    if not key:
        return None
    with db() as conn:
        row = conn.execute(
            "SELECT * FROM prompt_recipes WHERE user_id = ? AND (id = ? OR name LIKE ?) "
            "ORDER BY rating DESC, uses DESC, updated_at DESC LIMIT 1",
            (user_id, key, "%" + key + "%"),
        ).fetchone()
    return dict(row) if row else None


def recipe_examples(user_id: str, kind: str, style: str, limit: int = 2) -> list[dict]:
    with db() as conn:
        rows = conn.execute(
            "SELECT name, prompt FROM prompt_recipes WHERE user_id = ? AND kind = ? AND approved = 1 "
            "ORDER BY rating DESC, uses DESC, updated_at DESC LIMIT ?",
            (user_id, kind, limit),
        ).fetchall()
    return [{"original": r["name"], "enhanced": r["prompt"]} for r in rows]


def prompt_examples(user_id: str, kind: str, style: str, limit: int = 3) -> list[dict]:
    recipes = recipe_examples(user_id, kind, style, max(1, limit - 1))
    with db(readonly=True) as conn:
        rows = conn.execute(
            "SELECT original, enhanced, rating, uses FROM prompt_memory "
            "WHERE user_id = ? AND kind = ? AND style = ? AND rating >= 0 "
            "ORDER BY rating DESC, uses DESC, updated_at DESC LIMIT ?",
            (user_id, kind, style, limit),
        ).fetchall()
    return [dict(r) for r in rows]


COMFY_DEFAULTS = {
    "enabled": True, "style": "product", "width": 1024, "height": 1024, "steps": 6, "enhance": True,
}
COMFY_STYLES = ["product", "lifestyle", "cinematic", "minimal", "poster"]


def comfy_config(user_id: str) -> dict:
    with db(readonly=True) as conn:
        row = conn.execute("SELECT * FROM comfy_config WHERE user_id = ?", (user_id,)).fetchone()
    if row is None:
        base = dict(COMFY_DEFAULTS)
        base["enabled"] = bool(base.get("enabled")) and COMFY_ENABLED
        return base
    cfg = dict(COMFY_DEFAULTS)
    cfg.update({
        "enabled": bool(row["enabled"]) and COMFY_ENABLED,
        "style": row["style"] if row["style"] in COMFY_STYLES else "product",
        "width": int(row["width"]), "height": int(row["height"]),
        "steps": int(row["steps"]), "enhance": bool(row["enhance"]),
    })
    return cfg


def save_comfy_config(user_id: str, patch: dict) -> dict:
    cfg = comfy_config(user_id)
    if "enabled" in patch and patch["enabled"] is not None:
        cfg["enabled"] = bool(patch["enabled"])
    if patch.get("style") in COMFY_STYLES:
        cfg["style"] = patch["style"]
    for key in ("width", "height"):
        if patch.get(key):
            cfg[key] = max(512, min(int(patch[key]), 1536))
    if patch.get("steps"):
        cfg["steps"] = max(2, min(int(patch["steps"]), 20))
    if "enhance" in patch and patch["enhance"] is not None:
        cfg["enhance"] = bool(patch["enhance"])
    with db() as conn:
        conn.execute(
            "INSERT INTO comfy_config(user_id, enabled, style, width, height, steps, enhance, updated_at) "
            "VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET "
            "enabled=excluded.enabled, style=excluded.style, width=excluded.width, "
            "height=excluded.height, steps=excluded.steps, enhance=excluded.enhance, updated_at=excluded.updated_at",
            (user_id, int(cfg["enabled"]), cfg["style"], cfg["width"], cfg["height"],
             cfg["steps"], int(cfg["enhance"]), time.time()),
        )
    return cfg


@app.get("/api/prompt-memory")
def api_prompt_memory(user: sqlite3.Row = Depends(require_user)) -> dict:
    with db(readonly=True) as conn:
        rows = conn.execute(
            "SELECT kind, style, original, enhanced, uses, rating, updated_at FROM prompt_memory "
            "WHERE user_id = ? ORDER BY updated_at DESC LIMIT 50",
            (user["id"],),
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


@app.delete("/api/prompt-memory")
def api_prompt_memory_clear(user: sqlite3.Row = Depends(require_user)) -> dict:
    with db() as conn:
        conn.execute("DELETE FROM prompt_memory WHERE user_id = ?", (user["id"],))
    return {"ok": True}


class PromptRatingIn(BaseModel):
    original: str
    kind: str = "image"
    rating: int = 0


@app.post("/api/prompt-memory/rate")
def api_prompt_memory_rate(body: PromptRatingIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    rating = 1 if body.rating > 0 else (-1 if body.rating < 0 else 0)
    with db() as conn:
        conn.execute(
            "UPDATE prompt_memory SET rating = ?, updated_at = ? WHERE user_id = ? AND kind = ? AND original = ?",
            (rating, time.time(), user["id"], body.kind, body.original[:500]),
        )
    return {"ok": True, "rating": rating}


class SettingsIn(BaseModel):
    default_web: Optional[bool] = None
    default_agent: Optional[bool] = None
    default_thinking: Optional[bool] = None
    comfy_default_on: Optional[bool] = None
    prompt_examples: Optional[int] = None
    approval_mode: Optional[str] = None
    model: Optional[str] = None
    comfy_theme_sync: Optional[bool] = None


@app.get("/api/settings")
def api_settings(user: sqlite3.Row = Depends(require_user)) -> dict:
    return {"settings": get_user_settings(user["id"]), "defaults": DEFAULT_SETTINGS}


@app.patch("/api/settings")
def api_settings_update(body: SettingsIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    patch = {k: v for k, v in body.model_dump().items() if v is not None}
    if "prompt_examples" in patch:
        patch["prompt_examples"] = max(0, min(int(patch["prompt_examples"]), 6))
    if "approval_mode" in patch and patch["approval_mode"] not in ("off", "write", "all"):
        raise HTTPException(status_code=400, detail="approval_mode 只能是 off/write/all")
    if "model" in patch and patch["model"] not in MODEL_CHOICES:
        raise HTTPException(status_code=400, detail="未知模型")
    return {"settings": save_user_settings(user["id"], patch)}


class PasswordIn(BaseModel):
    old: str
    new: str


@app.post("/api/auth/password")
def api_change_password(body: PasswordIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    if not verify_password(body.old, user["password_hash"]):
        raise HTTPException(status_code=400, detail="原密码不正确")
    if len(body.new) < 8:
        raise HTTPException(status_code=400, detail="新密码至少 8 位")
    with db() as conn:
        conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (hash_password(body.new), user["id"]))
        conn.execute("DELETE FROM sessions WHERE user_id = ?", (user["id"],))
    return {"ok": True, "reauth": True}


@app.get("/api/export")
def api_export(user: sqlite3.Row = Depends(require_user)) -> dict:
    uid = user["id"]
    with db(readonly=True) as conn:
        convs = [dict(r) for r in conn.execute(
            "SELECT id, title, created_at, updated_at FROM conversations WHERE user_id = ? ORDER BY updated_at DESC", (uid,))]
        msgs = [dict(r) for r in conn.execute(
            "SELECT m.* FROM messages m JOIN conversations c ON c.id = m.conversation_id "
            "WHERE c.user_id = ? ORDER BY m.created_at", (uid,))]
        mems = [dict(r) for r in conn.execute(
            "SELECT content, kind, created_at FROM memories WHERE user_id = ?", (uid,))]
        docs = [dict(r) for r in conn.execute(
            "SELECT title, url, created_at FROM knowledge WHERE user_id = ?", (uid,))]
        prompts = [dict(r) for r in conn.execute(
            "SELECT kind, style, original, enhanced, uses, rating FROM prompt_memory WHERE user_id = ?", (uid,))]
    return {
        "exported_at": time.time(), "email": user["email"],
        "conversations": convs, "messages": msgs, "memories": mems,
        "knowledge": docs, "prompt_memory": prompts,
    }


class ClearIn(BaseModel):
    confirm: str


@app.post("/api/data/clear")
def api_clear_data(body: ClearIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    if body.confirm != "清空":
        raise HTTPException(status_code=400, detail="请输入「清空」确认")
    uid = user["id"]
    with db() as conn:
        conn.execute("DELETE FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE user_id = ?)", (uid,))
        conn.execute("DELETE FROM messages_fts WHERE conversation_id IN (SELECT id FROM conversations WHERE user_id = ?)", (uid,))
        for table in ("conversations", "memories", "knowledge_chunks", "knowledge", "prompt_memory", "subagent_tasks", "schedules"):
            conn.execute("DELETE FROM %s WHERE user_id = ?" % table, (uid,))
    return {"ok": True}


class ComfyCfgIn(BaseModel):
    enabled: Optional[bool] = None
    style: Optional[str] = None
    width: Optional[int] = None
    height: Optional[int] = None
    steps: Optional[int] = None
    enhance: Optional[bool] = None


@app.get("/api/comfy/config")
def api_comfy_config(user: sqlite3.Row = Depends(require_user)) -> dict:
    return {"config": comfy_config(user["id"]), "styles": COMFY_STYLES}


@app.patch("/api/comfy/config")
def api_comfy_config_update(body: ComfyCfgIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    return {"config": save_comfy_config(user["id"], body.model_dump())}


class ImageIn(BaseModel):
    prompt: str
    width: Optional[int] = None
    height: Optional[int] = None
    steps: Optional[int] = None
    seed: Optional[int] = None


@app.post("/api/generate/image")
async def api_generate_image(body: ImageIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    metric("hub_image_jobs")
    cfg = comfy_config(user["id"])
    if not cfg["enabled"]:
        raise HTTPException(status_code=409, detail="ComfyUI 已关闭，请先打开开关")
    try:
        result = await comfytool.generate_image(
            body.prompt,
            width=body.width or cfg["width"],
            height=body.height or cfg["height"],
            steps=body.steps or cfg["steps"],
            seed=body.seed,
            style=cfg["style"],
            enhance=cfg["enhance"],
            examples=prompt_examples(user["id"], "image", cfg["style"]),
        )
        remember_prompt(user["id"], "image", cfg["style"], result["prompt_original"], result["prompt_used"])
        record_generation(user["id"], result)
        return result
    except comfytool.ComfyError as exc:
        raise HTTPException(status_code=503, detail=str(exc))


class VideoIn(BaseModel):
    prompt: str
    image_path: str = ""
    seed: Optional[int] = None


@app.post("/api/generate/video")
async def api_generate_video(body: VideoIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    metric("hub_video_jobs")
    cfg = comfy_config(user["id"])
    if not cfg["enabled"]:
        raise HTTPException(status_code=409, detail="ComfyUI 已关闭，请先打开开关")
    if body.image_path and not body.image_path.startswith("/api/uploads/"):
        raise HTTPException(status_code=400, detail="首帧只接受 /api/uploads/ 下的图片")
    try:
        result = await comfytool.generate_video(
            body.prompt, image_path=body.image_path, seed=body.seed,
            style=cfg["style"], enhance=cfg["enhance"],
            examples=prompt_examples(user["id"], "video", cfg["style"]),
        )
        remember_prompt(user["id"], "video", cfg["style"], result["prompt_original"], result["prompt_used"])
        record_generation(user["id"], result)
        return result
    except comfytool.ComfyError as exc:
        raise HTTPException(status_code=503, detail=str(exc))


class PluginIn(BaseModel):
    name: str
    url: str
    method: str = "GET"
    description: str = ""
    when: str = ""
    args: dict[str, str] = {}
    body: str = ""


@app.get("/api/plugins")
def api_list_plugins(user: sqlite3.Row = Depends(require_user)) -> dict:
    return {"items": [
        {"slug": p["slug"], "name": p["name"], "description": p.get("description", ""),
         "when": p.get("when", ""), "method": p.get("method", "GET"), "url": p.get("url", ""),
         "args": p.get("args", {})}
        for p in plugintool.load_plugins()
    ]}


@app.post("/api/plugins")
def api_create_plugin(body: PluginIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    try:
        return plugintool.save_plugin(body.model_dump())
    except plugintool.PluginError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.delete("/api/plugins/{slug}")
def api_delete_plugin(slug: str, user: sqlite3.Row = Depends(require_user)) -> dict:
    try:
        plugintool.delete_plugin(slug)
    except plugintool.PluginError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    return {"ok": True}


@app.get("/api/audit")
def api_audit(limit: int = 50, user: sqlite3.Row = Depends(require_user)) -> dict:
    with db() as conn:
        rows = conn.execute(
            "SELECT tool, args, decision, ok, detail, created_at FROM audit_events "
            "WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
            (user["id"], max(1, min(int(limit), 200))),
        ).fetchall()
    return {"items": [dict(row) for row in rows]}


@app.get("/api/sessions/search")
def api_session_search(
    q: str = Query(..., min_length=1, max_length=100),
    limit: int = 20,
    user: sqlite3.Row = Depends(require_user),
) -> dict:
    return {"query": q, "items": search_sessions(user["id"], q, limit)}


# ---------------------------------------------------------------- web tools
@app.get("/api/search")
async def api_search(
    q: str = Query(..., min_length=1, max_length=200),
    n: int = 8,
    user: sqlite3.Row = Depends(require_user),
) -> dict:
    metric("hub_search_requests")
    try:
        return await webtool.search(q, max(1, min(int(n), 15)))
    except webtool.FetchError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.get("/v1/search")
async def v1_search(
    q: str = Query(..., min_length=1, max_length=200),
    n: int = 8,
    user: sqlite3.Row = Depends(require_api_key),
) -> dict:
    try:
        return await webtool.search(q, max(1, min(int(n), 15)))
    except webtool.FetchError as exc:
        return JSONResponse(status_code=400, content={"error": {"message": str(exc)}})


@app.get("/v1/fetch")
async def v1_fetch(
    url: str = Query(..., min_length=8, max_length=2000),
    max_chars: int = 12000,
    user: sqlite3.Row = Depends(require_api_key),
) -> dict:
    metric("hub_fetch_requests")
    try:
        return await webtool.fetch(url, max(500, min(int(max_chars), 60000)))
    except webtool.FetchError as exc:
        return JSONResponse(status_code=400, content={"error": {"message": str(exc)}})


# ---------------------------------------------------------------- misc + static
@app.get("/health")
async def health() -> dict:
    llama = {"ok": False}
    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            resp = await client.get(LLAMA_BASE + "/health")
            llama = {"ok": resp.status_code == 200, "body": resp.json()}
    except Exception as exc:
        llama = {"ok": False, "error": str(exc)}
    return {"status": "ok", "model": MODEL_ID, "llama": llama, "comfy": COMFY_ENABLED}


app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


UI_ENABLED = os.environ.get("HUB_UI_ENABLED", "1") != "0"


@app.get("/")
def index():
    if not UI_ENABLED:
        # 只保留 API / MCP / 指标，页面由 DSH 承担时的精简模式
        return JSONResponse({
            "service": "inkling-hub",
            "ui": "disabled",
            "docs": "/api/docs",
            "openai_compatible": "/v1/chat/completions",
            "metrics": "/metrics",
        })
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/favicon.svg")
def favicon():
    return FileResponse(STATIC_DIR / "favicon.svg", media_type="image/svg+xml")


# ---------------------------------------------------------------- tool gateway (native plugin)
class ToolSearchIn(BaseModel):
    query: str
    n: int = 5


class ToolFetchIn(BaseModel):
    url: str


class ToolKbIn(BaseModel):
    query: str
    limit: int = 4


class ToolKbAddIn(BaseModel):
    title: str = ""
    text: str = ""
    url: str = ""


class ToolRememberIn(BaseModel):
    text: str


class ToolImageIn(BaseModel):
    prompt: str
    width: Optional[int] = None
    height: Optional[int] = None
    steps: Optional[int] = None
    style: Optional[str] = None
    cfg: Optional[float] = None
    scheduler: Optional[str] = None
    seed: Optional[int] = None


class ToolVideoIn(BaseModel):
    prompt: str
    image_path: str = ""
    steps: Optional[int] = None
    scheduler: Optional[str] = None
    sampler: Optional[str] = None


class ToolSessionIn(BaseModel):
    query: str
    limit: int = 10


@app.post("/v1/tools/search")
async def tool_search(body: ToolSearchIn, user: sqlite3.Row = Depends(require_api_key)) -> dict:
    try:
        return await webtool.search(body.query, max(1, min(body.n, 10)))
    except webtool.FetchError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/v1/tools/fetch")
async def tool_fetch(body: ToolFetchIn, user: sqlite3.Row = Depends(require_api_key)) -> dict:
    try:
        page = await webtool.fetch(body.url, 60000)
    except webtool.FetchError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    if not page.get("ok"):
        raise HTTPException(status_code=400, detail="抓取失败或页面被拦截")
    return {"title": page.get("title"), "url": page.get("final_url") or body.url, "text": (page.get("text") or "")[:8000]}


@app.post("/v1/tools/kb")
async def tool_kb(body: ToolKbIn, user: sqlite3.Row = Depends(require_api_key)) -> dict:
    memories, chunks = await retrieve_context(user["id"], body.query)
    return {"chunks": chunks, "memories": [m["content"] for m in memories]}


@app.post("/v1/tools/kb_add")
async def tool_kb_add(body: ToolKbAddIn, user: sqlite3.Row = Depends(require_api_key)) -> dict:
    title = (body.title or "").strip()
    text = (body.text or "").strip()
    url = (body.url or "").strip()
    if url and not text:
        page = await webtool.fetch(url, 60000)
        if not page.get("ok"):
            raise HTTPException(status_code=400, detail="抓取失败或页面被拦截")
        text = page.get("text") or ""
        title = title or page.get("title") or url
        url = page.get("final_url") or url
    if not text:
        raise HTTPException(status_code=400, detail="内容为空")
    knowledge_id = uuid.uuid4().hex
    with db() as conn:
        conn.execute(
            "INSERT INTO knowledge(id, user_id, title, url, text, bytes, created_at) VALUES(?,?,?,?,?,?,?)",
            (knowledge_id, user["id"], (title or "未命名文档")[:160], url[:1000], text[:400000],
             len(text.encode("utf-8")), time.time()),
        )
    chunks = await index_knowledge(knowledge_id, user["id"], text[:400000])
    return {"id": knowledge_id, "title": title or "未命名文档", "chars": len(text), "chunks": chunks}


@app.post("/v1/tools/remember")
async def tool_remember(body: ToolRememberIn, user: sqlite3.Row = Depends(require_api_key)) -> dict:
    text = body.text.strip()
    if not (4 <= len(text) <= 240):
        raise HTTPException(status_code=400, detail="记忆需 4–240 字")
    memory_id = await insert_memory(user["id"], "fact", text, "plugin")
    return {"ok": memory_id is not None, "duplicate": memory_id is None}


@app.post("/v1/tools/image")
async def tool_image(body: ToolImageIn, user: sqlite3.Row = Depends(require_api_key)) -> dict:
    cfg = comfy_config(user["id"])
    if not cfg["enabled"]:
        raise HTTPException(status_code=409, detail="ComfyUI 已关闭")
    style = body.style if body.style in COMFY_STYLES else cfg["style"]
    result = await comfytool.generate_image(
        body.prompt,
        width=body.width or cfg["width"], height=body.height or cfg["height"],
        steps=body.steps or cfg["steps"], style=style, enhance=cfg["enhance"],
        examples=prompt_examples(user["id"], "image", style),
        cfg=body.cfg if body.cfg is not None else 1.0,
        scheduler=body.scheduler or "simple",
        seed=body.seed,
    )
    remember_prompt(user["id"], "image", style, result["prompt_original"], result["prompt_used"])
    record_generation(user["id"], result)
    return result


@app.post("/v1/tools/video")
async def tool_video(body: ToolVideoIn, user: sqlite3.Row = Depends(require_api_key)) -> dict:
    cfg = comfy_config(user["id"])
    if not cfg["enabled"]:
        raise HTTPException(status_code=409, detail="ComfyUI 已关闭")
    result = await comfytool.generate_video(
        body.prompt, image_path=body.image_path, style=cfg["style"], enhance=cfg["enhance"],
        examples=prompt_examples(user["id"], "video", cfg["style"]),
        steps=body.steps or 8,
        scheduler=body.scheduler or "simple",
        sampler=body.sampler or "res_multistep",
    )
    record_generation(user["id"], result)
    return result


@app.post("/v1/tools/session_search")
def tool_session_search(body: ToolSessionIn, user: sqlite3.Row = Depends(require_api_key)) -> dict:
    return {"items": search_sessions(user["id"], body.query, body.limit)}


@app.get("/v1/tools/generations")
def tool_generations(limit: int = 10, user: sqlite3.Row = Depends(require_api_key)) -> dict:
    with db(readonly=True) as conn:
        rows = conn.execute(
            "SELECT kind, url, width, height, prompt_original, created_at FROM generations "
            "WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
            (user["id"], max(1, min(limit, 50))),
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


class ToolPluginCallIn(BaseModel):
    name: str
    args: dict = {}


@app.get("/v1/tools/plugin_list")
def tool_plugin_list(user: sqlite3.Row = Depends(require_api_key)) -> dict:
    return {"items": [
        {
            "slug": p["slug"],
            "name": p["name"],
            "description": p.get("description", ""),
            "when": p.get("when", ""),
            "method": p.get("method", "GET"),
            "args": p.get("args", {}),
        }
        for p in plugintool.load_plugins()
    ]}


@app.post("/v1/tools/plugin_call")
async def tool_plugin_call(
    body: ToolPluginCallIn,
    user: sqlite3.Row = Depends(require_api_key),
) -> dict:
    wanted = body.name.strip()
    candidates = plugintool.load_plugins()
    plugin = next(
        (p for p in candidates if p.get("slug") == wanted or p.get("name") == wanted),
        None,
    )
    if plugin is None:
        raise HTTPException(status_code=404, detail=f"plugin not found: {wanted}")
    try:
        result = await plugintool.call_plugin(plugin, body.args or {})
    except plugintool.PluginError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ok": True, "name": plugin["name"], "result": result[:4000]}


# ---------------------------------------------------------------- prompt recipes (approved prompts)
class RecipeIn(BaseModel):
    name: str
    prompt: str
    kind: str = "image"
    style: str = "product"
    spec: dict = {}
    params: dict = {}


@app.get("/api/recipes")
def api_recipes(kind: str = "", user: sqlite3.Row = Depends(require_user)) -> dict:
    with db(readonly=True) as conn:
        if kind:
            rows = conn.execute(
                "SELECT * FROM prompt_recipes WHERE user_id = ? AND kind = ? ORDER BY rating DESC, uses DESC, updated_at DESC",
                (user["id"], kind),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM prompt_recipes WHERE user_id = ? ORDER BY rating DESC, uses DESC, updated_at DESC",
                (user["id"],),
            ).fetchall()
    return {"items": [dict(r) for r in rows]}


@app.post("/api/recipes")
def api_recipe_save(body: RecipeIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    try:
        return save_recipe(user["id"], body.name, body.prompt, body.kind, body.style, body.spec, body.params)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


class RecipeRateIn(BaseModel):
    rating: int = 0


@app.post("/api/recipes/{recipe_id}/rate")
def api_recipe_rate(recipe_id: str, body: RecipeRateIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    rating = 1 if body.rating > 0 else (-1 if body.rating < 0 else 0)
    with db() as conn:
        conn.execute(
            "UPDATE prompt_recipes SET rating = ?, approved = ?, updated_at = ? WHERE id = ? AND user_id = ?",
            (rating, 1 if rating >= 0 else 0, time.time(), recipe_id, user["id"]),
        )
    return {"ok": True, "rating": rating}


@app.delete("/api/recipes/{recipe_id}")
def api_recipe_delete(recipe_id: str, user: sqlite3.Row = Depends(require_user)) -> dict:
    with db() as conn:
        conn.execute("DELETE FROM prompt_recipes WHERE id = ? AND user_id = ?", (recipe_id, user["id"]))
    return {"ok": True}


class RecipeImageIn(BaseModel):
    name: str
    width: Optional[int] = None
    height: Optional[int] = None
    steps: Optional[int] = None


@app.post("/v1/tools/recipe_image")
async def tool_recipe_image(body: RecipeImageIn, user: sqlite3.Row = Depends(require_api_key)) -> dict:
    recipe = find_recipe(user["id"], body.name)
    if recipe is None:
        raise HTTPException(status_code=404, detail="没有这个配方")
    cfg = comfy_config(user["id"])
    try:
        params = json.loads(recipe.get("params") or "{}")
    except Exception:
        params = {}
    result = await comfytool.generate_image(
        recipe["prompt"],
        width=body.width or int(params.get("width") or cfg["width"]),
        height=body.height or int(params.get("height") or cfg["height"]),
        steps=body.steps or int(params.get("steps") or cfg["steps"]),
        style=recipe.get("style") or cfg["style"],
        enhance=False,
    )
    with db() as conn:
        conn.execute("UPDATE prompt_recipes SET uses = uses + 1, updated_at = ? WHERE id = ?", (time.time(), recipe["id"]))
    record_generation(user["id"], result)
    return result


class RecipeSaveIn(BaseModel):
    name: str
    prompt: str
    kind: str = "image"
    style: str = "product"
    spec: dict = {}
    params: dict = {}


@app.post("/v1/tools/recipe_save")
def tool_recipe_save(body: RecipeSaveIn, user: sqlite3.Row = Depends(require_api_key)) -> dict:
    try:
        return save_recipe(user["id"], body.name, body.prompt, body.kind, body.style, body.spec, body.params)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.get("/v1/tools/recipe_list")
def tool_recipe_list(kind: str = "", user: sqlite3.Row = Depends(require_api_key)) -> dict:
    with db(readonly=True) as conn:
        rows = conn.execute(
            "SELECT id, name, kind, style, prompt, params, rating, uses FROM prompt_recipes "
            "WHERE user_id = ? AND (? = '' OR kind = ?) ORDER BY rating DESC, uses DESC, updated_at DESC",
            (user["id"], kind, kind),
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


# ---------------------------------------------------------------- product image sets
SET_SLOTS = [
    ("main", "主图（白底）", "commercial product photography of {product}, centered on pure white background, soft even studio lighting, subtle contact shadow, e-commerce hero shot, no props, no text, no watermark, 8k, sharp focus"),
    ("lifestyle", "场景图", "commercial product photography of {product} in real use context, natural window light, shallow depth of field, lifestyle storytelling, clean composition, no text, 8k"),
    ("feature_a", "卖点图 A（细节特写）", "macro close-up of the key feature of {product}, directional light revealing texture and material, clean neutral background, commercial detail shot, no text, 8k"),
    ("feature_b", "卖点图 B（结构/爆炸）", "clean studio arrangement showing the structure of {product}, parts composed on a light neutral background, soft top light, commercial infographic base, no text, 8k"),
    ("detail", "细节图（材质微距）", "extreme macro of the material grain and stitching of {product}, raking light, high detail, neutral background, no text, 8k"),
    ("size", "尺寸图（比例参考）", "commercial product photography of {product} on a neutral light surface with a minimalist geometric scale reference, clean top-down composition, no text, 8k"),
    ("comparison", "对比图", "commercial product photography of {product} beside two generic alternative products, consistent lighting, neutral background, comparison layout, no text, 8k"),
]


class SetIn(BaseModel):
    name: str
    product: str
    style: str = "product"


class SetGenerateIn(BaseModel):
    slots: list[str] = []
    width: Optional[int] = None
    height: Optional[int] = None
    steps: Optional[int] = None


class SetApproveIn(BaseModel):
    slot: str


def set_items(conn: sqlite3.Connection, set_id: str) -> list[dict]:
    rows = conn.execute(
        "SELECT * FROM image_set_items WHERE set_id = ? ORDER BY rowid", (set_id,)
    ).fetchall()
    return [dict(r) for r in rows]


@app.post("/api/sets")
def api_set_create(body: SetIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    name = body.name.strip()[:80] or "未命名套装"
    product = body.product.strip()[:300]
    if len(product) < 4:
        raise HTTPException(status_code=400, detail="请先描述产品")
    set_id = uuid.uuid4().hex
    now = time.time()
    with db() as conn:
        conn.execute(
            "INSERT INTO image_sets(id, user_id, name, product, style, status, created_at, updated_at) "
            "VALUES(?,?,?,?,?,'draft',?,?)",
            (set_id, user["id"], name, product, body.style, now, now),
        )
        for slot, title, template in SET_SLOTS:
            conn.execute(
                "INSERT INTO image_set_items(id, set_id, slot, title, prompt, params, created_at) VALUES(?,?,?,?,?,?,?)",
                (uuid.uuid4().hex, set_id, slot, title, template.replace("{product}", product),
                 json.dumps({"width": 1024, "height": 1024, "steps": 6}), now),
            )
    with db(readonly=True) as conn:
        items = set_items(conn, set_id)
    return {"id": set_id, "name": name, "product": product, "items": items}


@app.get("/api/sets")
def api_sets(user: sqlite3.Row = Depends(require_user)) -> dict:
    with db(readonly=True) as conn:
        rows = conn.execute(
            "SELECT s.*, (SELECT COUNT(*) FROM image_set_items i WHERE i.set_id = s.id AND i.url <> '') AS done "
            "FROM image_sets s WHERE s.user_id = ? ORDER BY s.updated_at DESC",
            (user["id"],),
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


@app.get("/api/sets/{set_id}")
def api_set_detail(set_id: str, user: sqlite3.Row = Depends(require_user)) -> dict:
    with db(readonly=True) as conn:
        row = conn.execute("SELECT * FROM image_sets WHERE id = ? AND user_id = ?", (set_id, user["id"])).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="套装不存在")
        return {"set": dict(row), "items": set_items(conn, set_id)}


@app.delete("/api/sets/{set_id}")
def api_set_delete(set_id: str, user: sqlite3.Row = Depends(require_user)) -> dict:
    with db() as conn:
        conn.execute("DELETE FROM image_set_items WHERE set_id IN (SELECT id FROM image_sets WHERE id = ? AND user_id = ?)", (set_id, user["id"]))
        conn.execute("DELETE FROM image_sets WHERE id = ? AND user_id = ?", (set_id, user["id"]))
    return {"ok": True}


async def generate_set_items(user_id: str, set_id: str, slots: list[str], width, height, steps) -> list[dict]:
    cfg = comfy_config(user_id)
    with db(readonly=True) as conn:
        items = set_items(conn, set_id)
    wanted = [i for i in items if (not slots or i["slot"] in slots)]
    results = []
    for item in wanted:
        try:
            params = json.loads(item.get("params") or "{}")
        except Exception:
            params = {}
        result = await comfytool.generate_image(
            item["prompt"],
            width=int(width or params.get("width") or cfg["width"]),
            height=int(height or params.get("height") or cfg["height"]),
            steps=int(steps or params.get("steps") or cfg["steps"]),
            style=cfg["style"],
            enhance=False,
        )
        record_generation(user_id, result)
        with db() as conn:
            conn.execute("UPDATE image_set_items SET url = ?, params = ? WHERE id = ?",
                         (result["url"], json.dumps({"width": result.get("width"), "height": result.get("height"), "steps": steps or params.get("steps")}), item["id"]))
            conn.execute("UPDATE image_sets SET updated_at = ? WHERE id = ?", (time.time(), set_id))
        results.append({"slot": item["slot"], "url": result["url"]})
    return results


@app.post("/api/sets/{set_id}/generate")
async def api_set_generate(set_id: str, body: SetGenerateIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    with db(readonly=True) as conn:
        if conn.execute("SELECT 1 FROM image_sets WHERE id = ? AND user_id = ?", (set_id, user["id"])).fetchone() is None:
            raise HTTPException(status_code=404, detail="套装不存在")
    results = await generate_set_items(user["id"], set_id, body.slots, body.width, body.height, body.steps)
    return {"items": results}


@app.post("/api/sets/{set_id}/approve")
def api_set_approve(set_id: str, body: SetApproveIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    with db() as conn:
        row = conn.execute(
            "SELECT i.* FROM image_set_items i JOIN image_sets s ON s.id = i.set_id "
            "WHERE i.set_id = ? AND i.slot = ? AND s.user_id = ?",
            (set_id, body.slot, user["id"]),
        ).fetchone()
        if row is None or not row["url"]:
            raise HTTPException(status_code=404, detail="这张还没生成")
        conn.execute("UPDATE image_set_items SET approved = 1 WHERE id = ?", (row["id"],))
        set_row = conn.execute("SELECT name, style FROM image_sets WHERE id = ?", (set_id,)).fetchone()
    recipe = save_recipe(
        user["id"],
        "套装-%s-%s" % (set_row["name"], row["slot"]),
        row["prompt"],
        kind="image",
        style=set_row["style"],
        spec={"set": set_row["name"], "slot": row["slot"]},
        params=json.loads(row["params"] or "{}"),
    )
    return {"ok": True, "recipe": recipe}


class SetToolIn(BaseModel):
    name: str
    product: str
    style: str = "product"


@app.post("/v1/tools/set_create")
def tool_set_create(body: SetToolIn, user: sqlite3.Row = Depends(require_api_key)) -> dict:
    created = api_set_create(SetIn(name=body.name, product=body.product, style=body.style), user)
    return {"id": created["id"], "items": [{"slot": i["slot"], "title": i["title"]} for i in created["items"]]}


class SetToolGenIn(BaseModel):
    set_id: str
    slots: list[str] = []


@app.post("/v1/tools/set_generate")
async def tool_set_generate(body: SetToolGenIn, user: sqlite3.Row = Depends(require_api_key)) -> dict:
    with db(readonly=True) as conn:
        if conn.execute("SELECT 1 FROM image_sets WHERE id = ? AND user_id = ?", (body.set_id, user["id"])).fetchone() is None:
            raise HTTPException(status_code=404, detail="套装不存在")
    results = await generate_set_items(user["id"], body.set_id, body.slots, None, None, None)
    return {"items": results}

class SetToolApproveIn(BaseModel):
    set_id: str
    slot: str


@app.post("/v1/tools/set_approve")
def tool_set_approve(body: SetToolApproveIn, user: sqlite3.Row = Depends(require_api_key)) -> dict:
    with db() as conn:
        row = conn.execute(
            "SELECT i.* FROM image_set_items i JOIN image_sets s ON s.id = i.set_id "
            "WHERE i.set_id = ? AND i.slot = ? AND s.user_id = ?",
            (body.set_id, body.slot, user["id"]),
        ).fetchone()
        if row is None or not row["url"]:
            raise HTTPException(status_code=404, detail="这张还没生成")
        conn.execute("UPDATE image_set_items SET approved = 1 WHERE id = ?", (row["id"],))
        set_row = conn.execute("SELECT name, style FROM image_sets WHERE id = ?", (body.set_id,)).fetchone()
    recipe = save_recipe(
        user["id"], "套装-%s-%s" % (set_row["name"], body.slot), row["prompt"],
        kind="image", style=set_row["style"],
        spec={"set": set_row["name"], "slot": body.slot},
        params=json.loads(row["params"] or "{}"),
    )
    return {"ok": True, "recipe": recipe}


# ---------------------------------------------------------------- ad films
FILM_SHOTS = [
    ("hero", "开场特写",
     "macro close-up of {product}, soft rim light, clean dark background, commercial product photography, shallow depth of field, no text, 8k",
     "slow push-in on the product, macro detail, cinematic, no text"),
    ("usage", "使用场景",
     "{product} in real use context, natural window light, shallow depth of field, lifestyle storytelling, no text, 8k",
     "handheld follow of the product in use, natural light, shallow focus, no text"),
    ("feature", "卖点演示",
     "{product} on a clean studio surface, soft top light, commercial product photography, no text, 8k",
     "locked-off shot, product rotates slowly, studio light, no text"),
    ("outro", "品牌收尾",
     "{product} centered on a clean gradient background, soft studio light, negative space for a logo, no text, 8k",
     "slow pull-back revealing clean background, no text"),
]


class FilmIn(BaseModel):
    name: str
    product: str
    aspect: str = "16:9"


class FilmGenIn(BaseModel):
    shots: list[int] = []
    size: int = 768


def film_shots(conn, film_id: str) -> list[dict]:
    return [dict(r) for r in conn.execute("SELECT * FROM film_shots WHERE film_id = ? ORDER BY idx", (film_id,))]


@app.post("/api/films")
def api_film_create(body: FilmIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    name = body.name.strip()[:80] or "未命名广告片"
    product = body.product.strip()[:300]
    if len(product) < 4:
        raise HTTPException(status_code=400, detail="请先描述产品")
    film_id = uuid.uuid4().hex
    now = time.time()
    with db() as conn:
        conn.execute(
            "INSERT INTO films(id, user_id, name, product, aspect, status, created_at, updated_at) VALUES(?,?,?,?,?,'draft',?,?)",
            (film_id, user["id"], name, product, body.aspect, now, now),
        )
        for i, (slot, title, image_tpl, video_tpl) in enumerate(FILM_SHOTS):
            conn.execute(
                "INSERT INTO film_shots(id, film_id, idx, title, image_prompt, video_prompt, created_at) VALUES(?,?,?,?,?,?,?)",
                (uuid.uuid4().hex, film_id, i, title,
                 image_tpl.replace("{product}", product), video_tpl.replace("{product}", product), now),
            )
    with db(readonly=True) as conn:
        return {"film": {"id": film_id, "name": name, "aspect": body.aspect}, "shots": film_shots(conn, film_id)}


@app.get("/api/films")
def api_films(user: sqlite3.Row = Depends(require_user)) -> dict:
    with db(readonly=True) as conn:
        rows = conn.execute(
            "SELECT f.*, (SELECT COUNT(*) FROM film_shots s WHERE s.film_id = f.id AND s.clip_url <> '') AS clips "
            "FROM films f WHERE f.user_id = ? ORDER BY f.updated_at DESC", (user["id"],)).fetchall()
    return {"items": [dict(r) for r in rows]}


@app.get("/api/films/{film_id}")
def api_film_detail(film_id: str, user: sqlite3.Row = Depends(require_user)) -> dict:
    with db(readonly=True) as conn:
        row = conn.execute("SELECT * FROM films WHERE id = ? AND user_id = ?", (film_id, user["id"])).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="广告片不存在")
        return {"film": dict(row), "shots": film_shots(conn, film_id)}


@app.delete("/api/films/{film_id}")
def api_film_delete(film_id: str, user: sqlite3.Row = Depends(require_user)) -> dict:
    with db() as conn:
        conn.execute("DELETE FROM film_shots WHERE film_id IN (SELECT id FROM films WHERE id = ? AND user_id = ?)", (film_id, user["id"]))
        conn.execute("DELETE FROM films WHERE id = ? AND user_id = ?", (film_id, user["id"]))
    return {"ok": True}


async def generate_film_shots(user_id: str, film_id: str, indexes: list[int], size: int) -> list[dict]:
    cfg = comfy_config(user_id)
    with db(readonly=True) as conn:
        shot_rows = film_shots(conn, film_id)
    wanted = [s for s in shot_rows if not indexes or s["idx"] in indexes]
    out = []
    for shot in wanted:
        still = await comfytool.generate_image(
            shot["image_prompt"], size, size, max(4, min(cfg["steps"], 8)),
            style=cfg["style"], enhance=False,
        )
        record_generation(user_id, still)
        clip = await comfytool.generate_video(
            shot["video_prompt"], image_path=still["path"], style=cfg["style"], enhance=False,
        )
        record_generation(user_id, clip)
        with db() as conn:
            conn.execute("UPDATE film_shots SET image_url = ?, clip_url = ? WHERE id = ?",
                         (still["url"], clip["url"], shot["id"]))
            conn.execute("UPDATE films SET updated_at = ? WHERE id = ?", (time.time(), film_id))
        out.append({"idx": shot["idx"], "title": shot["title"], "image_url": still["url"], "clip_url": clip["url"]})
    return out


@app.post("/api/films/{film_id}/generate")
async def api_film_generate(film_id: str, body: FilmGenIn, user: sqlite3.Row = Depends(require_user)) -> dict:
    with db(readonly=True) as conn:
        if conn.execute("SELECT 1 FROM films WHERE id = ? AND user_id = ?", (film_id, user["id"])).fetchone() is None:
            raise HTTPException(status_code=404, detail="广告片不存在")
    return {"items": await generate_film_shots(user["id"], film_id, body.shots, max(256, min(body.size, 1024)))}


def _uploads_path(url: str) -> Path:
    return UPLOAD_DIR / Path(url).name


def concat_film(user_id: str, film_id: str) -> dict:
    import subprocess
    with db(readonly=True) as conn:
        film = conn.execute("SELECT * FROM films WHERE id = ? AND user_id = ?", (film_id, user_id)).fetchone()
        if film is None:
            raise HTTPException(status_code=404, detail="广告片不存在")
        clips = [s for s in film_shots(conn, film_id) if s["clip_url"]]
    if not clips:
        raise HTTPException(status_code=400, detail="还没有可合成的片段")
    tmp = Path("/tmp") / ("film-" + film_id)
    if tmp.exists():
        shutil.rmtree(tmp)
    tmp.mkdir(parents=True, exist_ok=True)
    list_file = tmp / "list.txt"
    lines = []
    for i, clip in enumerate(sorted(clips, key=lambda s: s["idx"])):
        src = _uploads_path(clip["clip_url"])
        if not src.exists():
            raise HTTPException(status_code=500, detail="片段文件缺失：%s" % clip["clip_url"])
        dst = tmp / ("clip%02d" % i + src.suffix)
        shutil.copyfile(src, dst)
        lines.append("file '%s'" % dst)
    list_file.write_text("\n".join(lines), encoding="utf-8")
    out_name = "film-" + film_id + ".mp4"
    out_path = UPLOAD_DIR / out_name
    cmd = ["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(list_file),
           "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", "24", str(out_path)]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
    if proc.returncode != 0:
        raise HTTPException(status_code=500, detail="合成失败：" + proc.stderr[-300:])
    with db() as conn:
        conn.execute("UPDATE films SET url = ?, status = 'done', updated_at = ? WHERE id = ?",
                     ("/api/uploads/" + out_name, time.time(), film_id))
    return {"url": "/api/uploads/" + out_name}


@app.post("/api/films/{film_id}/concat")
def api_film_concat(film_id: str, user: sqlite3.Row = Depends(require_user)) -> dict:
    return concat_film(user["id"], film_id)


class FilmToolIn(BaseModel):
    name: str
    product: str
    aspect: str = "16:9"


@app.post("/v1/tools/film_create")
def tool_film_create(body: FilmToolIn, user: sqlite3.Row = Depends(require_api_key)) -> dict:
    created = api_film_create(FilmIn(name=body.name, product=body.product, aspect=body.aspect), user)
    return {"id": created["film"]["id"], "shots": [{"idx": s["idx"], "title": s["title"]} for s in created["shots"]]}


class FilmToolGenIn(BaseModel):
    film_id: str
    shots: list[int] = []


@app.post("/v1/tools/film_generate")
async def tool_film_generate(body: FilmToolGenIn, user: sqlite3.Row = Depends(require_api_key)) -> dict:
    with db(readonly=True) as conn:
        if conn.execute("SELECT 1 FROM films WHERE id = ? AND user_id = ?", (body.film_id, user["id"])).fetchone() is None:
            raise HTTPException(status_code=404, detail="广告片不存在")
    return {"items": await generate_film_shots(user["id"], body.film_id, body.shots, 768)}


class FilmToolConcatIn(BaseModel):
    film_id: str


@app.post("/v1/tools/film_concat")
def tool_film_concat(body: FilmToolConcatIn, user: sqlite3.Row = Depends(require_api_key)) -> dict:
    return api_film_concat(body.film_id, user)

@app.get("/v1/tools/comfy_status")
async def tool_comfy_status(user: sqlite3.Row = Depends(require_api_key)) -> dict:
    cfg = comfy_config(user["id"])
    stats = {}
    queue = {}
    async with httpx.AsyncClient(timeout=10.0) as client:
        try:
            resp = await client.get(COMFY_BASE + "/system_stats")
            stats = resp.json() if resp.status_code == 200 else {}
        except Exception:
            stats = {}
        try:
            resp = await client.get(COMFY_BASE + "/queue")
            queue = resp.json() if resp.status_code == 200 else {}
        except Exception:
            queue = {}
    return {
        "enabled": cfg["enabled"],
        "style": cfg["style"],
        "size": "%dx%d" % (cfg["width"], cfg["height"]),
        "steps": cfg["steps"],
        "online": bool(stats),
        "running": len(queue.get("queue_running") or []),
        "pending": len(queue.get("queue_pending") or []),
        "workspace": HUB_PUBLIC_URL + "/#comfy",
    }


@app.get("/v1/tools/comfy_gallery")
def tool_comfy_gallery(limit: int = 12, user: sqlite3.Row = Depends(require_api_key)) -> dict:
    with db(readonly=True) as conn:
        rows = conn.execute(
            "SELECT kind, url, width, height, prompt_original, created_at FROM generations "
            "WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
            (user["id"], max(1, min(limit, 40))),
        ).fetchall()
    return {"items": [dict(r) for r in rows], "workspace": HUB_PUBLIC_URL + "/#comfy"}


class SetItemsIn(BaseModel):
    set_id: str


@app.get("/v1/tools/set_items")
def tool_set_items(set_id: str, user: sqlite3.Row = Depends(require_api_key)) -> dict:
    with db(readonly=True) as conn:
        row = conn.execute("SELECT * FROM image_sets WHERE id = ? AND user_id = ?", (set_id, user["id"])).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="套装不存在")
        items = [dict(r) for r in conn.execute(
            "SELECT slot, title, prompt, url, approved FROM image_set_items WHERE set_id = ? ORDER BY rowid",
            (set_id,),
        ).fetchall()]
    return {"set": dict(row), "items": items}

@app.post("/v1/tools/interrupt")
async def tool_comfy_interrupt(user: sqlite3.Row = Depends(require_api_key)) -> dict:
    async with httpx.AsyncClient(timeout=10.0) as client:
        try:
            resp = await client.post(COMFY_BASE + "/interrupt")
            return {"ok": resp.status_code < 400, "status": resp.status_code}
        except Exception as exc:
            raise HTTPException(status_code=502, detail="中断失败：%s" % exc)


class DirectorIn(BaseModel):
    content: str
    conversation_id: str = ""


@app.post("/v1/tools/director")
async def tool_director(body: DirectorIn, user: sqlite3.Row = Depends(require_api_key)) -> dict:
    content = (body.content or "").strip()
    if not content:
        raise HTTPException(status_code=400, detail="消息为空")
    conv_id = body.conversation_id.strip()
    with db() as conn:
        if conv_id:
            row = conn.execute("SELECT id FROM conversations WHERE id = ? AND user_id = ?", (conv_id, user["id"])).fetchone()
            if row is None:
                conv_id = ""
        if not conv_id:
            conv_id = uuid.uuid4().hex
            now = time.time()
            conn.execute(
                "INSERT INTO conversations(id, user_id, title, created_at, updated_at) VALUES(?,?,?,?,?)",
                (conv_id, user["id"], content.replace("\n", " ")[:40], now, now),
            )
        message_id = uuid.uuid4().hex
        conn.execute(
            "INSERT INTO messages(id, conversation_id, role, content, images, created_at) VALUES(?,?,?,?,?,?)",
            (message_id, conv_id, "user", content, "[]", time.time()),
        )
    reply = ""
    try:
        reply = await maybe_director(user["id"], content, conv_id)
    except Exception as exc:
        reply = "执行失败：%s" % exc
    if not reply:
        reply = "没识别到出图/出片意图。可以这样说：「做一套亚马逊产品图，产品是白色陶瓷咖啡杯」或「生成一张产品图，512 快检」或「做一条 15 秒广告片」。"
    with db() as conn:
        assistant_id = uuid.uuid4().hex
        conn.execute(
            "INSERT INTO messages(id, conversation_id, role, content, images, created_at) VALUES(?,?,?,?,?,?)",
            (assistant_id, conv_id, "assistant", reply, "[]", time.time()),
        )
        conn.execute("UPDATE conversations SET updated_at = ? WHERE id = ?", (time.time(), conv_id))
    return {"conversation_id": conv_id, "reply": reply}

