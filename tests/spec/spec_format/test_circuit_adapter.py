"""Direct-port IP-XACT to Circuit Designer adapter tests."""

import copy
import json

import pytest

from spec2gds.spec.spec_format.archive import SpecPackage, SpecValidationError
from spec2gds.spec.spec_format.circuit_adapter import (
    CircuitAdapterError,
    compile_circuit_sync_operations,
    project_component_to_circuit,
    project_design_to_circuit,
    source_session_document_id,
)
from spec2gds.spec.spec_format.circuit_layouts import DesignCircuitLayoutV1, load_design_layout, upsert_design_layout
from spec2gds.spec.spec_format.ir import ConnectionIR, InstanceIR, PortEndpointIR, SpecRevision
from spec2gds.spec.spec_format.testing import _xml
from spec2gds.spec.spec_format.transactions import DeleteConnection, SetDesignInterface, SpecEditTransaction, UpsertConnection, UpsertInstance


def _direct_revision(*, connect_structured: bool = False, symbolic_slice: bool = False, bounds: tuple[str, str] = ("DATA_WIDTH-1", "0")) -> SpecRevision:
    package = SpecPackage.create("adapter_demo")
    package.add_document(
        "component",
        _xml(
            "component",
            "component_source",
            "source",
            f"""
  <ipxact:model><ipxact:ports>
    <ipxact:port><ipxact:name>data</ipxact:name><ipxact:wire>
      <ipxact:direction>inout</ipxact:direction>
      <ipxact:vectors><ipxact:vector><ipxact:left>{bounds[0]}</ipxact:left><ipxact:right>{bounds[1]}</ipxact:right></ipxact:vector></ipxact:vectors>
    </ipxact:wire></ipxact:port>
    <ipxact:port><ipxact:name>service</ipxact:name><ipxact:transactional>
      <ipxact:initiative>requires</ipxact:initiative>
    </ipxact:transactional></ipxact:port>
    <ipxact:port><ipxact:name>bundle</ipxact:name><ipxact:structured packed="true">
      <ipxact:struct direction="out"/>
      <ipxact:structPortTypeDefs><ipxact:structPortTypeDef><ipxact:typeName>bundle_struct_t</ipxact:typeName></ipxact:structPortTypeDef></ipxact:structPortTypeDefs>
    </ipxact:structured></ipxact:port>
  </ipxact:ports></ipxact:model>""",
        ),
    )
    package.add_document(
        "component",
        _xml(
            "component",
            "component_sink",
            "sink",
            f"""
  <ipxact:model><ipxact:ports>
    <ipxact:port><ipxact:name>data</ipxact:name><ipxact:wire>
      <ipxact:direction>in</ipxact:direction>
      <ipxact:vectors><ipxact:vector><ipxact:left>{bounds[0]}</ipxact:left><ipxact:right>{bounds[1]}</ipxact:right></ipxact:vector></ipxact:vectors>
    </ipxact:wire></ipxact:port>
    <ipxact:port><ipxact:name>bundle</ipxact:name><ipxact:structured packed="true">
      <ipxact:struct direction="in"/>
      <ipxact:structPortTypeDefs><ipxact:structPortTypeDef><ipxact:typeName>bundle_struct_t</ipxact:typeName></ipxact:structPortTypeDef></ipxact:structPortTypeDefs>
    </ipxact:structured></ipxact:port>
  </ipxact:ports></ipxact:model>""",
        ),
    )
    package.add_document(
        "design",
        _xml(
            "design",
            "design_direct",
            "direct",
            f"""
  <ipxact:componentInstances>
    <ipxact:componentInstance><ipxact:instanceName>source0</ipxact:instanceName><ipxact:componentRef vendor="spec2gds.example" library="demo" name="source" version="1.0"/></ipxact:componentInstance>
    <ipxact:componentInstance><ipxact:instanceName>sink0</ipxact:instanceName><ipxact:componentRef vendor="spec2gds.example" library="demo" name="sink" version="1.0"/></ipxact:componentInstance>
  </ipxact:componentInstances>
  <ipxact:adHocConnections><ipxact:adHocConnection>
    <ipxact:name>data_link</ipxact:name>
    <ipxact:portReferences>
      <ipxact:internalPortReference componentInstanceRef="source0" portRef="data">
        {'''<ipxact:partSelect><ipxact:range><ipxact:left>DATA_WIDTH-1</ipxact:left><ipxact:right>0</ipxact:right></ipxact:range></ipxact:partSelect>''' if symbolic_slice else ''}
      </ipxact:internalPortReference>
      <ipxact:internalPortReference componentInstanceRef="sink0" portRef="data"/>
    </ipxact:portReferences>
  </ipxact:adHocConnection>
  {'''<ipxact:adHocConnection>
    <ipxact:name>bundle_link</ipxact:name>
    <ipxact:portReferences>
      <ipxact:internalPortReference componentInstanceRef="source0" portRef="bundle"/>
      <ipxact:internalPortReference componentInstanceRef="sink0" portRef="bundle"/>
    </ipxact:portReferences>
  </ipxact:adHocConnection>''' if connect_structured else ''}
  </ipxact:adHocConnections>""",
        ),
    )
    return SpecRevision.from_package(package)


