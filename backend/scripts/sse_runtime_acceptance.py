"""Verify Redis-backed state invalidation reaches an authenticated SSE client."""

from __future__ import annotations

import asyncio
import json

import httpx

from auth_test_client import authenticate_test_editor
from workflow_acceptance import BASE_URL, require


async def read_event(lines, expected: str) -> dict:
    event_name = ""
    data_lines: list[str] = []
    async for line in lines:
        if line.startswith("event:"):
            event_name = line.split(":", 1)[1].strip()
        elif line.startswith("data:"):
            data_lines.append(line.split(":", 1)[1].strip())
        elif line == "":
            if event_name == expected and data_lines:
                return json.loads("\n".join(data_lines))
            event_name = ""
            data_lines = []
    raise RuntimeError(f"SSE stream ended before event {expected}")


async def scenario(token: str, task_id: str, title: str) -> None:
    headers = {"Authorization": f"Bearer {token}"}
    async with httpx.AsyncClient(
        base_url=BASE_URL,
        timeout=20.0,
        headers=headers,
    ) as stream_client, httpx.AsyncClient(
        base_url=BASE_URL,
        timeout=20.0,
        headers=headers,
    ) as mutation_client:
        async with stream_client.stream(
            "GET",
            "/api/events?clientId=sse-acceptance&view=matrix",
        ) as response:
            if response.status_code != 200:
                raise RuntimeError(f"SSE returned {response.status_code}")
            lines = response.aiter_lines()
            connected = await asyncio.wait_for(
                read_event(lines, "connected"),
                timeout=5,
            )
            if not connected.get("ok"):
                raise RuntimeError("SSE did not acknowledge the client")
            mutation = await mutation_client.patch(
                f"/api/tasks/{task_id}",
                json={"overlay_copy_title": title},
            )
            if mutation.status_code != 200:
                raise RuntimeError(
                    f"mutation returned {mutation.status_code}: {mutation.text[:300]}"
                )
            event = await asyncio.wait_for(
                read_event(lines, "state_invalidate"),
                timeout=8,
            )
            if event.get("skuIds") and event["skuIds"] != [event["skuIds"][0]]:
                raise RuntimeError(f"invalid invalidation payload: {event}")
            print(
                "sse runtime acceptance: "
                f"reason={event.get('reason')}, revision={event.get('revision')}"
            )


def main() -> int:
    cleanup_auth = None
    try:
        with httpx.Client(base_url=BASE_URL, timeout=20.0) as client:
            cleanup_auth = authenticate_test_editor(client)
            token = client.headers["Authorization"].removeprefix("Bearer ")
            state = require(
                client.get(
                    "/api/state?sku_limit=1&task_limit=1&minimal=true"
                ),
                200,
                "state for SSE acceptance",
            )
            task = state["tasks"][0]
            asyncio.run(
                scenario(
                    token,
                    str(task["id"]),
                    str(task["prompt_payload"].get("overlay_copy_title") or ""),
                )
            )
            return 0
    finally:
        if cleanup_auth:
            cleanup_auth()


if __name__ == "__main__":
    raise SystemExit(main())
