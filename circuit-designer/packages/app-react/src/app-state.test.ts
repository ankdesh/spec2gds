import { describe, expect, test } from "vitest";
import { createEmptyCircuitDocument, projectDocument, simpleDocumentFixture, validateCircuitDocument } from "@spec2gds/circuit-core";
import { extractCatalogProvenance, formatCatalogStatusLabel } from "./CatalogProvenance";
import { linkedCircuitDocumentId } from "./launch-state";
import { graphLayoutKey, matchingLayout } from "./layout-state";

describe("standalone app state", () => {
  test("starts from a valid empty document", () => {
    const document = createEmptyCircuitDocument("local_test");
    expect(validateCircuitDocument(document).errors).toEqual([]);
    expect(document.components).toEqual([]);
    expect(document.design.instances).toEqual([]);
  });

  test("never applies a layout computed for another document", () => {
    const first = projectDocument(createEmptyCircuitDocument("local_first"), "1");
    const second = projectDocument(createEmptyCircuitDocument("local_second"), "1");
    const staleLayout = {
      graphKey: graphLayoutKey(first),
      result: { layout: { direction: "RIGHT" as const, node_geometry: {}, net_routes: {}, terminal_placements: {} }, boundary_geometry: {}, container_geometry: { x: 0, y: 0, width: 640, height: 360 }, elapsed_ms: 1 },
    };

    expect(matchingLayout(first, staleLayout)).toBe(staleLayout.result);
    expect(matchingLayout(second, staleLayout)).toBeUndefined();
  });

  test("recognizes an editor-linked Circuit Designer session URL", () => {
    expect(linkedCircuitDocumentId("?document_id=spec_design_top_1234")).toBe("spec_design_top_1234");
    expect(linkedCircuitDocumentId("?other=value")).toBeUndefined();
  });

  test("extracts catalog provenance scalars and returns null for non-catalog components", () => {
    const base = simpleDocumentFixture().components[0];
    expect(extractCatalogProvenance(base)).toBeNull();

    const withProvenance = {
      ...base,
      appearance: {
        renderer_key: "generic",
        properties: {
          catalog_key: "k-mul",
          catalog_version: "1.0.0",
          functional_component_id: "multiply",
          implementation_id: "multiply_operator",
          catalog_impl_type: "body_sv",
          contract_version: "1.0.0",
          functional_status: "reported_pass",
          selected_via_default: true,
        },
      },
    };
    expect(extractCatalogProvenance(withProvenance)).toEqual({
      catalogKey: "k-mul",
      catalogVersion: "1.0.0",
      functionalComponentId: "multiply",
      functionalComponentName: undefined,
      implementationId: "multiply_operator",
      implementationName: undefined,
      implementationType: "body_sv",
      contractVersion: "1.0.0",
      category: undefined,
      functionalStatus: "reported_pass",
      selectedViaDefault: true,
    });
    expect(formatCatalogStatusLabel("reported_pass")).toEqual({ tone: "pass", label: "Verified Passing" });
    expect(formatCatalogStatusLabel("reported_fail")).toEqual({ tone: "fail", label: "Failing" });
  });

});
