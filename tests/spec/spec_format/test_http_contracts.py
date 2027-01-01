"""HTTP contracts through request validation, middleware, and durable source storage."""

import asyncio
import json
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from spec2gds.spec.spec_format.archive import SpecPackage
from spec2gds.spec.spec_format.assistant import SpecChangeProposal
from spec2gds.spec.spec_format.actions import ActivityExecutionRecord
from spec2gds.spec.spec_format.assistant_integration import ASSISTANT_ACTIONS
from spec2gds.spec.spec_format.testing import write_test_package, bound_http_client
from spec2gds.spec.spec_format.v1_api import create_app
from spec2gds.spec.spec_format.ir import SpecRevision


@pytest.fixture
def client(tmp_path):
    with bound_http_client(create_app(spec_root=tmp_path)) as client:
        yield client


def create(client, tmp_path, name="source"):
    response = client.post("/documents/create", json={
        "path": str(tmp_path / f"{name}.spec"), "document_id": name, "title": name,
    })
    assert response.status_code == 200, response.text
    return response.json()


def transaction(client, snapshot, operations):
    return client.post("/transactions", params={"service_document_key": snapshot["owner_document_key"]}, json={
        "expected_source_revision_hash": snapshot["source_revision_hash"], "operations": operations,
    })


@pytest.mark.parametrize("path,body", [
    ("/documents/create", {}), ("/documents/open", {}),
    ("/transactions", {"operations": []}),
    ("/transactions", {"expected_source_revision_hash": "x", "operations": {}}),
])
def test_http_request_validation_has_serialized_errors_and_request_id(client, path, body):
    response = client.post(path, json=body, headers={"x-request-id": "contract-validation"})
    assert response.status_code == 422
    assert isinstance(response.json()["detail"], list)
    assert response.headers["x-request-id"] == "contract-validation"


def test_http_document_selection_canonical_alias_wins_and_unknown_key_is_rejected(client, tmp_path):
    first = create(client, tmp_path, "first")
    second = create(client, tmp_path, "second")
    response = client.get("/documents/snapshot", params={
        "service_document_key": first["owner_document_key"],
        "owner_document_key": second["owner_document_key"],
    })
    assert response.status_code == 200
    assert response.json()["document_id"] == "first"
    invalid = client.get("/documents/snapshot", params={"service_document_key": "missing"})
    assert invalid.status_code == 404
    assert "detail" in invalid.json()
    assert TestClient.request(client, "GET", "/documents/snapshot").status_code == 400


@pytest.mark.parametrize("invalid", [
    {"type": "unsupported_operation"},
    {"type": "create_entity", "kind": "component", "name": ""},
    {"type": "add_component_port", "component": {"document_id": "source", "entity_kind": "component", "entity_id": "missing"}, "port": {"name": "bad", "family": "unsupported"}},
])
def test_http_invalid_batch_is_atomic_on_disk_and_in_memory(client, tmp_path, invalid):
    before = create(client, tmp_path)
    path = tmp_path / "source.spec"
    source = path.read_bytes()
    response = transaction(client, before, [
        {"type": "create_entity", "kind": "component", "name": "must_not_persist"}, invalid,
    ])
    assert response.status_code == 422, response.text
    assert "detail" in response.json()
    assert path.read_bytes() == source
    current = client.get("/documents/snapshot").json()
    assert current["source_revision_hash"] == before["source_revision_hash"]
    assert current["components"] == []


