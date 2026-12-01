#!/usr/bin/env python3
"""Check or fast-forward the vendored upstream repos, and report what changed.

Absorbed code follows two upstream projects. To stay compatible we pin exact
commits in third_party/upstream.json and watch only the paths our ports depend
on (see docs/UPSTREAM_SYNC.md). This script is the single entry point.

Usage:
    python scripts/upstream_sync.py --check
    python scripts/upstream_sync.py --update
    python scripts/upstream_sync.py --check --repo dsh
    python scripts/upstream_sync.py --check --report docs/upstream-report.md

Exit codes: 0 up to date, 2 updates available, 1 error.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / "third_party" / "upstream.json"
FENCE = chr(96) * 3

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")


def run(args, cwd=None):
    proc = subprocess.run(args, cwd=str(cwd) if cwd else None, capture_output=True, text=True)
    return proc.returncode, (proc.stdout + proc.stderr).strip()


def load():
    if not MANIFEST.exists():
        raise SystemExit("missing third_party/upstream.json")
    return json.loads(MANIFEST.read_text(encoding="utf-8"))


def save(data):
    data["updated_at"] = datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")
    MANIFEST.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def remote_head(url, branch):
    code, out = run(["git", "ls-remote", "--heads", url, "refs/heads/" + branch])
    if code != 0 or not out:
        return None
    return out.split()[0]


def check_remote(name, entry, lines):
    """CI friendly: compare remote HEAD without cloning."""
    head = remote_head(entry["url"], entry["branch"])
    if not head:
        lines.append("## %s\n\n- 无法访问远端（网络或仓库名变更）\n" % name)
        return False
    if head == entry["commit"]:
        lines.append("## %s\n\n- 已是最新：%s\n" % (name, head[:8]))
        return False
    lines.append(
        "## %s\n\n- 锁定：%s\n- 远端：%s\n- 有更新，本地执行 python scripts/upstream_sync.py --update 跟进\n"
        % (name, entry["commit"][:8], head[:8])
    )
    return True


def sync(name, entry, update, lines):
    path = ROOT / entry["path"]
    if not (path / ".git").exists():
        lines.append("## %s\n\n- 缺失本地克隆：%s\n- 先执行 MANIFEST.md 里的 clone 命令\n" % (name, entry["path"]))
        return False
    code, _ = run(["git", "rev-parse", "--git-dir"], cwd=path)
    if code != 0:
        lines.append("## %s\n\n- 不是 git 仓库：%s\n" % (name, entry["path"]))
        return False
    code, out = run(["git", "fetch", "--depth", "1", "origin", entry["branch"]], cwd=path)
    if code != 0:
        tail = out.splitlines()[-1] if out else "unknown"
        lines.append("## %s\n\n- 拉取失败（可能离线）：%s\n" % (name, tail))
        return False
    _, head = run(["git", "rev-parse", "origin/" + entry["branch"]], cwd=path)
    pinned = entry["commit"]
    if not head:
        lines.append("## %s\n\n- 无法解析远端 HEAD\n" % name)
        return False
    if head.strip() == pinned:
        lines.append("## %s\n\n- 已是最新：%s\n" % (name, pinned[:8]))
        return False

    _, log = run(["git", "log", "--oneline", "--no-decorate", "%s..%s" % (pinned, head)], cwd=path)
    _, stat = run(["git", "diff", "--stat", pinned, head, "--"] + list(entry.get("watch", [])), cwd=path)
    lines.append(
        "## %s\n\n- 锁定：%s\n- 远端：%s\n\n关注路径变更：\n\n%s\n%s\n%s\n\n新增提交：\n\n%s\n%s\n%s\n"
        % (name, pinned[:8], head.strip()[:8], FENCE, stat or "(关注路径无改动)", FENCE,
           FENCE, "\n".join(log.splitlines()[:30]), FENCE)
    )

    if update:
        code, out = run(["git", "merge", "--ff-only", head.strip()], cwd=path)
        if code != 0:
            code, out = run(["git", "checkout", "--detach", head.strip()], cwd=path)
        if code != 0:
            lines.append("- 更新失败：%s\n" % out)
            return True
        entry["commit"] = head.strip()
        entry["commit_date"] = datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")
        lines.append("- 已更新到 %s，请按 docs/UPSTREAM_SYNC.md 的清单复读改动。\n" % head.strip()[:8])
    return True


def main():
    parser = argparse.ArgumentParser(description="check upstream repos pinned in third_party/upstream.json")
    parser.add_argument("--check", action="store_true", help="only check (default)")
    parser.add_argument("--update", action="store_true", help="fast-forward and rewrite pins")
    parser.add_argument("--remote-only", action="store_true", help="CI mode: ls-remote only, no clone")
    parser.add_argument("--repo", choices=["dsh", "hermes"], help="only one repo")
    parser.add_argument("--report", help="write the report to this path")
    args = parser.parse_args()

    data = load()
    targets = [(args.repo, data["repos"][args.repo])] if args.repo else list(data["repos"].items())
    lines = ["# 上游同步报告", "", "生成时间：%s" % datetime.now().astimezone().isoformat(timespec="seconds"), ""]
    changed = False
    for name, entry in targets:
        if args.remote_only:
            changed = check_remote(name, entry, lines) or changed
        else:
            changed = sync(name, entry, args.update, lines) or changed
    text = "\n".join(lines)
    print(text)
    if args.report:
        out = ROOT / args.report
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(text + "\n", encoding="utf-8")
        print("\n报告已写入 %s" % args.report)
    if args.update:
        save(data)
        print("\n锁定版本已更新到 third_party/upstream.json")
    return 2 if changed and not args.update else 0


if __name__ == "__main__":
    sys.exit(main())