def test_projects_direct_ports_inout_and_opaque_vector_text() -> None:
    revision = _direct_revision()
    projection = project_design_to_circuit(revision, "design_direct")
    document = projection.document

    assert document["protocol_version"] == "circuit-designer.v1"
    assert document["design"]["id"] == "design_direct"
    assert [instance["label"] for instance in document["design"]["instances"]] == ["source0", "sink0"]
    assert len(document["design"]["nets"]) == 1
    assert document["design"]["nets"][0]["label"] == "data_link"
    terminals = [terminal for component in document["components"] for terminal in component["terminals"]]
    assert [terminal["direction"] for terminal in terminals] == ["inout", "input"]
    assert {terminal["width"] for terminal in terminals} == {"[DATA_WIDTH-1:0]"}
    assert projection.source_entity_kind == "design"
    assert projection.omitted_bus_items == ()
    assert set(projection.omitted_ports) == {"source.service", "source.bundle", "sink.bundle"}


@pytest.mark.parametrize("bounds, width", [(("3", "0"), 4), (("0", "3"), 4), (("7", "4"), 4), (("3", "3"), 1)])
def test_projects_concrete_vector_ranges_as_numeric_widths(bounds, width) -> None:
    revision = _direct_revision(bounds=bounds)
    document = project_design_to_circuit(revision, "design_direct").document
    terminals = [terminal for component in document["components"] for terminal in component["terminals"]]
    assert [terminal["width"] for terminal in terminals] == [width, width]
    assert all(type(terminal["width"]) is int for terminal in terminals)
    wire_range = None if bounds[1] == "0" else f"[{bounds[0]}:{bounds[1]}]"
    assert [terminal.get("wire_range") for terminal in terminals] == [wire_range, wire_range]


def test_reports_bus_interconnections_as_intentionally_omitted() -> None:
    from spec2gds.spec.spec_format.testing import build_test_package

    revision = SpecRevision.from_package(build_test_package())
    projection = project_design_to_circuit(revision, "design_subsystem_internal")

    assert projection.omitted_bus_items == ("link0",)
    assert projection.omitted_ports == ()
    assert projection.document["design"]["nets"] == []


def test_projects_a_leaf_component_as_one_preview_instance() -> None:
    revision = _direct_revision()
    projection = project_component_to_circuit(revision, "component_source")

    assert projection.source_entity_kind == "component"
    assert projection.source_entity_id == "component_source"
    assert projection.document["document_id"].endswith("_v2")
    assert projection.document["design"]["boundary_terminals"] == []
    assert projection.document["design"]["instances"] == [{
        "id": "component_source_preview",
        "label": "source",
        "component_id": "component_source",
        "parameter_values": {},
    }]
    assert projection.document["components"][0]["label"] == "source"
    assert projection.document["components"][0]["terminals"] == [{
        "id": "data",
        "label": "data",
        "direction": "inout",
        "width": "[DATA_WIDTH-1:0]",
        "category": "port",
    }]
    assert projection.omitted_ports == ("service", "bundle")


