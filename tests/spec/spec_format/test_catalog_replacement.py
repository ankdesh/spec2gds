"""Stage 3 integration and contract tests for uArch Implementation replacement."""

from __future__ import annotations

import json
import shutil
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from spec_catalog_service.catalog.authoring import build_component_spec, build_component_usage_markdown
from spec_catalog_service.catalog.components.phase1 import MUX_DEF
from spec_catalog_service.catalog.functional.stage1 import STAGE1_FUNCTIONAL_COMPONENTS
from spec_catalog_service.catalog.schemas import (
    CheckRecord,
    EvidenceRecordV1,
    InventoryEntry,
    InventoryV1,
    ReleaseRecord,
    compute_identity_key,
    compute_sha256,
    serialize_canonical_evidence_bytes,
)
from spec_catalog_service.http.service import create_app as create_catalog_app

from spec2gds.spec.spec_format.archive import SpecPackage
from spec2gds.spec.spec_format.catalog_import import ORIGIN_PATH, CatalogClient, CatalogUnavailable, origins
from spec2gds.spec.spec_format.circuit_layouts import DesignCircuitLayoutV1, upsert_design_layout
from spec2gds.spec.spec_format.circuit_timings import DesignCircuitTimingV1, upsert_design_timing
from spec2gds.spec.spec_format.ir import SpecRevision
from spec2gds.spec.spec_format.models import EntityRef
from spec2gds.spec.spec_format.v1_api import create_app as create_spec_app


