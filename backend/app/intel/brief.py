"""Render an operations brief as Markdown (kept free of I/O)."""
from __future__ import annotations

from typing import Any

SEVERITY_LABEL = {"high": "高", "medium": "中", "low": "低"}


def _fmt_rate(value: Any) -> str:
    if value is None:
        return "—"
    return f"{float(value):.0%}"


def _fmt_num(value: Any) -> str:
    return "—" if value is None else str(value)


def _signed(value: Any) -> str:
    if value is None:
        return "—"
    number = float(value)
    return f"{number:+.0f}" if number.is_integer() else f"{number:+.1f}"


def _points(value: Any) -> str:
    """pass_rate deltas are ratios; operators read percentage points."""
    if value is None:
        return "—"
    return f"{float(value) * 100:+.1f}pp"


def _trend_line(trend: dict[str, Any]) -> str | None:
    if not trend:
        return None
    window = trend.get("window_hours") or 24
    completed = (trend.get("completed") or {}).get("delta")
    failed = (trend.get("failed") or {}).get("delta")
    pass_rate = (trend.get("pass_rate") or {}).get("delta")
    if completed is None and failed is None and pass_rate is None:
        return f"较前 {window} 小时：无可比数据"
    return (
        f"较前 {window} 小时：完成 {_signed(completed)} · 失败 {_signed(failed)} · "
        f"通过率 {_points(pass_rate)}"
    )


def render_markdown(brief: dict[str, Any]) -> str:
    throughput = brief.get("throughput") or {}
    quality = brief.get("quality") or {}
    queue = brief.get("queue") or {}
    release = brief.get("release") or {}
    collection = brief.get("collection") or {}
    gaps = brief.get("data_gaps") or {}
    suggestions = brief.get("suggestions") or []

    lines: list[str] = []
    lines.append(f"# 运营简报 · {str(brief.get('generated_at') or '')[:16].replace('T', ' ')}")
    lines.append("")
    lines.append(f"> 统计窗口 {brief.get('window_hours')} 小时 · 工作区 {brief.get('workspace_id') or '默认'}")
    lines.append("")
    lines.append("## 产能")
    lines.append("")
    lines.append(
        f"- 完成 {_fmt_num(throughput.get('completed'))} / 失败 {_fmt_num(throughput.get('failed'))} / "
        f"进行中 {_fmt_num(throughput.get('in_flight'))}"
    )
    lines.append(f"- 质检通过率 {_fmt_rate(throughput.get('pass_rate'))}（阈值 {quality.get('threshold')}）")
    lines.append(f"- 平均分 {_fmt_num(quality.get('avg_score'))}，低于阈值 {_fmt_num(quality.get('below_threshold'))} 个")
    trend_line = _trend_line(brief.get("trend") or {})
    if trend_line:
        lines.append(f"- {trend_line}")
    lines.append("")
    lines.append("## 队列")
    lines.append("")
    lines.append(
        f"- 排队 {_fmt_num(queue.get('pending'))} / 渲染中 {_fmt_num(queue.get('rendering'))} / "
        f"停滞 {_fmt_num(queue.get('stalled'))}"
    )
    lines.append("")
    lines.append("## 上架与采集")
    lines.append("")
    lines.append(
        f"- 冻结 {_fmt_num(release.get('frozen'))} / 待审超 24h {_fmt_num(release.get('stale_frozen'))} / "
        f"未知 {_fmt_num(release.get('unknown'))} / 拒绝 {_fmt_num(release.get('rejected'))}"
    )
    lines.append(
        f"- 采集运行 {_fmt_num(collection.get('running'))} / 失败 {_fmt_num(collection.get('failed'))} / "
        f"租约过期 {_fmt_num(collection.get('stalled'))}"
    )
    lines.append("")
    lines.append("## 数据缺口")
    lines.append("")
    lines.append(f"- 无货源图的 SKU：{_fmt_num(gaps.get('skus_without_source_images'))}")
    lines.append(f"- 完成但没有分数的任务：{_fmt_num(gaps.get('tasks_without_score'))}")
    lines.append("")
    lines.append(f"## 今日建议（{len(suggestions)}）")
    lines.append("")
    if not suggestions:
        lines.append("今天没有需要处理的事。")
        return "\n".join(lines) + "\n"

    for index, item in enumerate(suggestions, 1):
        label = SEVERITY_LABEL.get(str(item.get("severity")), str(item.get("severity")))
        lines.append(f"{index}. **[{label}] {item.get('title')}**")
        lines.append(f"   - {item.get('detail')}")
        action = item.get("action")
        if action:
            lines.append(f"   - 可自动执行：`{action.get('type')}`（{item.get('impact')}）")
        else:
            lines.append(f"   - 需人工处理：{item.get('impact')}")
    return "\n".join(lines) + "\n"
