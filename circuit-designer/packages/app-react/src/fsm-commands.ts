import type { FsmGraph } from "@spec2gds/circuit-core";
import type { CircuitCanvasContextTarget, FsmSelection } from "@spec2gds/circuit-react";

export function fsmCommandSelection(target: CircuitCanvasContextTarget | undefined, selection: FsmSelection | undefined) {
  if (target?.kind === "fsm-state") return { stateId: target.stateId };
  if (target?.kind === "fsm-transition") return { stateId: target.stateId, transitionId: target.transitionId };
  return target?.kind === "canvas" ? undefined : selection;
}

export function fsmCommandEnabled(command: string, graph: FsmGraph | undefined, selection: FsmSelection | undefined,
  editable: boolean, saved: boolean): boolean | undefined {
  if (!graph) return false;
  const state = selection && graph.states[selection.stateId];
  const edges = state?.transitions ?? [];
  const edgeIndex = edges.findIndex(edge => edge.id === selection?.transitionId);
  switch (command) {
    case "add-fsm-state": return editable;
    case "add-fsm-transition": return editable && Object.keys(graph.states).length > 0;
    case "set-fsm-reset": return editable && Boolean(state && !selection?.transitionId && selection?.stateId !== graph.reset_state);
    case "raise-fsm-priority":
    case "lower-fsm-priority": {
      const neighbour = edgeIndex + (command === "raise-fsm-priority" ? -1 : 1);
      return editable && Boolean(edges[edgeIndex]?.guard && edges[neighbour]?.guard);
    }
    case "remove-fsm": return editable && saved;
    case "delete-selection": return editable && Boolean(state && (!selection?.transitionId || edgeIndex >= 0));
    case "clear-selection":
    case "center-selection": return Boolean(state);
    case "arrange-all": return editable && Object.keys(graph.states).length > 0;
    case "fit-circuit": return Object.keys(graph.states).length > 0;
    case "pan-up":
    case "pan-down":
    case "pan-left":
    case "pan-right":
    case "zoom-in":
    case "zoom-out":
    case "toggle-inspector": return true;
    default: return undefined;
  }
}