def test_http_stale_writer_rejected_and_saved_port_survives_app_restart(client, tmp_path):
    before = create(client, tmp_path)
    response = transaction(client, before, [{"type": "create_entity", "kind": "component", "name": "counter"}])
    assert response.status_code == 200, response.text
    saved = response.json()["snapshot"]
    ref = saved["components"][0]["ref"]
    response = transaction(client, saved, [{
        "type": "add_component_port", "component": ref,
        "port": {"name": "count", "family": "wire", "direction": "out", "range": "7:0"},
    }])
    assert response.status_code == 200, response.text
    final = response.json()["snapshot"]
    source = (tmp_path / "source.spec").read_bytes()
    stale = transaction(client, before, [{"type": "create_entity", "kind": "component", "name": "stale"}])
    assert stale.status_code == 409
    assert (tmp_path / "source.spec").read_bytes() == source
    with TestClient(create_app()) as reopened:
        result = reopened.post("/documents/open", json={"path": str(tmp_path / "source.spec")})
        assert result.status_code == 200
        snapshot = result.json()
        assert snapshot["source_revision_hash"] == final["source_revision_hash"]
        assert snapshot["components"][0]["ports"][0]["name"] == "count"


@pytest.mark.parametrize("name", ["missing.spec", "malformed.spec"])
def test_http_failed_open_preserves_active_document(client, tmp_path, name):
    before = create(client, tmp_path)
    (tmp_path / "malformed.spec").write_bytes(b"invalid archive")
    response = client.post("/documents/open", json={"path": str(tmp_path / name)})
    assert response.status_code == 422
    assert isinstance(response.json()["detail"], str)
    assert client.get("/documents/snapshot").json()["source_revision_hash"] == before["source_revision_hash"]


def test_http_existing_destination_is_not_overwritten(client, tmp_path):
    create(client, tmp_path)
    path = tmp_path / "source.spec"
    source = path.read_bytes()
    response = client.post("/documents/create", json={"path": str(path), "document_id": "replacement"})
    assert response.status_code == 422
    assert path.read_bytes() == source


def test_http_proposal_preview_replay_and_conflicting_replay_preserve_source(client, tmp_path):
    path = tmp_path / "proposal.spec"
    write_test_package(path)
    opened = client.post("/documents/open", json={"path": str(path)}).json()
    target = next(item["ref"] for item in opened["components"] if item["ref"]["entity_id"] == "component_leaf")
    proposal = SpecChangeProposal(
        proposal_id="http_description", document_id=opened["document_id"], target=target,
        base_source_revision_hash=opened["source_revision_hash"], title="Describe leaf",
        summary="Clarify behaviour", rationale="Public HTTP contract", assumptions=[],
        operations=[{"operation_id": "describe", "type": "set_entity_metadata", "entity": target, "description": "Durable HTTP description"}],
    ).model_dump(mode="json")
    before = path.read_bytes()
    preview = client.post(ASSISTANT_ACTIONS["preview_proposal"]["path"], json=proposal)
    assert preview.status_code == 200
    assert preview.json()["status"] == "valid"
    assert path.read_bytes() == before
    first = client.post(ASSISTANT_ACTIONS["submit_proposal"]["path"], json=proposal)
    assert first.status_code == 200, first.text
    assert not first.json()["idempotent_replay"]
    saved = path.read_bytes()
    replay = client.post(ASSISTANT_ACTIONS["submit_proposal"]["path"], json=proposal)
    assert replay.status_code == 200
    assert replay.json()["idempotent_replay"]
    assert path.read_bytes() == saved
    proposal["operations"][0]["description"] = "Conflicting replay"
    conflict = client.post(ASSISTANT_ACTIONS["submit_proposal"]["path"], json=proposal)
    assert conflict.status_code == 409
    assert path.read_bytes() == saved


