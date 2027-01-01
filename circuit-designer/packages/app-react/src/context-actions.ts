/* Reusable Circuit Designer application shell. */
import type { CircuitCanvasContextTarget } from "@spec2gds/circuit-react";
import type { CircuitActionId } from "./action-bindings";
import type { CircuitMenuEntry } from "./CircuitActionMenu";

export type CircuitContextCommandId =
  | "delete-instance"
  | "edit-interface-port"
  | "delete-interface-port"
  | "duplicate-port"
  | "split-port"
  | "move-port"
  | "add-bend-here"
  | "remove-bend"
  | "select-connected-net"
  | "disconnect-port"
  | "delete-boundary-terminal"
  | "terminal-side-north"
  | "terminal-side-east"
  | "terminal-side-south"
  | "terminal-side-west"
  | "terminal-move-earlier"
  | "terminal-move-later"
  | "terminal-lock-placement"
  | "terminal-unlock-placement"
  | "terminal-reset-placement";

export type CircuitCommandId = CircuitActionId | CircuitContextCommandId;
export type CircuitActionInvocationSource = "menubar" | "toolbar" | "shortcut" | "mouse-binding" | "context-menu";

export interface CircuitActionInvocation {
  commandId: CircuitCommandId;
  source: CircuitActionInvocationSource;
  target?: CircuitCanvasContextTarget;
  clientPoint?: { x: number; y: number };
  circuitPoint?: { x: number; y: number };
  trigger?: HTMLElement;
}

const labels: Record<CircuitContextCommandId, string> = {
  "delete-instance": "Delete Instance",
  "edit-interface-port": "Edit port…",
  "delete-interface-port": "Delete port…",
  "duplicate-port": "Duplicate port",
  "split-port": "Split…",
  "move-port": "Move port",
  "add-bend-here": "Add bend here",
  "remove-bend": "Remove bend",
  "select-connected-net": "Select connected net",
  "disconnect-port": "Disconnect port",
  "delete-boundary-terminal": "Delete boundary terminal…",
  "terminal-side-north": "North",
  "terminal-side-east": "East",
  "terminal-side-south": "South",
  "terminal-side-west": "West",
  "terminal-move-earlier": "Move earlier",
  "terminal-move-later": "Move later",
  "terminal-lock-placement": "Lock placement",
  "terminal-unlock-placement": "Unlock placement",
  "terminal-reset-placement": "Reset to automatic placement",
};

type ActionEntry = Extract<CircuitMenuEntry<CircuitCommandId>, { kind: "action" }>;
const action = (commandId: CircuitCommandId, label: string): ActionEntry => ({ kind: "action", commandId, label });
const contextAction = (commandId: CircuitContextCommandId): ActionEntry => action(commandId, labels[commandId]);
const separator: CircuitMenuEntry<CircuitCommandId> = { kind: "separator" };

export interface CircuitContextMenuOptions {
  target: CircuitCanvasContextTarget;
  selectionWide?: boolean;
  inspectorOpen: boolean;
  fsmMode?: boolean;
  interfacePreview?: boolean;
  hasSelection?: boolean;
  timingOverlayVisible?: boolean;
  terminalConnected?: boolean;
  terminalSide?: "NORTH" | "EAST" | "SOUTH" | "WEST";
  terminalPlacementLocked?: boolean;
  routeLocked?: boolean;
  cycleEdgeLocked?: boolean;
  instancePinned?: boolean;
}

function placementMenu(options: CircuitContextMenuOptions): CircuitMenuEntry<CircuitCommandId> {
  const side = options.terminalSide;
  const sideEntry = (commandId: CircuitContextCommandId, value: CircuitContextMenuOptions["terminalSide"]): CircuitMenuEntry<CircuitCommandId> => ({
    ...contextAction(commandId), checked: side === value, checkType: "radio",
  });
  return { kind: "submenu", id: "placement", label: "Placement", entries: [
    { kind: "submenu", id: "placement-side", label: "Side", entries: [
      sideEntry("terminal-side-north", "NORTH"),
      sideEntry("terminal-side-east", "EAST"),
      sideEntry("terminal-side-south", "SOUTH"),
      sideEntry("terminal-side-west", "WEST"),
    ] },
    separator,
    contextAction("terminal-move-earlier"),
    contextAction("terminal-move-later"),
    separator,
    contextAction(options.terminalPlacementLocked ? "terminal-unlock-placement" : "terminal-lock-placement"),
    contextAction("terminal-reset-placement"),
  ] };
}

const selectionCommands = (): CircuitMenuEntry<CircuitCommandId>[] => [
  action("center-selection", "Center selection"),
  action("delete-selection", "Delete selected"),
  action("clear-selection", "Clear selection"),
];

