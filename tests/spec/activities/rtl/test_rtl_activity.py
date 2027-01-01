"""Acceptance tests for deterministic RTL project generation."""

from __future__ import annotations

import io
import json
import subprocess
import zipfile
from pathlib import Path

import pytest
from jinja2 import UndefinedError

from spec2gds.spec.activities import (
    ActivitySnapshot,
    LocalActivityScratchDirectory,
    SpecExtensionRegistry,
    activity_availability,
    invoke_activity,
)
from spec2gds.spec.activities.rtl import register_extensions
from spec2gds.spec.activities.rtl.codegen import _render_template
from spec2gds.spec.spec_format.archive import SpecPackage
from spec2gds.spec.spec_format.ir import SpecRevision
from spec2gds.spec.spec_format.models import ComponentComposition, EntityRef, sha256_digest
from spec2gds.spec.spec_format.sections import upsert_systemverilog_section
from spec2gds.spec.spec_format.testing import _xml, build_test_package


def _wire_port(
    name: str,
    direction: str,
    *,
    left: str | None = None,
    right: str | None = None,
) -> str:
    vectors = ""
    if left is not None and right is not None:
        vectors = f"""
      <ipxact:vectors><ipxact:vector><ipxact:left>{left}</ipxact:left><ipxact:right>{right}</ipxact:right></ipxact:vector></ipxact:vectors>"""
    return f"""
    <ipxact:port><ipxact:name>{name}</ipxact:name><ipxact:wire>
      <ipxact:direction>{direction}</ipxact:direction>{vectors}
    </ipxact:wire></ipxact:port>"""


