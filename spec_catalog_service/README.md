# Spec Catalog service

The Spec Catalog service hosts reusable Component releases and their verification evidence. It is a separate UV workspace package. The Spec service accesses it through HTTP.

Run `uv sync --all-packages` from the repository root. If you use document import, add `--extra document-import` when you sync the workspace. Start the complete environment with `scripts/serve-all.sh start`. The catalog listens on port 6017 by default. The shared service configuration controls its listener, `catalog_root`, and `state_dir`. The launcher also accepts `--catalog-port`.

To start only the catalog:

```bash
uv run --package spec-catalog-service spec2gds-catalog-service --service-config config/services.json
```

The HTTP prefix is `/api/spec-catalog/v1`. The standalone browser UI is at the service root. Startup reconstructs the SQLite index from durable package and evidence files. Catalog releases are immutable.

In the catalog browser, select a Functional Component, then a uArch
Implementation and Release. Use **Tools → Open Spec Catalog** to open the
browser from Circuit Designer. To import from Spec Editor, see the
[catalog import instructions](../docs/spec-editor.md#content-actions-and-catalog-import).
An imported Component is an editable local copy with the published defaults.
Use the Design's Options menu to place an Instance.

The Component's **Catalog origin** details identify its source release. Published evidence and verification of the current Spec are separate records. **Options → Generate RTL** verifies the saved target before it starts the Activity. **Options → Verify Component** and **Verify Design** also remain available.

Composite catalog Components use their assigned internal Designs. These Designs
are not entry Designs. The Component remains the catalog root and the source of
its boundary ports and parameters. Each child instance declares its parameter
mappings explicitly; equal parameter names do not forward values automatically.
An imported **Reference SystemVerilog** Narrative subsection records former
code. RTL generation and lint use the active implementation.

## Layout and commands

- `src/spec_catalog_service/http/`: hosting, storage, indexing queries, and standalone UI.
- `src/spec_catalog_service/catalog/`: Component definitions, authoring, verification, publishing, and index reconstruction.
- `catalog/`: inventory, published `.spec` files, usage documents, and durable evidence.
- `tests/`: service, storage, schema, and index tests.
- `.state/`: ignored, derived SQLite index.

```bash
uv run --package spec-catalog-service spec2gds-catalog check --phase 1 --output temp/TEMP_catalog_check
uv run --package spec-catalog-service spec2gds-catalog verify --phase 1 --output temp/TEMP_catalog_verify
uv run --package spec-catalog-service spec2gds-catalog index --catalog-root spec_catalog_service/catalog --state-dir spec_catalog_service/.state
```

The old library commands, Python modules, and HTTP routes have been removed. Published package bytes and their embedded metadata identifiers remain unchanged. Stop an older environment before updating, then start it with the updated launcher.

The [Component reference](../docs/spec-catalog/README.md) contains the hardware
contracts and remaining Phase 4 plan. Use `catalog/inventory.json` for delivery
status and release pins. Historical handoffs retain their original paths.
