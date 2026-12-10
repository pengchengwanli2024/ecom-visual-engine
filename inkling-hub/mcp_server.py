#!/usr/bin/env python3
"""Inkling Hub MCP server (stdio).

Exposes the Hub's capabilities (web search, fetch, knowledge base, memory,
ComfyUI image/video, skills, schedules) as MCP tools so DeepSeek Harness can
drive them while the Hub keeps owning storage and the model.

Run: INKLING_MCP_USER=you@example.com /opt/inkling-hub/venv/bin/python mcp_server.py
"""
from __future__ import annotations

import array
import asyncio
import json
import os
import sys
import time
import uuid
from pathlib import Path

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE))

import sqlite3

import httpx

DB = Path(os.environ.get("HUB_DATA_DIR", BASE / "data")) / "hub.sqlite3"
EMBED_BASE = os.environ.get("HUB_EMBED_BASE", "http://127.0.0.1:8098").rstrip("/")
USER_EMAIL = os.environ.get("INKLING_MCP_USER", "").strip()

import comfy as comfytool  # noqa: E402
import web as webtool  # noqa: E402


def db():
    conn = sqlite3.connect(str(DB), timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout=10000")
    return conn


def user_id() -> str:
    if not USER_EMAIL:
        raise RuntimeError("INKLING_MCP_USER must be configured for account-scoped tools")
    with db() as conn:
        row = conn.execute("SELECT id FROM users WHERE email = ?", (USER_EMAIL,)).fetchone()
    if row is None:
        raise RuntimeError("No Hub user matches the configured INKLING_MCP_USER")
    return row["id"]


async def embed(text: str) -> list[float]:
    async with httpx.AsyncClient(timeout=30.0) as client:
        resp = await client.post(EMBED_BASE + "/v1/embeddings", json={"input": [text]})
        return resp.json()["data"][0]["embedding"]


def cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na = sum(x * x for x in a) ** 0.5
    nb = sum(y * y for y in b) ** 0.5
    return dot / (na * nb + 1e-9)


async def kb_search(query: str, limit: int = 4) -> list[dict]:
    uid = user_id()
    qv = await embed(query)
    with db() as conn:
        rows = conn.execute(
            "SELECT kc.text, kc.vector, k.title FROM knowledge_chunks kc "
            "JOIN knowledge k ON k.id = kc.knowledge_id WHERE kc.user_id = ? LIMIT 4000",
            (uid,),
        ).fetchall()
    scored = []
    for row in rows:
        if not row["vector"]:
            continue
        vec = array.array("f")
        vec.frombytes(row["vector"])
        vec = list(vec)
        scored.append((cosine(qv, vec), row["text"], row["title"]))
    scored.sort(reverse=True)
    return [{"score": round(s, 3), "title": t, "text": txt[:600]} for s, txt, t in scored[:limit]]


def remember(text: str) -> None:
    with db() as conn:
        conn.execute(
            "INSERT INTO memories(id, user_id, kind, content, created_at) VALUES(?,?,?,?,?)",
            (uuid.uuid4().hex, user_id(), "fact", text[:240], time.time()),
        )


def skills() -> list[dict]:
    out = []
    for path in sorted((BASE / "skills").glob("*.md")):
        raw = path.read_text(encoding="utf-8")
        name, desc = path.stem, ""
        if raw.startswith("---"):
            head = raw.split("---", 2)[1]
            for line in head.splitlines():
                if line.startswith("name:"):
                    name = line.split(":", 1)[1].strip()
                if line.startswith("description:"):
                    desc = line.split(":", 1)[1].strip()
        out.append({"name": name, "description": desc, "path": str(path)})
    return out



async def embed_many(texts: list[str]) -> list[list[float]]:
    out: list[list[float]] = []
    for i in range(0, len(texts), 16):
        batch = texts[i:i + 16]
        async with httpx.AsyncClient(timeout=60.0) as client:
            resp = await client.post(EMBED_BASE + "/v1/embeddings", json={"input": batch})
            out.extend([item["embedding"] for item in resp.json()["data"]])
    return out


def chunk_text(text: str, size: int = 600, overlap: int = 80) -> list[str]:
    text = " ".join(text.split())
    chunks: list[str] = []
    start = 0
    while start < len(text):
        chunks.append(text[start:start + size])
        if start + size >= len(text):
            break
        start += size - overlap
    return [c for c in chunks if c.strip()]


def _slug(name: str) -> str:
    ascii_slug = "".join(ch.lower() if ch.isalnum() and ch.isascii() else "-" for ch in name).strip("-")
    ascii_slug = "-".join(part for part in ascii_slug.split("-") if part)
    if len(ascii_slug) >= 3:
        return ascii_slug
    import hashlib
    return "skill-" + hashlib.sha1(name.encode("utf-8")).hexdigest()[:8]


async def kb_add(title: str, text: str = "", url: str = "") -> str:
    text = (text or "").strip()
    if url and not text:
        page = await webtool.fetch(url, 60000)
        if not page.get("ok"):
            return "抓取失败：%s" % page.get("error", "blocked")
        text = page.get("text") or ""
        title = title or page.get("title") or url
        url = page.get("final_url") or url
    if not text:
        return "内容为空"
    kid = uuid.uuid4().hex
    now = time.time()
    with db() as conn:
        conn.execute(
            "INSERT INTO knowledge(id, user_id, title, url, text, bytes, created_at) VALUES(?,?,?,?,?,?,?)",
            (kid, user_id(), (title or "未命名文档")[:160], url[:1000], text[:400000], len(text.encode("utf-8")), now),
        )
    chunks = chunk_text(text)
    vectors = await embed_many(chunks) if chunks else []
    with db() as conn:
        for i, (chunk, vec) in enumerate(zip(chunks, vectors)):
            conn.execute(
                "INSERT INTO knowledge_chunks(id, knowledge_id, user_id, ord, text, vector, created_at) VALUES(?,?,?,?,?,?,?)",
                (uuid.uuid4().hex, kid, user_id(), i, chunk, array.array("f", vec).tobytes(), now),
            )
    return "已入库：%s（%d 字，%d 段），id=%s" % (title or "未命名文档", len(text), len(chunks), kid)


def kb_list(limit: int = 50) -> str:
    with db() as conn:
        rows = conn.execute(
            "SELECT id, title, url, bytes, created_at FROM knowledge WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
            (user_id(), max(1, min(limit, 200))),
        ).fetchall()
    return json.dumps([dict(r) for r in rows], ensure_ascii=False)


def kb_delete(key: str) -> str:
    with db() as conn:
        row = conn.execute(
            "SELECT id, title FROM knowledge WHERE user_id = ? AND (id = ? OR title = ?)",
            (user_id(), key, key),
        ).fetchone()
        if row is None:
            return "未找到文档：%s" % key
        conn.execute("DELETE FROM knowledge_chunks WHERE knowledge_id = ?", (row["id"],))
        conn.execute("DELETE FROM knowledge WHERE id = ?", (row["id"],))
    return "已删除：%s" % row["title"]


def skill_save(name: str, body: str, when: str = "", description: str = "") -> str:
    name = (name or "").strip()
    body = (body or "").strip()
    if len(name) < 2 or len(body) < 20:
        return "技能名至少 2 字，正文至少 20 字"
    skills_dir = BASE / "skills"
    skills_dir.mkdir(parents=True, exist_ok=True)
    existing = None
    for path in skills_dir.glob("*.md"):
        head = path.read_text(encoding="utf-8")[:400]
        if ("name: " + name) in head:
            existing = path
            break
    path = existing or (skills_dir / (_slug(name) + ".md"))
    front = ["---", "name: " + name]
    if description:
        front.append("description: " + description)
    if when:
        front.append("when: " + when)
    front += ["---", "", body, ""]
    path.write_text("\n".join(front), encoding="utf-8")
    return "技能已保存：%s（%s）" % (name, path.name)


def _skill_frontmatter_name(text: str) -> str:
    if not text.startswith("---"):
        return ""
    parts = text.split("---", 2)
    if len(parts) < 3:
        return ""
    for line in parts[1].splitlines():
        if ":" in line:
            k, v = line.split(":", 1)
            if k.strip().lower() == "name":
                return v.strip()
    return ""


def skill_delete(key: str) -> str:
    key = (key or "").strip()
    if not key:
        return "未找到技能："
    for path in (BASE / "skills").glob("*.md"):
        try:
            text = path.read_text(encoding="utf-8")
        except OSError:
            continue
        front_name = _skill_frontmatter_name(text)
        if path.stem == key or (front_name and front_name == key):
            path.unlink()
            return "已删除技能：%s" % path.name
    return "未找到技能：%s" % key



def session_search(query: str, limit: int = 10) -> str:
    query = (query or "").strip()
    if len(query) < 2:
        return "查询至少 2 个字"
    limit = max(1, min(int(limit), 30))
    with db() as conn:
        try:
            if len(query) >= 3:
                rows = conn.execute(
                    "SELECT c.id, c.title, f.content, f.created_at FROM messages_fts f "
                    "JOIN conversations c ON c.id = f.conversation_id "
                    "WHERE messages_fts MATCH ? AND f.user_id = ? ORDER BY rank LIMIT ?",
                    (query, user_id(), limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT c.id, c.title, m.content, m.created_at FROM messages m "
                    "JOIN conversations c ON c.id = m.conversation_id "
                    "WHERE m.content LIKE ? AND c.user_id = ? ORDER BY m.created_at DESC LIMIT ?",
                    ("%" + query + "%", user_id(), limit),
                ).fetchall()
        except sqlite3.OperationalError as exc:
            return "检索失败：%s" % exc
    return json.dumps([
        {"conversation_id": r["id"], "title": r["title"], "snippet": (r["content"] or "")[:200], "created_at": r["created_at"]}
        for r in rows
    ], ensure_ascii=False)


def plugins_list() -> str:
    out = []
    for path in sorted((BASE / "plugins").glob("*.json")):
        try:
            item = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            continue
        item["slug"] = path.stem
        out.append({k: item.get(k) for k in ("slug", "name", "description", "when", "method", "url", "args")})
    return json.dumps(out, ensure_ascii=False)


async def plugin_call(name: str, args: dict) -> str:
    import plugins as plugintool

    target = None
    for item in plugintool.load_plugins():
        if item.get("name") == name or item.get("slug") == name:
            target = item
            break
    if target is None:
        return "未找到插件：%s" % name
    try:
        return await plugintool.call_plugin(target, args or {})
    except plugintool.PluginError as exc:
        return "插件调用被拒绝或失败：%s" % exc


def generations_list(limit: int = 10) -> str:
    with db() as conn:
        rows = conn.execute(
            "SELECT kind, url, width, height, prompt_original, created_at FROM generations "
            "WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
            (user_id(), max(1, min(int(limit), 50))),
        ).fetchall()
    return json.dumps([dict(r) for r in rows], ensure_ascii=False)


TOOLS = [
    {
        "name": "inkling_search",
        "description": "联网搜索（360/百度/搜狗/Bing 自动降级），返回标题、链接和摘要。",
        "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}, "n": {"type": "integer", "minimum": 1, "maximum": 10}}, "required": ["query"]},
    },
    {
        "name": "inkling_fetch",
        "description": "抓取网页正文（readability），返回标题和纯文本。",
        "inputSchema": {"type": "object", "properties": {"url": {"type": "string"}}, "required": ["url"]},
    },
    {
        "name": "inkling_kb",
        "description": "检索用户知识库（向量召回），返回最相关的文档片段。",
        "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}, "limit": {"type": "integer"}}, "required": ["query"]},
    },
    {
        "name": "inkling_remember",
        "description": "写入一条长期记忆（4–240 字）。",
        "inputSchema": {"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"]},
    },
    {
        "name": "inkling_image",
        "description": "调用 ComfyUI（MiniMax H3）生成图片，返回可直接展示的 Markdown 图片链接。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "prompt": {"type": "string"},
                "width": {"type": "integer"},
                "height": {"type": "integer"},
                "steps": {"type": "integer"},
                "style": {"type": "string", "enum": ["product", "lifestyle", "cinematic", "minimal", "poster"]},
            },
            "required": ["prompt"],
        },
    },
    {
        "name": "inkling_video",
        "description": "调用 ComfyUI 生成图片转视频，返回 Markdown 视频链接。",
        "inputSchema": {"type": "object", "properties": {"prompt": {"type": "string"}, "image_path": {"type": "string"}}, "required": ["prompt"]},
    },
    {
        "name": "inkling_skills",
        "description": "列出可用技能（名称 + 描述）。",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "inkling_kb_add",
        "description": "把一段正文或一个网址写入知识库（自动切块与向量化）。",
        "inputSchema": {
            "type": "object",
            "properties": {"title": {"type": "string"}, "text": {"type": "string"}, "url": {"type": "string"}},
            "required": ["title"],
        },
    },
    {
        "name": "inkling_kb_list",
        "description": "列出知识库文档。",
        "inputSchema": {"type": "object", "properties": {"limit": {"type": "integer"}}},
    },
    {
        "name": "inkling_kb_delete",
        "description": "按 id 或精确标题删除一篇知识库文档。",
        "inputSchema": {"type": "object", "properties": {"key": {"type": "string"}}, "required": ["key"]},
    },
    {
        "name": "inkling_skill_save",
        "description": "创建或覆盖一个技能（名字 + 正文 + 触发词）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string"}, "body": {"type": "string"},
                "when": {"type": "string"}, "description": {"type": "string"},
            },
            "required": ["name", "body"],
        },
    },
    {
        "name": "inkling_skill_delete",
        "description": "按名字或文件名删除一个技能。",
        "inputSchema": {"type": "object", "properties": {"key": {"type": "string"}}, "required": ["key"]},
    },
    {
        "name": "inkling_session_search",
        "description": "全文检索历史对话（中文 trigram），返回对话 id、标题与片段。",
        "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}, "limit": {"type": "integer"}}, "required": ["query"]},
    },
    {
        "name": "inkling_plugin_list",
        "description": "列出已登记的 HTTP 插件。",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "inkling_plugin_call",
        "description": "按名字调用一个 HTTP 插件，args 用于填充 URL 占位符。",
        "inputSchema": {
            "type": "object",
            "properties": {"name": {"type": "string"}, "args": {"type": "object"}},
            "required": ["name"],
        },
    },
    {
        "name": "inkling_generations",
        "description": "列出最近的出图/出视频记录。",
        "inputSchema": {"type": "object", "properties": {"limit": {"type": "integer"}}},
    },
]