def _build_stage1_catalog_root(lib_root: Path) -> None:
    """Publish Stage 1 Functional Components + legacy mux for Spec API integration tests."""
    lib_root.mkdir(parents=True, exist_ok=True)
    inv_entries: list[InventoryEntry] = []
    fc_entries: list[dict[str, Any]] = []
    used_cats: set[str] = set()

    def _add_pkg(comp_def: Any) -> tuple[str, str]:
        rel_path = f"{comp_def.category}/{comp_def.id}/{comp_def.version}/{comp_def.id}.spec"
        dest = lib_root / rel_path
        dest.parent.mkdir(parents=True, exist_ok=True)
        pkg = build_component_spec(comp_def)
        raw = pkg.to_bytes()
        sha = compute_sha256(raw)
        rev = SpecRevision.from_package(pkg)
        dest.write_bytes(raw)
        (dest.parent / "usage.md").write_text(build_component_usage_markdown(comp_def, pkg), encoding="utf-8")
        ev = EvidenceRecordV1(
            schema_version=1,
            package_sha256=sha,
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
        ev_rel = f"{comp_def.category}/{comp_def.id}/{comp_def.version}/evidence.json"
        (dest.parent / "evidence.json").write_bytes(ev_bytes)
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
                        package_sha256=sha,
                        evidence_path=ev_rel,
                        evidence_sha256=compute_sha256(ev_bytes),
                    )
                ],
            )
        )
        return sha, compute_identity_key("spec2gds.local", comp_def.category, comp_def.id)

    for fc in STAGE1_FUNCTIONAL_COMPONENTS:
        used_cats.add(fc.category)
        impl_entries: list[dict[str, Any]] = []
        for impl in fc.implementations:
            sha, key = _add_pkg(impl.component_def)
            impl_entries.append(
                {
                    "id": impl.id,
                    "name": impl.name,
                    "notes": impl.notes,
                    "release": {
                        "id": impl.component_def.id,
                        "category": impl.component_def.category,
                        "key": key,
                        "version": impl.component_def.version,
                        "package_sha256": sha,
                    },
                }
            )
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

    _add_pkg(MUX_DEF)
    (lib_root / "inventory.json").write_text(
        json.dumps(InventoryV1(schema_version=1, entries=inv_entries).model_dump(mode="json"), indent=2) + "\n",
        encoding="utf-8",
    )
    (lib_root / "hierarchy.json").write_text(
        json.dumps(
            {
                "schema_version": 1,
                "manifest_version": "1.0.0",
                "categories": sorted(used_cats),
                "functional_components": fc_entries,
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )


@pytest.fixture(scope="module")
def _cached_cat_root(tmp_path_factory: pytest.TempPathFactory) -> Path:
    root = tmp_path_factory.mktemp("cat_stage1")
    _build_stage1_catalog_root(root)
    return root


@pytest.fixture
def env(tmp_path: Path, _cached_cat_root: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    cat_root = tmp_path / "cat"
    shutil.copytree(_cached_cat_root, cat_root)
    cat_state = tmp_path / "cat_state"
    cat_client = TestClient(create_catalog_app(library_root=cat_root, state_dir=cat_state))
    state = {"offline": False}

    def _bridge_get(self: CatalogClient, path: str, params: dict | None = None, *, binary: bool = False) -> Any:
        try:
            if state["offline"]:
                raise httpx.ConnectError("catalog offline")
            res = cat_client.get(f"/api/spec-catalog/v1{path}", params=params)
            if res.status_code == 404:
                raise KeyError("The catalog release is unavailable.")
            if 400 <= res.status_code < 500:
                raise ValueError("The catalog rejected this request.")
            res.raise_for_status()
            return res.content if binary else res.json()
        except httpx.HTTPError as exc:
            raise CatalogUnavailable("Spec Catalog is unavailable. Retry when the service is ready.") from exc

    monkeypatch.setattr(CatalogClient, "get", _bridge_get)
    monkeypatch.setenv("SPEC_EDITOR_STATE_ROOT", str(tmp_path / "spec_state"))
    spec_client = TestClient(create_spec_app())
    return {"spec": spec_client, "catalog": cat_client, "state": state, "tmp_path": tmp_path}


def _create_spec_with_two_multipliers(
    spec: TestClient, spec_path: Path
) -> tuple[str, dict[str, str], dict[str, Any], dict[str, Any], str]:
    created = spec.post("/documents/create", json={"path": str(spec_path), "title": "Multiply Design"})
    assert created.status_code == 200, created.text
    snap = created.json()
    key = snap["owner_document_key"]
    edit = snap["edit_access"]
    headers = {"X-Spec-Edit-Context": edit["context_id"], "X-Spec-Participant": edit["participant_id"]}

    fc = spec.get("/catalog/functional-components/multiply").json()
    default_impl = fc["implementations"][0]
    alt_impl = fc["implementations"][1]
    rel = default_impl["release"]

    imp = spec.post(
        "/catalog/imports",
        params={"owner_document_key": key},
        headers=headers,
        json={
            "component_key": rel["key"],
            "version": rel["version"],
            "package_sha256": rel["package_sha256"],
            "expected_source_revision_hash": snap["source_revision_hash"],
            "functional_component_id": fc["id"],
            "contract_version": fc["contract_version"],
            "implementation_id": default_impl["id"],
            "selected_via_default": True,
        },
    )
    assert imp.status_code == 200, imp.text
    snap = imp.json()["snapshot"]
    mult_vlnv = next(c["vlnv"] for c in snap["components"] if "multiply_operator" in c["vlnv"])

    design_id = "design_top"
    tx = spec.post(
        "/transactions",
        params={"owner_document_key": key},
        headers=headers,
        json={
            "expected_source_revision_hash": snap["source_revision_hash"],
            "operations": [
                {"type": "create_entity", "kind": "design", "name": "top", "entity_id": design_id, "entry_design": True},
                {
                    "type": "set_design_interface",
                    "design": f"design:{design_id}",
                    "ports": [
                        {"name": "in_a", "direction": "in", "range": "3:0"},
                        {"name": "in_b", "direction": "in", "range": "3:0"},
                        {"name": "out_p", "direction": "out", "range": "7:0"},
                    ],
                    "parameters": [],
                },
                {
                    "type": "upsert_instance",
                    "design": f"design:{design_id}",
                    "instance": {
                        "name": "u0",
                        "component_vlnv": mult_vlnv,
                        "parameter_values": {"W": "4", "SIGNED": "1"},
                    },
                },
                {
                    "type": "upsert_instance",
                    "design": f"design:{design_id}",
                    "instance": {
                        "name": "u1",
                        "component_vlnv": mult_vlnv,
                        "parameter_values": {"W": "8", "SIGNED": "0"},
                    },
                },
                {
                    "type": "upsert_connection",
                    "design": f"design:{design_id}",
                    "connection": {
                        "name": "c_a",
                        "kind": "ad_hoc",
                        "port_endpoints": [{"instance_name": "u0", "port_name": "a_i"}],
                        "external_ports": [{"port_name": "in_a"}],
                    },
                },
                {
                    "type": "upsert_connection",
                    "design": f"design:{design_id}",
                    "connection": {
                        "name": "c_p",
                        "kind": "ad_hoc",
                        "port_endpoints": [{"instance_name": "u0", "port_name": "product_o"}],
                        "external_ports": [{"port_name": "out_p"}],
                    },
                },
            ],
        },
    )
    assert tx.status_code == 200, tx.text
    # Persist layout and timing annotations keyed by design + instance names, then reopen
    pkg = SpecRevision.load(spec_path).to_package()
    design_ref = EntityRef(document_id=snap["document_id"], entity_kind="design", entity_id=design_id)
    upsert_design_layout(
        pkg,
        DesignCircuitLayoutV1(
            design=design_ref,
            instance_geometry={
                "u0": {"x": 100, "y": 120, "width": 180, "height": 100, "pinned": True},
                "u1": {"x": 400, "y": 120, "width": 180, "height": 100, "pinned": True},
            },
        ),
    )
    upsert_design_timing(
        pkg,
        DesignCircuitTimingV1(design=design_ref, subject_domain_overrides={"instance:u0": "default"}),
    )
    pkg.save(spec_path)
    reopened = spec.post(
        "/documents/open",
        json={
            "path": str(spec_path),
            "context_id": edit["context_id"],
            "participant_id": edit["participant_id"],
        },
    )
    assert reopened.status_code == 200, reopened.text
    reopened_snap = reopened.json()
    return reopened_snap["owner_document_key"], headers, fc, alt_impl, design_id


def test_stage3_replace_one_instance_preserves_order_params_connections_layout_and_sibling(env: dict[str, Any]) -> None:
    spec: TestClient = env["spec"]
    spec_path = env["tmp_path"] / "top.spec"
    key, headers, fc, alt_impl, design_id = _create_spec_with_two_multipliers(spec, spec_path)

    snap = spec.get("/documents/snapshot", params={"owner_document_key": key}).json()
    assert len(snap["catalog_origins"]) == 1
    assert snap["catalog_origins"][0]["functional_component_id"] == "multiply"
    assert snap["catalog_origins"][0]["contract_version"] == "1.0.0"
    assert snap["catalog_origins"][0]["implementation_id"] == "multiply_operator"
    assert snap["catalog_origins"][0]["selected_via_default"] is True

    design_ref = next(d["ref"] for d in snap["designs"] if d["ref"]["entity_id"] == design_id)
    req_body = {
        "design": design_ref,
        "instance_name": "u0",
        "functional_component_id": "multiply",
        "contract_version": "1.0.0",
        "target_implementation_id": alt_impl["id"],
        "target_component_key": alt_impl["release"]["key"],
        "target_version": alt_impl["release"]["version"],
        "target_package_sha256": alt_impl["release"]["package_sha256"],
        "expected_source_revision_hash": snap["source_revision_hash"],
    }

    # Preview leaves source revision unchanged and predicts new import + preserved connections/params
    preview = spec.post("/catalog/replacements/preview", params={"owner_document_key": key}, headers=headers, json=req_body)
    assert preview.status_code == 200, preview.text
    pdata = preview.json()
    assert pdata["import_required"] is True
    assert pdata["reused"] is False
    assert pdata["preserved_parameter_values"] == {"W": "4", "SIGNED": "1"}
    assert pdata["preserved_connections_count"] == 2
    snap_after_preview = spec.get("/documents/snapshot", params={"owner_document_key": key}).json()
    assert snap_after_preview["source_revision_hash"] == snap["source_revision_hash"]

    # Commit swaps u0 to Shift-and-add while keeping u1 on SystemVerilog operator
    committed = spec.post("/catalog/replacements", params={"owner_document_key": key}, headers=headers, json=req_body)
    assert committed.status_code == 200, committed.text
    after = committed.json()["snapshot"]
    design = next(d for d in after["designs"] if d["ref"]["entity_id"] == design_id)
    assert [i["name"] for i in design["instances"]] == ["u0", "u1"]
    assert "multiply_shift_add" in design["instances"][0]["component_vlnv"]
    assert dict(design["instances"][0]["parameter_values"]) == {"W": "4", "SIGNED": "1"}
    assert "multiply_operator" in design["instances"][1]["component_vlnv"]
    assert dict(design["instances"][1]["parameter_values"]) == {"W": "8", "SIGNED": "0"}
    assert len(design["connections"]) == 2
    assert len(after["catalog_origins"]) == 2

    # Second replacement on sibling u1 reuses already-imported multiply_shift_add without duplicating Components
    req_u1 = {
        **req_body,
        "instance_name": "u1",
        "expected_source_revision_hash": after["source_revision_hash"],
    }
    prev_u1 = spec.post("/catalog/replacements/preview", params={"owner_document_key": key}, headers=headers, json=req_u1)
    assert prev_u1.status_code == 200, prev_u1.text
    assert prev_u1.json()["reused"] is True
    assert prev_u1.json()["import_required"] is False
    commit_u1 = spec.post("/catalog/replacements", params={"owner_document_key": key}, headers=headers, json=req_u1)
    assert commit_u1.status_code == 200, commit_u1.text
    after_u1 = commit_u1.json()["snapshot"]
    assert len(after_u1["components"]) == 2

    # Reopen saved .spec from disk offline (catalog offline) -> Spec stays readable and annotations preserved!
    env["state"]["offline"] = True
    reopened = spec.post("/documents/open", json={"path": str(spec_path)})
    assert reopened.status_code == 200
    reopened_snap = reopened.json()
    reopened_design = next(d for d in reopened_snap["designs"] if d["ref"]["entity_id"] == design_id)
    assert [i["name"] for i in reopened_design["instances"]] == ["u0", "u1"]
    pkg = SpecRevision.load(spec_path).to_package()
    pkg.require_valid()
    assert json.loads(pkg.files[f"annotations/circuit-layout/{design_id}.json"])["instance_geometry"]["u0"]["x"] == 100
    assert json.loads(pkg.files[f"annotations/circuit-timing/{design_id}.json"])["subject_domain_overrides"]["instance:u0"] == "default"


def test_stage3_replacement_rejection_paths_and_legacy_origin_readability(env: dict[str, Any]) -> None:
    spec: TestClient = env["spec"]
    spec_path = env["tmp_path"] / "rejections.spec"
    key, headers, fc, alt_impl, design_id = _create_spec_with_two_multipliers(spec, spec_path)
    snap = spec.get("/documents/snapshot", params={"owner_document_key": key}).json()
    design_ref = next(d["ref"] for d in snap["designs"] if d["ref"]["entity_id"] == design_id)

    base_req = {
        "design": design_ref,
        "instance_name": "u0",
        "functional_component_id": "multiply",
        "contract_version": "1.0.0",
        "target_implementation_id": alt_impl["id"],
        "target_component_key": alt_impl["release"]["key"],
        "target_version": alt_impl["release"]["version"],
        "target_package_sha256": alt_impl["release"]["package_sha256"],
        "expected_source_revision_hash": snap["source_revision_hash"],
    }

    # 1. Stale source revision hash -> 409
    stale_res = spec.post(
        "/catalog/replacements",
        params={"owner_document_key": key},
        headers=headers,
        json={**base_req, "expected_source_revision_hash": "sha256:" + "0" * 64},
    )
    assert stale_res.status_code == 409

    # 2. Catalog outage during replacement -> 503 without mutating Spec
    env["state"]["offline"] = True
    outage_res = spec.post("/catalog/replacements", params={"owner_document_key": key}, headers=headers, json=base_req)
    assert outage_res.status_code == 503
    env["state"]["offline"] = False

    # 3. Invalid instance parameter against contract range (W=64 > max 32) -> 422
    mult_vlnv = next(c["vlnv"] for c in snap["components"] if "multiply_operator" in c["vlnv"])
    bad_param_tx = spec.post(
        "/transactions",
        params={"owner_document_key": key},
        headers=headers,
        json={
            "expected_source_revision_hash": snap["source_revision_hash"],
            "operations": [
                {
                    "type": "upsert_instance",
                    "design": design_ref,
                    "instance": {
                        "name": "u_bad_param",
                        "component_vlnv": mult_vlnv,
                        "parameter_values": {"W": "64", "SIGNED": "0"},
                    },
                }
            ],
        },
    )
    assert bad_param_tx.status_code == 200, bad_param_tx.text
    snap_bad_param = bad_param_tx.json()["snapshot"]
    bad_param_res = spec.post(
        "/catalog/replacements",
        params={"owner_document_key": key},
        headers=headers,
        json={
            **base_req,
            "instance_name": "u_bad_param",
            "expected_source_revision_hash": snap_bad_param["source_revision_hash"],
        },
    )
    assert bad_param_res.status_code == 422
    assert "exceeds target maximum 32" in bad_param_res.text

    # Refresh base_req to latest revision
    base_req["expected_source_revision_hash"] = snap_bad_param["source_revision_hash"]
    snap = snap_bad_param

    # 3. Wrong Functional Component (add_sub) -> 422
    add_fc = spec.get("/catalog/functional-components/add_sub").json()
    add_impl = add_fc["implementations"][1]
    wrong_fc = spec.post(
        "/catalog/replacements",
        params={"owner_document_key": key},
        headers=headers,
        json={
            **base_req,
            "functional_component_id": "add_sub",
            "target_implementation_id": add_impl["id"],
            "target_component_key": add_impl["release"]["key"],
            "target_version": add_impl["release"]["version"],
            "target_package_sha256": add_impl["release"]["package_sha256"],
        },
    )
    assert wrong_fc.status_code == 422

    # 4. Contract version mismatch -> 422
    bad_ver = spec.post(
        "/catalog/replacements",
        params={"owner_document_key": key},
        headers=headers,
        json={**base_req, "contract_version": "9.9.9"},
    )
    assert bad_ver.status_code == 422

    # 5. Local Component hardware modified after import -> 422
    mult_comp = next(c for c in snap["components"] if "multiply_operator" in c["vlnv"])
    edit_res = spec.post(
        "/transactions",
        params={"owner_document_key": key},
        headers=headers,
        json={
            "expected_source_revision_hash": snap["source_revision_hash"],
            "operations": [
                {
                    "type": "upsert_entity_section",
                    "parent": mult_comp["ref"],
                    "section_type": "sv",
                    "section_id": snap["entity_sections"][0]["section_id"],
                    "payload": {"content": "assign product_o = '0;\n"},
                }
            ],
        },
    )
    assert edit_res.status_code == 200
    edited_snap = edit_res.json()["snapshot"]
    edited_block = spec.post(
        "/catalog/replacements",
        params={"owner_document_key": key},
        headers=headers,
        json={**base_req, "expected_source_revision_hash": edited_snap["source_revision_hash"]},
    )
    assert edited_block.status_code == 422
    assert "edited" in edited_block.text.lower() or "modified" in edited_block.text.lower()

    # 6. Legacy exact release without Functional Component metadata -> blocked from replacement
    comps = spec.get("/catalog/components", params={"q": "mux"}).json()
    mux_item = next(it for it in comps["items"] if it["id"] == "mux")
    mux_imp = spec.post(
        "/catalog/imports",
        params={"owner_document_key": key},
        headers=headers,
        json={
            "component_key": mux_item["key"],
            "version": mux_item["version"],
            "package_sha256": mux_item["package_sha256"],
            "expected_source_revision_hash": edited_snap["source_revision_hash"],
        },
    )
    assert mux_imp.status_code == 200, mux_imp.text
    mux_snap = mux_imp.json()["snapshot"]
    mux_origin = next(o for o in mux_snap["catalog_origins"] if o["component_key"] == mux_item["key"])
    assert mux_origin["functional_component_id"] is None

    mux_vlnv = next(c["vlnv"] for c in mux_snap["components"] if ":logic:mux:" in c["vlnv"])
    place_mux = spec.post(
        "/transactions",
        params={"owner_document_key": key},
        headers=headers,
        json={
            "expected_source_revision_hash": mux_snap["source_revision_hash"],
            "operations": [
                {
                    "type": "upsert_instance",
                    "design": design_ref,
                    "instance": {"name": "u_mux", "component_vlnv": mux_vlnv, "parameter_values": {}},
                }
            ],
        },
    )
    assert place_mux.status_code == 200, place_mux.text
    mux_placed_snap = place_mux.json()["snapshot"]
    legacy_replace_res = spec.post(
        "/catalog/replacements",
        params={"owner_document_key": key},
        headers=headers,
        json={
            **base_req,
            "instance_name": "u_mux",
            "expected_source_revision_hash": mux_placed_snap["source_revision_hash"],
        },
    )
    assert legacy_replace_res.status_code == 422

    # Legacy origin JSON without Stage 3 fields also parses cleanly
    raw_origins = json.loads(SpecRevision.load(spec_path).to_package().files[ORIGIN_PATH])
    for rec in raw_origins["imports"]:
        for field in ("functional_component_id", "contract_version", "implementation_id", "selected_via_default"):
            rec.pop(field, None)
    pkg = SpecRevision.load(spec_path).to_package()
    pkg.files[ORIGIN_PATH] = json.dumps(raw_origins).encode("utf-8")
    parsed_legacy = origins(SpecRevision.from_package(pkg))
    assert parsed_legacy[0]["functional_component_id"] is None
