"""Checks for the saved FSM contract and generated Mealy behavior."""

from copy import deepcopy
from pathlib import Path
import subprocess
import tempfile

import pytest

from spec2gds.spec.activities.rtl.codegen import generate_project
from spec2gds.spec.activities.view import SpecAccess
from spec2gds.spec.spec_format.archive import SpecPackage
from spec2gds.spec.spec_format.component_verification import verify_target
from spec2gds.spec.spec_format.ir import InstanceIR, SpecRevision
from spec2gds.spec.spec_format.testing import _xml
from spec2gds.spec.spec_format.transactions import (
    CreateHardware, RenameComponentPort, SetFsm, SpecEditTransaction, UpsertInstance,
)

from test_rtl_activity import _wire_port


def edit(revision, *operations):
    result = SpecEditTransaction(revision.source_revision_hash, operations, "authoring").apply(revision)
    assert result.revision is not None, result.diagnostics
    return result.revision


def fixture():
    package = SpecPackage.create("fsm_test")
    ports = "".join(_wire_port(name, "in") for name in ("clk", "rst_n", "req"))
    ports += _wire_port("ack", "out", left="1", right="0")
    package.add_document("component", _xml(
        "component", "component_controller", "controller",
        f"<ipxact:model><ipxact:ports>{ports}</ipxact:ports></ipxact:model>",
    ))
    revision = SpecRevision.from_package(package)
    guard = {"kind": "compare", "port": "req", "op": "==", "value": "1"}
    graph = {
        "version": 1, "reset_state": "idle", "clock": "clk", "reset": "rst_n",
        "reset_active": 0, "reset_mode": "async", "defaults": {"ack": "0"},
        "states": {
            "idle": {"name": "Idle", "transitions": [
                {"id": "first", "target": "busy", "guard": guard, "outputs": {"ack": "1"}},
                {"id": "second", "target": "idle", "guard": guard, "outputs": {"ack": "2"}},
                {"id": "else", "target": "idle", "guard": None, "outputs": {"ack": "3"}},
            ]},
            "busy": {"name": "Busy", "transitions": []},
        },
    }
    return revision, revision.components[0].ref, graph


def project(revision, target):
    return generate_project(SpecAccess(revision, target), target)


def test_fsm_round_trip_and_source_changes():
    revision, ref, graph = fixture()
    saved = edit(revision, SetFsm(ref, graph, {}))
    assert "fsm-v1" in saved.manifest.required_features
    reopened = SpecRevision.from_package(SpecPackage.from_bytes(saved.to_package().to_bytes()))
    assert project(saved, ref).files == project(reopened, ref).files
    with_layout = edit(saved, SetFsm(ref, graph, {"idle": {"x": 50, "y": 5}}))
    assert [data for name, data in project(saved, ref).files.items() if name.endswith(".sv")] == [
        data for name, data in project(with_layout, ref).files.items() if name.endswith(".sv")
    ]
    renamed = edit(saved, RenameComponentPort(ref, "req", "request"))
    assert renamed.fsm(ref.entity_id).states["idle"].transitions[0].guard.port == "request"
    invalid = deepcopy(graph)
    invalid["defaults"]["ack"] = "4"
    result = SpecEditTransaction(saved.source_revision_hash, (SetFsm(ref, invalid, {}),), "authoring").apply(saved)
    assert not result.succeeded
    assert "Enter a value that fits" in " ".join(result.diagnostics)
    assert "fsm-v1" not in edit(saved, SetFsm(ref, None, {})).manifest.required_features


@pytest.mark.parametrize(("field", "message", "change"), [
    ("/reset_state", "Select a reset state.", lambda graph: graph.update(reset_state="")),
    ("/reset", "Select distinct clock and reset ports.", lambda graph: graph.update(reset="clk")),
    ("/clock", "unavailable", lambda graph: graph.update(clock="missing")),
    ("/defaults/ack", "Set a default", lambda graph: graph["defaults"].clear()),
    ("/defaults/ack", "fits port ack", lambda graph: graph["defaults"].update(ack="9")),
    ("/states/idle/transitions/0/guard/value", "unsigned decimal",
     lambda graph: graph["states"]["idle"]["transitions"][0]["guard"].update(value="-1")),
    ("/states/idle/transitions/0/guard/port", "Select an input",
     lambda graph: graph["states"]["idle"]["transitions"][0]["guard"].update(port="")),
])
def test_fsm_save_diagnostics(field, message, change):
    from spec2gds.spec.spec_format.fsm import save_diagnostics

    revision, ref, valid = fixture()
    invalid = deepcopy(valid)
    change(invalid)
    issues = save_diagnostics(revision.resolve(ref), invalid)
    assert any(item["path"] == field and message in item["message"] for item in issues)
    assert all(item["code"] == "fsm_field_invalid" and "pydantic" not in item["message"] for item in issues)
    assert save_diagnostics(revision.resolve(ref), valid) == []


@pytest.mark.extensive
def test_generated_mealy_behavior():
    revision, ref, graph = fixture()
    saved = edit(revision, SetFsm(ref, graph, {}), CreateHardware("design", "Top", "design_top"))
    result = verify_target(saved, ref)
    assert result["status"] == "passed", result["diagnostics"]
    design = saved.designs[0].ref
    saved = edit(saved, UpsertInstance(design, InstanceIR("control", saved.components[0].vlnv)))
    result = verify_target(saved, design)
    assert result["status"] == "passed", result["diagnostics"]
    generated = project(saved, ref)
    source_path = generated.source_fsms[0]["output_path"]
    root = Path(__file__).resolve().parents[4] / "temp"
    root.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="TEMP_fsm_verilator-", dir=root) as temporary:
        directory = Path(temporary)
        (directory / "dut.sv").write_bytes(generated.files[source_path])
        (directory / "bench.sv").write_text(f"""
module bench;
  logic clk = 0, rst_n = 1, req = 0;
  logic [1:0] ack;
  {generated.top_module} dut (.*);
  initial begin
    #1; rst_n = 0;
    #1; if (ack !== 0) $fatal;
    rst_n = 1;
    #1; if (ack !== 3) $fatal;
    req = 1;
    #1; if (ack !== 1 || clk !== 0) $fatal;
    clk = 1;
    #1; if (ack !== 0) $fatal;
    clk = 0; req = 0;
    #1; clk = 1;
    #1; if (ack !== 0) $fatal;
    rst_n = 0;
    #1; if (ack !== 0) $fatal;
    rst_n = 1;
    #1; if (ack !== 3) $fatal;
    $finish;
  end
endmodule
""")
        built = subprocess.run(["verilator", "--binary", "--timing", "--top-module", "bench", "dut.sv", "bench.sv"],
                               cwd=directory, capture_output=True, text=True, timeout=120)
        assert built.returncode == 0, built.stdout + built.stderr
        checked = subprocess.run(["./obj_dir/Vbench"], cwd=directory, capture_output=True, text=True, timeout=10)
        assert checked.returncode == 0, checked.stdout + checked.stderr