def test_rejects_a_design_connection_that_uses_a_non_wire_port() -> None:
    revision = _direct_revision(connect_structured=True)

    with pytest.raises(CircuitAdapterError, match="bundle is structured"):
        project_design_to_circuit(revision, "design_direct")


def test_preserves_symbolic_part_select_in_ir_but_marks_circuit_projection_unavailable() -> None:
    revision = _direct_revision(symbolic_slice=True)
    endpoint = revision.designs[0].connections[0].port_endpoints[0]

    assert endpoint.slice is None
    assert endpoint.symbolic_slice == "DATA_WIDTH-1:0"
    with pytest.raises(CircuitAdapterError, match="symbolic part-select DATA_WIDTH-1:0"):
        project_design_to_circuit(revision, "design_direct")


def test_round_trips_source_semantic_layout_and_numeric_slices() -> None:
    revision = _direct_revision(bounds=("3", "0"))
    session_id = source_session_document_id(revision, "design_direct")
    projection = project_design_to_circuit(
        revision, "design_direct", session_document_id=session_id, include_catalog=True
    )
    candidate = copy.deepcopy(projection.document)
    candidate["layout"]["instance_geometry"]["source0"] = {
        "x": 40, "y": 60, "width": 180, "height": 100, "pinned": True,
    }
    ranges = {"sink0:data": [{"name": "payload", "lsb": 1, "width": 2}]}
    candidate["layout"]["named_wire_ranges"] = ranges
    for endpoint in candidate["design"]["nets"][0]["endpoints"]:
        endpoint["slice"] = {"lsb": 1, "width": 2}
    operations = compile_circuit_sync_operations(revision, projection, candidate)
    result = SpecEditTransaction(revision.source_revision_hash, operations).apply(revision)

    assert result.succeeded, result.diagnostics
    assert result.revision is not None
    connection = next(item for item in result.revision.designs[0].connections if item.name == "data_link")
    assert connection.port_endpoints[0].slice is not None
    assert (connection.port_endpoints[0].slice.lsb, connection.port_endpoints[0].slice.width) == (1, 2)
    refreshed = project_design_to_circuit(
        result.revision, "design_direct", session_document_id=session_id, include_catalog=True
    )
    assert refreshed.document["layout"]["instance_geometry"]["source0"]["x"] == 40
    assert refreshed.document["layout"]["named_wire_ranges"] == ranges
    assert refreshed.document["document_id"] == session_id

    package = result.revision.to_package()
    layout_path = "annotations/circuit-layout/design_direct.json"
    malformed = json.loads(package.files[layout_path])
    malformed["instance_geometry"]["unknown_instance"] = {
        "x": 0, "y": 0, "width": -1, "height": 100,
    }
    package.files[layout_path] = json.dumps(malformed).encode()
    with pytest.raises(SpecValidationError, match="Invalid circuit layouts"):
        package.require_valid()


def test_saves_new_packed_type_and_converted_boundary_together() -> None:
    revision = _direct_revision(bounds=("3", "0"))
    design = revision.designs[0].ref
    added = SpecEditTransaction(revision.source_revision_hash, (
        SetDesignInterface(design, ({"name": "word", "direction": "in", "range": "7:0"},), ()),
    )).apply(revision)
    assert added.revision is not None, added.diagnostics
    revision = added.revision
    projection = project_design_to_circuit(revision, "design_direct", include_catalog=True)
    candidate = copy.deepcopy(projection.document)
    [word] = candidate["design"]["boundary_terminals"]
    word.update(struct_type="word_t", struct_bindings={}, struct_members=[
        {"name": "header", "left": 3, "right": 0}, {"name": "payload", "left": 3, "right": 0},
    ])
    candidate["struct_types"] = {"word_t": {"name": "word_t", "parameters": [], "members": [
        {"name": "header", "range": "3:0", "description": ""},
        {"name": "payload", "range": "3:0", "description": ""},
    ]}}
    operations = compile_circuit_sync_operations(revision, projection, candidate)
    saved = SpecEditTransaction(revision.source_revision_hash, operations).apply(revision)
    assert saved.revision is not None, saved.diagnostics
    reopened = project_design_to_circuit(saved.revision, "design_direct", include_catalog=True).document
    assert reopened["struct_types"]["word_t"] == candidate["struct_types"]["word_t"]
    assert [port["label"] for port in reopened["design"]["boundary_terminals"]] == ["word", "word.header", "word.payload"]


