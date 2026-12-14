import { describe, expect, test } from "vitest";
import { createEmptyCircuitDocument, type CircuitSnapshot } from "@spec2gds/circuit-core";
import { decideReturnToParentAction, reloadParentSnapshot, type HierarchyParentEntry } from "./hierarchy-navigation";
import type { CircuitSourceState } from "./adapters";

function snapshotFixture(id: string): CircuitSnapshot {
  const document = createEmptyCircuitDocument(id);
  return { document, revision: `rev_${id}`, updated_at: "2026-12-14T00:00:00Z" };
}

function sourceStateFixture(id: string, revision: string): CircuitSourceState {
  return {
    id: `binding_${id}`,
    label: "Spec",
    revision,
    writable: true,
    capabilities: ["topology", "layout"],
  };
}

describe("hierarchy navigation decisions and parent reload", () => {
  test("auto-releases clean edit leases and prompts on unsaved edits", () => {
    expect(decideReturnToParentAction({
      hasDraft: false,
      hasLease: false,
      dirty: false,
      pendingInternalDesign: false,
      pendingSave: false,
      sourceConflict: false,
      leaseLost: false,
      canSave: false,
    })).toEqual({ kind: "navigate" });

    expect(decideReturnToParentAction({
      hasDraft: true,
      hasLease: true,
      dirty: false,
      pendingInternalDesign: false,
      pendingSave: false,
      sourceConflict: false,
      leaseLost: false,
      canSave: true,
    })).toEqual({ kind: "release_and_navigate" });

    expect(decideReturnToParentAction({
      hasDraft: true,
      hasLease: true,
      dirty: true,
      pendingInternalDesign: false,
      pendingSave: false,
      sourceConflict: false,
      leaseLost: false,
      canSave: true,
    })).toEqual({ kind: "confirm", canSave: true });

    expect(decideReturnToParentAction({
      hasDraft: true,
      hasLease: false,
      dirty: false,
      pendingInternalDesign: true,
      pendingSave: false,
      sourceConflict: true,
      leaseLost: false,
      canSave: true,
    })).toEqual({ kind: "confirm", canSave: false });
  });

  test("falls back to backend snapshot with warning when linked parent reload hits lock or conflict", async () => {
    const parent: HierarchyParentEntry = {
      documentId: "parent_doc",
      instanceId: "u_sub",
      viewport: { x: 10, y: 20, zoom: 1.1 },
      linked: true,
    };
    const fallbackSnapshot = snapshotFixture("parent_doc");
    const fallbackState = sourceStateFixture("parent_doc", "rev_base");

    const result = await reloadParentSnapshot({
      parent,
      backend: { get: async () => fallbackSnapshot },
      source: {
        reload: async () => {
          throw new Error("Cancel the active draft before reopening the latest source.");
        },
        load: async () => fallbackState,
      },
    });

    expect(result.snapshot).toEqual(fallbackSnapshot);
    expect(result.binding).toEqual(fallbackState);
    expect(result.warning).toContain("Returned to parent Design, but could not refresh from Spec:");
    expect(result.warning).toContain("Cancel the active draft");
  });

  test("throws when both linked parent reload and backend fallback fail", async () => {
    const parent: HierarchyParentEntry = {
      documentId: "parent_doc",
      instanceId: "u_sub",
      viewport: { x: 0, y: 0, zoom: 1 },
      linked: true,
    };
    await expect(reloadParentSnapshot({
      parent,
      backend: { get: async () => { throw new Error("Backend offline"); } },
      source: {
        reload: async () => ({
          accepted: false,
          revision: "",
          diagnostics: [{ severity: "error", code: "source_revision_conflict", message: "Parent stale." }],
        }),
        load: async () => undefined,
      },
    })).rejects.toThrow("Parent stale.");
  });
});