def _rtl_package(
    *,
    symbolic: bool = False,
    nonwire: bool = False,
    mismatch: bool = False,
    multiple_driver: bool = False,
    reused_endpoint: bool = False,
    top_boundary: bool = False,
    multiple_boundary: bool = False,
) -> SpecPackage:
    package = SpecPackage.create("rtl_test")
    left = "WIDTH-1" if symbolic else "7"
    sink_left = "3" if mismatch else left
    producer_extra = """
    <ipxact:port><ipxact:name>service</ipxact:name><ipxact:transactional>
      <ipxact:initiative>requires</ipxact:initiative>
    </ipxact:transactional></ipxact:port>""" if nonwire else ""
    producer = package.add_document(
        "component",
        _xml(
            "component",
            "component_producer",
            "module",
            f"""
  <ipxact:model><ipxact:ports>
{_wire_port("data-out", "out", left=left, right="0")}
{_wire_port("wire", "in")}
{_wire_port("pad", "inout")}
{producer_extra}
  </ipxact:ports></ipxact:model>""",
        ),
    )
    unit = package.add_document(
        "component",
        _xml(
            "component",
            "component_unit",
            "unit",
            f"""
  <ipxact:model><ipxact:ports>
{_wire_port("din", "in", left=left, right="0")}
{_wire_port("dout", "out", left=left, right="0")}
{_wire_port("pad", "inout")}
{_wire_port("idle", "in")}
  </ipxact:ports></ipxact:model>""",
        ),
    )
    sink = package.add_document(
        "component",
        _xml(
            "component",
            "component_sink_rtl",
            "sink",
            f"""
  <ipxact:model><ipxact:ports>
{_wire_port("data", "in", left=sink_left, right="0")}
{_wire_port("status", "out")}
{_wire_port("probe", "inout")}
  </ipxact:ports></ipxact:model>""",
        ),
    )
    cluster = package.add_document(
        "component",
        _xml(
            "component",
            "component_cluster",
            "cluster",
            f"""
  <ipxact:model><ipxact:ports>
{_wire_port("ingress", "in", left=left, right="0")}
{_wire_port("egress", "out", left=left, right="0")}
{_wire_port("pad", "inout")}
  </ipxact:ports></ipxact:model>""",
        ),
    )

    if multiple_boundary:
        internal_connections = """
    <ipxact:adHocConnection><ipxact:name>ambiguous_boundary</ipxact:name><ipxact:portReferences>
      <ipxact:internalPortReference componentInstanceRef="u0" portRef="din"/>
      <ipxact:externalPortReference portRef="ingress"/>
      <ipxact:externalPortReference portRef="egress"/>
      <ipxact:externalPortReference portRef="pad"/>
    </ipxact:portReferences></ipxact:adHocConnection>"""
    else:
        internal_connections = """
    <ipxact:adHocConnection><ipxact:name>ingress_boundary</ipxact:name><ipxact:portReferences>
      <ipxact:internalPortReference componentInstanceRef="u0" portRef="din"/>
      <ipxact:externalPortReference portRef="ingress"/>
    </ipxact:portReferences></ipxact:adHocConnection>
    <ipxact:adHocConnection><ipxact:name>egress_boundary</ipxact:name><ipxact:portReferences>
      <ipxact:internalPortReference componentInstanceRef="u0" portRef="dout"/>
      <ipxact:externalPortReference portRef="egress"/>
    </ipxact:portReferences></ipxact:adHocConnection>
    <ipxact:adHocConnection><ipxact:name>pad_boundary</ipxact:name><ipxact:portReferences>
      <ipxact:internalPortReference componentInstanceRef="u0" portRef="pad"/>
      <ipxact:externalPortReference portRef="pad"/>
    </ipxact:portReferences></ipxact:adHocConnection>"""
    internal = package.add_document(
        "design",
        _xml(
            "design",
            "design_cluster_internal",
            "cluster_internal",
            f"""
  <ipxact:componentInstances>
    <ipxact:componentInstance><ipxact:instanceName>u0</ipxact:instanceName><ipxact:componentRef vendor="spec2gds.example" library="demo" name="unit" version="1.0"/></ipxact:componentInstance>
  </ipxact:componentInstances>
  <ipxact:adHocConnections>{internal_connections}
  </ipxact:adHocConnections>""",
        ),
    )

    extra_instances = ""
    extra_endpoints = ""
    if multiple_driver:
        extra_instances += """
    <ipxact:componentInstance><ipxact:instanceName>p1</ipxact:instanceName><ipxact:componentRef vendor="spec2gds.example" library="demo" name="module" version="1.0"/></ipxact:componentInstance>"""
        extra_endpoints += """
      <ipxact:internalPortReference componentInstanceRef="p1" portRef="data-out"/>"""
    if reused_endpoint:
        extra_instances += """
    <ipxact:componentInstance><ipxact:instanceName>s2</ipxact:instanceName><ipxact:componentRef vendor="spec2gds.example" library="demo" name="sink" version="1.0"/></ipxact:componentInstance>"""
    reused_connection = ""
    if reused_endpoint:
        reused_connection = """
    <ipxact:adHocConnection><ipxact:name>reused</ipxact:name><ipxact:portReferences>
      <ipxact:internalPortReference componentInstanceRef="p0" portRef="data-out"/>
      <ipxact:internalPortReference componentInstanceRef="s2" portRef="data"/>
    </ipxact:portReferences></ipxact:adHocConnection>"""
    root_boundary = ""
    if top_boundary:
        root_boundary = """
    <ipxact:adHocConnection><ipxact:name>root_boundary</ipxact:name><ipxact:portReferences>
      <ipxact:internalPortReference componentInstanceRef="p0" portRef="wire"/>
      <ipxact:externalPortReference portRef="root_in"/>
    </ipxact:portReferences></ipxact:adHocConnection>"""
    top = package.add_document(
        "design",
        _xml(
            "design",
            "design_rtl_top",
            "top",
            f"""
  <ipxact:componentInstances>
    <ipxact:componentInstance><ipxact:instanceName>p0</ipxact:instanceName><ipxact:componentRef vendor="spec2gds.example" library="demo" name="module" version="1.0"/></ipxact:componentInstance>
    <ipxact:componentInstance><ipxact:instanceName>c0</ipxact:instanceName><ipxact:componentRef vendor="spec2gds.example" library="demo" name="cluster" version="1.0"/></ipxact:componentInstance>
    <ipxact:componentInstance><ipxact:instanceName>s0</ipxact:instanceName><ipxact:componentRef vendor="spec2gds.example" library="demo" name="sink" version="1.0"/></ipxact:componentInstance>
    <ipxact:componentInstance><ipxact:instanceName>s1</ipxact:instanceName><ipxact:componentRef vendor="spec2gds.example" library="demo" name="sink" version="1.0"/></ipxact:componentInstance>{extra_instances}
  </ipxact:componentInstances>
  <ipxact:adHocConnections>
    <ipxact:adHocConnection><ipxact:name>p0</ipxact:name><ipxact:portReferences>
      <ipxact:internalPortReference componentInstanceRef="p0" portRef="data-out"/>
      <ipxact:internalPortReference componentInstanceRef="c0" portRef="ingress"/>{extra_endpoints}
    </ipxact:portReferences></ipxact:adHocConnection>
    <ipxact:adHocConnection><ipxact:name>fanout</ipxact:name><ipxact:portReferences>
      <ipxact:internalPortReference componentInstanceRef="c0" portRef="egress"/>
      <ipxact:internalPortReference componentInstanceRef="s0" portRef="data"/>
      <ipxact:internalPortReference componentInstanceRef="s1" portRef="data"/>
    </ipxact:portReferences></ipxact:adHocConnection>
    <ipxact:adHocConnection><ipxact:name>pads</ipxact:name><ipxact:portReferences>
      <ipxact:internalPortReference componentInstanceRef="p0" portRef="pad"/>
      <ipxact:internalPortReference componentInstanceRef="c0" portRef="pad"/>
    </ipxact:portReferences></ipxact:adHocConnection>{reused_connection}{root_boundary}
  </ipxact:adHocConnections>""",
        ),
    )
    package.manifest = package.manifest.model_copy(
        update={
            "entry_designs": [
                EntityRef(
                    document_id=package.manifest.document_id,
                    entity_id=top.entity_id,
                    entity_kind="design",
                )
            ],
            "component_compositions": [
                ComponentComposition(
                    component=EntityRef(
                        document_id=package.manifest.document_id,
                        entity_id=cluster.entity_id,
                        entity_kind="component",
                    ),
                    internal_design=EntityRef(
                        document_id=package.manifest.document_id,
                        entity_id=internal.entity_id,
                        entity_kind="design",
                    ),
                )
            ],
        }
    )
    del producer, unit, sink
    package.require_valid()
    return package