const routeCommands = (locked: boolean): CircuitMenuEntry<CircuitCommandId>[] => [
  action("reroute-selected", "Reroute"),
  action(locked ? "unlock-selected-route" : "lock-selected-route", locked ? "Unlock whole route" : "Lock whole route"),
  separator,
  action("center-selection", "Center selection"),
  action("delete-selection", "Delete selected"),
];

export function buildCircuitContextMenu(options: CircuitContextMenuOptions): CircuitMenuEntry<CircuitCommandId>[] {
  const { target } = options;
  const history = [action("undo", "Undo"), action("redo", "Redo")];
  if (options.interfacePreview) {
    if (target.kind === "terminal") return [
      contextAction("edit-interface-port"), contextAction("duplicate-port"), contextAction("delete-interface-port"),
    ];
    return [
      action("begin-edit", "Begin editing"), action("add-boundary-port", "Add port…"),
      separator, ...history, action("fit-circuit", "Fit circuit"),
    ];
  }
  if (options.fsmMode) {
    if (target.kind === "fsm-state") return [
      action("add-fsm-transition", "Add transition…"), action("set-fsm-reset", "Set as reset state"),
      action("center-selection", "Center selection"), action("delete-selection", "Delete state"),
    ];
    if (target.kind === "fsm-transition") return [
      action("raise-fsm-priority", "Raise priority"), action("lower-fsm-priority", "Lower priority"),
      action("center-selection", "Center selection"), action("delete-selection", "Delete transition"),
    ];
    return [action("begin-edit", "Begin editing"), separator,
      action("add-boundary-port", "Add port…"), action("add-fsm-state", "Add state"), action("add-fsm-transition", "Add transition…"),
      separator, ...history, action("arrange-all", "Arrange all"),
      { ...action("toggle-inspector", "Show sidebar"), checked: options.inspectorOpen, checkType: "checkbox" },
      action("fit-circuit", "Fit FSM")];
  }
  if (options.selectionWide && ["node", "boundary", "net", "canvas"].includes(target.kind)) return selectionCommands();
  if (target.kind === "canvas") return [
    action("begin-edit", "Begin editing"),
    separator,
    action("add-boundary-port", "Add port…"),
    action("create-local-component", "Add new component…"),
    action("open-component-catalog", "Component catalog"),
    action("place-instance", "Place Instance here…"),
    action("open-connect", "New connection…"),
    action("add-cycle-edge", "Add cycle edge here"),
    separator,
    ...history,
    action("arrange-all", "Arrange and route all"),
    separator,
    action("select-all", "Select all"),
    ...(options.hasSelection ? [action("clear-selection", "Clear selection")] : []),
    { ...action("toggle-inspector", "Show sidebar"), checked: options.inspectorOpen, checkType: "checkbox" },
    action("fit-circuit", "Fit circuit"),
    { kind: "submenu", id: "timing", label: "Timing", entries: [
      action("open-timing-analysis", "Timing analysis"),
      { ...action("toggle-timing-overlay", "Show timing overlay"), checked: options.timingOverlayVisible, checkType: "checkbox" },
    ] },
  ];
  if (target.kind === "cycle-edge") return [
    action("edit-cycle-edge", "Edit cycle edge…"),
    action(options.cycleEdgeLocked ? "unlock-cycle-edge" : "lock-cycle-edge", options.cycleEdgeLocked ? "Unlock cycle edge" : "Lock cycle edge"),
    separator,
    action("delete-cycle-edge", "Delete cycle edge…"),
  ];
  if (target.kind === "node") return [
    action("open-child-design", "Open Component"),
    action("toggle-pin-instance", options.instancePinned ? "Unpin Instance" : "Pin Instance"),
    action("center-selection", "Center selection"),
    ...(options.hasSelection ? [action("clear-selection", "Clear selection")] : []),
    separator,
    contextAction("delete-instance"),
  ];
  if (target.kind === "net") return routeCommands(Boolean(options.routeLocked));
  if (target.kind === "route-segment") return [contextAction("add-bend-here"), separator, ...routeCommands(Boolean(options.routeLocked))];
  if (target.kind === "route-vertex") return target.vertexKind === "bend"
    ? [contextAction("remove-bend"), separator, ...routeCommands(Boolean(options.routeLocked))]
    : routeCommands(Boolean(options.routeLocked));
  if (target.kind !== "boundary" && target.kind !== "terminal") return [];
  const portCommands: CircuitMenuEntry<CircuitCommandId>[] = options.terminalConnected
    ? [contextAction("select-connected-net"), contextAction("disconnect-port")]
    : [action("open-connect", "New connection…")];
  portCommands.push(action("concatenate-bus", "Concatenate"), action("replicate-bus", "Replicate"),
    contextAction("split-port"), contextAction("duplicate-port"), separator, contextAction("move-port"), placementMenu(options));
  if (target.kind === "boundary" || target.parent.kind === "boundary") {
    portCommands.push(separator, contextAction("delete-boundary-terminal"));
  }
  return portCommands;
}