def test_http_sdk_snapshot_handoff_is_immutable_after_a_later_spec_edit(client, tmp_path):
    from testplan_service.api.app import create_app as planner_app

    from spec2gds.spec.activities import ActivitySnapshot
    from spec2gds.spec.spec_format.ir import SpecRevision
    from spec2gds.spec.spec_format.models import EntityRef

    opened = create(client, tmp_path)
    saved = transaction(client, opened, [{"type": "create_entity", "kind": "component", "name": "snapshot_core"}]).json()["snapshot"]
    target = EntityRef.model_validate(saved["components"][0]["ref"])
    exported = ActivitySnapshot.create(SpecRevision.load(tmp_path / "source.spec"), target)
    with TestClient(planner_app(storage_dir=tmp_path / "planner")) as planner:
        imported = planner.post("/api/verification/v1/source-imports", content=exported.to_bytes())
        assert imported.status_code == 201, imported.text
        snapshot_id = imported.json()["snapshot_id"]
        plan = planner.post("/api/verification/v1/plans", json={
            "name": "Imported Spec source", "snapshot_id": snapshot_id, "root_scope_id": target.entity_id,
        })
        assert plan.status_code == 201, plan.text
        plan_id = plan.json()["id"]
        before = planner.get(f"/api/verification/v1/plans/{plan_id}").json()
        change = transaction(client, saved, [{"type": "set_entity_metadata", "entity": target.model_dump(mode="json"), "description": "Later Spec change"}])
        assert change.status_code == 200
        assert change.json()["snapshot"]["source_revision_hash"] != saved["source_revision_hash"]
        assert planner.get(f"/api/verification/v1/plans/{plan_id}").json() == before
    with TestClient(planner_app(storage_dir=tmp_path / "planner")) as restarted:
        assert restarted.get(f"/api/verification/v1/plans/{plan_id}").json() == before


def test_explicit_creation_retries_preserve_path_and_reject_existing_destination(client, tmp_path):
    active = create(client, tmp_path, "active")
    source = (tmp_path / "active.spec").read_bytes()
    rejected = client.post("/documents/create", json={
        "path": str(tmp_path / "active.spec"), "title": "Replacement", "request_id": "replace-existing",
    })
    assert rejected.status_code == 422
    assert (tmp_path / "active.spec").read_bytes() == source
    assert client.get("/documents/snapshot").json()["document_id"] == active["document_id"]
    target = tmp_path / "chosen.spec"
    request = {"path": str(target), "title": "A different display name", "request_id": "exact-path"}
    first = client.post("/documents/create", json=request)
    assert first.status_code == 200, first.text
    assert first.json()["source_path"] == str(target)
    saved = target.read_bytes()
    retry = client.post("/documents/create", json=request)
    assert retry.status_code == 200
    assert retry.json()["document_id"] == first.json()["document_id"]
    assert target.read_bytes() == saved
    assert not (tmp_path / "a-different-display-name.spec").exists()


def test_document_view_includes_current_jobs_for_its_bound_spec(client, tmp_path, monkeypatch):
    first = create(client, tmp_path, "first")
    saved = transaction(client, first, [{"type": "create_entity", "kind": "component", "name": "leaf"}]).json()["snapshot"]
    second = create(client, tmp_path, "second")
    current = ActivityExecutionRecord(
        execution_id="current-job", activity_id="test.controlled", activity_version="1.0.0",
        snapshot_id="enqueued", source_revision_hash=saved["source_revision_hash"],
        target=saved["components"][0]["ref"], status="running", created_at="2026-10-10T00:00:00Z",
    )
    monkeypatch.setattr(client.app.state.activity_jobs, "list_for_package",
                        lambda path: (current,) if str(path) == str(tmp_path / "first.spec") else ())
    query = {"service_document_key": first["owner_document_key"]}
    view = client.get("/documents/view", params=query).json()["activity"]["executions"]
    assert len(view) == 1
    assert view[0]["execution_id"] == "current-job"
    assert view[0]["status"] == "running"
    assert view[0]["execution_type"] == "activity"
    assert client.get("/executions", params=query).json()["executions"] == view
    other = client.get("/documents/view", params={"service_document_key": second["owner_document_key"]})
    assert other.json()["activity"]["executions"] == []
    monkeypatch.setattr(client.app.state.activity_jobs, "get", lambda identifier: SimpleNamespace(
        package_path=str(tmp_path / "first.spec"), record=current,
    ) if identifier == current.execution_id else None)
    cancelled = []
    def cancel(identifier):
        cancelled.append(identifier)
        return current.model_copy(update={"cancel_requested": True})
    monkeypatch.setattr(client.app.state.activity_jobs, "cancel", cancel)
    assert client.get("/executions/current-job", params=query).json()["status"] == "running"
    foreign = {"service_document_key": second["owner_document_key"]}
    assert client.get("/executions/current-job", params=foreign).status_code == 404
    assert client.post("/executions/current-job/cancel", params=foreign).status_code == 404
    assert cancelled == []
    assert client.post("/executions/current-job/cancel", params=query).json()["cancel_requested"] is True
    assert cancelled == ["current-job"]
    monkeypatch.setattr(client.app.state.activity_jobs, "events_after", lambda observed, timeout: [
        {"sequence": 1, "execution": current.model_dump(mode="json")},
    ])
    endpoint = next(route.endpoint for route in client.app.routes if getattr(route, "name", "") == "activity_events")
    async def first_event():
        response = await endpoint(owner_document_key=first["owner_document_key"])
        message = await anext(response.body_iterator)
        await response.body_iterator.aclose()
        return message
    event = asyncio.run(first_event())
    assert json.loads(event.split("data: ", 1)[1]) == view[0]