async def call_tool(name: str, args: dict) -> str:
    if name == "inkling_search":
        result = await webtool.search(args["query"], int(args.get("n", 5)))
        items = [{"title": r.get("title"), "url": r.get("url"), "snippet": (r.get("snippet") or "")[:200]} for r in result.get("results", [])]
        return json.dumps(items, ensure_ascii=False)
    if name == "inkling_fetch":
        page = await webtool.fetch(args["url"], 60000)
        if not page.get("ok"):
            return "抓取失败：%s" % page.get("error", "blocked")
        return (page.get("title") or "") + "\n\n" + (page.get("text") or "")[:8000]
    if name == "inkling_kb":
        rows = await kb_search(args["query"], int(args.get("limit", 4)))
        return json.dumps(rows, ensure_ascii=False)
    if name == "inkling_remember":
        remember(args["text"])
        return "已记住"
    if name == "inkling_image":
        out = await comfytool.generate_image(
            args["prompt"],
            width=int(args.get("width") or 1024),
            height=int(args.get("height") or 1024),
            steps=int(args.get("steps") or 6),
            style=args.get("style") or "product",
        )
        return "![生成图](%s)\n\n实际提示词：%s" % (out["url"], out["prompt_used"][:400])
    if name == "inkling_video":
        out = await comfytool.generate_video(args["prompt"], image_path=args.get("image_path", ""))
        return "![生成视频](%s)" % out["url"]
    if name == "inkling_skills":
        return json.dumps(skills(), ensure_ascii=False)
    if name == "inkling_kb_add":
        return await kb_add(args.get("title", ""), args.get("text", ""), args.get("url", ""))
    if name == "inkling_kb_list":
        return kb_list(int(args.get("limit", 50)))
    if name == "inkling_kb_delete":
        return kb_delete(args["key"])
    if name == "inkling_skill_save":
        return skill_save(args["name"], args["body"], args.get("when", ""), args.get("description", ""))
    if name == "inkling_skill_delete":
        return skill_delete(args["key"])
    if name == "inkling_session_search":
        return session_search(args["query"], int(args.get("limit", 10)))
    if name == "inkling_plugin_list":
        return plugins_list()
    if name == "inkling_plugin_call":
        return await plugin_call(args["name"], args.get("args") or {})
    if name == "inkling_generations":
        return generations_list(int(args.get("limit", 10)))
    raise RuntimeError("unknown tool: %s" % name)


