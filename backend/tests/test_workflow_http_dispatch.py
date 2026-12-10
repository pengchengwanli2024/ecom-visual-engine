import asyncio
from datetime import timedelta
from types import SimpleNamespace

import httpx

from app.workbench import node_exec
from app.models import WorkflowRun, utc_now
from app.workbench.http_dispatch import list_http_writes, record_http_write_not_applied
from app.workbench import workflow_runs
from app.workbench.workspaces import reset_workspace_context, set_workspace_context


def test_test_run_and_workflow_write_use_same_outbound_receipt(monkeypatch):
    sends = []
    request_id = "67956234-2716-4292-b6c6-567f85365301"
    reservations = []

    async def reserve(*, sku_id, node_id, run_id, method, url, retry_id):
        assert retry_id is None
        reservations.append((sku_id, node_id, run_id, method, url))
        return SimpleNamespace(id=request_id), len(reservations) == 1

    async def finalize(session, receipt_id, *, confirmed):
        assert session is database and receipt_id == request_id and not confirmed

    def receiver(request):
        sends.append(request.headers.get("Idempotency-Key"))
        raise httpx.ReadTimeout("lost simulated acknowledgement", request=request)

    real_client = httpx.AsyncClient
    monkeypatch.setattr(node_exec, "reserve_http_write", reserve)
    monkeypatch.setattr(node_exec, "finish_http_write", finalize)
    monkeypatch.setattr(node_exec, "assert_public_http_url", lambda url: url)
    monkeypatch.setattr(node_exec.httpx, "AsyncClient", lambda **params: real_client(
        transport=httpx.MockTransport(receiver), **params,
    ))
    database = object()
    body = {
        "skuId": "same-sku", "nodeId": "original-node", "nodeType": "httpNode",
        "nodeData": {"endpointUrl": "https://quote-receiver.test/send", "method": "POST"},
    }

    async def exercise():
        missing = await node_exec.run_canvas_node(body, session=database, workflow_run_id="run-one")
        duplicate = await node_exec.run_canvas_node({**body, "nodeId": "replacement-node"}, session=database)
        assert missing["outcome_uncertain"] and duplicate["outcome_uncertain"]
        assert missing["http_request_id"] == duplicate["http_request_id"] == request_id
        assert "待核对" in duplicate["summary"]

    asyncio.run(exercise())
    assert sends == [request_id]
    assert [row[:3] for row in reservations] == [
        ("same-sku", "original-node", "run-one"), ("same-sku", "replacement-node", None),
    ]


def test_pending_write_list_only_offers_review_to_an_independent_admin():
    recent = utc_now()
    receipt = SimpleNamespace(
        id="receipt", sku_id="sku", run_id="run", node_id="node", target_host="webhook.fixture",
        method="POST", actor_id="operator", started_at=recent - timedelta(minutes=1), returned_at=None,
    )

    class Session:
        async def execute(self, _query):
            return [(receipt, None)]

    async def inspect(user, role):
        tokens = set_workspace_context(user, "workspace", role)
        try:
            return (await list_http_writes(Session(), "sku"))[0]
        finally:
            reset_workspace_context(tokens)

    assert asyncio.run(inspect("reviewer", "admin"))["can_review"] is True
    assert asyncio.run(inspect("operator", "admin"))["can_review"] is False
    assert asyncio.run(inspect("reviewer", "editor"))["can_review"] is False
    receipt.started_at = recent
    waiting = asyncio.run(inspect("reviewer", "admin"))
    assert waiting["awaiting_response"] is True and waiting["can_review"] is False


def test_restore_pauses_only_unfinished_http_writes_and_retains_their_checkpoints():
    def snapshot(method, completed=False):
        node = {"id": "external", "type": "httpNode", "data": {"method": method}}
        outputs = {"external": {"status": 200}} if completed else {}
        return WorkflowRun(
            status="RUNNING", execution_json={"runner": "worker", "inputs": {"canvas": {"nodes": [node], "edges": []}}},
            checkpoint_json={"outputs": outputs, "dispatch_token": "dispatched"}, last_node_id="external",
            trace_json=[{"nodeId": "external", "status": "ok" if completed else "running"}],
        )

    interrupted = snapshot("PATCH")
    assert workflow_runs.pause_restored_http_writes(interrupted)
    assert interrupted.status == "FAILED"
    assert interrupted.checkpoint_json == {
        "outputs": {}, "uncertain_http_node_id": "external", "restore_http_review_required": ["external"],
    }
    assert interrupted.trace_json[0]["status"] == "error"
    assert not workflow_runs.pause_restored_http_writes(interrupted)
    assert not workflow_runs.pause_restored_http_writes(snapshot("GET"))
    assert not workflow_runs.pause_restored_http_writes(snapshot("POST", completed=True))


def test_independent_nonapplication_review_keeps_the_receipt_bound_to_the_original_checkpoint():
    receipt = SimpleNamespace(
        id="receipt", sku_id="sku", run_id="run", node_id="send", target_host="webhook.fixture",
        method="POST", actor_id="operator", started_at=utc_now() - timedelta(minutes=1), returned_at=None,
    )
    run = WorkflowRun(
        status="FAILED", execution_json={"runner": "worker"},
        checkpoint_json={"outputs": {"earlier": {"ok": True}}, "completed_node_ids": ["earlier"],
                         "uncertain_http_node_id": "send", "http_request_id": "receipt"},
    )

    class Session:
        def __init__(self):
            self.rows = iter([receipt, run, receipt])
            self.deleted = []
            self.audit = []

        async def scalar(self, _query):
            return next(self.rows)

        def add(self, item):
            self.audit.append(item)

        async def commit(self):
            pass

        async def delete(self, item):
            self.deleted.append(item)

    session = Session()
    tokens = set_workspace_context("reviewer", "workspace", "admin")
    try:
        asyncio.run(record_http_write_not_applied(session, "receipt", "receiver-proof", audit_target="/review"))
    finally:
        reset_workspace_context(tokens)
    assert session.deleted == []
    assert run.checkpoint_json == {
        "outputs": {"earlier": {"ok": True}}, "completed_node_ids": ["earlier"],
        "http_retry": {"request_id": "receipt", "node_id": "send"},
    }
    assert session.audit[0].metadata_json["evidence_reference"] == "receiver-proof"


def test_restore_holds_a_previously_reviewed_retry_even_if_the_original_run_is_already_terminal():
    run = WorkflowRun(
        status="FAILED", last_node_id="external",
        execution_json={"runner": "worker", "inputs": {"canvas": {
            "nodes": [{"id": "external", "type": "httpNode", "data": {"method": "POST"}}], "edges": [],
        }}},
        checkpoint_json={"outputs": {}, "http_retry": {"node_id": "external", "request_id": "receipt"}},
    )

    assert workflow_runs.pause_restored_http_writes(run)
    assert run.checkpoint_json["restore_http_review_required"] == ["external"]
    assert not workflow_runs.pause_restored_http_writes(run)