def test_circuit_child_design_launch_uses_bound_revision_and_access(client, tmp_path, monkeypatch):
    launches = {}
    monkeypatch.setattr("spec2gds.spec.spec_format.v1_api.publish_circuit_document",
        lambda document, **_: SimpleNamespace(document_id=document["document_id"], editor_url="/", reused_session=False))
    monkeypatch.setattr("spec2gds.spec.spec_format.v1_api.register_circuit_source_binding",
        lambda document_id, binding, *, token, **_: launches.update({document_id: (binding, token)}))
    initial = create(client, tmp_path)
    created = transaction(client, initial, [
        {"type": "create_entity", "kind": "component", "name": "Composite", "entity_id": "composite"},
        {"type": "create_entity", "kind": "component", "name": "Leaf", "entity_id": "leaf"},
        {"type": "create_entity", "kind": "design", "name": "Parent", "entity_id": "parent"},
        {"type": "create_entity", "kind": "design", "name": "Child", "entity_id": "child", "entry_design": False},
    ])
    assert created.is_success, created.text
    snapshot = created.json()["snapshot"]
    components = {item["ref"]["entity_id"]: item["vlnv"] for item in snapshot["components"]}
    composed = transaction(client, snapshot, [
        {"type": "set_internal_design", "component": "component:composite", "internal_design": "design:child"},
        *({"type": "upsert_instance", "design": "design:parent",
           "instance": {"name": f"u_{key}", "component_vlnv": components[key]}} for key in ("composite", "leaf")),
    ])
    assert composed.is_success, composed.text
    snapshot = composed.json()["snapshot"]
    path = "/circuit-designer/source/child-design"

    def launch(api):
        answer = api.post("/circuit-designer/launch", params={"owner_document_key": snapshot["owner_document_key"]},
                          json={"entity_kind": "design", "entity_id": "parent"})
        assert answer.is_success, answer.text
        return launches[answer.json()["document_id"]]

    def open_child(token, instance_id="u_composite", revision=None):
        return client.post(path, headers={"Authorization": f"Bearer {token}"},
            json={"instance_id": instance_id, "base_source_revision_hash": revision or snapshot["source_revision_hash"]})

    binding, token = launch(client)
    assert binding["writable"]
    assert open_child(token, revision="stale").status_code == 409
    leaf = open_child(token, "u_leaf")
    assert leaf.is_success, leaf.text
    leaf_binding, _ = launches[leaf.json()["document_id"]]
    assert leaf_binding["source_entity"]["entity_id"] == "leaf"
    assert leaf_binding["source_entity"]["entity_kind"] == "component"
    assert "editable_design_id" not in leaf_binding
    assert "create-internal-design" in leaf_binding["capabilities"]
    assert open_child(token, "unknown").status_code == 404
    assert open_child("invalid").status_code == 403
    child = open_child(token)
    assert child.is_success, child.text
    child_binding, _ = launches[child.json()["document_id"]]
    assert child_binding["editable_design_id"] == "child"
    assert child_binding["writable"]

    _, read_only_token = launch(TestClient(client.app))
    read_only = open_child(read_only_token)
    assert read_only.is_success, read_only.text
    assert not launches[read_only.json()["document_id"]][0]["writable"]
    read_only_leaf = open_child(read_only_token, "u_leaf")
    assert read_only_leaf.is_success, read_only_leaf.text
    assert not launches[read_only_leaf.json()["document_id"]][0]["capabilities"]
    assert client.get("/documents/snapshot", params={"owner_document_key": snapshot["owner_document_key"]}).json()["source_revision_hash"] == snapshot["source_revision_hash"]


    def implementation(parent_token, instance_id, revision):
        return client.post("/circuit-designer/source/instance-implementation",
            headers={"Authorization": f"Bearer {parent_token}"},
            json={"instance_id": instance_id, "base_source_revision_hash": revision})

    revision = snapshot["source_revision_hash"]
    assert implementation(token, "u_composite", revision).json()["kind"] == "internal_design"
    assert implementation(token, "u_leaf", revision).json()["kind"] == "unimplemented"
    assert implementation(read_only_token, "u_leaf", revision).json()["can_edit"] is False
    assert implementation(token, "u_leaf", "stale").status_code == 409

    def save(component_token, request_id, content, base=revision):
        response = client.post("/circuit-designer/source/systemverilog",
            headers={"Authorization": f"Bearer {component_token}"},
            json={"request_id": request_id, "content": content, "base_source_revision_hash": base})
        assert response.is_success, response.text
        return response.json()

    leaf_token = launches[leaf.json()["document_id"]][1]
    assert save(launches[read_only_leaf.json()["document_id"]][1], "readonly", "")["diagnostics"][0]["code"] == "source_read_only"
    assert save(launches[child.json()["document_id"]][1], "design", "")["diagnostics"][0]["code"] == "replacement_confirmation_required"
    composite = client.post("/circuit-designer/launch",
        params={"owner_document_key": snapshot["owner_document_key"]},
        json={"entity_kind": "component", "entity_id": "composite"})
    assert composite.is_success, composite.text
    composite_token = launches[composite.json()["document_id"]][1]
    assert save(composite_token, "composite", "")["diagnostics"][0]["code"] == "replacement_confirmation_required"
    assert save(leaf_token, "stale", "", "stale")["diagnostics"][0]["code"] == "source_revision_conflict"
    for index, text in enumerate(("module extra; endmodule", "`include \"elsewhere.sv\"", "é" * (128 * 1024 + 1))):
        assert save(leaf_token, f"invalid-{index}", text)["diagnostics"][0]["code"] == "source_sync_rejected"
    assert SpecRevision.from_package(SpecPackage.load(tmp_path / "source.spec")).source_revision_hash == revision

    first = save(leaf_token, "create", "")
    assert first["accepted"]
    assert first["section"]["content"] == ""
    assert save(leaf_token, "create", "") == first
    assert save(leaf_token, "create", "// changed")["diagnostics"][0]["code"] == "request_id_reused"
    saved = save(leaf_token, "edit", "// preserved\r\n", first["source_revision_hash"])
    assert saved["accepted"]
    assert saved["section"] == {"section_id": first["section"]["section_id"], "content": "// preserved\n"}
    _, latest_parent_token = launch(client)
    opened = implementation(latest_parent_token, "u_leaf", saved["source_revision_hash"]).json()
    assert opened["component_id"] == "leaf"
    assert opened["kind"] == "systemverilog"
    assert opened["section"] == saved["section"]


