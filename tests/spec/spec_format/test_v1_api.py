"""V1.4 API/editor acceptance checks for the current deterministic format."""

import inspect
import io
import json
import os
import tempfile
import time
import zipfile
from pathlib import Path

import fastapi
import pytest

from scripts.spec2gds_spec import main as package_cli
from spec2gds.spec.spec_format.assistant import SpecChangeProposal
from spec2gds.spec.spec_format.ir import SpecRevision
from spec2gds.spec.spec_format.models import EntityRef
from spec2gds.spec.spec_format.testing import (
    build_test_package,
    direct_api_endpoints,
    write_test_package,
)
from spec2gds.spec.spec_format.v1_api import (
    ActivityExecutionRequest,
    AssistantDocumentLaunchRequest,
    AssistantLaunchRequest,
    CircuitLaunchRequest,
    CircuitSourceSyncRequest,
    CreateDirectoryRequest,
    CreateDocumentRequest,
    OpenDocumentRequest,
    TransactionRequest,
    create_app,
)


def _endpoints() -> dict[str, object]:
    app = create_app()
    return direct_api_endpoints(app)


def test_component_deletion_reports_remaining_dependencies(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("SPEC_EDITOR_STATE_ROOT", str(tmp_path / "state"))
    api = direct_api_endpoints(create_app(spec_root=tmp_path))
    path = tmp_path / "deletion.spec"
    snapshot = api["create_document"](CreateDocumentRequest(path=str(path)))

    def edit(base, *operations):
        return api["transaction"](TransactionRequest(
            expected_source_revision_hash=base["source_revision_hash"], operations=list(operations),
        ))["snapshot"]

    created = edit(snapshot, {"type": "create_entity", "kind": "component", "name": "Buffer"},
                   {"type": "create_entity", "kind": "design", "name": "Stale System"})
    component, design = created["components"][0], created["designs"][0]["ref"]
    ref = component["ref"]
    linked = edit(created,
                  {"type": "upsert_instance", "design": design, "instance": {"name": "u0", "component_vlnv": component["vlnv"]}},
                  {"type": "create_internal_design", "component": ref, "design_id": "impl", "name": "Implementation"},
                  {"type": "upsert_narrative_block", "block": {"block_id": "integration_note", "type": "paragraph",
                      "text": "Integration note", "inlines": [{"type": "link", "text": "Buffer", "entity_ref": ref}]}})
    delete = {"type": "delete_document", "ref": ref}
    before = path.read_bytes()
    with pytest.raises(fastapi.HTTPException) as blocked:
        edit(linked, delete)
    assert blocked.value.status_code == 422
    assert blocked.value.detail["diagnostics"] == [
        'Cannot delete Component. Instance "u0" in Design "Stale System" uses it.',
        'Cannot delete Component. Spec narrative block "Integration note" (integration_note) refers to it.',
    ]
    assert path.read_bytes() == before

    deleted = edit(linked, delete,
                   {"type": "delete_instance", "design": design, "instance_name": "u0"},
                   {"type": "delete_narrative_block", "block_id": "integration_note"})
    assert deleted["components"] == []
    assert [item["ref"] for item in deleted["designs"]] == [design]
    assert deleted["component_compositions"] == []


def test_delete_component_removes_owned_internal_design_unless_externally_used(tmp_path, monkeypatch) -> None:
    from spec2gds.spec.spec_format.circuit_layouts import (
        DesignCircuitLayoutV1,
        layout_path,
        upsert_design_layout,
    )
    from spec2gds.spec.spec_format.circuit_timings import (
        DesignCircuitTimingV1,
        timing_path,
        upsert_design_timing,
    )
    from spec2gds.spec.spec_format.sections import SECTION_INDEX_PATH

    monkeypatch.setenv("SPEC_EDITOR_STATE_ROOT", str(tmp_path / "state"))
    api = direct_api_endpoints(create_app(spec_root=tmp_path))
    path = tmp_path / "delete-composite.spec"
    snapshot = api["create_document"](CreateDocumentRequest(path=str(path)))

    def edit(base, *operations):
        return api["transaction"](TransactionRequest(
            expected_source_revision_hash=base["source_revision_hash"], operations=list(operations),
        ))["snapshot"]

    wire = {"name": "clk", "family": "wire", "direction": "in"}
    created = edit(snapshot,
                   {"type": "create_entity", "kind": "component", "name": "Leaf"},
                   {"type": "create_entity", "kind": "component", "name": "Parent"},
                   {"type": "create_entity", "kind": "component", "name": "Outer"})
    leaf, parent, outer = created["components"]
    saved = edit(created,
                 {"type": "add_component_port", "component": leaf["ref"], "port": wire},
                 {"type": "add_component_port", "component": parent["ref"], "port": wire},
                 {"type": "upsert_entity_section", "parent": parent["ref"], "section_type": "sv",
                  "payload": {"content": "// Reference implementation"}},
                 {"type": "create_internal_design", "component": parent["ref"], "design_id": "parent_impl",
                  "name": "Parent internal Design", "sv_disposition": "retain_reference"},
                 {"type": "create_internal_design", "component": outer["ref"], "design_id": "outer_impl",
                  "name": "Outer internal Design"})
    parent_impl = next(item["ref"] for item in saved["designs"] if item["ref"]["entity_id"] == "parent_impl")
    outer_impl = next(item["ref"] for item in saved["designs"] if item["ref"]["entity_id"] == "outer_impl")
    saved = edit(saved,
                 {"type": "upsert_instance", "design": parent_impl,
                  "instance": {"name": "u_leaf", "component_vlnv": leaf["vlnv"]}},
                 {"type": "upsert_connection", "design": parent_impl,
                  "connection": {"name": "net_clk", "kind": "ad_hoc",
                                 "port_endpoints": [{"instance_name": "u_leaf", "port_name": "clk"}],
                                 "external_ports": [{"port_name": "clk"}]}},
                 {"type": "upsert_instance", "design": outer_impl,
                  "instance": {"name": "u_parent", "component_vlnv": parent["vlnv"]}})

    parent_impl_ref = EntityRef.model_validate(parent_impl)
    package = SpecRevision.load(path).to_package()
    upsert_design_layout(package, DesignCircuitLayoutV1(design=parent_impl_ref))
    upsert_design_timing(package, DesignCircuitTimingV1(design=parent_impl_ref))
    package.save(path)
    seeded = api["open_document"](OpenDocumentRequest(path=str(path)))

    # Parent cannot be deleted while an external design (Outer internal Design) uses it,
    # and the diagnostic must not blame Parent's own internal Design.
    before = path.read_bytes()
    with pytest.raises(fastapi.HTTPException) as blocked_parent:
        edit(seeded, {"type": "delete_document", "ref": parent["ref"]})
    assert blocked_parent.value.status_code == 422
    assert blocked_parent.value.detail["diagnostics"] == [
        'Cannot delete Component. Instance "u_parent" in Design "Outer internal Design" uses it.',
    ]
    assert path.read_bytes() == before

    # Leaf cannot be deleted while Parent's internal Design uses it (external to Leaf).
    with pytest.raises(fastapi.HTTPException) as blocked_leaf:
        edit(seeded, {"type": "delete_document", "ref": leaf["ref"]})
    assert blocked_leaf.value.status_code == 422
    assert blocked_leaf.value.detail["diagnostics"] == [
        'Cannot delete Component. Instance "u_leaf" in Design "Parent internal Design" uses it.',
    ]

    # Deleting Outer succeeds without deleting Outer's internal Design first, removing Outer and outer_impl
    # while leaving Parent and Leaf intact.
    after_outer = edit(seeded, {"type": "delete_document", "ref": outer["ref"]})
    assert {item["ref"]["entity_id"] for item in after_outer["components"]} == {leaf["ref"]["entity_id"], parent["ref"]["entity_id"]}
    assert [item["ref"]["entity_id"] for item in after_outer["designs"]] == ["parent_impl"]

    # Deleting Parent now succeeds directly, removing Parent, its reference SV, parent_impl, and its annotations.
    after_parent = edit(after_outer, {"type": "delete_document", "ref": parent["ref"]})
    assert [item["ref"] for item in after_parent["components"]] == [leaf["ref"]]
    assert after_parent["designs"] == []
    assert after_parent["component_compositions"] == []
    assert after_parent["entity_sections"] == []
    reopened = SpecRevision.load(path).to_package()
    assert {layout_path("parent_impl"), timing_path("parent_impl"), SECTION_INDEX_PATH}.isdisjoint(reopened.files)

    # Deleting Leaf now succeeds too.
    after_leaf = edit(after_parent, {"type": "delete_document", "ref": leaf["ref"]})
    assert after_leaf["components"] == []

    # Narrative links to the owned internal Design still block deletion cleanly until removed.
    noted = edit(after_leaf, {"type": "create_entity", "kind": "component", "name": "Noted"})
    noted_comp = noted["components"][0]["ref"]
    noted = edit(noted, {"type": "create_internal_design", "component": noted_comp, "design_id": "noted_impl", "name": "Noted impl"})
    noted_impl = noted["designs"][0]["ref"]
    noted = edit(noted, {"type": "upsert_narrative_block", "block": {
        "block_id": "impl_note", "type": "paragraph", "text": "Internal design note",
        "inlines": [{"type": "link", "text": "Noted impl", "entity_ref": noted_impl}],
    }})
    with pytest.raises(fastapi.HTTPException) as blocked_note:
        edit(noted, {"type": "delete_document", "ref": noted_comp})
    assert blocked_note.value.status_code == 422
    assert blocked_note.value.detail["diagnostics"] == [
        'Cannot delete Component. Spec narrative block "Internal design note" (impl_note) refers to it.',
    ]
    cleared_note = edit(noted, {"type": "delete_document", "ref": noted_comp},
                        {"type": "delete_narrative_block", "block_id": "impl_note"})
    assert cleared_note["components"] == []
    assert cleared_note["designs"] == []

    # Deleting both a Component and its internal Design in the same transaction, or detaching first, also works.
    pair = edit(cleared_note,
                {"type": "create_entity", "kind": "component", "name": "Temp"},
                {"type": "create_entity", "kind": "component", "name": "Detached"})
    temp_comp, detached_comp = pair["components"]
    pair = edit(pair,
                {"type": "create_internal_design", "component": temp_comp["ref"], "design_id": "temp_impl", "name": "Temp impl"},
                {"type": "create_internal_design", "component": detached_comp["ref"], "design_id": "detached_impl", "name": "Detached impl"})
    temp_impl = next(item["ref"] for item in pair["designs"] if item["ref"]["entity_id"] == "temp_impl")
    final = edit(pair,
                 {"type": "delete_document", "ref": temp_comp["ref"]},
                 {"type": "delete_document", "ref": temp_impl},
                 {"type": "clear_internal_design", "component": detached_comp["ref"]},
                 {"type": "delete_document", "ref": detached_comp["ref"]})
    assert final["components"] == []
    assert [item["ref"]["entity_id"] for item in final["designs"]] == ["detached_impl"]


@pytest.mark.parametrize("internal", [True, False], ids=["internal", "entry"])
def test_delete_design_clears_manifest_links_and_design_annotations(tmp_path, monkeypatch, internal) -> None:
    from spec2gds.spec.spec_format.circuit_layouts import DesignCircuitLayoutV1, layout_path, upsert_design_layout
    from spec2gds.spec.spec_format.circuit_timings import DesignCircuitTimingV1, timing_path, upsert_design_timing
    from spec2gds.spec.spec_format.design_interfaces import FEATURE, interface_path

    monkeypatch.setenv("SPEC_EDITOR_STATE_ROOT", str(tmp_path / "state"))
    api = direct_api_endpoints(create_app(spec_root=tmp_path))
    path = tmp_path / "delete-design.spec"
    snapshot = api["create_document"](CreateDocumentRequest(path=str(path)))

    def edit(base, *operations):
        return api["transaction"](TransactionRequest(
            expected_source_revision_hash=base["source_revision_hash"], operations=list(operations),
        ))["snapshot"]

    wire = {"name": "clk", "family": "wire", "direction": "in"}
    saved = edit(snapshot, {"type": "create_entity", "kind": "component", "name": "Containing Component"})
    component = saved["components"][0]["ref"]
    saved = edit(saved, {"type": "add_component_port", "component": component, "port": wire},
                 {"type": "create_internal_design", "component": component, "name": "Implementation"} if internal
                 else {"type": "create_entity", "kind": "design", "name": "System"})
    design = saved["designs"][0]["ref"]
    if not internal:
        edit(saved, {"type": "set_design_interface", "design": design, "ports": [{"name": "clk", "direction": "in"}], "parameters": []})

    design_ref = EntityRef.model_validate(design)
    package = SpecRevision.load(path).to_package()
    upsert_design_layout(package, DesignCircuitLayoutV1(design=design_ref))
    upsert_design_timing(package, DesignCircuitTimingV1(design=design_ref))
    package.save(path)
    seeded = api["open_document"](OpenDocumentRequest(path=str(path)))
    saved = edit(seeded, {"type": "delete_document", "ref": design})

    assert saved["designs"] == saved["component_compositions"] == saved["entry_designs"] == []
    assert saved["components"][0]["ref"] == component
    assert [port["name"] for port in saved["components"][0]["ports"]] == ["clk"]
    reopened = SpecRevision.load(path).to_package()
    assert {layout_path(design_ref.entity_id), timing_path(design_ref.entity_id),
            interface_path(design_ref.entity_id)}.isdisjoint(reopened.files)
    assert FEATURE not in reopened.manifest.required_features


def test_rename_instance_validates_id_and_revision_and_preserves_circuit_metadata(tmp_path, monkeypatch) -> None:
    from spec2gds.spec.spec_format.circuit_layouts import DesignCircuitLayoutV1, load_design_layout, upsert_design_layout
    from spec2gds.spec.spec_format.circuit_timings import DesignCircuitTimingV1, load_design_timing, upsert_design_timing

    monkeypatch.setenv("SPEC_EDITOR_STATE_ROOT", str(tmp_path / "state"))
    api = direct_api_endpoints(create_app(spec_root=tmp_path))
    path = tmp_path / "rename.spec"
    snapshot = api["create_document"](CreateDocumentRequest(path=str(path)))

    def edit(base, *operations):
        return api["transaction"](TransactionRequest(
            expected_source_revision_hash=base["source_revision_hash"], operations=list(operations),
        ))["snapshot"]

    created = edit(snapshot, {"type": "create_entity", "kind": "component", "name": "Buffer"},
                   {"type": "create_entity", "kind": "design", "name": "System"})
    component, design = created["components"][0], created["designs"][0]["ref"]
    edit(created, *({"type": "upsert_instance", "design": design,
                    "instance": {"name": name, "component_vlnv": component["vlnv"]}} for name in ("u0", "u1")))

    package = SpecRevision.load(path).to_package()
    design_ref = EntityRef.model_validate(design)
    geometry = {"x": 40, "y": 60, "width": 180, "height": 100, "pinned": True}
    upsert_design_layout(package, DesignCircuitLayoutV1(design=design_ref, instance_geometry={"u0": geometry}))
    upsert_design_timing(package, DesignCircuitTimingV1(design=design_ref, subject_domain_overrides={"instance:u0": "default"}))
    package.save(path)
    seeded = api["open_document"](OpenDocumentRequest(path=str(path)))

    rename = {"type": "rename_instance", "design": design, "old_name": "u0", "new_name": "rx"}
    before = path.read_bytes()
    with pytest.raises(fastapi.HTTPException) as malformed:
        edit(seeded, {**rename, "new_name": None})
    assert malformed.value.status_code == 422
    assert malformed.value.detail == "Instance IDs must be text."
    assert path.read_bytes() == before

    for base, new_op, status, message in (
        (seeded, {**rename, "new_name": "bad id"}, 422, "XML-compatible identifier"),
        (seeded, {**rename, "new_name": "u1"}, 422, "already has an instance named u1"),
        (created, rename, 409, "Stale base revision"),
    ):
        with pytest.raises(fastapi.HTTPException) as caught:
            edit(base, new_op)
        assert caught.value.status_code == status
        assert message in caught.value.detail["diagnostics"][0]
        assert path.read_bytes() == before

    saved = edit(seeded, rename)
    assert [item["name"] for item in saved["designs"][0]["instances"]] == ["rx", "u1"]
    reopened = SpecRevision.load(path)
    assert load_design_layout(reopened, design_ref).instance_geometry == {"rx": geometry}
    assert load_design_timing(reopened, design_ref).subject_domain_overrides == {"instance:rx": "default"}


def test_delete_instance_and_connection_prune_circuit_layout(tmp_path, monkeypatch) -> None:
    """Deleting a Design instance or connection must prune stale layout references."""
    from spec2gds.spec.spec_format.circuit_layouts import (
        DesignCircuitLayoutV1, layout_path, load_design_layout, prune_design_layout, upsert_design_layout,
    )

    monkeypatch.setenv("SPEC_EDITOR_STATE_ROOT", str(tmp_path / "state"))
    api = direct_api_endpoints(create_app(spec_root=tmp_path))
    path = tmp_path / "prune_layout.spec"
    snapshot = api["create_document"](CreateDocumentRequest(path=str(path)))

    def edit(base, *operations):
        return api["transaction"](TransactionRequest(
            expected_source_revision_hash=base["source_revision_hash"], operations=list(operations),
        ))["snapshot"]

    created = edit(snapshot, {"type": "create_entity", "kind": "component", "name": "Buf"},
                   {"type": "create_entity", "kind": "design", "name": "Top"})
    comp, design = created["components"][0], created["designs"][0]["ref"]
    added_ports = edit(
        created,
        {"type": "add_component_port", "component": comp["ref"],
         "port": {"name": "a", "family": "wire", "direction": "in", "range": None}},
        {"type": "add_component_port", "component": comp["ref"],
         "port": {"name": "y", "family": "wire", "direction": "out", "range": None}},
    )
    wired = edit(
        added_ports,
        {"type": "upsert_instance", "design": design, "instance": {"name": "u0", "component_vlnv": comp["vlnv"]}},
        {"type": "upsert_instance", "design": design, "instance": {"name": "u1", "component_vlnv": comp["vlnv"]}},
        {"type": "upsert_connection", "design": design, "connection": {
            "name": "n0", "kind": "ad_hoc",
            "port_endpoints": [{"instance_name": "u0", "port_name": "y"}, {"instance_name": "u1", "port_name": "a"}],
            "external_ports": [], "interface_endpoints": [], "hierarchy_interfaces": [],
        }},
    )

    package = SpecRevision.load(path).to_package()
    design_ref = EntityRef.model_validate(design)
    upsert_design_layout(package, DesignCircuitLayoutV1(
        design=design_ref,
        instance_geometry={
            "u0": {"x": 10, "y": 20, "width": 120, "height": 80},
            "u1": {"x": 200, "y": 20, "width": 120, "height": 80},
        },
        terminal_placements={
            "instance:u0/port:y": {"side": "EAST", "order": 0},
            "instance:u1/port:a": {"side": "WEST", "order": 0},
        },
        label_geometry={
            "instance:u0": {"x": 10, "y": 10},
            "instance:u0/port:y": {"x": 125, "y": 40},
            "net:n0": {"x": 160, "y": 40},
            "instance:u1": {"x": 200, "y": 10},
        },
        net_routes={
            "n0": {
                "vertices": [
                    {"id": "v0", "kind": "endpoint", "point": {"x": 130, "y": 40}, "terminal_id": "instance:u0/port:y"},
                    {"id": "v1", "kind": "endpoint", "point": {"x": 200, "y": 40}, "terminal_id": "instance:u1/port:a"},
                ],
                "segments": [{"id": "s0", "from_vertex": "v0", "to_vertex": "v1"}],
            }
        },
    ))
    package.save(path)
    # Prune a detached package while the connection still has a route.
    prune_design_layout(package, design_ref, instance_name="u0")
    pruned = DesignCircuitLayoutV1.model_validate_json(package.files[layout_path(design_ref.entity_id)])
    assert "u0" not in pruned.instance_geometry
    assert "instance:u0/port:y" not in pruned.terminal_placements
    assert pruned.net_routes["n0"]["vertices"][0].get("terminal_id") is None
    assert pruned.net_routes["n0"]["vertices"][1]["terminal_id"] == "instance:u1/port:a"
    seeded = api["open_document"](OpenDocumentRequest(path=str(path)))

    after = edit(
        seeded,
        {"type": "delete_connection", "design": design, "connection_name": "n0"},
        {"type": "delete_instance", "design": design, "instance_name": "u0"},
    )
    assert [item["name"] for item in after["designs"][0]["instances"]] == ["u1"]
    assert after["designs"][0]["connections"] == []
    reopened = SpecRevision.load(path)
    layout = load_design_layout(reopened, design_ref)
    assert layout is not None
    assert set(layout.instance_geometry) == {"u1"}
    assert set(layout.terminal_placements) == {"instance:u1/port:a"}
    assert set(layout.label_geometry) == {"instance:u1"}
    assert layout.net_routes == {}


def test_open_reports_saved_name_normalization_and_reopen_does_not_write(tmp_path, monkeypatch) -> None:
    from spec2gds.spec.spec_format.archive import SpecPackage
    monkeypatch.setenv("SPEC_EDITOR_STATE_ROOT", str(tmp_path / "state"))
    endpoints = _endpoints()
    source, copied = tmp_path / "source.spec", tmp_path / "copied.spec"
    SpecPackage.create(title="Copied counter").save(str(source))
    first = endpoints["open_document"](OpenDocumentRequest(path=str(source)))
    copied.write_bytes(source.read_bytes())
    second = endpoints["open_document"](OpenDocumentRequest(path=str(copied)))
    assert second["document_id"] == first["document_id"]
    assert second["narrative"]["title"] != first["narrative"]["title"]
    assert 'saved name changed from "Copied counter"' in second["open_notice"]
    before = copied.read_bytes()
    reopened = endpoints["open_document"](OpenDocumentRequest(path=str(copied)))
    assert "open_notice" not in reopened
    assert copied.read_bytes() == before


def test_v1_api_create_edit_action_proposal_reopen_and_editor_acceptance() -> None:
    """Exercise the complete source-edit/action/review persistence workflow."""
    endpoints = _endpoints()
    assert "samples" not in endpoints
    services = endpoints["services"]()
    assert services["services"]["ai_assistant"]["ui_url"].endswith(":6013")
    assert services["services"]["circuit_designer"]["service_url"].endswith(
        "/api/circuit-designer/v1"
    )
    editor_response = endpoints["editor"]()
    editor_html = editor_response.body.decode("utf-8")
    assert editor_response.headers["cache-control"] == "no-store"
    assert "A2UI Document Editor" in editor_html
    assert "/editor-assets/assets/index.js" in editor_html
    assert "/editor-assets/assets/index.js?v=" in editor_html
    assert "/circuit-designer-ui/" not in editor_html
    with tempfile.TemporaryDirectory() as temporary:
        path = Path(temporary) / "acceptance.spec"
        created = endpoints["create_document"](CreateDocumentRequest(path=str(path), document_id="api_acceptance"))
        assert created["source_revision_hash"]
        with pytest.raises(fastapi.HTTPException) as existing:
            endpoints["create_document"](CreateDocumentRequest(path=str(path), document_id="replacement"))
        assert existing.value.status_code == 422
        assert endpoints["editor"]().body.decode("utf-8").count('id="root"') == 1

        sample = build_test_package()
        document_id = created["document_id"]

        def local(reference: object) -> dict[str, object]:
            value = reference.model_dump(mode="json")
            value["document_id"] = document_id
            return value

        add_documents = [
            {"type": "upsert_document_xml", "kind": entry.kind, "xml": sample.files[entry.path].decode("utf-8")}
            for entry in sample.manifest.documents
        ]
        mappings = [
            {
                "type": "set_internal_design",
                "component": local(mapping.component),
                "internal_design": local(mapping.internal_design),
            }
            for mapping in sample.manifest.component_compositions
        ]
        entries = [{"type": "add_entry_design", "design": local(entry)} for entry in sample.manifest.entry_designs]
        response = endpoints["transaction"](
            TransactionRequest(expected_source_revision_hash=created["source_revision_hash"], operations=[*add_documents, *mappings, *entries])
        )
        snapshot = response["snapshot"]
        assert response["committed"]
        assert len(snapshot["components"]) == 3
        assert len(snapshot["entry_designs"]) == 2
        a2ui = endpoints["document_a2ui"]()
        assert a2ui["protocol_version"] == "v0.9"
        assert a2ui["catalog_id"] == "urn:spec2gds:a2ui:document:v2"
        assert a2ui["source_revision_hash"] == snapshot["source_revision_hash"]

        design_id = snapshot["entry_designs"][0]["ref"]["entity_id"]
        assert endpoints["entity_actions"]("design", design_id)["actions"] == []
        catalog_ids = {item["activity_id"] for item in endpoints["activities"]()["activities"]}
        assert catalog_ids == {
            "reference.spec_summary",
            "rtl.generate",
            "systemc.generate_at_skeleton",
            "systemc.generate_cycle_accurate",
        }
        available = endpoints["entity_activities"]("design", design_id)["activities"]
        assert {item["definition"]["activity_id"] for item in available} == catalog_ids

        reopened = endpoints["open_document"](OpenDocumentRequest(path=str(path)))
        assert len(reopened["entry_designs"]) == 2
        assert endpoints["executions"]()["executions"] == []
        assert package_cli(["validate", "--container", str(path)]) == 0


def test_v1_api_rejects_stale_edits_and_unsupported_packages() -> None:
    endpoints = _endpoints()
    with tempfile.TemporaryDirectory() as temporary:
        path = Path(temporary) / "v1.spec"
        write_test_package(path)
        opened = endpoints["open_document"](OpenDocumentRequest(path=str(path)))
        with pytest.raises(fastapi.HTTPException) as stale:
            endpoints["transaction"](
                TransactionRequest(expected_source_revision_hash="sha256:" + "0" * 64, operations=[])
            )
        assert stale.value.status_code == 409

        odt = Path(temporary) / "unsupported.spec"
        with zipfile.ZipFile(odt, "w") as archive:
            archive.writestr("mimetype", "application/vnd.oasis.opendocument.text")
            archive.writestr("content.xml", "<office:document-content/>")
        with pytest.raises(fastapi.HTTPException) as rejected:
            endpoints["open_document"](OpenDocumentRequest(path=str(odt)))
        assert rejected.value.status_code == 422
        assert "Unsupported package mimetype" in str(rejected.value.detail)
        assert opened["source_revision_hash"]


def test_v1_api_browses_server_local_directories(tmp_path: Path) -> None:
    # App construction creates owner/Activity state under the fixture root. Browse
    # a dedicated child so those unrelated directories do not change this listing.
    tmp_path = tmp_path / "browse"
    tmp_path.mkdir()
    endpoints = _endpoints()
    (tmp_path / "Alpha").mkdir()
    (tmp_path / "beta").mkdir()
    (tmp_path / "design.spec").mkdir()
    (tmp_path / "portable.spec").write_bytes(b"package")
    (tmp_path / "not-a-directory.txt").write_text("ignored", encoding="utf-8")

    listing = endpoints["filesystem_directories"](str(tmp_path))

    assert listing["path"] == str(tmp_path.resolve())
    assert listing["parent"] == str(tmp_path.resolve().parent)
    assert listing["separator"] == os.sep
    assert listing["roots"]
    assert [item["name"] for item in listing["directories"]] == ["Alpha", "beta", "design.spec"]
    assert all(Path(item["path"]).is_absolute() for item in listing["directories"])
    assert [item["name"] for item in listing["specifications"]] == ["portable.spec"]

    created = endpoints["create_directory"](
        CreateDirectoryRequest(parent=str(tmp_path), name="New project")
    )
    assert created["path"] == str((tmp_path / "New project").resolve())
    assert (tmp_path / "New project").is_dir()

    with pytest.raises(fastapi.HTTPException) as invalid:
        endpoints["create_directory"](
            CreateDirectoryRequest(parent=str(tmp_path), name="CON.txt")
        )
    assert invalid.value.status_code == 422

    with pytest.raises(fastapi.HTTPException) as missing:
        endpoints["filesystem_directories"](str(tmp_path / "missing"))
    assert missing.value.status_code == 422


def test_v1_api_enqueues_and_persists_rtl_activity(tmp_path: Path) -> None:
    """Run the product RTL Activity through the durable HTTP host contract."""
    config_path = Path(__file__).parents[3] / "config" / "services.json"
    config = json.loads(config_path.read_text(encoding="utf-8"))
    config["public_host"] = "127.0.0.1"
    config["activities"]["scratch_root"] = str(tmp_path / "generated")
    local_config = tmp_path / "services.json"
    local_config.write_text(json.dumps(config), encoding="utf-8")
    app = create_app(service_config=local_config, spec_root=tmp_path)
    endpoints = direct_api_endpoints(app)
    path = tmp_path / "activity.spec"
    created = endpoints["create_document"](CreateDocumentRequest(
        path=str(path),
        document_id="activity_api",
        title="Activity API",
    ))
    created = endpoints["transaction"](TransactionRequest(
        expected_source_revision_hash=created["source_revision_hash"],
        operations=[
            {"type": "create_entity", "kind": "component", "name": "leaf"},
            {"type": "create_entity", "kind": "design", "name": "top"},
        ],
    ))["snapshot"]
    created = endpoints["transaction"](TransactionRequest(
        expected_source_revision_hash=created["source_revision_hash"],
        operations=[{
            "type": "upsert_instance",
            "design": created["designs"][0]["ref"],
            "instance": {"name": "dut", "component_vlnv": created["components"][0]["vlnv"]},
        }],
    ))["snapshot"]
    created = endpoints["transaction"](TransactionRequest(
        expected_source_revision_hash=created["source_revision_hash"],
        operations=[{"type": "upsert_entity_section", "parent": created["components"][0]["ref"], "section_type": "sv", "payload": {"content": "initial begin end"}}],
    ))["snapshot"]
    target = created["entry_designs"][0]["ref"]
    available = endpoints["entity_activities"]("design", target["entity_id"])["activities"]
    rtl = next(item for item in available if item["definition"]["activity_id"] == "rtl.generate")
    assert rtl["availability"]["available"]

    with pytest.raises(fastapi.HTTPException) as stale:
        endpoints["launch_activity"](
            "design",
            target["entity_id"],
            "rtl.generate",
            ActivityExecutionRequest(expected_source_revision_hash="sha256:" + "0" * 64),
        )
    assert stale.value.status_code == 409

    def run_rtl(snapshot):
        job = endpoints["launch_activity"](
            "design", target["entity_id"], "rtl.generate",
            ActivityExecutionRequest(expected_source_revision_hash=snapshot["source_revision_hash"]),
        )
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            job = endpoints["execution"](job["execution_id"])
            if job["status"] in {"succeeded", "failed", "cancelled"}:
                break
            time.sleep(0.02)
        assert job["status"] == "succeeded", job
        return job

    execution = run_rtl(created)
    output_path = Path(execution["workspace_output_path"])
    assert output_path.is_dir()
    assert output_path == Path(str(path) + ".artifacts") / "generated" / "rtl" / "activity-api" / "top"
    assert not (tmp_path / "generated" / "rtl").exists()
    assert endpoints["activities"]()["workspace_root"] == str(Path(str(path) + ".artifacts") / "generated")
    report_id, first_zip_id = execution["artifact_ids"]
    artifacts = endpoints["artifacts"]()["artifacts"]
    assert [(item["artifact_id"], item["role"]) for item in artifacts] == [
        (report_id, "rtl.generation_report"), (first_zip_id, "rtl.project_zip"),
    ]
    assert artifacts[1]["producer_execution_id"] == execution["execution_id"]
    assert artifacts[1]["source_revision_hash"] == created["source_revision_hash"]
    first_zip = endpoints["artifact_content"](first_zip_id).body

    updated = endpoints["transaction"](TransactionRequest(
        expected_source_revision_hash=created["source_revision_hash"],
        operations=[{"type": "set_entity_metadata", "entity": target, "description": "Revised top"}],
    ))["snapshot"]
    assert updated["source_revision_hash"] != created["source_revision_hash"]
    regenerated = run_rtl(updated)
    assert regenerated["workspace_output_path"] == str(output_path)
    second_zip_id = regenerated["artifact_ids"][1]

    systemc_execution = endpoints["launch_activity"](
        "design",
        target["entity_id"],
        "systemc.generate_at_skeleton",
        ActivityExecutionRequest(expected_source_revision_hash=updated["source_revision_hash"]),
    )
    for _ in range(100):
        systemc_execution = endpoints["execution"](systemc_execution["execution_id"])
        if systemc_execution["status"] in {"succeeded", "failed", "cancelled"}:
            break
        time.sleep(0.02)
    assert systemc_execution["status"] == "succeeded", systemc_execution
    assert Path(systemc_execution["workspace_output_path"]) == (
        Path(str(path) + ".artifacts") / "generated" / "systemc-at" / "activity-api" / "top"
    )

    endpoints["open_document"](OpenDocumentRequest(path=str(path)))
    persisted = endpoints["executions"]()["executions"]
    assert {execution["execution_id"], regenerated["execution_id"]} <= {
        item["execution_id"] for item in persisted
    }
    for zip_id, snapshot in [(first_zip_id, created), (second_zip_id, updated)]:
        response = endpoints["artifact_content"](zip_id)
        assert response.headers["content-type"] == "application/zip"
        assert response.headers["content-disposition"] == 'attachment; filename="rtl-project.zip"'
        with zipfile.ZipFile(io.BytesIO(response.body)) as archive:
            manifest = json.loads(archive.read("generation-manifest.json"))
        assert manifest["source_revision_hash"] == snapshot["source_revision_hash"]
        assert manifest["target"] == target
    assert endpoints["artifact_content"](first_zip_id).body == first_zip
    other = endpoints["create_document"](CreateDocumentRequest(path=str(tmp_path / "other.spec")))
    with pytest.raises(fastapi.HTTPException) as missing:
        endpoints["artifact_content"](first_zip_id, owner_document_key=other["owner_document_key"])
    assert missing.value.status_code == 404
    app.state.activity_jobs.close()


def test_v1_api_reports_extension_load_diagnostics(tmp_path: Path, monkeypatch) -> None:
    config_path = Path(__file__).parents[3] / "config" / "services.json"
    config = json.loads(config_path.read_text(encoding="utf-8"))
    config["activities"]["scratch_root"] = str(tmp_path / "generated")
    config["activities"]["extension_modules"] = ["missing_activity_plugin:register"]
    local_config = tmp_path / "services.json"
    local_config.write_text(json.dumps(config), encoding="utf-8")
    app = create_app(service_config=local_config, spec_root=tmp_path)
    endpoints = direct_api_endpoints(app)
    catalog = endpoints["activities"]()
    assert {item["activity_id"] for item in catalog["activities"]} == {
        "reference.spec_summary",
        "rtl.generate",
        "systemc.generate_at_skeleton",
        "systemc.generate_cycle_accurate",
    }
    assert len(catalog["diagnostics"]) == 1
    assert "missing_activity_plugin" in str(catalog["diagnostics"][0])
    app.state.activity_jobs.close()


def test_v1_api_applies_direct_editor_entity_metadata_and_port_operations(tmp_path: Path) -> None:
    endpoints = _endpoints()
    with pytest.raises(fastapi.HTTPException) as unnamed:
        endpoints["create_document"](CreateDocumentRequest(
            path=str(tmp_path / "unnamed.spec"),
            title="   ",
        ))
    assert unnamed.value.status_code == 422
    assert "name is required" in str(unnamed.value.detail)

    path = tmp_path / "direct-editor.spec"
    snapshot = endpoints["create_document"](CreateDocumentRequest(
        path=str(path),
        document_id="direct_editor",
        title="Direct Editor",
    ))
    assert snapshot["narrative"]["title"] == "Direct Editor"

    created = endpoints["transaction"](TransactionRequest(
        expected_source_revision_hash=snapshot["source_revision_hash"],
        operations=[
            {"type": "set_document_title", "title": "Timer Specification"},
            {"type": "create_entity", "kind": "component", "name": "timer"},
            {"type": "create_entity", "kind": "design", "name": "timer_top"},
        ],
    ))["snapshot"]
    assert created["components"][0]["vlnv"] == "spec2gds.local:work:timer:1.0"
    assert created["document_id"] == "direct_editor"
    assert created["narrative"]["title"] == "Timer Specification"
    assert created["designs"][0]["vlnv"] == "spec2gds.local:work:timer_top:1.0"
    assert created["entry_designs"][0]["ref"] == created["designs"][0]["ref"]
    component = created["components"][0]["ref"]

    created = endpoints["transaction"](TransactionRequest(
        expected_source_revision_hash=created["source_revision_hash"],
        operations=[{
            "type": "upsert_instance",
            "design": created["designs"][0]["ref"],
            "instance": {
                "name": "timer0",
                "component_vlnv": "spec2gds.local:work:timer:1.0",
            },
        }],
    ))["snapshot"]
    assert created["designs"][0]["instances"] == [{
        "name": "timer0",
        "component_vlnv": "spec2gds.local:work:timer:1.0",
        "parameter_values": [],
    }]

    edited = endpoints["transaction"](TransactionRequest(
        expected_source_revision_hash=created["source_revision_hash"],
        operations=[
            {
                "type": "set_entity_metadata",
                "entity": component,
                "display_name": "Timer block",
                "short_description": "Counts cycles",
                "description": "A directly edited component.",
            },
            {
                "type": "add_component_port",
                "component": component,
                "port": {
                    "name": "count",
                    "family": "wire",
                    "direction": "out",
                    "range": "31:0",
                    "description": "Current count",
                },
            },
        ],
    ))["snapshot"]
    a2ui = endpoints["document_a2ui"]()
    component_section = next(
        item["section"]
        for message in a2ui["messages"]
        for item in message.get("updateComponents", {}).get("components", [])
        if item.get("component") == "SpecSection"
        and item.get("section", {}).get("entity_ref") == component
    )
    assert next(item["value"] for item in component_section["facts"] if item["label"] == "Display name") == "Timer block"
    document_root = next(
        item
        for message in a2ui["messages"]
        for item in message.get("updateComponents", {}).get("components", [])
        if item.get("component") == "SpecDocument"
    )
    assert document_root["title"] == "Timer Specification"
    ports = next(
        item["table"]
        for message in a2ui["messages"]
        for item in message.get("updateComponents", {}).get("components", [])
        if item.get("component") == "SpecTable"
        and item.get("table", {}).get("kind") == "component_ports"
    )
    assert ports["rows"][0]["cells"]["family"]["value"] == "wire"
    assert ports["rows"][0]["cells"]["range"]["value"] == "31:0"
    assert "display_name" not in ports["rows"][0]["cells"]
    assert ports["title"] == "Ports"

    updated = endpoints["transaction"](TransactionRequest(
        expected_source_revision_hash=edited["source_revision_hash"],
        operations=[{
            "type": "update_component_port",
            "component": component,
            "name": "count",
            "port": {
                "family": "wire",
                "direction": "inout",
                "range": None,
                "description": "Scalar count",
            },
        }],
    ))["snapshot"]
    assert updated["source_revision_hash"] != edited["source_revision_hash"]

    updated = endpoints["transaction"](TransactionRequest(
        expected_source_revision_hash=updated["source_revision_hash"],
        operations=[
            {
                "type": "add_component_port",
                "component": component,
                "port": {
                    "name": "service",
                    "family": "transactional",
                    "description": "Submits work.",
                    "initiative": "provides",
                    "kind": "custom",
                    "custom_kind": "timer_service",
                    "bus_width": "DATA_WIDTH",
                },
            },
            {
                "type": "add_component_port",
                "component": component,
                "port": {
                    "name": "response",
                    "family": "structured",
                    "description": "Packed response aggregate.",
                    "direction": "out",
                },
            },
        ],
    ))["snapshot"]
    assert {port["style"] for port in updated["components"][0]["ports"]} == {
        "wire", "transactional", "structured",
    }

    with pytest.raises(fastapi.HTTPException) as duplicate:
        endpoints["transaction"](TransactionRequest(
            expected_source_revision_hash=updated["source_revision_hash"],
            operations=[{"type": "create_entity", "kind": "component", "name": "Timer block"}],
        ))
    assert duplicate.value.status_code == 422
    assert "already exists" in str(duplicate.value.detail)

    with pytest.raises(fastapi.HTTPException) as rename:
        endpoints["transaction"](TransactionRequest(
            expected_source_revision_hash=updated["source_revision_hash"],
            operations=[{
                "type": "update_component_port",
                "component": component,
                "name": "count",
                "port": {
                    "name": "renamed",
                    "family": "wire",
                    "direction": "out",
                    "range": None,
                    "description": "Not allowed",
                },
            }],
        ))
    assert rename.value.status_code == 422
    assert "cannot be changed" in str(rename.value.detail)


def test_editor_launches_a_design_through_the_circuit_adapter(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import spec2gds.spec.spec_format.v1_api as v1_api

    package_path = tmp_path / "launch.spec"
    write_test_package(package_path)
    endpoints = _endpoints()
    endpoints["open_document"](OpenDocumentRequest(path=str(package_path)))
    published: list[dict[str, object]] = []
    registrations: list[dict[str, object]] = []

    def publish(document: dict[str, object], **_: object) -> object:
        published.append(document)
        return type("Launch", (), {
            "document_id": document["document_id"],
            "editor_url": f"http://127.0.0.1:6012?document_id={document['document_id']}",
            "reused_session": False,
        })()

    monkeypatch.setattr(v1_api, "publish_circuit_document", publish)
    def register(*_: object, **kwargs: object) -> None:
        registrations.append(kwargs)

    monkeypatch.setattr(v1_api, "register_circuit_source_binding", register)
    result = endpoints["launch_circuit"](CircuitLaunchRequest(
        entity_kind="design",
        entity_id="design_subsystem_internal",
    ))

    assert result["entity_id"] == "design_subsystem_internal"
    assert result["entity_kind"] == "design"
    assert result["editor_url"].startswith("http://127.0.0.1:6012?document_id=")
    assert result["omitted_bus_items"] == ["link0"]
    assert result["omitted_ports"] == []
    assert published[0]["protocol_version"] == "circuit-designer.v1"
    assert result["source_binding"]["writable"] is True
    assert result["source_binding"]["enclosing_component"] == {"entity_id": "component_subsystem", "name": "subsystem"}
    base_source_revision_hash = result["source_binding"]["base_source_revision_hash"]
    candidate = json.loads(json.dumps(published[0]))
    preview = endpoints["preview_circuit_source"](
        CircuitSourceSyncRequest(
            request_id="preview_layout",
            base_source_revision_hash=base_source_revision_hash,
            candidate_document=candidate,
        ),
        authorization=f"Bearer {registrations[0]['token']}",
    )
    assert preview["accepted"] is True
    committed = endpoints["commit_circuit_source"](
        CircuitSourceSyncRequest(
            request_id="commit_layout",
            base_source_revision_hash=base_source_revision_hash,
            candidate_document=candidate,
        ),
        authorization=f"Bearer {registrations[0]['token']}",
    )
    assert committed["accepted"] is True
    assert committed["binding"]["enclosing_component"] == result["source_binding"]["enclosing_component"]
    assert committed["source_revision_hash"] != base_source_revision_hash
    replayed = endpoints["commit_circuit_source"](
        CircuitSourceSyncRequest(
            request_id="commit_layout",
            base_source_revision_hash=base_source_revision_hash,
            candidate_document=candidate,
        ),
        authorization=f"Bearer {registrations[0]['token']}",
    )
    assert replayed == committed
    replayed_preview = endpoints["preview_circuit_source"](
        CircuitSourceSyncRequest(
            request_id="commit_layout",
            base_source_revision_hash=base_source_revision_hash,
            candidate_document=candidate,
        ),
        authorization=f"Bearer {registrations[0]['token']}",
    )
    assert replayed_preview == committed
    stale = endpoints["preview_circuit_source"](
        CircuitSourceSyncRequest(
            request_id="stale_layout",
            base_source_revision_hash=base_source_revision_hash,
            candidate_document=candidate,
        ),
        authorization=f"Bearer {registrations[0]['token']}",
    )
    assert stale["accepted"] is False
    assert stale["diagnostics"][0]["code"] == "source_revision_conflict"

    component_result = endpoints["launch_circuit"](CircuitLaunchRequest(
        entity_kind="component",
        entity_id="component_leaf",
    ))
    assert component_result["entity_kind"] == "component"
    assert component_result["entity_id"] == "component_leaf"
    assert published[1]["design"]["boundary_terminals"] == []
    assert published[1]["design"]["instances"][0]["label"] == "leaf"
    assert component_result["source_binding"]["writable"] is False
    assert published[1]["components"][0]["terminals"][0]["label"] == "irq_in"


def test_editor_launches_ai_assistant_with_configured_url_override(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from spec2gds.service_registry import load_service_registry
    config = load_service_registry(overrides={"spec_editor": {"spec_root": str(tmp_path)}, "ai_assistant": {surface: {"host": "127.0.0.1", "port": 4400} for surface in ("service", "ui")}})
    monkeypatch.setattr("spec2gds.spec.spec_format.v1_api.load_service_registry", lambda _: config)
    endpoints = _endpoints()
    unbound_launch = endpoints["launch_document_assistant"](
        AssistantDocumentLaunchRequest(attach_active_document=False)
    )
    assert unbound_launch == {
        "assistant_url": "http://127.0.0.1:4400/launch",
        "document_id": None,
        "source_revision_hash": None,
        "scope": "unbound",
    }

    package_path = tmp_path / "assistant-launch.spec"
    write_test_package(package_path)
    opened = endpoints["open_document"](OpenDocumentRequest(path=str(package_path)))
    explicitly_unbound = endpoints["launch_document_assistant"](
        AssistantDocumentLaunchRequest(attach_active_document=False)
    )
    assert explicitly_unbound["scope"] == "unbound"
    assert explicitly_unbound["document_id"] is None
    component = next(
        item["ref"]
        for item in opened["components"]
        if item["ref"]["entity_id"] == "component_leaf"
    )
    request = AssistantLaunchRequest(
        entity_kind="component",
        entity_id=component["entity_id"],
    )

    preferred = endpoints["launch_assistant"](request)
    assert preferred["assistant_url"].startswith("http://127.0.0.1:4400/launch/spec?")
    assert preferred["target"] == component

    document_launch = endpoints["launch_document_assistant"](
        AssistantDocumentLaunchRequest(attach_active_document=True)
    )
    assert document_launch["assistant_url"].startswith(
        "http://127.0.0.1:4400/launch/spec-document?"
    )
    assert document_launch["document_id"] == opened["document_id"]
    assert document_launch["scope"] == "document"

    context = endpoints["assistant_document_context"](opened["document_id"])
    assert context["scope"] == "document"
    assert context["target"] is None
    assert context["rendered_context"]["snapshot_id"].startswith("sha256:")
    assert "SEMANTIC SPECIFICATION" in context["rendered_context"]["text"]


def test_production_v1_api_has_no_heading_block_or_odt_route_dependency() -> None:
    app = create_app()
    paths = {route.path for route in app.routes}
    assert not any("block" in path or "/runs" in path for path in paths)
    import spec2gds.spec.api.__main__ as production_entry

    source = inspect.getsource(production_entry)
    assert "document_app" not in source
    assert "v1_api" in source


def test_server_and_editor_commands_forward_development_options(monkeypatch, capsys) -> None:
    """Keep the documented public commands wired to the shared app factory."""
    import uvicorn

    import spec2gds.spec.api.__main__ as production_entry

    calls: list[tuple[str, dict[str, object]]] = []
    monkeypatch.setattr(uvicorn, "run", lambda app, **options: calls.append((app, options)))

    production_entry.server_main(["--host", "0.0.0.0", "--port", "8080", "--public-host", "design-host.test", "--reload"])
    production_entry.editor_main(["--port", "8765", "--public-host", "design-host.test"])

    assert len(calls) == 2
    import importlib
    for (factory, options), port in zip(calls, (8080, 8765)):
        assert factory.startswith("spec2gds_run_")
        assert options == {"factory": True, "host": "0.0.0.0", "port": port, "reload": port == 8080, "access_log": False}
        app = importlib.import_module(factory.split(":")[0]).create_app()
        directory = next(route.endpoint for route in app.routes if route.name == "services")()
        assert directory["services"]["spec_editor"]["service_url"] == f"http://design-host.test:{port}"
    output = capsys.readouterr().out
    assert "spec2hw Spec service: http://design-host.test:8080" in output
    assert "spec2hw Spec Editor: http://design-host.test:8765/editor" in output


def test_spec_assistant_preview_apply_provenance_and_idempotence(tmp_path: Path) -> None:
    package_path = tmp_path / "assistant.spec"
    write_test_package(package_path)
    endpoints = _endpoints()
    opened = endpoints["open_document"](OpenDocumentRequest(path=str(package_path)))
    target = next(
        item["ref"]
        for item in opened["components"]
        if item["ref"]["entity_id"] == "component_leaf"
    )
    proposal = SpecChangeProposal(
        proposal_id="proposal_component_description",
        document_id=opened["document_id"],
        target=target,
        base_source_revision_hash=opened["source_revision_hash"],
        title="Clarify leaf behavior",
        summary="Add a source description.",
        rationale="The component intent should be explicit.",
        assumptions=[],
        operations=[
            {
                "operation_id": "describe_leaf",
                "type": "set_entity_metadata",
                "entity": target,
                "description": "Produces a demo-link payload for its connected target.",
            },
            {
                "operation_id": "add_leaf_service",
                "type": "upsert_component_port",
                "component": target,
                "port": {
                    "name": "assistant_service",
                    "family": "transactional",
                    "description": "Exercises the shared port mutation helper.",
                    "initiative": "provides",
                    "kind": "tlm_port",
                    "custom_kind": None,
                    "bus_width": "32",
                },
            },
        ],
    )

    context = endpoints["assistant_context"](
        opened["document_id"], "component", "component_leaf"
    )
    assert context["target"] == target
    leaf_reference = next(
        item
        for item in context["available_references"]["components"]
        if item["ref"]["entity_id"] == "component_leaf"
    )
    assert {port["name"] for port in leaf_reference["ports"]} >= {"irq", "irq_in"}
    assert {interface["name"] for interface in leaf_reference["interfaces"]} == {"link"}
    assert any(
        item["entity_kind"] == "design"
        for item in context["read_only"]["dependency_refs"]
    ) is False
    subsystem_context = endpoints["assistant_context"](
        opened["document_id"], "component", "component_subsystem"
    )
    assert (
        subsystem_context["writable"]["owned_internal_design"]["ref"]["entity_id"]
        == "design_subsystem_internal"
    )
    before = endpoints["document_snapshot"]()["source_revision_hash"]
    preview = endpoints["assistant_proposal_preview"](proposal)
    assert preview["status"] == "valid", preview.get("diagnostics")
    assert preview["candidate_source_revision_hash"] != before
    assert endpoints["document_snapshot"]()["source_revision_hash"] == before
    assert preview["diff"]

    applied = endpoints["assistant_proposal_apply"](proposal)
    assert applied["status"] == "applied"
    assert not applied["idempotent_replay"]
    assert applied["source_revision_hash"] != before
    replay = endpoints["assistant_proposal_apply"](proposal)
    assert replay["idempotent_replay"]
    conflicting_replay = proposal.model_copy(
        update={
            "operations": [
                {
                    "operation_id": "describe_leaf_differently",
                    "type": "set_entity_metadata",
                    "entity": target,
                    "description": "A different operation set under the same proposal ID.",
                }
            ]
        }
    )
    with pytest.raises(fastapi.HTTPException) as conflict:
        endpoints["assistant_proposal_apply"](conflicting_replay)
    assert conflict.value.status_code == 409

    changes = endpoints["assistant_changes"]()["assistant_changes"]
    assert len(changes) == 1
    assert changes[0]["proposal_id"] == proposal.proposal_id
    assert changes[0]["decision"] == "accepted"
    reopened = endpoints["open_document"](OpenDocumentRequest(path=str(package_path)))
    assert reopened["source_revision_hash"] == applied["source_revision_hash"]
    leaf = next(item for item in reopened["components"] if item["ref"]["entity_id"] == "component_leaf")
    assistant_port = next(item for item in leaf["ports"] if item["name"] == "assistant_service")
    assert (assistant_port["style"], assistant_port["initiative"], assistant_port["bus_width"]) == (
        "transactional", "provides", "32",
    )
    assert endpoints["assistant_changes"]()["assistant_changes"] == changes


def test_document_assistant_previews_comparator_without_instances_and_with_hdl_ranges(tmp_path: Path) -> None:
    """A component with no design instances accepts the model's HDL-style bus ranges."""
    package_path = tmp_path / "comparator.spec"
    endpoints = _endpoints()
    created = endpoints["create_document"](
        CreateDocumentRequest(path=str(package_path), document_id="comparator_3bit")
    )
    proposal = SpecChangeProposal(
        proposal_id="proposal_comparator_3bit",
        document_id=created["document_id"],
        scope="document",
        target=None,
        base_source_revision_hash=created["source_revision_hash"],
        title="Create 3-bit comparator component",
        summary="Two 3-bit inputs and three one-bit comparison outputs.",
        rationale="Implement the requested combinational comparator.",
        assumptions=[],
        operations=[{
            "operation_id": "create_comparator_3bit",
            "type": "create_entity",
            "kind": "component",
            "name": "comparator_3bit",
            "entity_id": "component_comparator_3bit",
            "ports": [
                {"name": name, "family": "wire", "direction": "in", "range": "[2:0]"}
                for name in ("A", "B")
            ] + [
                {"name": name, "family": "wire", "direction": "out", "range": "[0:0]"}
                for name in ("A_greater", "A_equal", "A_less")
            ],
            "systemverilog": (
                "assign A_greater = (A > B);\n"
                "assign A_equal = (A == B);\n"
                "assign A_less = (A < B);"
            ),
        }],
    )
    preview = endpoints["assistant_proposal_preview"](proposal)
    assert preview["status"] == "valid", preview["diagnostics"]
    assert endpoints["assistant_proposal_apply"](proposal)["status"] == "applied"
    component = next(item for item in SpecRevision.load(str(package_path)).components if item.ref.entity_id == "component_comparator_3bit")
    assert {port.name: port.range for port in component.ports} == {
        "A": "2:0", "B": "2:0", "A_greater": "0", "A_equal": "0", "A_less": "0",
    }


def test_document_assistant_creates_design_with_initial_instances(tmp_path: Path) -> None:
    package_path = tmp_path / "assistant-document.spec"
    write_test_package(package_path)
    endpoints = _endpoints()
    opened = endpoints["open_document"](OpenDocumentRequest(path=str(package_path)))
    component = next(
        item for item in opened["components"]
        if item["ref"]["entity_id"] == "component_leaf"
    )
    proposal = SpecChangeProposal(
        proposal_id="proposal_replicated_design",
        document_id=opened["document_id"],
        scope="document",
        target=None,
        base_source_revision_hash=opened["source_revision_hash"],
        title="Create replicated design",
        summary="Add ten instances of the existing leaf component.",
        rationale="Exercise document-scoped creation as one atomic change.",
        assumptions=[],
        operations=[
            {
                "operation_id": "create_replicated_design",
                "type": "create_entity",
                "kind": "design",
                "name": "replicated_leaf",
                "entity_id": "design_replicated_leaf_fixed",
                "instances": [
                    {
                        "name": f"leaf_{index}",
                        "component_vlnv": component["vlnv"],
                    }
                    for index in range(1, 11)
                ],
            }
        ],
    )

    context = endpoints["assistant_document_context"](opened["document_id"])
    assert context["scope"] == "document"
    assert {"create_entity", "set_entity_metadata", "upsert_component_port", "upsert_instance"} <= set(context["writable"]["document_operations"])
    before = endpoints["document_snapshot"]()["source_revision_hash"]
    preview = endpoints["assistant_proposal_preview"](proposal)
    assert preview["status"] == "valid", preview.get("diagnostics")
    assert preview["candidate_source_revision_hash"] != before
    assert endpoints["document_snapshot"]()["source_revision_hash"] == before
    assert preview["diff"]
    assert "replicated_leaf" in str(preview["candidate_sections"])

    applied = endpoints["assistant_proposal_apply"](proposal)
    assert applied["status"] == "applied"
    reopened = endpoints["open_document"](OpenDocumentRequest(path=str(package_path)))
    design = next(
        item for item in reopened["designs"]
        if item["ref"]["entity_id"] == "design_replicated_leaf_fixed"
    )
    assert len(design["instances"]) == 10
    assert {item["component_vlnv"] for item in design["instances"]} == {
        component["vlnv"]
    }

    forbidden = proposal.model_copy(
        update={
            "proposal_id": "proposal_forbidden_document_edit",
            "base_source_revision_hash": reopened["source_revision_hash"],
            "operations": [
                {
                    "operation_id": "edit_existing",
                    "type": "set_entity_metadata",
                    "entity": component["ref"],
                    "description": "Refined through the original document chat.",
                }
            ],
        }
    )
    rejected = endpoints["assistant_proposal_preview"](forbidden)
    assert rejected["status"] == "valid"


def test_document_assistant_creates_populated_component_atomically(tmp_path: Path) -> None:
    package_path = tmp_path / "assistant-component.spec"
    write_test_package(package_path)
    endpoints = _endpoints()
    opened = endpoints["open_document"](OpenDocumentRequest(path=str(package_path)))
    proposal = SpecChangeProposal(
        proposal_id="proposal_and_gate",
        document_id=opened["document_id"],
        scope="document",
        target=None,
        base_source_revision_hash=opened["source_revision_hash"],
        title="Create AND gate",
        summary="Create an AND gate with its interface and behavior.",
        rationale="Use the values confirmed in the details card.",
        assumptions=[],
        operations=[{
            "operation_id": "create_and_gate",
            "type": "create_entity",
            "kind": "component",
            "name": "AndGate",
            "entity_id": "component_and_gate_fixed",
            "instances": [],
            "ports": [
                {"name": "A", "family": "wire", "description": None, "direction": "in", "range": None},
                {"name": "B", "family": "wire", "description": None, "direction": "in", "range": None},
                {"name": "Y", "family": "wire", "description": None, "direction": "out", "range": None},
            ],
            "systemverilog": "assign Y = A & B;\n",
        }],
    )

    preview = endpoints["assistant_proposal_preview"](proposal)
    assert preview["status"] == "valid", preview["diagnostics"]
    applied = endpoints["assistant_proposal_apply"](proposal)
    assert applied["status"] == "applied"

    reopened = endpoints["open_document"](OpenDocumentRequest(path=str(package_path)))
    component = next(item for item in reopened["components"] if item["ref"]["entity_id"] == "component_and_gate_fixed")
    assert [(port["name"], port["direction"], port["width"]) for port in component["ports"]] == [
        ("A", "in", 1),
        ("B", "in", 1),
        ("Y", "out", 1),
    ]
    revision = SpecRevision.load(str(package_path))
    section = revision.entity_sections_for(EntityRef.model_validate(component["ref"]), "sv")[0]
    assert section.content == "assign Y = A & B;\n"


def test_spec_assistant_rejects_stale_and_cross_boundary_operations(tmp_path: Path) -> None:
    package_path = tmp_path / "assistant-boundary.spec"
    write_test_package(package_path)
    endpoints = _endpoints()
    opened = endpoints["open_document"](OpenDocumentRequest(path=str(package_path)))
    component = next(
        item["ref"]
        for item in opened["components"]
        if item["ref"]["entity_id"] == "component_leaf"
    )
    design = opened["designs"][0]["ref"]
    bus = opened["bus_definitions"][0]["ref"]
    crossing = SpecChangeProposal(
        proposal_id="proposal_crossing",
        document_id=opened["document_id"],
        target=component,
        base_source_revision_hash=opened["source_revision_hash"],
        title="Cross boundary",
        summary="Invalid shared edit.",
        rationale="Test ownership.",
        operations=[
            {
                "operation_id": "edit_bus",
                "type": "update_bus_definition",
                "bus_definition": bus,
                "properties": {"broadcast": True},
            }
        ],
    )
    preview = endpoints["assistant_proposal_preview"](crossing)
    assert preview["status"] == "invalid"
    assert "ownership boundary" in preview["diagnostics"][0]

    forbidden_payloads = (
        {
            "operation_id": "rename_identity",
            "type": "set_entity_metadata",
            "entity": component,
            "vlnv": "example.org:changed:identity:2.0",
        },
        {
            "operation_id": "raw_xml",
            "type": "upsert_document_xml",
            "xml": "<component/>",
        },
        {
            "operation_id": "unknown_reference",
            "type": "set_entity_metadata",
            "entity": {
                **component,
                "entity_id": "component_missing",
            },
            "description": "invalid",
        },
    )
    for index, operation in enumerate(forbidden_payloads):
        forbidden = crossing.model_copy(
            update={
                "proposal_id": f"proposal_forbidden_{index}",
                "operations": [operation],
            }
        )
        assert endpoints["assistant_proposal_preview"](forbidden)["status"] == "invalid"

    mixed_connection = crossing.model_copy(
        update={
            "proposal_id": "proposal_mixed_connection",
            "target": EntityRef.model_validate(design),
            "operations": [
                {
                    "operation_id": "connect_wrong_endpoint_family",
                    "type": "upsert_connection",
                    "design": design,
                    "connection": {
                        "name": "invalid_link",
                        "kind": "ad_hoc",
                        "interface_endpoints": [
                            {"instance_name": "leaf0", "interface_name": "link"},
                            {"instance_name": "leaf1", "interface_name": "link"},
                        ],
                        "port_endpoints": [],
                        "external_ports": [],
                        "hierarchy_interfaces": [],
                    },
                }
            ],
        }
    )
    mixed_preview = endpoints["assistant_proposal_preview"](mixed_connection)
    assert mixed_preview["status"] == "invalid"
    assert "cannot contain interface endpoints" in mixed_preview["diagnostics"][0]

    stale = crossing.model_copy(
        update={
            "proposal_id": "proposal_stale",
            "base_source_revision_hash": "sha256:" + "0" * 64,
            "operations": [
                {
                    "operation_id": "describe",
                    "type": "set_entity_metadata",
                    "entity": component,
                    "description": "stale",
                }
            ],
        }
    )
    assert endpoints["assistant_proposal_preview"](stale)["status"] == "stale"
    with pytest.raises(fastapi.HTTPException) as rejected:
        endpoints["assistant_proposal_apply"](stale)
    assert rejected.value.status_code == 409


def test_spec_assistant_port_edits_match_direct_editor_boundaries(tmp_path: Path) -> None:
    package_path = tmp_path / "assistant-port-profile.spec"
    write_test_package(package_path)
    endpoints = _endpoints()
    opened = endpoints["open_document"](OpenDocumentRequest(path=str(package_path)))
    leaf = next(
        item["ref"]
        for item in opened["components"]
        if item["ref"]["entity_id"] == "component_leaf"
    )
    composite = next(
        item["ref"]
        for item in opened["components"]
        if item["ref"]["entity_id"] == "component_subsystem"
    )

    def proposal(
        proposal_id: str,
        target: dict[str, object],
        port: dict[str, object],
    ) -> SpecChangeProposal:
        return SpecChangeProposal(
            proposal_id=proposal_id,
            document_id=opened["document_id"],
            target=target,
            base_source_revision_hash=opened["source_revision_hash"],
            title="Port proposal",
            summary="Exercise the shared port profile.",
            rationale="Assistant and direct edits must enforce the same rules.",
            operations=[{
                "operation_id": f"{proposal_id}_operation",
                "type": "upsert_component_port",
                "component": target,
                "port": port,
            }],
        )

    structured = endpoints["assistant_proposal_preview"](
        proposal(
            "proposal_structured_port",
            leaf,
            {
                "name": "response",
                "family": "structured",
                "description": "Packed response aggregate.",
                "direction": "in",
            },
        )
    )
    assert structured["status"] == "valid"

    family_change = endpoints["assistant_proposal_preview"](
        proposal(
            "proposal_family_change",
            leaf,
            {
                "name": "irq",
                "family": "structured",
                "description": None,
                "direction": "out",
            },
        )
    )
    assert family_change["status"] == "invalid"
    assert "family cannot be changed" in family_change["diagnostics"][0]

    composite_edit = endpoints["assistant_proposal_preview"](
        proposal(
            "proposal_composite_port",
            composite,
            {
                "name": "boundary",
                "family": "wire",
                "description": None,
                "direction": "inout",
                "range": None,
            },
        )
    )
    assert composite_edit["status"] == "invalid"
    assert "source-bound Circuit Designer boundary workflow" in composite_edit["diagnostics"][0]


def test_document_projection_uses_semantic_row_ids() -> None:
    endpoints = _endpoints()
    with tempfile.TemporaryDirectory() as temporary:
        package_path = Path(temporary) / "projection.spec"
        write_test_package(package_path)
        endpoints["open_document"](OpenDocumentRequest(path=str(package_path)))
        batch = endpoints["document_a2ui"]()
    tables = [
        component["table"]
        for message in batch["messages"]
        for component in message.get("updateComponents", {}).get("components", [])
        if component.get("component") == "SpecTable"
    ]
    row_ids = [row["row_id"] for table in tables for row in table["rows"]]
    assert row_ids
    assert not any(row_id.endswith(("-0", "-1", "-2")) for row_id in row_ids)


def test_assistant_operation_schema_is_binding_specific_and_owner_validated(tmp_path: Path) -> None:
    from spec2gds.spec.spec_format.assistant import SUPPORTED_OPERATION_TYPES
    from spec2gds.spec.spec_format.assistant_operation_contract import _schema

    assert {branch["properties"]["type"]["const"] for branch in _schema()["oneOf"]} == SUPPORTED_OPERATION_TYPES
    package_path = tmp_path / "contract.spec"
    write_test_package(package_path)
    endpoints = _endpoints()
    opened = endpoints["open_document"](OpenDocumentRequest(path=str(package_path)))
    document_id = opened["document_id"]
    schema = endpoints["assistant_operation_schema"]
    document = schema(document_id, "document")
    assert document["schema_version"] == 1
    assert document["digest"].startswith("sha256:")
    assert {branch["properties"]["type"]["const"] for branch in document["operation_schema"]["oneOf"]} == SUPPORTED_OPERATION_TYPES
    from spec2gds.spec.spec_format.assistant_operation_contract import (
        validate_assistant_operations,
    )
    validate_assistant_operations("document", [{"operation_id": "create", "type": "create_entity", "kind": "component", "name": "gate"}])
    with pytest.raises(ValueError, match="owner schema"):
        validate_assistant_operations("document", [{"operation_id": "create", "type": "create_entity", "kind": "component"}])
    component = schema(document_id, "entity", "component", "component_leaf")
    component_types = {branch["properties"]["type"]["const"] for branch in component["operation_schema"]["oneOf"]}
    assert "upsert_component_port" in component_types
    assert "upsert_instance" in component_types  # Stable schema; ownership is checked semantically.
    design = schema(document_id, "entity", "design", opened["designs"][0]["ref"]["entity_id"])
    design_types = {branch["properties"]["type"]["const"] for branch in design["operation_schema"]["oneOf"]}
    assert "upsert_instance" in design_types
    assert "upsert_component_port" not in design_types
    assert component["digest"] != design["digest"]
    with pytest.raises(fastapi.HTTPException) as missing:
        schema("different-document", "document")
    assert missing.value.status_code == 409


def test_diagnostic_activity_and_download_stay_bound_to_the_selected_spec(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("SPEC_EDITOR_STATE_ROOT", str(tmp_path / "state"))
    app = create_app()
    endpoints = direct_api_endpoints(app)
    first_path = tmp_path / "first.spec"
    second_path = tmp_path / "second.spec"
    write_test_package(first_path)
    write_test_package(second_path)
    try:
        first = endpoints["open_document"](OpenDocumentRequest(path=str(first_path)))
        key = first["owner_document_key"]
        target = first["components"][0]["ref"]
        endpoints["open_document"](OpenDocumentRequest(path=str(second_path)))
        catalog = endpoints["entity_activities"]("component", target["entity_id"], owner_document_key=key)
        assert any(item["definition"]["activity_id"] == "reference.spec_summary" for item in catalog["activities"])
        assert endpoints["entity_actions"]("component", target["entity_id"], owner_document_key=key)["actions"] == []
        with pytest.raises(fastapi.HTTPException) as stale:
            endpoints["launch_activity"]("component", target["entity_id"], "reference.spec_summary",
                ActivityExecutionRequest(expected_source_revision_hash="sha256:" + "0" * 64), owner_document_key=key)
        assert stale.value.status_code == 409
        job = endpoints["launch_activity"]("component", target["entity_id"], "reference.spec_summary",
            ActivityExecutionRequest(expected_source_revision_hash=first["source_revision_hash"]), owner_document_key=key)
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            job = endpoints["execution"](job["execution_id"], owner_document_key=key)
            if job["status"] in {"succeeded", "failed", "cancelled"}:
                break
            time.sleep(0.02)
        assert job["status"] == "succeeded", job
        artifact_id = job["artifact_ids"][0]
        with pytest.raises(fastapi.HTTPException) as absent:
            endpoints["artifact_content"](artifact_id)
        assert absent.value.status_code == 404
        value = json.loads(endpoints["artifact_content"](artifact_id, owner_document_key=key).body)
        assert value["target"] == target
        assert value["source_revision_hash"] == first["source_revision_hash"]
        reopened = endpoints["open_document"](OpenDocumentRequest(path=str(first_path)))
        assert reopened["source_revision_hash"] == first["source_revision_hash"]
        assert json.loads(endpoints["artifact_content"](artifact_id, owner_document_key=key).body) == value
        second = endpoints["open_document"](OpenDocumentRequest(path=str(second_path)))
        assert endpoints["executions"](owner_document_key=second["owner_document_key"])["executions"] == []
    finally:
        app.state.activity_jobs.close()


def test_circuit_source_catalog_bridge_and_spec_refresh(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import spec2gds.spec.spec_format.v1_api as v1_api
    from spec2gds.spec.spec_format.catalog_import import (
        CatalogImportRequest,
        bounded_package,
    )
    from spec2gds.spec.spec_format.models import sha256_digest

    package_path = tmp_path / "catalog_bridge.spec"
    write_test_package(package_path)
    app = create_app()
    endpoints = direct_api_endpoints(app)
    try:
        opened = endpoints["open_document"](OpenDocumentRequest(path=str(package_path)))
        key = opened["owner_document_key"]

        registrations: list[dict[str, object]] = []
        refreshes: list[str] = []

        monkeypatch.setattr(
            v1_api,
            "publish_circuit_document",
            lambda doc, **_: type(
                "Launch",
                (),
                {
                    "document_id": doc["document_id"],
                    "editor_url": f"http://127.0.0.1:6012?document_id={doc['document_id']}",
                    "reused_session": False,
                },
            )(),
        )
        monkeypatch.setattr(
            v1_api,
            "register_circuit_source_binding",
            lambda *_, **kwargs: registrations.append(kwargs),
        )
        monkeypatch.setattr(
            v1_api,
            "refresh_circuit_source_session",
            lambda doc_id, **_: refreshes.append(doc_id) or True,
        )

        launched = endpoints["launch_circuit"](
            CircuitLaunchRequest(entity_kind="design", entity_id="design_subsystem_internal"),
            owner_document_key=key,
        )
        assert "catalog-import" in launched["source_binding"]["capabilities"]
        bearer = f"Bearer {registrations[0]['token']}"

        raw = (
            Path(__file__).resolve().parents[3]
            / "spec_catalog_service/catalog/logic/shift_comb/1.0.0/shift_comb.spec"
        ).read_bytes()
        source = bounded_package(raw)
        asset = next(a for a in source.assets if a.asset_id == "library_catalogue_v1")
        details = {
            "metadata": json.loads(source.to_package().files[asset.path]),
            "package_sha256": sha256_digest(raw),
            "evidence": [],
        }
        monkeypatch.setattr(app.state.catalog_client, "get", lambda path, **_: {"schema_version": 1, "hierarchy_supported": True, "path": path})
        monkeypatch.setattr(app.state.catalog_client, "release", lambda _req: (source, details))

        caps = endpoints["circuit_catalog_capabilities"](authorization=bearer)
        assert caps["hierarchy_supported"] is True

        req = CatalogImportRequest(
            component_key="k-shift",
            version="1.0.0",
            package_sha256=details["package_sha256"],
            expected_source_revision_hash="",
            functional_component_id="shift",
            contract_version="1.0.0",
            implementation_id="shift_comb",
            selected_via_default=True,
        )
        preview = endpoints["circuit_catalog_import"](
            v1_api.CircuitCatalogImportRequest(
                request_id="req-preview",
                base_source_revision_hash=launched["source_binding"]["base_source_revision_hash"],
                commit=False,
                request=req,
            ),
            authorization=bearer,
        )
        assert preview["accepted"] is True
        assert preview["preview"]["can_import"] is True

        stale = endpoints["circuit_catalog_import"](
            v1_api.CircuitCatalogImportRequest(
                request_id="req-stale",
                base_source_revision_hash="sha256:" + "0" * 64,
                commit=True,
                request=req,
            ),
            authorization=bearer,
        )
        assert stale["accepted"] is False
        assert stale["diagnostics"][0]["code"] == "source_revision_conflict"

        committed = endpoints["circuit_catalog_import"](
            v1_api.CircuitCatalogImportRequest(
                request_id="req-commit",
                base_source_revision_hash=launched["source_binding"]["base_source_revision_hash"],
                commit=True,
                request=req,
            ),
            authorization=bearer,
        )
        assert committed["accepted"] is True
        assert committed["reused"] is False
        assert committed["imported_component_id"]
        imported_def = next(
            c for c in committed["document"]["components"] if c["id"] == committed["imported_component_id"]
        )
        assert imported_def["appearance"]["properties"]["functional_component_id"] == "shift"
        # Idempotent replay matches exact committed result.
        assert (
            endpoints["circuit_catalog_import"](
                v1_api.CircuitCatalogImportRequest(
                    request_id="req-commit",
                    base_source_revision_hash=launched["source_binding"]["base_source_revision_hash"],
                    commit=True,
                    request=req,
                ),
                authorization=bearer,
            )
            == committed
        )

        # Spec-side catalog import triggers best-effort Circuit reload for open linked sessions.
        raw_mux = (
            Path(__file__).resolve().parents[3]
            / "spec_catalog_service/catalog/logic/multiplexer_comb/1.0.0/multiplexer_comb.spec"
        ).read_bytes()
        src_mux = bounded_package(raw_mux)
        asset_mux = next(a for a in src_mux.assets if a.asset_id == "library_catalogue_v1")
        det_mux = {
            "metadata": json.loads(src_mux.to_package().files[asset_mux.path]),
            "package_sha256": sha256_digest(raw_mux),
            "evidence": [],
        }
        monkeypatch.setattr(app.state.catalog_client, "release", lambda _req: (src_mux, det_mux))
        endpoints["commit_catalog_import"](
            CatalogImportRequest(
                component_key="k-mux",
                version="1.0.0",
                package_sha256=det_mux["package_sha256"],
                expected_source_revision_hash=committed["source_revision_hash"],
            ),
            owner_document_key=key,
        )
        assert launched["document_id"] in refreshes
    finally:
        app.state.activity_jobs.close()
