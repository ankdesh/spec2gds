
from spec2gds.spec.spec_format.archive import SpecPackage
from spec2gds.spec.spec_format.design_interfaces import resolve_ports
from spec2gds.spec.spec_format.ir import SpecRevision
from spec2gds.spec.spec_format.transactions import (
    AddComponentPort,
    CreateHardware,
    SetStructCatalogue,
    SpecEditTransaction,
    StructuredPortInput,
)


def apply(revision, *ops):
    result = SpecEditTransaction(revision.source_revision_hash, ops).apply(revision)
    assert result.revision is not None, result.diagnostics
    return result.revision


def packed_revision():
    revision = SpecRevision.from_package(SpecPackage.create("packed"))
    revision = apply(revision, CreateHardware("component", "Source", "source"))
    return apply(
        revision,
        SetStructCatalogue(
            {"packet_t": {"name": "packet_t", "parameters": ["WIDTH"], "members": [
                {"name": "data", "range": "WIDTH-1:0"}, {"name": "valid"},
            ]}},
            {"BASE": {"name": "BASE", "value": "16", "rtl_type": "int"}},
        ),
        AddComponentPort(revision.components[0].ref, "out_packet",
                         StructuredPortInput("out", type_id="packet_t", bindings={"WIDTH": "BASE"})),
    )


def test_component_struct_round_trip_and_resolution():
    revision = packed_revision()
    reopened = SpecRevision.from_package(revision.to_package())
    port = reopened.components[0].ports[0]
    assert port.type_id == "packet_t"
    assert [member.name for member in port.members] == ["data", "valid"]
    shapes = resolve_ports(reopened.components[0], globals=reopened.struct_catalogue.ordered_parameters())
    assert [(m["name"], m["width"]) for m in shapes["out_packet"]["members"]] == [("data", 16), ("valid", 1)]


def connected_revision():
    from spec2gds.spec.spec_format.ir import ConnectionIR, ExternalPortEndpointIR, InstanceIR, PortEndpointIR
    from spec2gds.spec.spec_format.transactions import SetDesignInterface, UpsertConnection, UpsertInstance, WirePortInput

    revision = packed_revision()
    revision = apply(revision, CreateHardware("component", "Sink", "sink"), CreateHardware("design", "Top", "top"))
    source, sink = revision.components
    design = revision.designs[0].ref
    revision = apply(
        revision,
        AddComponentPort(sink.ref, "in_packet", StructuredPortInput("in", type_id="packet_t", bindings={"WIDTH": "BASE"})),
        AddComponentPort(sink.ref, "out_packet", StructuredPortInput("out", type_id="packet_t", bindings={"WIDTH": "BASE"})),
        AddComponentPort(source.ref, "data_in", WirePortInput("in", "BASE-1:0")),
        SetDesignInterface(design, (
            {"name": "sample", "direction": "in", "range": "BASE-1:0"},
            {"name": "result", "direction": "out", "range": "BASE-1:0"},
        ), ()),
        UpsertInstance(design, InstanceIR("source", source.vlnv)),
        UpsertInstance(design, InstanceIR("sink", sink.vlnv)),
        UpsertConnection(design, ConnectionIR("sample_link", "ad_hoc",
            port_endpoints=(PortEndpointIR("source", "data_in"),),
            external_ports=(ExternalPortEndpointIR("sample"),))),
        UpsertConnection(design, ConnectionIR("packet_link", "ad_hoc",
            port_endpoints=(PortEndpointIR("source", "out_packet"), PortEndpointIR("sink", "in_packet")))),
        UpsertConnection(design, ConnectionIR("data_link", "ad_hoc",
            port_endpoints=(PortEndpointIR("sink", "out_packet", member_id="data"),),
            external_ports=(ExternalPortEndpointIR("result"),))),
    )
    from spec2gds.spec.spec_format.sections import upsert_systemverilog_section

    package = revision.to_package()
    upsert_systemverilog_section(package, source.ref, "assign out_packet = {data_in, 1'b1};")
    upsert_systemverilog_section(package, sink.ref, """
logic [BASE-1:0] value;
assign value = in_packet.valid ? in_packet.data : '0;
assign out_packet = {value, in_packet.valid};
""")
    return SpecRevision.from_package(package)