def test_fsm_creation_saves_draft_ports_and_graph_atomically(client, tmp_path, monkeypatch):
    projection, tokens = {}, []

    def publish(document, **_):
        projection.update(document)
        return SimpleNamespace(document_id=document["document_id"], editor_url="/", reused_session=False)

    monkeypatch.setattr("spec2gds.spec.spec_format.v1_api.publish_circuit_document", publish)
    monkeypatch.setattr("spec2gds.spec.spec_format.v1_api.register_circuit_source_binding",
                        lambda *_, token, **__: tokens.append(token))
    initial = create(client, tmp_path)
    created = transaction(client, initial, [
        {"type": "create_entity", "kind": "component", "name": "Control", "entity_id": "control"},
    ])
    assert created.is_success, created.text
    snapshot = created.json()["snapshot"]
    launch = client.post("/circuit-designer/launch", params={"owner_document_key": snapshot["owner_document_key"]},
                         json={"entity_kind": "component", "entity_id": "control"})
    assert launch.is_success, launch.text
    assert "create-fsm" in launch.json()["source_binding"]["capabilities"]
    assert projection["fsm_interface"]["ports"] == []

    path = tmp_path / "source.spec"
    original = path.read_bytes()
    graph = {"version": 1, "clock": "clk", "reset": "rst_n", "reset_state": "idle",
             "reset_active": 0, "reset_mode": "sync", "defaults": {"status": "0"},
             "states": {"idle": {"name": "Idle", "transitions": []}}}
    ports = [{"id": "clk", "direction": "in", "width": 1}, {"id": "rst_n", "direction": "in", "width": 1},
             {"id": "status", "direction": "out", "width": 2}]
    points = {"idle": {"x": 32, "y": 48}}

    def submit(request_id, *, draft_ports=ports, draft_graph=graph, action="commit"):
        response = client.post(f"/circuit-designer/source/{action}", headers={"Authorization": f"Bearer {tokens[0]}"}, json={
            "request_id": request_id, "base_source_revision_hash": snapshot["source_revision_hash"],
            "candidate_document": {**projection, "fsm": {"graph": draft_graph, "points": points, "new_ports": draft_ports}},
        })
        assert response.is_success, response.text
        return response.json()

    invalid = submit("missing_reset", draft_ports=[ports[0], ports[2]])
    assert not invalid["accepted"]
    assert any(item["path"] == "/reset" for item in invalid["diagnostics"])
    duplicate = submit("duplicate_port", draft_ports=[*ports, ports[0]])
    assert not duplicate["accepted"]
    assert duplicate["diagnostics"][0]["path"] == "/new_ports"
    assert "already has a port" in duplicate["diagnostics"][0]["message"]
    assert submit("preview_fsm", action="preview")["accepted"]
    assert path.read_bytes() == original

    saved = submit("save_fsm")
    assert saved["accepted"]
    assert saved["document"]["fsm"] == {"graph": graph, "points": points}
    assert saved["document"]["fsm_interface"]["ports"] == ports
    persisted = path.read_bytes()
    assert submit("save_fsm") == saved
    stale = submit("stale_fsm")
    assert not stale["accepted"]
    assert stale["diagnostics"][0]["code"] == "source_revision_conflict"
    assert path.read_bytes() == persisted
    revision = SpecRevision.from_package(SpecPackage.from_bytes(persisted))
    assert [port.name for port in revision.components[0].ports] == ["clk", "rst_n", "status"]
    assert revision.fsm("control").model_dump(mode="json") == graph
    rejected = client.post("/circuit-designer/source/systemverilog",
        headers={"Authorization": f"Bearer {tokens[0]}"},
        json={"request_id": "fsm_sv", "base_source_revision_hash": revision.source_revision_hash, "content": ""})
    assert rejected.is_success, rejected.text
    assert rejected.json()["diagnostics"][0]["code"] == "replacement_confirmation_required"
    assert path.read_bytes() == persisted


