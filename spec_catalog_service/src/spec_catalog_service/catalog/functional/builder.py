"""Stage builder and verification pipeline for Functional Component hierarchies."""

from __future__ import annotations

import json
import random
from pathlib import Path
from typing import Any

from spec2gds.spec.spec_format.archive import SpecPackage
from spec2gds.spec.spec_format.ir import SpecRevision
from spec_catalog_service.catalog.authoring import (
    build_component_spec,
    build_component_usage_markdown,
)
from spec_catalog_service.catalog.cli import main as catalog_cli_main
from spec_catalog_service.catalog.functional.functional_spec import FunctionalComponentSpec
from spec_catalog_service.catalog.functional.stage1 import (
    STAGE1_FUNCTIONAL_COMPONENTS,
    STAGE1_RELEASES,
)
from spec_catalog_service.catalog.hierarchy_manifest import (
    HIERARCHY_SCHEMA_VERSION,
    FunctionalComponentEntry,
    HierarchyManifestV1,
    ReleasePin,
    UArchImplementationEntry,
)
from spec_catalog_service.catalog.schemas import (
    HIERARCHY_CATEGORIES,
    CatalogueAssetV1,
    EvidenceRecordV1,
    InventoryEntry,
    InventoryV1,
    compute_identity_key,
    compute_sha256,
    get_package_asset,
)