def _registry() -> SpecExtensionRegistry:
    registry = SpecExtensionRegistry()
    register_extensions(registry)
    return registry


def _tree(path: Path) -> dict[str, bytes]:
    return {
        item.relative_to(path).as_posix(): item.read_bytes()
        for item in sorted(path.rglob("*"))
        if item.is_file()
    }


def test_activity_generates_hierarchy_report_warnings_and_name_map(tmp_path: Path) -> None:
    source = SpecRevision.from_package(_rtl_package())
    snapshot = ActivitySnapshot.create(source, source.entry_designs()[0].ref)
    registry = _registry()
    definition = registry.activity("rtl.generate").definition
    availability = activity_availability(registry, "rtl.generate", snapshot)

    assert definition.version == "1.3.0"
    assert definition.scopes.entity_kinds == ("component", "design")
    assert definition.requires_workspace_output
    assert availability.available
    assert len(availability.diagnostics) == 6
    assert all(item.startswith("Warning: ") for item in availability.diagnostics)
    with pytest.raises(ValueError, match="requires a workspace"):
        invoke_activity(registry, "rtl.generate", snapshot)

    result = invoke_activity(
        registry,
        "rtl.generate",
        snapshot,
        LocalActivityScratchDirectory(tmp_path),
    )
    output = tmp_path / result.report["output_path"]
    assert result.report["top_module"] == "top_top"
    assert result.report["wrapper_generated"]
    assert result.report["module_count"] == 5
    assert result.report["component_module_count"] == 4
    assert result.report["instance_count"] == 5
    assert result.report["net_count"] == 6
    assert result.report["unconnected_port_count"] == 6
    assert result.report["warnings"] == list(availability.diagnostics)
    assert result.artifacts[0].role == "rtl.generation_report"
    assert json.loads(result.artifacts[0].data) == result.report

    mappings = result.report["name_mappings"]
    assert any(
        item["kind"] == "module"
        and item["source_name"] == "module"
        and item["rtl_name"] == "module_rtl"
        for item in mappings
    )
    assert any(
        item["kind"] == "port"
        and item["source_name"] == "data-out"
        and item["rtl_name"] == "data_out"
        for item in mappings
    )
    connection_mapping = next(
        item
        for item in mappings
        if item["kind"] == "connection" and item["source_name"] == "p0"
    )
    assert connection_mapping["rtl_name"].startswith("p0_")

    producer = (output / "rtl/components/module_rtl.sv").read_text()
    cluster = (output / "rtl/components/cluster.sv").read_text()
    top = (output / "rtl/designs/top_top.sv").read_text()
    assert "output wire [7:0] data_out" in producer
    assert "input wire wire_rtl" in producer
    assert "assign data_out = '0;" in producer
    assert "assign pad = 'z;" in producer
    assert "wire _unused_ok;" in producer
    assert ".din(ingress)" in cluster
    assert ".dout(egress)" in cluster
    assert ".idle('0)" in cluster
    assert top.count("sink ") == 2
    assert ".wire_rtl('0)" in top
    assert top.count(".status()") == 2
    assert top.count(".probe()") == 2
    assert "wire [7:0] fanout;" in top
    assert "`default_nettype wire" in top
    assert "components/sink.sv" in (output / "rtl/files.f").read_text()
    assert "--top-module $(TOP_MODULE) -F rtl/files.f" in (
        output / "Makefile"
    ).read_text()


