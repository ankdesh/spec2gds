#!/usr/bin/env python3
"""Migrate legacy `.spec` archives with `usage == "reference"` SV sections.

Moves each reference SV section into a dedicated `Reference SystemVerilog`
narrative subsection (fenced ```systemverilog``` code block) linked to the
owning Component/Design, deletes the SV section, rewrites the entity-section
index at version 1, and validates the resulting package via `SpecPackage`.
"""

from __future__ import annotations

import argparse
import io
import json
import sys
import zipfile
from pathlib import Path

from spec2gds.spec.spec_format.archive import SpecPackage
from spec2gds.spec.spec_format.models import (
    AnnotationSchemaEntry,
    EntityRef,
    NarrativeBlock,
    NarrativeDocument,
    SpecManifest,
)
from spec2gds.spec.spec_format.sections import (
    REFERENCE_SV_SECTION_TITLE,
    SECTION_INDEX_PATH,
    SECTION_INDEX_VERSION,
    SECTION_NAMESPACE,
    SECTION_ROOT,
    _code_fence,
    _collect_block_ids,
    _collect_section_titles,
)


def migrate_spec_file(source: Path, destination: Path) -> int:
    """Convert legacy reference SV entries in `source` and write to `destination`."""
    with zipfile.ZipFile(source, "r") as zf:
        entries = {name: zf.read(name) for name in zf.namelist()}

    if SECTION_INDEX_PATH not in entries:
        print(f"{source}: no entity-section index found; nothing to migrate.")
        return 0

    raw_index = json.loads(entries[SECTION_INDEX_PATH])
    sections = list(raw_index.get("sections", []))
    manifest = SpecManifest.model_validate_json(entries["manifest.json"])
    narrative = NarrativeDocument.model_validate_json(entries["narrative.json"])

    kept: list[dict] = []
    migrated = 0
    for entry in sections:
        usage = entry.get("usage", "implementation")
        if usage != "reference":
            kept.append({k: v for k, v in entry.items() if k != "usage"})
            continue
        raw_parent = entry.get("parent") or entry.get("owner")
        if raw_parent is None:
            raise ValueError(f"Reference SV entry {entry.get('section_id')} has no parent.")
        parent = EntityRef.model_validate(raw_parent)
        path = entry["path"]
        raw_bytes = entries.pop(path, None)
        if raw_bytes is None:
            raise ValueError(f"Missing reference SV payload: {path}")
        content = raw_bytes.decode("utf-8").replace("\r\n", "\n").replace("\r", "\n")
        existing_ids = _collect_block_ids(narrative.blocks)
        existing_titles = _collect_section_titles(narrative.blocks, parent.entity_id)
        title = REFERENCE_SV_SECTION_TITLE
        suffix = 2
        while title in existing_titles:
            title = f"{REFERENCE_SV_SECTION_TITLE} ({suffix})"
            suffix += 1
        base_id = f"sec_ref_sv_{parent.entity_id}"
        block_id = base_id
        id_suffix = 2
        while block_id in existing_ids or f"{block_id}_body" in existing_ids:
            block_id = f"{base_id}_{id_suffix}"
            id_suffix += 1
        fence = _code_fence(content)
        archived = NarrativeBlock(
            block_id=block_id,
            type="section",
            text=title,
            entity_refs=[parent],
            children=[
                NarrativeBlock(
                    block_id=f"{block_id}_body",
                    type="paragraph",
                    text=f"{fence}systemverilog\n{content.rstrip()}\n{fence}" if content.strip() else f"{fence}systemverilog\n{fence}",
                )
            ],
        )
        narrative = narrative.model_copy(update={"blocks": [*narrative.blocks, archived]})
        migrated += 1

    if migrated == 0 and raw_index.get("version") == SECTION_INDEX_VERSION:
        print(f"{source}: already on entity-section index v1; nothing to migrate.")
        return 0

    schemas = [item for item in manifest.annotation_schemas if item.namespace != SECTION_NAMESPACE]
    if kept:
        entries[SECTION_INDEX_PATH] = (
            json.dumps({"version": SECTION_INDEX_VERSION, "sections": kept}, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
        ).encode("utf-8")
        schemas.append(AnnotationSchemaEntry(namespace=SECTION_NAMESPACE, version=SECTION_INDEX_VERSION, path_prefix=SECTION_ROOT))
    else:
        entries.pop(SECTION_INDEX_PATH, None)
    manifest = manifest.model_copy(update={"annotation_schemas": schemas})
    entries["manifest.json"] = (manifest.model_dump_json(indent=2) + "\n").encode("utf-8")
    entries["narrative.json"] = (narrative.model_dump_json(indent=2) + "\n").encode("utf-8")

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as out_zip:
        for name, data in entries.items():
            out_zip.writestr(name, data)
    package = SpecPackage.from_bytes(buffer.getvalue())
    package.save(str(destination))
    print(f"{source}: migrated {migrated} reference SV section(s) -> {destination}")
    return migrated


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Input .spec file path")
    parser.add_argument("-o", "--output", type=Path, default=None, help="Output .spec file path (defaults to in-place)")
    args = parser.parse_args(argv)
    destination = args.output or args.source
    migrate_spec_file(args.source, destination)
    return 0


if __name__ == "__main__":
    sys.exit(main())