def test_shared_circuit_interface_requires_approval_before_atomic_save(client, tmp_path, monkeypatch):
    from spec2gds.spec.spec_format import v1_api

    path = tmp_path / "shared.spec"
    write_test_package(path)
    opened = client.post("/documents/open", json={"path": str(path)})
    assert opened.status_code == 200, opened.text
    published = []
    registrations = []

    def publish(document, **kwargs):
        published.append(document)
        return SimpleNamespace(document_id=document["document_id"], editor_url="http://127.0.0.1:6012", reused_session=False)

    monkeypatch.setattr(v1_api, "publish_circuit_document", publish)
    monkeypatch.setattr(v1_api, "register_circuit_source_binding", lambda *args, **kwargs: registrations.append(kwargs))
    launched = client.post("/circuit-designer/launch", json={
        "entity_kind": "design", "entity_id": "design_subsystem_internal",
    })
    assert launched.status_code == 200, launched.text
    candidate = published[0]
    for definition in candidate["components"]:
        if definition["label"] in {"leaf", "sink"}:
            assert definition["editable"]
            definition["terminals"].append({
                "id": "extra", "label": "extra", "width": 1,
                "direction": "output" if definition["label"] == "leaf" else "input",
            })
    candidate["design"]["nets"].append({
        "id": "extra_link", "label": "extra_link", "endpoints": [
            {"kind": "instance", "instance_id": name, "terminal_id": "extra"}
            for name in ("leaf0", "sink0")
        ],
    })
    request = {
        "request_id": "save_shared_interfaces",
        "base_source_revision_hash": launched.json()["source_binding"]["base_source_revision_hash"],
        "candidate_document": candidate,
    }
    headers = {"Authorization": f"Bearer {registrations[0]['token']}"}
    source = path.read_bytes()
    preview = client.post("/circuit-designer/source/preview", json=request, headers=headers).json()
    assert preview["accepted"], preview["diagnostics"]
    approval = preview["shared_interface_approval"]
    assert {item.rsplit(" › ", 1)[-1] for item in approval["affected_instances"]} == {"leaf0", "leaf1"}
    rejected = client.post("/circuit-designer/source/commit", json=request, headers=headers).json()
    assert rejected["diagnostics"][0]["code"] == "shared_interface_approval_required"
    assert path.read_bytes() == source
    request["shared_interface_approval"] = "sha256:unreviewed"
    rejected = client.post("/circuit-designer/source/commit", json=request, headers=headers).json()
    assert rejected["diagnostics"][0]["code"] == "shared_interface_approval_required"
    assert path.read_bytes() == source
    request["shared_interface_approval"] = approval["revision"]
    saved = client.post("/circuit-designer/source/commit", json=request, headers=headers).json()
    assert saved["accepted"], saved["diagnostics"]
    assert saved["document"]["design"]["nets"] == candidate["design"]["nets"]
    assert path.read_bytes() != source