def test_round_trips_multi_sink_net_without_splitting_its_identity() -> None:
    revision = _direct_revision(bounds=("7", "0"))
    session_id = source_session_document_id(revision, "design_direct")
    projection = project_design_to_circuit(revision, "design_direct", session_document_id=session_id, include_catalog=True)
    candidate = copy.deepcopy(projection.document)
    sink = next(item for item in candidate["design"]["instances"] if item["id"] == "sink0")
    candidate["design"]["instances"].append({**sink, "id": "sink1", "label": "sink1"})
    net = candidate["design"]["nets"][0]
    net_id = net["id"]
    old_endpoints = copy.deepcopy(net["endpoints"])
    sink_endpoint = next(item for item in net["endpoints"] if item.get("instance_id") == "sink0")
    net["endpoints"].append({**sink_endpoint, "instance_id": "sink1"})
    result = SpecEditTransaction(revision.source_revision_hash, compile_circuit_sync_operations(revision, projection, candidate)).apply(revision)
    assert result.succeeded, result.diagnostics
    assert result.revision is not None
    reopened = SpecRevision.from_package(result.revision.to_package())
    refreshed = project_design_to_circuit(reopened, "design_direct", session_document_id=session_id, include_catalog=True)
    assert len(refreshed.document["design"]["nets"]) == 1
    saved = refreshed.document["design"]["nets"][0]
    assert saved["id"] == net_id
    assert saved["label"] == "data_link"
    assert len(saved["endpoints"]) == 3
    assert all(endpoint in saved["endpoints"] for endpoint in old_endpoints)


def _revision_with_routes(*, stale: bool) -> SpecRevision:
    revision = _direct_revision(bounds=("7", "0"))
    design = revision.designs[0]
    source, sink = design.instances
    result = SpecEditTransaction(revision.source_revision_hash, (
        UpsertInstance(design.ref, InstanceIR("source1", source.component_vlnv)),
        UpsertInstance(design.ref, InstanceIR("sink1", sink.component_vlnv)),
        UpsertInstance(design.ref, InstanceIR("sink2", sink.component_vlnv)),
        UpsertConnection(design.ref, ConnectionIR("other_net", "ad_hoc", port_endpoints=(
            PortEndpointIR("source1", "data"), PortEndpointIR("sink1", "data"),
        ))),
    ), "authoring").apply(revision)
    assert result.revision is not None, result.diagnostics

    def route(source_id: str, sink_id: str) -> dict:
        return {
            "vertices": [
                {"id": "from", "kind": "endpoint", "terminal_id": f"instance:{source_id}/port:data", "point": {"x": 120, "y": 80}},
                {"id": "to", "kind": "endpoint", "terminal_id": f"instance:{sink_id}/port:data", "point": {"x": 320, "y": 80}},
            ],
            "segments": [{"id": "wire", "from_vertex": "from", "to_vertex": "to", "locked": True}],
        }

    package = result.revision.to_package()
    upsert_design_layout(package, DesignCircuitLayoutV1(
        design=design.ref,
        instance_geometry={"source0": {"x": 20, "y": 20, "width": 100, "height": 80, "pinned": True}},
        net_routes={"data_link": route("source0", "sink2" if stale else "sink0"), "other_net": route("source1", "sink1")},
        label_geometry={"net:data_link": {"x": 160, "y": 90}, "net:other_net": {"x": 180, "y": 90}},
    ))
    return SpecRevision.from_package(package)