def test_struct_member_projection_and_commit():
    from spec2gds.spec.spec_format.circuit_adapter import compile_circuit_sync_operations, project_design_to_circuit

    revision = connected_revision()
    projection = project_design_to_circuit(revision, "top")
    sink = next(item for item in projection.document["components"] if item["label"] == "Sink")
    member = next(item for item in sink["terminals"] if item["label"] == "out_packet.data")
    assert member["width"] == 16
    assert member["member_of"]
    saved = apply(revision, *compile_circuit_sync_operations(revision, projection, projection.document))
    links = {connection.name: connection for connection in saved.designs[0].connections}
    assert links["data_link"].port_endpoints[0].member_id == "data"
    assert links["packet_link"].port_endpoints[0].member_id is None


def test_struct_edit_rejects_connected_member_removal():
    revision = connected_revision()
    catalogue = revision.struct_catalogue
    types = {name: item.model_dump() for name, item in catalogue.types.items()}
    types["packet_t"]["members"] = ({"name": "valid"},)
    result = SpecEditTransaction(revision.source_revision_hash, (
        SetStructCatalogue(types, {name: item.model_dump() for name, item in catalogue.parameters.items()}),
    )).apply(revision)
    assert result.revision is None
    assert "out_packet.data" in " ".join(result.diagnostics)


def test_native_struct_rtl_lints_and_transfers_member(tmp_path):
    import subprocess

    from spec2gds.spec.activities.rtl.codegen import generate_project
    from spec2gds.spec.activities.view import SpecAccess
    from spec2gds.spec.spec_format.component_verification import verify_target

    revision = connected_revision()
    target = revision.designs[0].ref
    verification = verify_target(revision, target)
    assert verification["status"] == "passed", verification["diagnostics"]
    project = generate_project(SpecAccess(revision, target), target)
    for path, contents in project.files.items():
        file = tmp_path / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(contents)
    rtl = tmp_path / "rtl"
    assert (rtl / "files.f").read_text().splitlines()[0] == "spec2gds_spec_parameters.sv"
    assert "output struct packed" in (rtl / "components/Source.sv").read_text()
    assert "out_packet_struct.data" in (rtl / "designs/Top_top.sv").read_text()
    lint = subprocess.run(["make", "lint"], cwd=tmp_path, capture_output=True, text=True)
    assert lint.returncode == 0, lint.stdout + lint.stderr
    bench = tmp_path / "packed_tb.sv"
    bench.write_text(f"""
module packed_tb;
  logic [15:0] sample, result;
  {project.top_module} dut (.sample(sample), .result(result));
  initial begin
    sample = 16'hD24B;
    #1;
    if (result !== sample) $fatal(1, "Packed member transfer failed");
    $display("Packed member transfer passed");
    $finish;
  end
endmodule
""")
    compile_result = subprocess.run(
        ["verilator", "--binary", "--timing", "--top", "packed_tb", "-F", "rtl/files.f", "packed_tb.sv"],
        cwd=tmp_path, capture_output=True, text=True,
    )
    assert compile_result.returncode == 0, compile_result.stdout + compile_result.stderr
    simulation = subprocess.run([str(tmp_path / "obj_dir/Vpacked_tb")], cwd=tmp_path, capture_output=True, text=True)
    assert simulation.returncode == 0, simulation.stdout + simulation.stderr
    assert "Packed member transfer passed" in simulation.stdout


