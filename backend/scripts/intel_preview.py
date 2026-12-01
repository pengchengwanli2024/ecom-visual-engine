"""Preview the operations brief from synthetic rows (no database required).

Usage:
    python scripts/intel_preview.py            # markdown
    python scripts/intel_preview.py --json     # raw brief payload
    python scripts/intel_preview.py --scenario clean

This exists so rules can be reviewed and demoed without a running PostgreSQL,
and so the numbers in a brief can be traced to a fixed, reproducible input.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.intel.advisor import build_suggestions  # noqa: E402
from app.intel.brief import render_markdown  # noqa: E402
from app.intel.collect import summarize  # noqa: E402
from app.intel.signals import build_snapshot, build_trend  # noqa: E402

NOW = datetime(2026, 12, 1, 9, 0, tzinfo=timezone.utc)
THRESHOLD = 7.5


def _task(task_id: str, sku_id: str, status: str, *, minutes_ago: int, score=None, feedback="", output="/media/x.png"):
    finish = NOW - timedelta(minutes=minutes_ago)
    return {
        "id": task_id,
        "sku_id": sku_id,
        "status": status,
        "qa_score": score,
        "qa_feedback": feedback,
        "output_url": output,
        "retry_count": 0,
        "created_at": finish - timedelta(minutes=1),
        "started_at": finish - timedelta(seconds=40),
        "heartbeat_at": finish - timedelta(seconds=30),
        "finished_at": finish,
    }


def scenario_busy() -> dict:
    tasks = [
        _task("t1", "sku_scarf", "COMPLETED", minutes_ago=20, score=8.6),
        _task("t2", "sku_scarf", "COMPLETED", minutes_ago=35, score=8.1),
        _task("t3", "sku_scarf", "FAILED", minutes_ago=50, score=7.48,
              feedback="顶部留白被帽子占据，top 留白高频边缘占比 15.7%"),
        _task("t4", "sku_scarf", "FAILED", minutes_ago=80, score=6.2,
              feedback="光影偏暗，构图裁切不当"),
        _task("t5", "sku_gloves", "COMPLETED", minutes_ago=15, score=9.0),
        _task("t6", "sku_gloves", "PENDING", minutes_ago=45, score=None, output=None),
    ]
    skus = [
        {"id": "sku_scarf", "sku_code": "SCARF-01", "product_name": "Merino 围巾",
         "source_images": ["/src/a.png"]},
        {"id": "sku_gloves", "sku_code": "GLOVE-02", "product_name": "羊毛手套",
         "source_images": []},
    ]
    releases = [
        {"id": "rel_1", "status": "FROZEN", "platform": "ozon", "store_ref": "shop-1",
         "attempts": 0, "created_at": NOW - timedelta(hours=30),
         "updated_at": NOW - timedelta(hours=30), "approved_at": None},
        {"id": "rel_2", "status": "UNKNOWN", "platform": "ozon", "store_ref": "shop-1",
         "attempts": 1, "created_at": NOW - timedelta(hours=3),
         "updated_at": NOW - timedelta(hours=2), "approved_at": NOW - timedelta(hours=3)},
    ]
    collections = [
        {"id": "col_1", "status": "RUNNING", "kind": "sales", "platform": "ozon",
         "lease_expires_at": NOW - timedelta(minutes=5), "heartbeat_at": NOW - timedelta(minutes=9),
         "created_at": NOW - timedelta(minutes=20)},
    ]
    return {"tasks": tasks, "skus": skus, "releases": releases, "collections": collections}


def scenario_clean() -> dict:
    return {
        "tasks": [
            _task("t1", "sku_a", "COMPLETED", minutes_ago=30, score=8.8),
            _task("t2", "sku_a", "COMPLETED", minutes_ago=60, score=8.2),
        ],
        "skus": [{"id": "sku_a", "sku_code": "A-1", "product_name": "围巾",
                  "source_images": ["/src/a.png"]}],
        "releases": [],
        "collections": [],
    }


SCENARIOS = {"busy": scenario_busy, "clean": scenario_clean}


def main() -> int:
    parser = argparse.ArgumentParser(description="preview the operations brief from synthetic rows")
    parser.add_argument("--scenario", choices=sorted(SCENARIOS), default="busy")
    parser.add_argument("--window-hours", type=int, default=24)
    parser.add_argument("--json", action="store_true", help="print the raw brief payload")
    args = parser.parse_args()

    rows = SCENARIOS[args.scenario]()
    snapshot = build_snapshot(
        tasks=rows["tasks"], skus=rows["skus"], releases=rows["releases"],
        collections=rows["collections"], now=NOW, threshold=THRESHOLD,
        window_hours=args.window_hours,
    )
    previous = build_snapshot(
        tasks=rows["tasks"], skus=rows["skus"], releases=rows["releases"],
        collections=rows["collections"], now=NOW - timedelta(hours=args.window_hours),
        threshold=THRESHOLD, window_hours=args.window_hours,
    )
    snapshot["trend"] = build_trend(snapshot, previous)
    snapshot["workspace_id"] = "workspace_preview"
    snapshot["suggestions"] = build_suggestions(
        tasks=rows["tasks"], skus=rows["skus"], releases=rows["releases"],
        collections=rows["collections"], now=NOW, threshold=THRESHOLD,
        window_hours=args.window_hours,
    )
    if args.json:
        print(json.dumps({"brief": snapshot, "summary": summarize(snapshot)},
                         ensure_ascii=False, indent=2))
    else:
        print(render_markdown(snapshot))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
