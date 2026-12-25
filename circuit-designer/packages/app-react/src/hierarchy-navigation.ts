/* Decision and parent-reload helpers for hierarchical Design navigation. */
import type { CircuitDesignerBackend, CircuitSnapshot } from "@spec2gds/circuit-core";
import type { CircuitSourceAdapter, CircuitSourceState } from "./adapters";

export interface HierarchyParentEntry {
  documentId: string;
  instanceId: string;
  viewport: { x: number; y: number; zoom: number };
  linked: boolean;
}

export type ReturnToParentDecision =
  | { kind: "navigate" }
  | { kind: "release_and_navigate" }
  | { kind: "confirm"; canSave: boolean };

/**
 * Decide whether returning to a parent Design can proceed immediately,
 * auto-release a clean edit lease, or prompt the designer to save/discard.
 */
export function decideReturnToParentAction(state: {
  hasDraft: boolean;
  hasLease: boolean;
  dirty: boolean;
  pendingInternalDesign: boolean;
  pendingSave: boolean;
  sourceConflict: boolean;
  leaseLost: boolean;
  canSave: boolean;
}): ReturnToParentDecision {
  if (!state.hasDraft && !state.hasLease) {
    return { kind: "navigate" };
  }
  const hasUnsavedChanges = state.dirty || state.pendingInternalDesign || state.pendingSave;
  if (!hasUnsavedChanges) {
    return { kind: "release_and_navigate" };
  }
  return {
    kind: "confirm",
    canSave: !state.sourceConflict && !state.leaseLost && state.canSave,
  };
}

/**
 * Reload the parent Design from its Spec source when linked, falling back to
 * the latest persisted Circuit snapshot with a clear warning if Spec reload fails
 * (e.g. due to a lock conflict or stale revision on the parent).
 */
export async function reloadParentSnapshot(params: {
  parent: HierarchyParentEntry;
  backend: Pick<CircuitDesignerBackend, "get">;
  source?: Pick<CircuitSourceAdapter, "reload" | "load">;
}): Promise<{
  snapshot: CircuitSnapshot;
  binding?: CircuitSourceState;
  warning?: string;
}> {
  const { parent, backend, source } = params;
  if (!parent.linked) {
    return { snapshot: await backend.get(parent.documentId) };
  }
  try {
    if (!source) {
      throw new Error("The Spec source adapter is unavailable.");
    }
    const refreshed = await source.reload(parent.documentId);
    if (!refreshed.accepted || !refreshed.snapshot) {
      throw new Error(
        refreshed.diagnostics.map((issue) => issue.message).join(" ")
          || "Could not refresh the parent Design from Spec.",
      );
    }
    const binding = refreshed.state ?? await source.load(parent.documentId);
    return { snapshot: refreshed.snapshot, binding };
  } catch (reloadError) {
    const detail = reloadError instanceof Error ? reloadError.message : String(reloadError);
    try {
      const fallbackSnapshot = await backend.get(parent.documentId);
      const fallbackBinding = source
        ? await source.load(parent.documentId).catch(() => undefined)
        : undefined;
      return {
        snapshot: fallbackSnapshot,
        binding: fallbackBinding,
        warning: `Returned to parent Design, but could not refresh from Spec: ${detail}`,
      };
    } catch {
      throw new Error(detail);
    }
  }
}

export async function loadLinkedChildSnapshot({
  childId,
  parent,
  ancestors,
  backend,
  source,
}: {
  childId: string;
  parent: HierarchyParentEntry;
  ancestors: readonly HierarchyParentEntry[];
  backend: Pick<CircuitDesignerBackend, "get">;
  source: Pick<CircuitSourceAdapter, "load">;
}): Promise<{ child: CircuitSnapshot; binding: CircuitSourceState }> {
  if (childId === parent.documentId || ancestors.some(entry => entry.documentId === childId)) {
    throw new Error("This internal Design is already open in the current hierarchy.");
  }
  const [child, binding] = await Promise.all([backend.get(childId), source.load(childId)]);
  if (!binding) throw new Error("The child Design is unavailable from the Spec.");
  return { child, binding };
}