def test_equal_total_width_override_cannot_change_member_layout(tmp_path):
    import subprocess

    from spec2gds.spec.activities.rtl.codegen import generate_project
    from spec2gds.spec.activities.view import SpecAccess
    from spec2gds.spec.spec_format.ir import ConnectionIR, ExternalPortEndpointIR
    from spec2gds.spec.spec_format.transactions import SetDesignInterface, UpsertConnection

    revision = SpecRevision.from_package(SpecPackage.create("override"))
    revision = apply(revision, CreateHardware("design", "Top", "top"))
    target = revision.designs[0].ref
    revision = apply(
        revision,
        SetStructCatalogue(
            {"packet_t": {"name": "packet_t", "parameters": ["W"], "members": [
                {"name": "upper", "range": "W-1:0"}, {"name": "lower", "range": "9-W:0"},
            ]}},
            {},
        ),
        UpsertConnection(target, ConnectionIR("transfer", "ad_hoc", external_ports=(
            ExternalPortEndpointIR("from_packet"), ExternalPortEndpointIR("to_packet"),
        ))),
        SetDesignInterface(target, (
            {"name": "from_packet", "direction": "in", "family": "structured", "type_id": "packet_t", "bindings": {"W": "P"}},
            {"name": "to_packet", "direction": "out", "family": "structured", "type_id": "packet_t", "bindings": {"W": "5"}},
        ), ({"name": "P", "rtl_type": "int", "value": "5"},)),
    )
    project = generate_project(SpecAccess(revision, target), target)
    for path, contents in project.files.items():
        file = tmp_path / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(contents)
    command = ["verilator", "--lint-only", "--top-module", project.top_module, "-F", "rtl/files.f"]
    good = subprocess.run([*command, "-GP=5"], cwd=tmp_path, capture_output=True, text=True)
    assert good.returncode == 0, good.stderr
    bad = subprocess.run([*command, "-GP=6"], cwd=tmp_path, capture_output=True, text=True)
    assert bad.returncode != 0
    assert "Incompatible packed struct connection transfer" in bad.stderr

    revised = apply(revision, SetDesignInterface(target, (
        {"name": "from_packet", "direction": "in", "family": "structured", "type_id": "packet_t", "bindings": {"W": "P"}},
        {"name": "to_packet", "direction": "out", "family": "structured", "type_id": "packet_t", "bindings": {"W": "P"}},
    ), ({"name": "P", "rtl_type": "int", "value": "5"},)))
    valid_project = generate_project(SpecAccess(revised, target), target)
    for path, contents in valid_project.files.items():
        (tmp_path / path).write_bytes(contents)
    valid = subprocess.run([*command, "-GP=6"], cwd=tmp_path, capture_output=True, text=True)
    assert valid.returncode == 0, valid.stderr


def test_type_and_binding_parameter_scopes_are_distinct():
    from spec2gds.spec.spec_format.transactions import UpdateParameter

    revision = packed_revision()
    catalogue = revision.struct_catalogue
    source = revision.components[0]
    types = {name: item.model_dump() for name, item in catalogue.types.items()}
    types["packet_t"]["members"] = ({"name": "data", "range": "WIDTH+BASE+1_000-1:1_000"},)
    revision = apply(
        revision,
        SetStructCatalogue(types, {name: item.model_dump() for name, item in catalogue.parameters.items()}),
        UpdateParameter(source.ref, {"name": "BASE", "value": "3", "rtl_type": "int"}),
    )
    shapes = resolve_ports(revision.components[0], globals=revision.struct_catalogue.ordered_parameters())
    assert shapes["out_packet"]["members"][0]["width"] == 19
    entry = next(item for item in revision.manifest.documents if item.entity_id == source.ref.entity_id)
    xml = revision.to_package().files[entry.path].decode()
    assert "(BASE)+(spec2gds_spec_parameters::BASE)" in xml


def test_catalog_import_copies_type_and_rejects_global_parameter_conflicts():
    from spec2gds.spec.spec_format.catalog_import import CatalogImportRequest, prepare_import
    from spec2gds.spec.spec_format.models import sha256_digest

    source = packed_revision()
    target = SpecRevision.from_package(SpecPackage.create("destination"))
    digest = sha256_digest(source.to_package().to_bytes())
    details = {"metadata": {"root": source.components[0].ref.model_dump()}, "package_sha256": digest}
    request = CatalogImportRequest(component_key="packet-source", version="1.0.0", package_sha256=digest,
                                   expected_source_revision_hash=target.source_revision_hash)
    preview, imported = prepare_import(target, source, details, request)
    assert preview["can_import"]
    assert imported.components[0].ports[0].bindings == {"WIDTH": "BASE"}
    assert imported.struct_catalogue.types == source.struct_catalogue.types
    conflicting = apply(target, SetStructCatalogue({}, {"BASE": {"name": "BASE", "value": "3"}}))
    preview, rejected = prepare_import(conflicting, source, details,
        request.model_copy(update={"expected_source_revision_hash": conflicting.source_revision_hash}))
    assert rejected is None
    assert "Spec-wide parameter BASE" in preview["conflicts"][0]["reason"]
