"""Verify that concurrent local GPU work cannot enter the critical section together."""
from __future__ import annotations

import asyncio
import time

from app.services.gpu_lease import gpu_lease


async def main() -> None:
    inside = 0
    maximum_inside = 0
    entered: list[float] = []

    async def worker(name: str) -> None:
        nonlocal inside, maximum_inside
        async with gpu_lease(name, ttl_seconds=30):
            inside += 1
            maximum_inside = max(maximum_inside, inside)
            entered.append(time.monotonic())
            await asyncio.sleep(0.35)
            inside -= 1

    await asyncio.gather(worker("comfy-acceptance"), worker("llm-acceptance"))
    assert maximum_inside == 1, maximum_inside
    assert len(entered) == 2
    assert entered[1] - entered[0] >= 0.3
    print(
        "gpu lease acceptance passed:",
        {
            "maximum_inside": maximum_inside,
            "separation_seconds": round(entered[1] - entered[0], 3),
        },
    )


if __name__ == "__main__":
    asyncio.run(main())