def test_projection_recovers_stale_route_without_changing_saved_spec() -> None:
    revision = _revision_with_routes(stale=True)
    design = revision.designs[0]
    before = revision.to_package().to_bytes()
    document = project_design_to_circuit(revision, design.ref.entity_id).document

    assert document["design"]["nets"][0]["endpoints"][1]["instance_id"] == "sink0"
    assert set(document["layout"]["net_routes"]) == {"other_net"}
    assert document["layout"]["net_routes"]["other_net"]["segments"][0]["locked"] is True
    assert document["layout"]["instance_geometry"]["source0"]["pinned"] is True
    assert "data_link" in document["layout"]["label_geometry"]
    assert revision.to_package().to_bytes() == before


@pytest.mark.parametrize("delete", [False, True])
def test_connection_edit_reconciles_saved_routes_at_end_of_transaction(delete: bool) -> None:
    revision = _revision_with_routes(stale=False)
    design = revision.designs[0]
    old_layout = load_design_layout(revision, design.ref)
    assert old_layout is not None
    operations = [DeleteConnection(design.ref, "data_link")]
    if not delete:
        operations.append(UpsertConnection(design.ref, ConnectionIR("data_link", "ad_hoc", port_endpoints=(
            PortEndpointIR("source0", "data"), PortEndpointIR("sink2", "data"),
        ))))
    result = SpecEditTransaction(revision.source_revision_hash, tuple(operations), "authoring").apply(revision)
    assert result.revision is not None, result.diagnostics
    layout = load_design_layout(result.revision, design.ref)
    assert layout is not None
    assert layout.net_routes == {"other_net": old_layout.net_routes["other_net"]}
    assert layout.instance_geometry == old_layout.instance_geometry
    assert ("net:data_link" in layout.label_geometry) is not delete
    assert load_design_layout(revision, design.ref) == old_layout


def test_round_trips_timing_markers_and_semantic_clock_assignments() -> None:
    revision = _direct_revision(bounds=("7", "0"))
    session_id = source_session_document_id(revision, "design_direct")
    projection = project_design_to_circuit(
        revision, "design_direct", session_document_id=session_id, include_catalog=True
    )
    candidate = copy.deepcopy(projection.document)
    candidate["timing"] = {
        "schema_version": 1,
        "clock_domains": [
            {"id": "default", "label": "clk", "signal": {"kind": "net", "id": "data_link"}},
            {"id": "io", "label": "io_clk", "color": "#7c5ce7"},
        ],
        "cycle_edges": [
            {"id": "edge_1", "x": 320, "label": "C1", "next_stage_label": "Execute", "locked": True},
        ],
        "subject_domain_overrides": {"instance:sink0": "io"},
        "leading_stage_label": "Decode",
    }
    result = SpecEditTransaction(
        revision.source_revision_hash,
        compile_circuit_sync_operations(revision, projection, candidate),
    ).apply(revision)

    assert result.succeeded, result.diagnostics
    assert result.revision is not None
    package = result.revision.to_package()
    timing_path = "annotations/circuit-timing/design_direct.json"
    stored = json.loads(package.files[timing_path])
    assert stored["subject_domain_overrides"] == {"instance:sink0": "io"}
    assert stored["clock_domains"][0]["signal"] == {"kind": "net", "id": "data_link"}
    refreshed = project_design_to_circuit(
        result.revision, "design_direct", session_document_id=session_id, include_catalog=True
    )
    assert refreshed.document["timing"] == candidate["timing"]

    stored["subject_domain_overrides"]["instance:missing"] = "io"
    package.files[timing_path] = json.dumps(stored).encode()
    with pytest.raises(SpecValidationError, match="Invalid circuit timing"):
        package.require_valid()


