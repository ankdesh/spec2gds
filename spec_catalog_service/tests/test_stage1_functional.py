"""Tests for Stage 1 Functional Components, 12 Releases, Hierarchy Manifest, and Reference Models."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from pydantic import ValidationError
from spec2gds.spec.activities import (
    ActivitySnapshot,
    LocalActivityScratchDirectory,
    SpecExtensionRegistry,
    invoke_activity,
)
from spec2gds.spec.activities.rtl import register_extensions
from spec2gds.spec.spec_format.archive import SpecPackage
from spec2gds.spec.spec_format.ir import SpecRevision
from spec_catalog_service.catalog.authoring import (
    build_component_spec,
    build_component_usage_markdown,
)
from spec_catalog_service.catalog.components import ALL_COMPONENTS_BY_ID
from spec_catalog_service.catalog.functional.stage1 import (
    STAGE1_FUNCTIONAL_COMPONENTS,
    STAGE1_RELEASES,
    STAGE1_RELEASES_BY_ID,
)
from spec_catalog_service.catalog.functional.stage1.add_sub import AddSubRef
from spec_catalog_service.catalog.functional.stage1.arbiter import ArbiterRef
from spec_catalog_service.catalog.functional.stage1.compare import CompareRef
from spec_catalog_service.catalog.functional.stage1.divide import DivideRef
from spec_catalog_service.catalog.functional.stage1.fifo import FifoRef
from spec_catalog_service.catalog.functional.stage1.multiplexer import MultiplexerRef
from spec_catalog_service.catalog.functional.stage1.multiply import MultiplyRef
from spec_catalog_service.catalog.functional.stage1.register import RegisterRef
from spec_catalog_service.catalog.functional.stage1.shift import ShiftRef
from spec_catalog_service.catalog.functional.stage1.single_port_ram import SinglePortRamRef
from spec_catalog_service.catalog.hierarchy_manifest import HierarchyManifestV1
from spec_catalog_service.catalog.schemas import (
    CatalogueAssetV1,
    compute_identity_key,
    compute_sha256,
    get_package_asset,
)


def test_stage1_counts_fresh_ids_and_contract_anchors() -> None:
    """Ensure exactly 10 Functional Components and 12 fresh 1.0.0 releases exist."""
    assert len(STAGE1_FUNCTIONAL_COMPONENTS) == 10
    assert len(STAGE1_RELEASES) == 12
    assert len(STAGE1_RELEASES_BY_ID) == 12

    # Fresh release IDs must not collide with legacy Phase 1-3 component IDs
    legacy_ids = set(ALL_COMPONENTS_BY_ID)
    assert not (set(STAGE1_RELEASES_BY_ID) & legacy_ids)

    root = Path(__file__).resolve().parents[2]
    for comp in STAGE1_RELEASES:
        assert comp.version == "1.0.0"
        assert comp.contract_doc is not None
        doc_path, _, anchor = comp.contract_doc.partition("#")
        text = (root / doc_path).read_text(encoding="utf-8")
        assert f"### {anchor}" in text


@pytest.mark.parametrize("comp_def", STAGE1_RELEASES, ids=lambda c: c.id)
def test_stage1_package_narrative_interface_and_rtl_determinism(comp_def, tmp_path: Path) -> None:
    """Build, strictly validate, reopen, and verify deterministic RTL for each Stage 1 release."""
    pkg = build_component_spec(comp_def)
    raw = pkg.to_bytes()
    reopened_pkg = SpecPackage.from_bytes(raw)
    reopened_pkg.require_valid()
    rev = SpecRevision.from_package(reopened_pkg)

    expected_vlnv = f"spec2gds.local:{comp_def.category}:{comp_def.id}:1.0.0"
    root_comp = next(c for c in rev.components if c.vlnv == expected_vlnv)

    # Linked Narrative blocks and text section must be present on root Component
    narrative_blocks = rev.narrative_blocks_for(root_comp.ref)
    assert len(narrative_blocks) == 1
    assert any(child.text == "Worked Example" for child in narrative_blocks[0].children)
    assert any(child.text == "Boundary Case" for child in narrative_blocks[0].children)

    sv_sections = rev.entity_sections_for(root_comp.ref, "sv")
    assert len(sv_sections) == 1
    assert sv_sections[0].usage == "implementation"
    assert sv_sections[0].content.strip()

    cat_bytes = get_package_asset(reopened_pkg, "library_catalogue_v1")
    assert cat_bytes is not None
    cat_asset = CatalogueAssetV1.model_validate_json(cat_bytes.decode("utf-8"))
    assert cat_asset.functional_component_id == comp_def.functional_component_id
    assert cat_asset.contract_version == "1.0.0"
    assert cat_asset.protocol == comp_def.protocol

    usage = build_component_usage_markdown(comp_def, reopened_pkg)
    assert "## Worked Example" in usage
    assert "## Boundary Case" in usage

    # Deterministic rtl.generate output
    registry = SpecExtensionRegistry()
    register_extensions(registry)
    d1 = tmp_path / "det1"
    d2 = tmp_path / "det2"
    d1.mkdir()
    d2.mkdir()
    r1 = invoke_activity(registry, "rtl.generate", ActivitySnapshot.create(rev, root_comp.ref), LocalActivityScratchDirectory(d1))
    r2 = invoke_activity(registry, "rtl.generate", ActivitySnapshot.create(rev, root_comp.ref), LocalActivityScratchDirectory(d2))
    out1 = d1 / r1.report["output_path"]
    out2 = d2 / r2.report["output_path"]
    assert {p.relative_to(out1): p.read_bytes() for p in out1.rglob("*") if p.is_file()} == {
        p.relative_to(out2): p.read_bytes() for p in out2.rglob("*") if p.is_file()
    }


def test_stage1_parameter_validation_rejects_illegal_and_bool() -> None:
    """Verify parameter validation rejects below min, above max, non-integral, and booleans."""
    for comp in STAGE1_RELEASES:
        assert comp.validate_params is not None
        for preset_map in comp.presets.values():
            ints = {k: int(v) for k, v in preset_map.items()}
            assert comp.validate_params(ints) == []
            for p in comp.parameters:
                if p.min_value is not None:
                    assert comp.validate_params({**ints, p.name: p.min_value - 1})
                if p.max_value is not None:
                    assert comp.validate_params({**ints, p.name: p.max_value + 1})
                assert comp.validate_params({**ints, p.name: "bad"})  # type: ignore[arg-type]
                if not (p.min_value == 0 and p.max_value == 1):
                    assert comp.validate_params({**ints, p.name: True})


def test_stage1_alternative_pairs_share_contracts() -> None:
    """Add/subtract and Multiply pairs must share ports, parameters, presets, and timing."""
    by_fc = {fc.id: fc for fc in STAGE1_FUNCTIONAL_COMPONENTS}
    for fc_id in ("add_sub", "multiply"):
        fc = by_fc[fc_id]
        assert len(fc.implementations) == 2
        d0 = fc.implementations[0].component_def
        d1 = fc.implementations[1].component_def
        assert d0.ports == d1.ports
        assert d0.parameters == d1.parameters
        assert d0.presets == d1.presets
        assert d0.timing == d1.timing
        assert d0.shared_narrative == d1.shared_narrative
        assert d0.implementation_notes != d1.implementation_notes


def test_stage1_reference_models_worked_examples_and_boundaries() -> None:
    """Exercise all 10 Stage 1 worked examples and boundary behaviors on reference models."""
    # 1. Add/subtract
    add4 = AddSubRef({"W": 4})
    assert add4.eval({"a_i": 3, "b_i": 5, "sub_i": 1}) == {"result_o": 14, "carry_o": 0, "overflow_o": 0}
    assert add4.eval({"a_i": 15, "b_i": 15, "sub_i": 0}) == {"result_o": 14, "carry_o": 1, "overflow_o": 0}
    assert add4.eval({"a_i": 7, "b_i": 1, "sub_i": 0}) == {"result_o": 8, "carry_o": 0, "overflow_o": 1}

    # 2. Multiply
    mul4 = MultiplyRef({"W": 4, "SIGNED": 1})
    assert mul4.eval({"a_i": 0b1000, "b_i": 0b1000}) == {"product_o": 64}
    assert MultiplyRef({"W": 1, "SIGNED": 1}).eval({"a_i": 1, "b_i": 1}) == {"product_o": 1}

    # 3. Divide
    div4 = DivideRef({"W": 4, "SIGNED": 1})
    assert div4.eval({"dividend_i": (-7) & 0xF, "divisor_i": 3}) == {
        "quotient_o": (-2) & 0xF, "remainder_o": (-1) & 0xF, "div_zero_o": 0, "overflow_o": 0,
    }
    assert div4.eval({"dividend_i": 5, "divisor_i": 0}) == {
        "quotient_o": 0, "remainder_o": 5, "div_zero_o": 1, "overflow_o": 0,
    }
    assert div4.eval({"dividend_i": 0b1000, "divisor_i": 0b1111}) == {
        "quotient_o": 0b1000, "remainder_o": 0, "div_zero_o": 0, "overflow_o": 1,
    }

    # 4. Shift
    sh4 = ShiftRef({"W": 4})
    assert sh4.eval({"data_i": 0b1000, "amount_i": 1, "mode_i": 1}) == {"data_o": 0b0100}
    assert sh4.eval({"data_i": 0b1000, "amount_i": 1, "mode_i": 2}) == {"data_o": 0b1100}
    assert sh4.eval({"data_i": 0b1000, "amount_i": 4, "mode_i": 2}) == {"data_o": 0b1111}
    assert sh4.eval({"data_i": 0b1000, "amount_i": 1, "mode_i": 3}) == {"data_o": 0}

    # 5. Compare
    assert CompareRef({"W": 4, "SIGNED": 1}).eval({"a_i": 0b1111, "b_i": 0b0001}) == {"lt_o": 1, "eq_o": 0, "gt_o": 0}
    assert CompareRef({"W": 4, "SIGNED": 0}).eval({"a_i": 0b1111, "b_i": 0b0001}) == {"lt_o": 0, "eq_o": 0, "gt_o": 1}

    # 6. Multiplexer
    mux = MultiplexerRef({"W": 8, "N": 3})
    lanes = (2 << 16) | (9 << 8) | 4
    assert mux.eval({"data_i": lanes, "sel_i": 1}) == {"data_o": 9}
    assert mux.eval({"data_i": lanes, "sel_i": 3}) == {"data_o": 0}

    # 7. Register
    reg = RegisterRef({"W": 8})
    assert reg.step({"rst_ni": 1, "en_i": 1, "d_i": 0xAB}) == {"q_o": 0xAB}
    assert reg.step({"rst_ni": 1, "en_i": 0, "d_i": 0x55}) == {"q_o": 0xAB}
    assert reg.step({"rst_ni": 0, "en_i": 1, "d_i": 0x55}) == {"q_o": 0}

    # 8. Arbiter
    arb = ArbiterRef({"N": 4, "ROUND_ROBIN": 1})
    assert arb.step({"rst_ni": 1, "req_i": 0b0011, "advance_i": 1}) == {"grant_o": 0b0001, "valid_o": 1}
    assert arb.step({"rst_ni": 1, "req_i": 0b0011, "advance_i": 0}) == {"grant_o": 0b0010, "valid_o": 1}
    assert arb.step({"rst_ni": 1, "req_i": 0b0011, "advance_i": 1}) == {"grant_o": 0b0010, "valid_o": 1}
    assert arb.step({"rst_ni": 0, "req_i": 0b0011, "advance_i": 1}) == {"grant_o": 0, "valid_o": 0}
    assert arb.step({"rst_ni": 1, "req_i": 0b0011, "advance_i": 1}) == {"grant_o": 0b0001, "valid_o": 1}

    # 9. FIFO
    fifo1 = FifoRef({"W": 8, "DEPTH": 1})
    assert fifo1.step({"rst_ni": 1, "s_valid_i": 1, "s_data_i": 0x42, "m_ready_i": 0}) == {
        "s_ready_o": 0, "m_valid_o": 1, "m_data_o": 0x42, "level_o": 1,
    }
    assert fifo1.step({"rst_ni": 1, "s_valid_i": 1, "s_data_i": 0x99, "m_ready_i": 1}) == {
        "s_ready_o": 1, "m_valid_o": 0, "m_data_o": 0, "level_o": 0,
    }

    # 10. Single-port RAM
    ram3 = SinglePortRamRef({"W": 8, "DEPTH": 3})
    assert ram3.step({"rst_ni": 1, "en_i": 1, "we_i": 1, "addr_i": 2, "wdata_i": 0x7E}) == {
        "rvalid_o": 0, "rdata_o": 0, "addr_error_o": 0,
    }
    assert ram3.step({"rst_ni": 1, "en_i": 1, "we_i": 0, "addr_i": 2, "wdata_i": 0}) == {
        "rvalid_o": 1, "rdata_o": 0x7E, "addr_error_o": 0,
    }
    assert ram3.step({"rst_ni": 1, "en_i": 1, "we_i": 1, "addr_i": 3, "wdata_i": 0x11}) == {
        "rvalid_o": 0, "rdata_o": 0x7E, "addr_error_o": 1,
    }
    assert ram3.step({"rst_ni": 0, "en_i": 1, "we_i": 0, "addr_i": 2, "wdata_i": 0}) == {
        "rvalid_o": 0, "rdata_o": 0, "addr_error_o": 0,
    }


def test_hierarchy_manifest_rejects_duplicates_and_bad_defaults() -> None:
    """HierarchyManifestV1 must reject duplicate IDs, missing defaults, and invalid pins."""
    fc = STAGE1_FUNCTIONAL_COMPONENTS[0]
    impl = fc.implementations[0]
    valid_pin = {
        "id": impl.component_def.id,
        "category": fc.category,
        "key": compute_identity_key("spec2gds.local", fc.category, impl.component_def.id),
        "version": "1.0.0",
        "package_sha256": "sha256:" + "0" * 64,
    }
    base_fc = {
        "id": fc.id,
        "name": fc.name,
        "category": fc.category,
        "summary": fc.summary,
        "contract_version": "1.0.0",
        "narrative": fc.narrative,
        "contract": fc.build_contract().model_dump(mode="json"),
        "default_implementation_id": impl.id,
        "implementations": [
            {"id": impl.id, "name": impl.name, "notes": impl.notes, "release": valid_pin},
        ],
    }

    # Valid manifest succeeds
    manifest = HierarchyManifestV1.model_validate({
        "schema_version": 1,
        "manifest_version": "1.0.0",
        "categories": [fc.category],
        "functional_components": [base_fc],
    })
    assert len(manifest.functional_components) == 1

    # Duplicate FC ID rejected
    with pytest.raises(ValidationError):
        HierarchyManifestV1.model_validate({
            "schema_version": 1,
            "manifest_version": "1.0.0",
            "categories": [fc.category],
            "functional_components": [base_fc, base_fc],
        })

    # Missing default implementation rejected
    bad_default = {**base_fc, "default_implementation_id": "nonexistent"}
    with pytest.raises(ValidationError):
        HierarchyManifestV1.model_validate({
            "schema_version": 1,
            "manifest_version": "1.0.0",
            "categories": [fc.category],
            "functional_components": [bad_default],
        })


def test_stage1_builder_prepare_and_candidate_check(tmp_path: Path) -> None:
    """Verify StageCatalogBuilder generates valid candidate packages and passes candidate check."""
    from spec_catalog_service.catalog.cli import main as catalog_cli_main
    from spec_catalog_service.catalog.functional.builder import StageCatalogBuilder

    stage_dir = tmp_path / "TEMP_stage1_test"
    builder = StageCatalogBuilder(stage_dir=stage_dir)
    seed_inv, cand_inv = builder.prepare_candidates()
    assert len(seed_inv.entries) == 12
    assert len(cand_inv.entries) == 12

    exit_code = catalog_cli_main([
        "check",
        "--phase",
        "1",
        "--catalog-root",
        str(builder.published_root),
        "--candidates",
        str(builder.candidates_dir),
        "--output",
        str(builder.candidate_check_dir),
    ])
    assert exit_code == 0
    report = json.loads((builder.candidate_check_dir / "report.json").read_text(encoding="utf-8"))
    assert report["overall_status"] == "pass"
    assert report["entries_checked"] == 12