def test_assistant_can_create_design_with_parameterized_boundary_ports():
    from spec2gds.spec.spec_format.assistant import preview_assistant_proposal
    from spec2gds.spec.spec_format.design_interfaces import resolve_ports

    revision = SpecRevision.from_package(SpecPackage.create("parameterized_design"))
    proposal = SpecChangeProposal(
        proposal_id="create_parameterized_design", document_id=revision.document_id,
        scope="document", base_source_revision_hash=revision.source_revision_hash,
        title="Create Design", summary="Add a parameterized boundary", rationale="Keep the declared default.",
        operations=[{
            "operation_id": "create_top", "type": "create_entity", "kind": "design", "name": "top",
            "design_interface": {
                "parameters": [{"name": "WIDTH", "value": "32", "rtl_type": "int unsigned"}],
                "ports": [{"name": "data", "direction": "in", "range": "WIDTH-1:0"}],
            },
        }],
    )
    preview = preview_assistant_proposal(revision, proposal)
    assert preview["status"] == "valid", preview["diagnostics"]
    design = preview["_revision"].entry_designs()[0]
    assert design.parameters[0].name == "WIDTH"
    assert design.parameters[0].value == "32"
    assert design.ports[0].range == "WIDTH-1:0"
    assert resolve_ports(design)["data"]["width"] == 32
    assert not revision.designs