def test_internal_design_uses_owning_component_as_top(tmp_path: Path) -> None:
    source = SpecRevision.from_package(_rtl_package())
    internal = next(
        item for item in source.designs if item.ref.entity_id == "design_cluster_internal"
    )
    result = invoke_activity(
        _registry(),
        "rtl.generate",
        ActivitySnapshot.create(source, internal.ref),
        LocalActivityScratchDirectory(tmp_path),
    )
    output = tmp_path / result.report["output_path"]

    assert result.report["top_module"] == "cluster"
    assert not result.report["wrapper_generated"]
    assert result.report["module_count"] == 2
    assert result.report["instance_count"] == 1
    assert not (output / "rtl/designs").exists()
    assert (output / "rtl/components/cluster.sv").is_file()


def test_sv_bodies_survive_activity_snapshot_and_render_with_v2_provenance(
    tmp_path: Path,
) -> None:
    package = _rtl_package()
    initial = SpecRevision.from_package(package)
    unit = initial.by_vlnv("component", "spec2gds.example:demo:unit:1.0")
    cluster = initial.by_vlnv("component", "spec2gds.example:demo:cluster:1.0")
    internal = next(item for item in initial.designs if item.ref.entity_id == "design_cluster_internal")
    unit_body = upsert_systemverilog_section(package, unit.ref, "// Preserve this design note.\nassign dout = din;\nassign pad = 'z;\n")
    design_body = upsert_systemverilog_section(package, internal.ref, "logic design_marker;\n")

    source = SpecRevision.from_package(package)
    target = source.entry_designs()[0]
    snapshot = ActivitySnapshot.from_bytes(ActivitySnapshot.create(source, target.ref).to_bytes())
    result = invoke_activity(
        _registry(),
        "rtl.generate",
        snapshot,
        LocalActivityScratchDirectory(tmp_path),
    )
    output = tmp_path / result.report["output_path"]
    unit_source = (output / "rtl/components/unit.sv").read_text()
    cluster_source = (output / "rtl/components/cluster.sv").read_text()
    manifest = json.loads((output / "generation-manifest.json").read_text())

    assert "output logic [7:0] dout" in unit_source
    assert "inout wire pad" in unit_source
    assert "assign dout = '0;" not in unit_source
    assert "_unused_ok" not in unit_source
    assert unit_body.content.rstrip() in unit_source
    for module in (output / "rtl").rglob("*.sv"):
        source_text = module.read_text()
        assert "`line " not in source_text
        assert "// Generated from IP-XACT" not in source_text
        assert "// SystemVerilog section:" not in source_text
    assert "    unit u0 (\n        ." in cluster_source
    assert "\n\nendmodule\n\n`default_nettype wire\n" in unit_source
    assert cluster_source.index("unit u0") < cluster_source.index("logic design_marker")
    assert manifest["schema_version"] == "spec2gds.rtl-generation.v3"
    assert {item["section_id"] for item in manifest["source_sections"]} >= {
        design_body.section_id,
    }
    assert {item["section_id"] for item in result.report["source_sections"]} >= {
        design_body.section_id,
    }


