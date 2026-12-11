"""Stage 2 tests for hierarchy.json indexing, validation, and Functional Component HTTP API."""

from __future__ import annotations

import copy
import io
import json
import shutil
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from spec_catalog_service.catalog.authoring import build_component_spec, build_component_usage_markdown
from spec_catalog_service.catalog.components.phase1 import MUX_DEF
from spec_catalog_service.catalog.functional.stage1 import STAGE1_FUNCTIONAL_COMPONENTS
from spec_catalog_service.catalog.indexer import LibraryIndexer
from spec_catalog_service.catalog.schemas import (
    CatalogueAssetV1,
    CheckRecord,
    EvidenceRecordV1,
    InventoryEntry,
    InventoryV1,
    ReleaseRecord,
    compute_identity_key,
    compute_sha256,
    get_package_asset,
    serialize_canonical_evidence_bytes,
)
from spec_catalog_service.http.service import create_app

from spec2gds.spec.spec_format.archive import SpecPackage
from spec2gds.spec.spec_format.ir import SpecRevision


def _publish_stage1_tree(lib_root: Path, *, with_manifest: bool = True) -> dict[str, Any] | None:
    """Publish all 10 Stage 1 Functional Components (12 releases) rapidly for API & indexer tests."""
    lib_root.mkdir(parents=True, exist_ok=True)
    inv_entries: list[InventoryEntry] = []
    fc_entries: list[dict[str, Any]] = []
    used_categories: set[str] = set()

    for fc in STAGE1_FUNCTIONAL_COMPONENTS:
        used_categories.add(fc.category)
        impl_entries: list[dict[str, Any]] = []
        for impl in fc.implementations:
            comp_def = impl.component_def
            rel_path = f"{comp_def.category}/{comp_def.id}/{comp_def.version}/{comp_def.id}.spec"
            spec_dest = lib_root / rel_path
            spec_dest.parent.mkdir(parents=True, exist_ok=True)

            pkg = build_component_spec(comp_def)
            spec_bytes = pkg.to_bytes()
            spec_sha = compute_sha256(spec_bytes)
            rev = SpecRevision.from_package(pkg)
            cat_bytes = get_package_asset(pkg, "library_catalogue_v1")
            assert cat_bytes is not None
            cat_asset = CatalogueAssetV1.model_validate_json(cat_bytes.decode("utf-8"))

            spec_dest.write_bytes(spec_bytes)
            (spec_dest.parent / "usage.md").write_text(
                build_component_usage_markdown(comp_def, pkg), encoding="utf-8"
            )

            ev = EvidenceRecordV1(
                schema_version=1,
                package_sha256=spec_sha,
                source_revision_hash=rev.source_revision_hash,
                root=rev.components[0].ref,
                runner_commit="0" * 40,
                tools={"python": "3.12.3", "verilator": "5.020"},
                presets=comp_def.presets,
                checks=[CheckRecord(kind="package", preset=None, status="pass", seed=None, summary="ok")],
                limitations=[],
                created_at="2026-12-11T00:00:00Z",
            )
            ev_bytes = serialize_canonical_evidence_bytes(ev.model_dump(mode="json"))
            ev_path = spec_dest.parent / "evidence.json"
            ev_path.write_bytes(ev_bytes)
            ev_sha = compute_sha256(ev_bytes)
            ev_rel_path = f"{comp_def.category}/{comp_def.id}/{comp_def.version}/evidence.json"

            inv_entries.append(
                InventoryEntry(
                    id=comp_def.id,
                    phase=comp_def.phase,
                    category=comp_def.category,
                    version=comp_def.version,
                    path=rel_path,
                    contract=comp_def.contract_doc or "docs/spec-catalog/contracts/phase-1.md",
                    dependencies=[],
                    status="delivered",
                    releases=[
                        ReleaseRecord(
                            version=comp_def.version,
                            path=rel_path,
                            package_sha256=spec_sha,
                            evidence_path=ev_rel_path,
                            evidence_sha256=ev_sha,
                        )
                    ],
                )
            )

            key = compute_identity_key("spec2gds.local", comp_def.category, comp_def.id)
            impl_entries.append(
                {
                    "id": impl.id,
                    "name": impl.name,
                    "notes": impl.notes,
                    "release": {
                        "id": comp_def.id,
                        "category": comp_def.category,
                        "key": key,
                        "version": comp_def.version,
                        "package_sha256": spec_sha,
                    },
                }
            )
            assert cat_asset.functional_component_id == fc.id

        fc_entries.append(
            {
                "id": fc.id,
                "name": fc.name,
                "category": fc.category,
                "summary": fc.summary,
                "contract_version": fc.contract_version,
                "narrative": fc.narrative,
                "contract": fc.build_contract().model_dump(mode="json"),
                "default_implementation_id": fc.default_implementation.id,
                "implementations": impl_entries,
            }
        )

    inv = InventoryV1(schema_version=1, entries=inv_entries)
    (lib_root / "inventory.json").write_text(
        json.dumps(inv.model_dump(mode="json"), indent=2) + "\n", encoding="utf-8"
    )

    if not with_manifest:
        return None

    manifest = {
        "schema_version": 1,
        "manifest_version": "1.0.0",
        "categories": sorted(used_categories),
        "functional_components": fc_entries,
    }
    (lib_root / "hierarchy.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return manifest


@pytest.fixture(scope="module")
def _cached_stage1_root(tmp_path_factory: pytest.TempPathFactory) -> Path:
    root = tmp_path_factory.mktemp("stage1_base")
    _publish_stage1_tree(root, with_manifest=True)
    return root


def _clone_stage1_tree(base_root: Path, lib_root: Path) -> dict[str, Any]:
    shutil.copytree(base_root, lib_root)
    return json.loads((lib_root / "hierarchy.json").read_text(encoding="utf-8"))


def _corrupt_and_rebuild(base_root: Path, tmp_path: Path, mutator) -> dict[str, Any]:
    lib_root = tmp_path / "lib"
    state_dir = tmp_path / "state"
    manifest = _clone_stage1_tree(base_root, lib_root)
    mutator(lib_root, manifest)
    (lib_root / "hierarchy.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return LibraryIndexer(lib_root, state_dir).rebuild()


def test_stage2_capabilities_and_functional_component_api(_cached_stage1_root: Path, tmp_path: Path) -> None:
    lib_root = tmp_path / "lib"
    state_dir = tmp_path / "state"
    _clone_stage1_tree(_cached_stage1_root, lib_root)

    app = create_app(library_root=lib_root, state_dir=state_dir)
    client = TestClient(app)

    # Capabilities report hierarchy support + hierarchy categories separately from exact release categories
    caps = client.get("/api/spec-catalog/v1/capabilities").json()
    assert caps["hierarchy_supported"] is True
    assert caps["hierarchy_categories"] == ["arithmetic", "logic", "memory", "sequential"]
    assert caps["categories"] == caps["hierarchy_categories"]
    assert "logic" in caps["exact_release_categories"]

    # List all functional components sorted by (name, id)
    res_all = client.get("/api/spec-catalog/v1/functional-components?limit=25")
    assert res_all.status_code == 200
    all_data = res_all.json()
    assert all_data["total"] == 10
    names_ids = [(it["name"], it["id"]) for it in all_data["items"]]
    assert names_ids == sorted(names_ids)

    # Category filter runs before pagination
    res_arith = client.get("/api/spec-catalog/v1/functional-components?category=arithmetic&limit=2&offset=1")
    assert res_arith.status_code == 200
    arith_data = res_arith.json()
    assert arith_data["total"] == 4
    assert len(arith_data["items"]) == 2
    assert all(it["category"] == "arithmetic" for it in arith_data["items"])

    # Search matches both FC name/id and non-default uArch Implementation name/id, returning FC once
    res_search_impl = client.get("/api/spec-catalog/v1/functional-components?q=shift-and-add")
    assert res_search_impl.status_code == 200
    impl_hits = res_search_impl.json()
    assert impl_hits["total"] == 1
    assert impl_hits["items"][0]["id"] == "multiply"
    assert impl_hits["items"][0]["default_release"]["id"] == "multiply_operator"
    assert impl_hits["items"][0]["implementation_count"] == 2

    res_search_both = client.get("/api/spec-catalog/v1/functional-components?q=multiply")
    assert res_search_both.status_code == 200
    assert res_search_both.json()["total"] == 1

    # Functional Component detail returns Narrative, contract, and ordered implementations (default first)
    res_detail = client.get("/api/spec-catalog/v1/functional-components/multiply")
    assert res_detail.status_code == 200
    detail = res_detail.json()
    assert detail["id"] == "multiply"
    assert detail["contract_version"] == "1.0.0"
    assert detail["narrative"].strip()
    assert len(detail["contract"]["ports"]) == 3
    assert detail["default_implementation_id"] == "multiply_operator"
    assert [i["id"] for i in detail["implementations"]] == ["multiply_operator", "multiply_shift_add"]
    assert detail["implementations"][0]["is_default"] is True
    assert detail["implementations"][1]["is_default"] is False
    assert detail["implementations"][0]["release"]["version"] == "1.0.0"
    assert detail["implementations"][0]["evidence_count"] == 1

    # Unknown FC returns 404
    res_404 = client.get("/api/spec-catalog/v1/functional-components/does_not_exist")
    assert res_404.status_code == 404

    # Standalone Catalog Web UI serves Functional Component & All releases controls
    res_html = client.get("/")
    assert res_html.status_code == 200
    assert "btn-mode-hierarchy" in res_html.text
    assert "btn-mode-releases" in res_html.text
    res_js = client.get("/app.js")
    assert res_js.status_code == 200
    assert "/api/spec-catalog/v1/functional-components" in res_js.text
    res_css = client.get("/style.css")
    assert res_css.status_code == 200
    assert ".impl-card" in res_css.text


def test_stage2_legacy_root_without_hierarchy_manifest(_cached_stage1_root: Path, tmp_path: Path) -> None:
    lib_root = tmp_path / "lib"
    state_dir = tmp_path / "state"
    _clone_stage1_tree(_cached_stage1_root, lib_root)
    (lib_root / "hierarchy.json").unlink()

    app = create_app(library_root=lib_root, state_dir=state_dir)
    client = TestClient(app)

    caps = client.get("/api/spec-catalog/v1/capabilities").json()
    assert caps["hierarchy_supported"] is False
    assert caps["hierarchy_categories"] == []
    assert caps["categories"] == caps["exact_release_categories"]

    res_fcs = client.get("/api/spec-catalog/v1/functional-components")
    assert res_fcs.status_code == 200
    assert res_fcs.json() == {"total": 0, "limit": 25, "offset": 0, "items": []}

    # Exact releases remain browsable
    res_comps = client.get("/api/spec-catalog/v1/components")
    assert res_comps.status_code == 200
    assert res_comps.json()["total"] == 12


def test_stage2_standalone_upload_remains_exact_release_only(_cached_stage1_root: Path, tmp_path: Path) -> None:
    lib_root = tmp_path / "lib"
    state_dir = tmp_path / "state"
    _clone_stage1_tree(_cached_stage1_root, lib_root)
    manifest_before = (lib_root / "hierarchy.json").read_text(encoding="utf-8")

    app = create_app(library_root=lib_root, state_dir=state_dir)
    client = TestClient(app)

    pkg = build_component_spec(MUX_DEF)
    res_up = client.post(
        "/api/spec-catalog/v1/uploads",
        files={"file": ("mux.spec", io.BytesIO(pkg.to_bytes()), "application/zip")},
    )
    assert res_up.status_code == 201
    assert (lib_root / "hierarchy.json").read_text(encoding="utf-8") == manifest_before

    # Uploaded exact release appears under /components, not injected into /functional-components
    comps = client.get("/api/spec-catalog/v1/components?q=mux").json()
    assert any(it["id"] == "mux" for it in comps["items"])
    fcs_mux = client.get("/api/spec-catalog/v1/functional-components?q=mux").json()
    assert fcs_mux["items"] == []
    fcs_multiplexer = client.get("/api/spec-catalog/v1/functional-components?q=multiplexer").json()
    assert [it["id"] for it in fcs_multiplexer["items"]] == ["multiplexer"]


def test_stage2_hierarchy_manifest_structural_validation_errors(_cached_stage1_root: Path, tmp_path: Path) -> None:
    # 1. Invalid schema version
    stats = _corrupt_and_rebuild(
        _cached_stage1_root,
        tmp_path / "bad_ver",
        lambda _r, m: m.__setitem__("schema_version", 99),
    )
    assert stats["errors"]

    # 2. Duplicate Functional Component ID
    def dup_fc(_r: Path, m: dict[str, Any]) -> None:
        m["functional_components"].append(copy.deepcopy(m["functional_components"][0]))

    assert _corrupt_and_rebuild(_cached_stage1_root, tmp_path / "dup_fc", dup_fc)["errors"]

    # 3. Duplicate uArch Implementation ID across Functional Components
    def dup_impl(_r: Path, m: dict[str, Any]) -> None:
        dup = copy.deepcopy(m["functional_components"][0]["implementations"][0])
        dup["id"] = m["functional_components"][1]["implementations"][0]["id"]
        m["functional_components"][0]["implementations"].append(dup)

    assert _corrupt_and_rebuild(_cached_stage1_root, tmp_path / "dup_impl", dup_impl)["errors"]

    # 4. Missing default_implementation_id
    def bad_default(_r: Path, m: dict[str, Any]) -> None:
        m["functional_components"][0]["default_implementation_id"] = "missing_impl"

    assert _corrupt_and_rebuild(_cached_stage1_root, tmp_path / "bad_default", bad_default)["errors"]

    # 5. Unresolved release pin
    def unresolved_pin(_r: Path, m: dict[str, Any]) -> None:
        m["functional_components"][0]["implementations"][0]["release"]["id"] = "nonexistent_release"

    stats_pin = _corrupt_and_rebuild(_cached_stage1_root, tmp_path / "unresolved_pin", unresolved_pin)
    assert any("Unresolved release pin" in e for e in stats_pin["errors"])

    # 6. Pin digest mismatch
    def bad_digest(_r: Path, m: dict[str, Any]) -> None:
        m["functional_components"][0]["implementations"][0]["release"]["package_sha256"] = "sha256:" + "f" * 64

    stats_digest = _corrupt_and_rebuild(_cached_stage1_root, tmp_path / "bad_digest", bad_digest)
    assert any("digest mismatch" in e for e in stats_digest["errors"])

    # 7. Pin key mismatch (valid 64-hex key format, wrong value)
    def bad_key(_r: Path, m: dict[str, Any]) -> None:
        m["functional_components"][0]["implementations"][0]["release"]["key"] = "0" * 64

    stats_key = _corrupt_and_rebuild(_cached_stage1_root, tmp_path / "bad_key", bad_key)
    assert any("key mismatch" in e for e in stats_key["errors"])


def test_stage2_hierarchy_contract_mismatch_validation_errors(_cached_stage1_root: Path, tmp_path: Path) -> None:
    # Port contract mismatch
    def bad_port(_r: Path, m: dict[str, Any]) -> None:
        m["functional_components"][0]["contract"]["ports"][0]["name"] = "wrong_port"

    assert any(
        "Port contract mismatch" in e
        for e in _corrupt_and_rebuild(_cached_stage1_root, tmp_path / "bad_port", bad_port)["errors"]
    )

    # Parameter contract mismatch
    def bad_param(_r: Path, m: dict[str, Any]) -> None:
        m["functional_components"][0]["contract"]["parameters"][0]["default_value"] = "999"

    assert any(
        "Parameter contract mismatch" in e
        for e in _corrupt_and_rebuild(_cached_stage1_root, tmp_path / "bad_param", bad_param)["errors"]
    )

    # Timing metadata mismatch
    def bad_timing(_r: Path, m: dict[str, Any]) -> None:
        m["functional_components"][0]["contract"]["timing"] = {
            "latency": "999 cycles",
            "throughput": "1 result/cycle",
            "reset": "None",
        }

    assert any(
        "Timing metadata mismatch" in e
        for e in _corrupt_and_rebuild(_cached_stage1_root, tmp_path / "bad_timing", bad_timing)["errors"]
    )

    # Protocol metadata mismatch
    def bad_protocol(_r: Path, m: dict[str, Any]) -> None:
        m["functional_components"][0]["contract"]["protocol"] = "axi4_stream"

    assert any(
        "Protocol metadata mismatch" in e
        for e in _corrupt_and_rebuild(_cached_stage1_root, tmp_path / "bad_protocol", bad_protocol)["errors"]
    )
