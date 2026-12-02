"""Entry point that runs the hub with the shared EcomFlow memory bridge.

The hub's own `app.py` belongs to another workstream; this wrapper imports it and
patches the two memory functions in its module namespace before uvicorn serves.
Start with `uvicorn hub_main:app` (see inkling-hub.service).
"""
from __future__ import annotations

import logging

import app as hub
from ecomflow_bridge import install

logger = logging.getLogger("hub_bridge")

_STATUS = install(hub.__dict__)
if _STATUS.get("installed"):
    logger.warning("shared memory bridge active: %s", _STATUS)
else:
    logger.warning("shared memory bridge inactive: %s", _STATUS)

# Re-export the FastAPI app so `hub_main:app` behaves exactly like `app:app`.
app = hub.app