@pytest.mark.parametrize(
    ("package", "target_id", "messages"),
    [
        (build_test_package, "design_top_a", ("bus interface",)),
        (lambda: _rtl_package(nonwire=True), "design_rtl_top", ("transactional",)),
        (lambda: _rtl_package(symbolic=True), "design_rtl_top", ("WIDTH",)),
        (lambda: _rtl_package(mismatch=True), "design_rtl_top", ("incompatible ranges",)),
        (lambda: _rtl_package(multiple_driver=True), "design_rtl_top", ("multiple ordinary drivers",)),
        (lambda: _rtl_package(reused_endpoint=True), "design_rtl_top", ("reuses endpoint",)),
        (lambda: _rtl_package(multiple_boundary=True), "design_rtl_top", ("bidirectional endpoint with multiple external",)),
    ],
)
def test_preflight_aggregates_fatal_topology_without_output(
    tmp_path: Path,
    package,
    target_id: str,
    messages: tuple[str, ...],
) -> None:
    source = SpecRevision.from_package(package())
    target = next(item for item in source.designs if item.ref.entity_id == target_id)
    snapshot = ActivitySnapshot.create(source, target.ref)
    registry = _registry()
    availability = activity_availability(registry, "rtl.generate", snapshot)

    assert not availability.available
    assert all(any(message in item for item in availability.diagnostics) for message in messages)
    assert all(item.startswith(("Error: ", "Warning: ")) for item in availability.diagnostics)
    with pytest.raises(ValueError, match="unavailable"):
        invoke_activity(
            registry,
            "rtl.generate",
            snapshot,
            LocalActivityScratchDirectory(tmp_path),
        )
    assert not list(tmp_path.rglob("generation-manifest.json"))


def test_generation_is_byte_identical_and_removes_stale_files(tmp_path: Path) -> None:
    source = SpecRevision.from_package(_rtl_package())
    snapshot = ActivitySnapshot.create(source, source.entry_designs()[0].ref)
    workspace = LocalActivityScratchDirectory(tmp_path)
    first = invoke_activity(_registry(), "rtl.generate", snapshot, workspace)
    output = tmp_path / first.report["output_path"]
    first_tree = _tree(output)
    project_zip = first.artifacts[1]
    assert (project_zip.role, project_zip.name, project_zip.media_type) == (
        "rtl.project_zip", "rtl-project.zip", "application/zip",
    )
    with zipfile.ZipFile(io.BytesIO(project_zip.data)) as archive:
        assert archive.namelist() == sorted(first_tree)
        assert {name: archive.read(name) for name in archive.namelist()} == first_tree
        manifest = json.loads(archive.read("generation-manifest.json"))
        for item in manifest["files"]:
            data = archive.read(item["path"])
            assert (item["sha256"], item["size"]) == (sha256_digest(data), len(data))
    (output / "stale.sv").write_text("stale")

    second = invoke_activity(_registry(), "rtl.generate", snapshot, workspace)
    assert _tree(output) == first_tree
    assert second.artifacts[1].data == project_zip.data
    assert second.report["tree_sha256"] == first.report["tree_sha256"]
    manifest = json.loads((output / "generation-manifest.json").read_text())
    assert manifest["activity_id"] == "rtl.generate"
    assert manifest["top_module"] == "top_top"
    assert manifest["warnings"] == second.report["warnings"]
    assert "generation-manifest.json" not in {item["path"] for item in manifest["files"]}