@pytest.mark.parametrize("place_instance", [False, True])
def test_round_trip_creates_a_real_local_component(place_instance: bool) -> None:
    revision = _direct_revision(bounds=("7", "0"))
    projection = project_design_to_circuit(
        revision,
        "design_direct",
        session_document_id=source_session_document_id(revision, "design_direct"),
        include_catalog=True,
    )
    candidate = copy.deepcopy(projection.document)
    candidate["components"].append({
        "id": "alu",
        "label": "Arithmetic unit",
        "origin": "local",
        "editable": True,
        "terminals": [
            {"id": "input", "label": "input", "direction": "input", "width": 1, "category": "port"},
            {"id": "output", "label": "output", "direction": "output", "width": 1, "category": "port"},
        ],
        "parameters": [],
        "appearance": {"renderer_key": "generic", "properties": {}},
    })
    if place_instance:
        candidate["design"]["instances"].append({
            "id": "alu0", "label": "alu0", "component_id": "alu", "parameter_values": {},
        })
    result = SpecEditTransaction(
        revision.source_revision_hash,
        compile_circuit_sync_operations(revision, projection, candidate),
    ).apply(revision)

    assert result.succeeded, result.diagnostics
    assert result.revision is not None
    component = result.revision.by_vlnv("component", "spec2gds.local:work:arithmetic_unit:1.0")
    assert component.display_name == "Arithmetic unit"
    refreshed = project_design_to_circuit(result.revision, "design_direct", include_catalog=True)
    assert next(item for item in refreshed.document["components"] if item["id"] == component.ref.entity_id)["label"] == "Arithmetic unit"
    assert refreshed.document["design"]["nets"] == projection.document["design"]["nets"]
    assert any(item.name == "alu0" for item in result.revision.designs[0].instances) == place_instance


@pytest.mark.parametrize("new_name", ["sink0", "replacement_sink"])
def test_replaces_instance_definition_atomically_with_same_id(new_name) -> None:
    revision = _direct_revision(bounds=("3", "0"))
    projection = project_design_to_circuit(revision, "design_direct", include_catalog=True)
    candidate = copy.deepcopy(projection.document)
    replacement = copy.deepcopy(next(item for item in candidate["components"] if item["id"] == "component_sink"))
    replacement.update(id="new_sink", label="Replacement sink", origin="local", editable=True)
    candidate["components"].append(replacement)
    instance = next(item for item in candidate["design"]["instances"] if item["id"] == "sink0")
    instance.update(component_id="new_sink", label=new_name)
    result = SpecEditTransaction(revision.source_revision_hash,
        compile_circuit_sync_operations(revision, projection, candidate)).apply(revision)
    assert result.succeeded, result.diagnostics
    refreshed = project_design_to_circuit(result.revision, "design_direct")
    saved = next(item for item in refreshed.document["design"]["instances"] if item["label"] == new_name)
    assert saved["component_id"] != "component_sink"
    assert len(refreshed.document["design"]["instances"]) == 2
    assert refreshed.document["design"]["nets"][0]["label"] == "data_link"
    assert result.revision.designs[0].connections[0].port_endpoints[1].instance_name == new_name
    assert revision.designs[0].instances[1].component_vlnv.endswith(":sink:1.0")


def test_replacement_with_missing_connected_port_leaves_source_unchanged() -> None:
    revision = _direct_revision(bounds=("3", "0"))
    before = revision.source_revision_hash
    projection = project_design_to_circuit(revision, "design_direct", include_catalog=True)
    candidate = copy.deepcopy(projection.document)
    candidate["components"].append({
        "id": "replacement", "label": "Empty replacement", "origin": "local", "editable": True,
        "terminals": [], "parameters": [], "appearance": {"renderer_key": "generic", "properties": {}},
    })
    candidate["design"]["instances"][1]["component_id"] = "replacement"
    with pytest.raises(CircuitAdapterError):
        compile_circuit_sync_operations(revision, projection, candidate)
    assert revision.source_revision_hash == before


def test_replacement_cannot_change_an_omitted_interface_connection() -> None:
    from spec2gds.spec.spec_format.testing import build_test_package
    revision = SpecRevision.from_package(build_test_package())
    projection = project_design_to_circuit(revision, "design_subsystem_internal", include_catalog=True)
    candidate = copy.deepcopy(projection.document)
    candidate["design"]["instances"][0]["component_id"] = "component_subsystem"
    with pytest.raises(CircuitAdapterError, match="omitted interface connection"):
        compile_circuit_sync_operations(revision, projection, candidate)