class StageCatalogBuilder:
    """Authors, verifies, publishes, and validates staged Functional Component releases."""

    def __init__(
        self,
        stage_dir: Path = Path("temp/TEMP_spec_catalog_hierarchy/stage-1"),
        functional_components: tuple[FunctionalComponentSpec, ...] = STAGE1_FUNCTIONAL_COMPONENTS,
        phase: int = 1,
    ) -> None:
        self.stage_dir = stage_dir
        self.functional_components = functional_components
        self.phase = phase
        self.candidates_dir = self.stage_dir / "candidates"
        self.candidate_check_dir = self.stage_dir / "candidate_check"
        self.verify_dir = self.stage_dir / "verify"
        self.publish_report_dir = self.stage_dir / "publish"
        self.published_root = self.stage_dir / "published"
        self.canonical_check_dir = self.stage_dir / "canonical_check"

    def prepare_candidates(self) -> tuple[InventoryV1, InventoryV1]:
        """Author candidate .spec packages, usage.md files, and seed/candidate inventories."""
        self.candidates_dir.mkdir(parents=True, exist_ok=True)
        self.published_root.mkdir(parents=True, exist_ok=True)

        seed_entries: list[InventoryEntry] = []
        cand_entries: list[InventoryEntry] = []

        for fc in self.functional_components:
            for impl in fc.implementations:
                comp_def = impl.component_def
                rel_path = f"{comp_def.category}/{comp_def.id}/{comp_def.version}/{comp_def.id}.spec"
                contract_ref = comp_def.contract_doc or f"docs/spec-catalog/contracts/functional-components.md#{fc.id}"

                seed_entries.append(
                    InventoryEntry(
                        id=comp_def.id,
                        phase=comp_def.phase,
                        category=comp_def.category,
                        version=comp_def.version,
                        path=rel_path,
                        contract=contract_ref,
                        dependencies=[],
                        status="planned",
                        releases=[],
                    )
                )
                cand_entries.append(
                    InventoryEntry(
                        id=comp_def.id,
                        phase=comp_def.phase,
                        category=comp_def.category,
                        version=comp_def.version,
                        path=rel_path,
                        contract=contract_ref,
                        dependencies=[],
                        status="planned",
                        releases=[],
                    )
                )

                pkg = build_component_spec(comp_def)
                usage_md = build_component_usage_markdown(comp_def, pkg)

                spec_dest = self.candidates_dir / rel_path
                spec_dest.parent.mkdir(parents=True, exist_ok=True)
                spec_dest.write_bytes(pkg.to_bytes())
                (spec_dest.parent / "usage.md").write_text(usage_md, encoding="utf-8")

        seed_inv = InventoryV1(schema_version=1, entries=seed_entries)
        cand_inv = InventoryV1(schema_version=1, entries=cand_entries)

        (self.published_root / "inventory.json").write_text(
            json.dumps(seed_inv.model_dump(mode="json"), indent=2) + "\n",
            encoding="utf-8",
        )
        (self.candidates_dir / "inventory.json").write_text(
            json.dumps(cand_inv.model_dump(mode="json"), indent=2) + "\n",
            encoding="utf-8",
        )
        return seed_inv, cand_inv

    def build_hierarchy_manifest(self) -> HierarchyManifestV1:
        """Build and strictly validate hierarchy.json from published inventory and packages."""
        inv_path = self.published_root / "inventory.json"
        inv = InventoryV1.model_validate_json(inv_path.read_text(encoding="utf-8"))
        inv_by_id = {entry.id: entry for entry in inv.entries}

        used_categories = sorted({fc.category for fc in self.functional_components if fc.category in HIERARCHY_CATEGORIES})
        fc_entries: list[FunctionalComponentEntry] = []

        for fc in self.functional_components:
            impl_entries: list[UArchImplementationEntry] = []
            for impl in fc.implementations:
                comp_def = impl.component_def
                inv_entry = inv_by_id.get(comp_def.id)
                if inv_entry is None or inv_entry.status != "delivered":
                    raise ValueError(f"Release {comp_def.id} is not delivered in {inv_path}")
                rel_rec = next((r for r in inv_entry.releases if r.version == comp_def.version), None)
                if rel_rec is None:
                    raise ValueError(f"Release {comp_def.id}@{comp_def.version} missing from inventory releases")
                key = compute_identity_key("spec2gds.local", comp_def.category, comp_def.id)
                impl_entries.append(
                    UArchImplementationEntry(
                        id=impl.id,
                        name=impl.name,
                        notes=impl.notes,
                        release=ReleasePin(
                            id=comp_def.id,
                            category=comp_def.category,
                            key=key,
                            version=rel_rec.version,
                            package_sha256=rel_rec.package_sha256,
                        ),
                    )
                )

            fc_entries.append(
                FunctionalComponentEntry(
                    id=fc.id,
                    name=fc.name,
                    category=fc.category,
                    summary=fc.summary,
                    contract_version=fc.contract_version,
                    narrative=fc.narrative,
                    contract=fc.build_contract(),
                    default_implementation_id=fc.default_implementation.id,
                    implementations=impl_entries,
                )
            )

        manifest = HierarchyManifestV1(
            schema_version=HIERARCHY_SCHEMA_VERSION,
            manifest_version="1.0.0",
            categories=used_categories,
            functional_components=fc_entries,
        )
        manifest_path = self.published_root / "hierarchy.json"
        manifest_path.write_text(
            json.dumps(manifest.model_dump(mode="json"), indent=2) + "\n",
            encoding="utf-8",
        )
        return HierarchyManifestV1.model_validate_json(manifest_path.read_text(encoding="utf-8"))

    def reopen_and_validate_published(self, manifest: HierarchyManifestV1) -> dict[str, Any]:
        """Reopen all published releases and validate Narrative, interface, SV, evidence, and alternative equivalence."""
        inv = InventoryV1.model_validate_json((self.published_root / "inventory.json").read_text(encoding="utf-8"))
        inv_by_id = {e.id: e for e in inv.entries}
        comp_by_id = {c.id: c for c in STAGE1_RELEASES}

        reopened: list[str] = []
        for fc in manifest.functional_components:
            for impl in fc.implementations:
                pin = impl.release
                inv_entry = inv_by_id[pin.id]
                spec_path = self.published_root / inv_entry.path
                ev_path = spec_path.parent / "evidence.json"

                spec_bytes = spec_path.read_bytes()
                spec_sha = compute_sha256(spec_bytes)
                if spec_sha != pin.package_sha256:
                    raise ValueError(f"Digest mismatch for {pin.id}: manifest={pin.package_sha256}, actual={spec_sha}")

                pkg = SpecPackage.from_bytes(spec_bytes)
                pkg.require_valid()
                rev = SpecRevision.from_package(pkg)

                expected_vlnv = f"spec2gds.local:{pin.category}:{pin.id}:{pin.version}"
                root_comp = next(c for c in rev.components if c.vlnv == expected_vlnv)

                # Check root Component's Narrative blocks
                narrative_blocks = rev.narrative_blocks_for(root_comp.ref)
                if not narrative_blocks:
                    raise ValueError(f"Root component {pin.id} missing linked Narrative section")

                # Check structured interface against Functional Component contract
                actual_ports = [(p.name, p.direction, p.range or None) for p in root_comp.ports]
                expected_ports = [(p.name, p.direction, p.width_expr or None) for p in fc.contract.ports]
                if actual_ports != expected_ports:
                    raise ValueError(f"Port mismatch in {pin.id}: {actual_ports} != {expected_ports}")

                actual_params = [(p.name, p.rtl_type, p.value) for p in root_comp.parameters]
                expected_params = [(p.name, p.rtl_type, p.default_value) for p in fc.contract.parameters]
                if actual_params != expected_params:
                    raise ValueError(f"Parameter mismatch in {pin.id}: {actual_params} != {expected_params}")

                # Check executable SystemVerilog section
                sv_sections = [
                    s for s in rev.entity_sections_for(root_comp.ref, "sv")
                    if s.usage == "implementation" and s.content.strip()
                ]
                if not sv_sections:
                    raise ValueError(f"Executable SystemVerilog section missing in {pin.id}")

                # Check catalogue asset & evidence against digest
                cat_bytes = get_package_asset(pkg, "library_catalogue_v1")
                if not cat_bytes:
                    raise ValueError(f"Missing library_catalogue_v1 in {pin.id}")
                cat_asset = CatalogueAssetV1.model_validate_json(cat_bytes.decode("utf-8"))
                if cat_asset.timing != fc.contract.timing or cat_asset.protocol != fc.contract.protocol:
                    raise ValueError(f"Timing/protocol mismatch in {pin.id}")

                ev = EvidenceRecordV1.model_validate_json(ev_path.read_text(encoding="utf-8"))
                if ev.package_sha256 != spec_sha or ev.source_revision_hash != rev.source_revision_hash:
                    raise ValueError(f"Evidence mismatch for {pin.id}")
                if any(c.status != "pass" for c in ev.checks):
                    raise ValueError(f"Non-passing check in evidence for {pin.id}")

                reopened.append(pin.id)

        # Verify behavioral equivalence of alternative pairs across all presets
        for fc in manifest.functional_components:
            if len(fc.implementations) < 2:
                continue
            defs = [comp_by_id[impl.release.id] for impl in fc.implementations]
            base_def = defs[0]
            for alt_def in defs[1:]:
                if base_def.presets != alt_def.presets:
                    raise ValueError(f"Preset mismatch between {base_def.id} and {alt_def.id}")
                if base_def.ports != alt_def.ports or base_def.timing != alt_def.timing:
                    raise ValueError(f"Contract mismatch between {base_def.id} and {alt_def.id}")
                for preset_name, preset_map in base_def.presets.items():
                    params = {k: int(v) for k, v in preset_map.items()}
                    base_ref = base_def.create_reference(params)  # type: ignore[misc]
                    alt_ref = alt_def.create_reference(params)  # type: ignore[misc]
                    rnd = random.Random(hash((fc.id, preset_name)))
                    in_ports = [p for p in base_def.ports if p.direction == "in"]
                    # Check directed + random inputs against both independent models
                    from spec2gds.spec.spec_format.rtl_interface import resolve_interface

                    ports_input = [{"name": p.name, "direction": p.direction, "range": p.range_expr} for p in base_def.ports]
                    params_input = [{"name": p.name, "rtl_type": p.rtl_type, "value": p.default_value} for p in base_def.parameters]
                    resolved = resolve_interface(ports_input, params_input, overrides=preset_map)
                    widths = {p["name"]: p["width"] for p in resolved["ports"]}

                    test_vecs = list(base_def.directed_vectors(params)) if base_def.directed_vectors else []
                    for _ in range(256):
                        test_vecs.append({p.name: rnd.getrandbits(widths[p.name]) for p in in_ports})
                    for vec in test_vecs:
                        if base_ref.eval(vec) != alt_ref.eval(vec):
                            raise ValueError(f"Reference equivalence mismatch for {fc.id} ({preset_name}): {vec}")

        return {"reopened_releases": reopened, "functional_components": len(manifest.functional_components)}

    def run_all(self) -> dict[str, Any]:
        """Run complete Stage 1 authoring, check, verify, publish, canonical check, manifest, and reopen."""
        self.prepare_candidates()

        steps = [
            ("candidate_check", [
                "check", "--phase", str(self.phase),
                "--catalog-root", str(self.published_root),
                "--candidates", str(self.candidates_dir),
                "--output", str(self.candidate_check_dir),
            ]),
            ("verify", [
                "verify", "--phase", str(self.phase),
                "--catalog-root", str(self.published_root),
                "--candidates", str(self.candidates_dir),
                "--output", str(self.verify_dir),
            ]),
            ("publish", [
                "publish", "--phase", str(self.phase),
                "--catalog-root", str(self.published_root),
                "--candidates", str(self.candidates_dir),
                "--evidence", str(self.verify_dir),
                "--output", str(self.publish_report_dir),
            ]),
            ("canonical_check", [
                "check", "--phase", str(self.phase),
                "--catalog-root", str(self.published_root),
                "--output", str(self.canonical_check_dir),
            ]),
        ]
        for label, argv in steps:
            code = catalog_cli_main(argv)
            if code != 0:
                raise RuntimeError(f"Stage 1 {label} failed with exit code {code}")

        manifest = self.build_hierarchy_manifest()
        reopen_summary = self.reopen_and_validate_published(manifest)
        return {
            "stage_dir": str(self.stage_dir),
            "manifest_path": str(self.published_root / "hierarchy.json"),
            **reopen_summary,
        }