def test_new_source_revision_replaces_the_same_managed_folder(tmp_path: Path) -> None:
    first_source = SpecRevision.from_package(_rtl_package())
    workspace = LocalActivityScratchDirectory(tmp_path)
    first = invoke_activity(
        _registry(),
        "rtl.generate",
        ActivitySnapshot.create(first_source, first_source.entry_designs()[0].ref),
        workspace,
    )

    updated_package = _rtl_package()
    updated_package.narrative = updated_package.narrative.model_copy(
        update={"title": "Updated RTL source"}
    )
    second_source = SpecRevision.from_package(updated_package)
    second = invoke_activity(
        _registry(),
        "rtl.generate",
        ActivitySnapshot.create(second_source, second_source.entry_designs()[0].ref),
        workspace,
    )

    assert second.report["output_path"] == "rtl/updated-rtl-source/top"
    assert (tmp_path / first.report["output_path"]).is_dir()
    assert second.report["source_revision_hash"] != first.report["source_revision_hash"]
    assert second.report["tree_sha256"] != first.report["tree_sha256"]
    manifest = json.loads(
        (
            tmp_path
            / second.report["output_path"]
            / "generation-manifest.json"
        ).read_text()
    )
    assert manifest["source_revision_hash"] == second_source.source_revision_hash


def test_activity_refuses_to_replace_an_unmanaged_destination(tmp_path: Path) -> None:
    source = SpecRevision.from_package(_rtl_package())
    target = source.entry_designs()[0]
    from spec2gds.spec.spec_format.naming import generated_path
    unmanaged = tmp_path / generated_path(source, target.ref, "rtl")
    unmanaged.mkdir(parents=True)
    (unmanaged / "manual.sv").write_text("module manual; endmodule\n")

    with pytest.raises(ValueError, match="unmanaged generated directory"):
        invoke_activity(
            _registry(),
            "rtl.generate",
            ActivitySnapshot.create(source, target.ref),
            LocalActivityScratchDirectory(tmp_path),
        )
    assert (unmanaged / "manual.sv").is_file()


def test_packaged_templates_reject_incomplete_contexts() -> None:
    with pytest.raises(UndefinedError):
        _render_template("module.sv.j2", module_name="incomplete")


