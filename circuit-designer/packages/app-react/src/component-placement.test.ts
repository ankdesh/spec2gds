import { describe, expect, test } from "vitest";
import { CircuitDraft, createEmptyCircuitDocument } from "@spec2gds/circuit-core";
import { buildCreateAndPlaceOperations, computeNewInstanceGeometry } from "./component-placement";

describe("component placement and atomic add-and-place", () => {
  test("snaps context-menu placement to the document grid", () => {
    const doc = createEmptyCircuitDocument("local_placement");
    const geometry = computeNewInstanceGeometry(doc, undefined, { x: 420, y: 280 });
    expect(geometry).toEqual({
      x: 340,
      y: 240,
      width: 180,
      height: 100,
      pinned: false,
    });
  });

  test("picks non-overlapping coordinates when invoked without a pointer location", () => {
    const doc = createEmptyCircuitDocument("local_non_overlap");
    const first = computeNewInstanceGeometry(doc, undefined);
    expect(first).toEqual({ x: 80, y: 80, width: 180, height: 100, pinned: false });

    doc.layout.instance_geometry.existing_a = first;
    const layoutStub = {
      layout: {
        direction: "RIGHT" as const,
        node_geometry: {
          existing_b: { x: 300, y: 80, width: 180, height: 100, pinned: false },
        },
        net_routes: {},
        terminal_placements: {},
      },
      boundary_geometry: {},
      container_geometry: { x: 0, y: 0, width: 640, height: 360 },
      elapsed_ms: 1,
    };
    const next = computeNewInstanceGeometry(doc, layoutStub);
    expect(next.x).toBe(520);
    expect(next.y).toBe(80);
  });

  test("applies add_component, add_instance, and set_instance_geometry in one undoable draft batch", () => {
    const doc = createEmptyCircuitDocument("local_atomic");
    const draft = new CircuitDraft(doc, "rev1");
    let seq = 0;
    const ops = buildCreateAndPlaceOperations({
      component: {
        id: "alu_slice",
        label: "ALU Slice",
        origin: "local",
        editable: true,
        terminals: [{ id: "a", label: "a", direction: "input", width: 8, category: "port" }],
        parameters: [],
        appearance: { renderer_key: "generic", properties: {} },
      },
      instanceId: "alu_slice",
      geometry: { x: 80, y: 80, width: 180, height: 100, pinned: true },
      operationId: (prefix) => `${prefix}_${++seq}`,
    });
    expect(ops.map((op) => op.type)).toEqual(["add_component", "add_instance", "set_instance_geometry"]);
    expect(draft.applyBatch(ops)).toEqual([]);
    expect(draft.document.components.map((c) => c.id)).toEqual(["alu_slice"]);
    expect(draft.document.design.instances.map((i) => i.id)).toEqual(["alu_slice"]);
    expect(draft.document.layout.instance_geometry.alu_slice).toEqual({ x: 80, y: 80, width: 180, height: 100, pinned: true });

    const undone = draft.undo();
    expect(undone.components).toEqual([]);
    expect(undone.design.instances).toEqual([]);
    expect(undone.layout.instance_geometry).toEqual({});
    expect(draft.dirty).toBe(false);
  });

  test("supports neighbor-aware incremental placement without moving existing blocks", () => {
    const doc = createEmptyCircuitDocument("local_neighbor");
    doc.layout.instance_geometry.anchor = { x: 80, y: 320, width: 180, height: 100, pinned: true };
    const next = computeNewInstanceGeometry(doc, undefined, undefined, "neighbor-aware", ["anchor"]);
    expect(next.x).toBeGreaterThanOrEqual(260);
    expect(Math.abs(next.y - 320)).toBeLessThanOrEqual(40);
    expect(next.pinned).toBe(false);
  });
});