LOG_PATH = os.environ.get("INKLING_MCP_LOG", "")


def log(msg: str) -> None:
    if not LOG_PATH:
        return
    try:
        with open(LOG_PATH, "a", encoding="utf-8") as fh:
            fh.write(time.strftime("%H:%M:%S ") + msg + "\n")
    except Exception:
        pass


def reply(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main() -> None:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except Exception:
            continue
        method = msg.get("method")
        msg_id = msg.get("id")
        if method == "tools/call":
            log("CALL " + str((msg.get("params") or {}).get("name")))
        elif method in ("initialize", "tools/list", "ping"):
            log("METHOD " + str(method))
        if method == "initialize":
            reply({"jsonrpc": "2.0", "id": msg_id, "result": {
                "protocolVersion": "2025-06-18",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "inkling-hub", "version": "1.0.0"},
            }})
        elif method == "notifications/initialized":
            continue
        elif method == "tools/list":
            reply({"jsonrpc": "2.0", "id": msg_id, "result": {"tools": TOOLS}})
        elif method == "ping":
            reply({"jsonrpc": "2.0", "id": msg_id, "result": {}})
        elif method == "tools/call":
            params = msg.get("params") or {}
            try:
                text = asyncio.run(call_tool(params.get("name", ""), params.get("arguments") or {}))
                reply({"jsonrpc": "2.0", "id": msg_id, "result": {"content": [{"type": "text", "text": text}]}})
            except Exception as exc:
                reply({"jsonrpc": "2.0", "id": msg_id, "result": {
                    "content": [{"type": "text", "text": "工具失败：%s" % exc}], "isError": True}})
        elif msg_id is not None:
            reply({"jsonrpc": "2.0", "id": msg_id, "error": {"code": -32601, "message": "method not found"}})


if __name__ == "__main__":
    main()