@pytest.mark.extensive
def test_extracted_project_lints_and_runs_with_required_verilator(tmp_path: Path) -> None:
    version = subprocess.run(
        ["verilator", "--version"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    assert version.startswith("Verilator 5.")
    source = SpecRevision.from_package(_rtl_package())
    result = invoke_activity(
        _registry(),
        "rtl.generate",
        ActivitySnapshot.create(source, source.entry_designs()[0].ref),
        LocalActivityScratchDirectory(tmp_path),
    )
    extracted = tmp_path / "extracted"
    with zipfile.ZipFile(io.BytesIO(result.artifacts[1].data)) as archive:
        archive.extractall(extracted)
    subprocess.run(["make", "lint"], cwd=extracted, check=True, timeout=60)
    subprocess.run(["make", "smoke"], cwd=extracted, check=True, timeout=90)


def test_unknown_top_level_boundary_is_rejected_in_source():
    with pytest.raises(ValueError, match="root_in"):
        SpecRevision.from_package(_rtl_package(top_boundary=True))


@pytest.mark.extensive
def test_generated_bus_connections_preserve_bit_order_and_fanout(tmp_path: Path) -> None:
    package = SpecPackage.create("bus_operations")
    ports = (
        ("a", "in", 4), ("b", "in", 4), ("packed_word", "out", 8),
        ("pattern", "in", 2), ("repeated_word", "out", 6),
        ("bus", "in", 8), ("hi", "out", 4), ("lo", "out", 4),
    )
    port_xml = "".join(_wire_port(name, direction, left=str(width - 1), right="0")
                       for name, direction, width in ports)
    component = package.add_document(
        "component", _xml("component", "component_bus_ops", "bus_ops",
                          f"<ipxact:model><ipxact:ports>{port_xml}</ipxact:ports></ipxact:model>"),
    )

    def reference(port: str, bounds: tuple[int, int] | None) -> str:
        part = (
            f"<ipxact:partSelect><ipxact:range><ipxact:left>{bounds[0]}</ipxact:left>"
            f"<ipxact:right>{bounds[1]}</ipxact:right></ipxact:range></ipxact:partSelect>"
            if bounds is not None else ""
        )
        return f'<ipxact:externalPortReference portRef="{port}">{part}</ipxact:externalPortReference>'

    nets = {
        "concat_a": [("a", None), ("packed_word", (7, 4))],
        "concat_b": [("b", None), ("packed_word", (3, 0))],
        "repeat": [("pattern", None), ("repeated_word", (5, 4)),
                   ("repeated_word", (3, 2)), ("repeated_word", (1, 0))],
        "split_hi": [("bus", (7, 4)), ("hi", None)],
        "split_lo": [("bus", (3, 0)), ("lo", None)],
    }
    connection_xml = "".join(
        f"<ipxact:adHocConnection><ipxact:name>{name}</ipxact:name><ipxact:portReferences>"
        + "".join(reference(port, bounds) for port, bounds in endpoints)
        + "</ipxact:portReferences></ipxact:adHocConnection>"
        for name, endpoints in nets.items()
    )
    design = package.add_document(
        "design", _xml("design", "design_bus_ops", "bus_ops_design",
                       f"<ipxact:adHocConnections>{connection_xml}</ipxact:adHocConnections>"),
    )
    component_ref = EntityRef(document_id=package.manifest.document_id, entity_id=component.entity_id, entity_kind="component")
    design_ref = EntityRef(document_id=package.manifest.document_id, entity_id=design.entity_id, entity_kind="design")
    package.manifest = package.manifest.model_copy(update={
        "component_compositions": [ComponentComposition(component=component_ref, internal_design=design_ref)],
    })
    revision = SpecRevision.from_package(package)
    result = invoke_activity(
        _registry(), "rtl.generate", ActivitySnapshot.create(revision, component_ref),
        LocalActivityScratchDirectory(tmp_path),
    )
    output = tmp_path / result.report["output_path"]
    testbench = tmp_path / "bus_test.sv"
    testbench.write_text("""
module bus_test;
    wire [7:0] packed_word;
    wire [5:0] repeated_word;
    wire [3:0] hi, lo;
    bus_ops dut(.a(4'hA), .b(4'h3), .packed_word(packed_word),
        .pattern(2'b10), .repeated_word(repeated_word), .bus(8'hA3), .hi(hi), .lo(lo));
    initial begin
        #1;
        if (packed_word !== 8'hA3 || repeated_word !== 6'b101010 || {hi, lo} !== 8'hA3)
            $fatal(1, "Bus operation returned the wrong bits");
        $finish;
    end
endmodule
""")
    subprocess.run(
        ["verilator", "--binary", "--timing", "--top-module", "bus_test", "--Mdir", "obj",
         str(output / "rtl/components/bus_ops.sv"), str(testbench)],
        cwd=tmp_path, check=True, timeout=90,
    )
    subprocess.run([str(tmp_path / "obj/Vbus_test")], cwd=tmp_path, check=True, timeout=30)