def test_catalog_provenance_projects_onto_appearance_and_variants() -> None:
    from pathlib import Path
    from spec2gds.spec.spec_format.catalog_import import (
        CatalogImportRequest,
        bounded_package,
    )
    from spec2gds.spec.spec_format.circuit_adapter import projected_component_id
    from spec2gds.spec.spec_format.models import sha256_digest
    from spec2gds.spec.spec_format.transactions import ImportCatalogPackage

    catalog_root = (
        Path(__file__).resolve().parents[3]
        / "spec_catalog_service/catalog/logic/multiplexer_comb/1.0.0/multiplexer_comb.spec"
    )
    raw = catalog_root.read_bytes()
    source = bounded_package(raw)
    asset = next(a for a in source.assets if a.asset_id == "library_catalogue_v1")
    meta = json.loads(source.to_package().files[asset.path])
    preset_checks = [
        {"kind": kind, "preset": preset_name, "status": "pass"}
        for preset_name in meta.get("presets", {})
        for kind in ("lint", "simulation", "parameter_validation")
    ]
    details = {
        "metadata": meta,
        "package_sha256": sha256_digest(raw),
        "evidence": [
            {
                "evidence_sha256": "sha256:ev",
                "report": {
                    "checks": [
                        {"kind": "package", "status": "pass"},
                        {"kind": "implementation", "status": "pass"},
                        {"kind": "determinism", "status": "pass"},
                        *preset_checks,
                    ]
                },
            }
        ],
    }

    destination = _direct_revision(bounds=("3", "0"))
    # Non-catalog baseline components keep empty appearance.properties.
    baseline_proj = project_design_to_circuit(destination, "design_direct", include_catalog=True)
    assert all(comp["appearance"]["properties"] == {} for comp in baseline_proj.document["components"])

    req = CatalogImportRequest(
        component_key="k-mux",
        version="1.0.0",
        package_sha256=details["package_sha256"],
        expected_source_revision_hash=destination.source_revision_hash,
        functional_component_id="multiplexer",
        contract_version="1.0.0",
        implementation_id="multiplexer_comb",
        selected_via_default=True,
    )
    imported = SpecEditTransaction(
        destination.source_revision_hash,
        (ImportCatalogPackage(source, details, req),),
        "authoring",
    ).apply(destination)
    assert imported.succeeded and imported.revision is not None

    from spec2gds.spec.spec_format.catalog_import import origins
    from spec2gds.spec.spec_format.ir import InstanceIR
    from spec2gds.spec.spec_format.transactions import UpsertInstance

    origin_root_id = origins(imported.revision)[0]["root"]["entity_id"]
    mux_comp = next(c for c in imported.revision.components if c.ref.entity_id == origin_root_id)
    width_param = mux_comp.parameters[0].name

    with_instance = SpecEditTransaction(
        imported.revision.source_revision_hash,
        (
            UpsertInstance(
                imported.revision.designs[0].ref,
                InstanceIR(
                    name="mux0",
                    component_vlnv=mux_comp.vlnv,
                    parameter_values=((width_param, "16"),),
                ),
            ),
        ),
        "authoring",
    ).apply(imported.revision)
    assert with_instance.succeeded and with_instance.revision is not None

    projection = project_design_to_circuit(with_instance.revision, "design_direct", include_catalog=True)
    primary_id = projected_component_id(projection, origin_root_id)
    assert primary_id is not None
    primary = next(comp for comp in projection.document["components"] if comp["id"] == primary_id)
    assert primary["appearance"]["properties"] == {
        "catalog_key": "k-mux",
        "catalog_version": "1.0.0",
        "functional_component_id": "multiplexer",
        "implementation_id": "multiplexer_comb",
        "catalog_impl_name": meta["implementation_name"],
        "catalog_impl_type": "body_sv",
        "contract_version": "1.0.0",
        "catalog_category": "logic",
        "functional_status": "reported_pass",
        "selected_via_default": True,
    }
    mux_inst = next(inst for inst in projection.document["design"]["instances"] if inst["label"] == "mux0")
    variant_comp = next(comp for comp in projection.document["components"] if comp["id"] == mux_inst["component_id"])
    assert (variant_comp["origin"], variant_comp["editable"]) == ("local", True)
    assert variant_comp["appearance"]["properties"]["functional_component_id"] == "multiplexer"
    assert variant_comp["appearance"]["properties"]["functional_status"] == "reported_pass"