def test_component_preview_interface_is_atomic_and_requires_shared_approval(client, tmp_path, monkeypatch):
    from spec2gds.spec.spec_format import v1_api

    path = tmp_path / "component.spec"
    write_test_package(path)
    assert client.post("/documents/open", json={"path": str(path)}).is_success
    published, registrations = [], []

    def publish(document, **kwargs):
        published.append(document)
        return SimpleNamespace(document_id=document["document_id"], editor_url="http://127.0.0.1:6012", reused_session=False)

    monkeypatch.setattr(v1_api, "publish_circuit_document", publish)
    monkeypatch.setattr(v1_api, "register_circuit_source_binding", lambda *args, **kwargs: registrations.append(kwargs))
    launch = client.post("/circuit-designer/launch", json={"entity_kind": "component", "entity_id": "component_leaf"})
    assert launch.is_success, launch.text
    binding = launch.json()["source_binding"]
    assert not binding["writable"]
    assert "component-interface" in binding["capabilities"]
    candidate = published[0]
    candidate["components"][0]["terminals"].append({
        "id": "extra", "label": "extra", "direction": "input", "width": 1, "category": "port",
    })
    request = {"request_id": "preview_port", "base_source_revision_hash": binding["base_source_revision_hash"],
               "candidate_document": candidate}
    headers = {"Authorization": f"Bearer {registrations[0]['token']}"}
    original = path.read_bytes()
    import copy
    invalid = copy.deepcopy(request)
    invalid["candidate_document"]["design"]["instances"][0]["label"] = "unauthorized"
    rejected = client.post("/circuit-designer/source/preview", json=invalid, headers=headers).json()
    assert not rejected["accepted"]
    assert path.read_bytes() == original
    preview = client.post("/circuit-designer/source/preview", json=request, headers=headers).json()
    assert preview["accepted"], preview["diagnostics"]
    assert path.read_bytes() == original
    approval = preview["shared_interface_approval"]["revision"]
    rejected = client.post("/circuit-designer/source/commit", json=request, headers=headers).json()
    assert not rejected["accepted"]
    request["shared_interface_approval"] = approval
    saved = client.post("/circuit-designer/source/commit", json=request, headers=headers).json()
    assert saved["accepted"], saved["diagnostics"]
    assert path.read_bytes() != original
    assert any(port["label"] == "extra" for port in saved["document"]["components"][0]["terminals"])
    assert any(port["name"] == "extra" for port in saved["binding"]["component_interface_ports"])
    renamed = saved["document"]
    next(port for port in renamed["components"][0]["terminals"] if port["label"] == "extra")["label"] = "renamed"
    request = {"request_id": "rename_port", "base_source_revision_hash": saved["source_revision_hash"],
               "candidate_document": renamed, "shared_interface_approval": approval}
    rejected = client.post("/circuit-designer/source/commit", json=request, headers=headers).json()
    assert rejected["diagnostics"][0]["code"] == "shared_interface_approval_required"
    request["shared_interface_approval"] = rejected["shared_interface_approval"]["revision"]
    committed = client.post("/circuit-designer/source/commit", json=request, headers=headers).json()
    assert committed["accepted"], committed["diagnostics"]
    assert any(port["label"] == "renamed" for port in committed["document"]["components"][0]["terminals"])
    request["request_id"] = "stale_rename"
    stale = client.post("/circuit-designer/source/commit", json=request, headers=headers).json()
    assert stale["diagnostics"][0]["code"] == "source_revision_conflict"
