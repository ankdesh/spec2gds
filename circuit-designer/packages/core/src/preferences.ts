export const circuitActionIds = [
  "new-document",
  "open-document",
  "save-document",
  "cancel-changes",
  "download-json",
  "export-svg",
  "export-png",
  "create-internal-design",
  "create-fsm",
  "open-systemverilog",
  "add-fsm-state",
  "add-boundary-port",
  "set-fsm-reset",
  "remove-fsm",
  "undo",
  "redo",
  "delete-selection",
  "open-preferences",
  "open-component-catalog",
  "create-local-component",
  "place-instance",
  "review-proposals",
  "open-child-design",
  "toggle-pin-instance",
  "select-all",
  "clear-selection",
  "center-selection",
  "open-connect",
  "concatenate-bus",
  "replicate-bus",
  "split-bus",
  "add-fsm-transition",
  "raise-fsm-priority",
  "lower-fsm-priority",
  "reroute-selected",
  "lock-selected-route",
  "unlock-selected-route",
  "arrange-all",
  "add-cycle-edge",
  "open-clock-settings",
  "open-timing-analysis",
  "edit-cycle-edge",
  "lock-cycle-edge",
  "unlock-cycle-edge",
  "delete-cycle-edge",
  "toggle-inspector",
  "toggle-timing-overlay",
  "pan-canvas",
  "pan-up",
  "pan-left",
  "pan-down",
  "pan-right",
  "zoom-in",
  "zoom-out",
  "fit-circuit",
  "run-primary-tool",
  "getting-started",
  "about",
] as const;

export type CircuitActionId = typeof circuitActionIds[number];

export const circuitMouseShortcuts = [
  "none",
  "primary-click",
  "primary-double-click",
  "middle-click",
  "secondary-click",
  "primary-drag",
  "middle-drag",
  "secondary-drag",
  "wheel-up",
  "wheel-down",
  "ctrl-wheel-up",
  "ctrl-wheel-down",
] as const;

export type CircuitMouseShortcut = typeof circuitMouseShortcuts[number];

export const circuitWheelGestures = ["wheel-up", "wheel-down", "ctrl-wheel-up", "ctrl-wheel-down"] as const;
export const circuitWheelActions = ["pan-up", "pan-down", "zoom-in", "zoom-out"] as const;
export type CircuitWheelGesture = typeof circuitWheelGestures[number];
export type CircuitWheelAction = typeof circuitWheelActions[number];
export type CircuitWheelBindings = Partial<Record<CircuitWheelGesture, CircuitWheelAction>>;

export const circuitPlacementAlgorithms = ["bfs-rank", "sugiyama-fast", "elk-layered"] as const;
export type CircuitPlacementAlgorithm = typeof circuitPlacementAlgorithms[number];

export const circuitRoutingAlgorithms = [
  "astar-grid",
  "astar-ripup",
  "visibility-graph",
  "elk-orthogonal",
  "libavoid-wasm",
] as const;
export type CircuitRoutingAlgorithm = typeof circuitRoutingAlgorithms[number];

export const circuitIncrementalPlacementAlgorithms = ["fixed-grid", "neighbor-aware"] as const;
export type CircuitIncrementalPlacementAlgorithm = typeof circuitIncrementalPlacementAlgorithms[number];

export const circuitDynamicLayoutModes = ["off", "small-designs", "always"] as const;
export type CircuitDynamicLayoutMode = typeof circuitDynamicLayoutModes[number];

export const circuitDynamicPreserveModes = ["pinned", "none"] as const;
export type CircuitDynamicPreserveMode = typeof circuitDynamicPreserveModes[number];

export const circuitRoutingQualities = ["fast", "balanced", "best"] as const;
export type CircuitRoutingQuality = typeof circuitRoutingQualities[number];

export const circuitCrossingAvoidanceModes = ["off", "preferred", "strict"] as const;
export type CircuitCrossingAvoidanceMode = typeof circuitCrossingAvoidanceModes[number];

export const circuitLayoutPresets = [
  "manual-first",
  "dynamic-small",
  "best-quality",
  "fast-large",
  "custom",
] as const;
export type CircuitLayoutPreset = typeof circuitLayoutPresets[number];

export const DEFAULT_DYNAMIC_LAYOUT_NODE_LIMIT = 15;
export const MIN_DYNAMIC_LAYOUT_NODE_LIMIT = 1;
export const MAX_DYNAMIC_LAYOUT_NODE_LIMIT = 200;

export interface CircuitLayoutPreferences {
  preset: CircuitLayoutPreset;
  arrange_placement: CircuitPlacementAlgorithm;
  arrange_routing: CircuitRoutingAlgorithm;
  incremental_placement: CircuitIncrementalPlacementAlgorithm;
  incremental_routing: CircuitRoutingAlgorithm;
  dynamic_mode: CircuitDynamicLayoutMode;
  dynamic_node_limit: number;
  dynamic_preserve: CircuitDynamicPreserveMode;
  routing_quality: CircuitRoutingQuality;
  crossing_avoidance: CircuitCrossingAvoidanceMode;
}

export function circuitWheelBindings(bindings: CircuitActionBindings): CircuitWheelBindings {
  const wheel: CircuitWheelBindings = {};
  for (const gesture of circuitWheelGestures) {
    const action = circuitWheelActions.find(id => bindings[id].mouse === gesture);
    if (action) wheel[gesture] = action;
  }
  return wheel;
}

export interface CircuitActionBinding {
  keyboard: string;
  mouse: CircuitMouseShortcut;
}

export type CircuitActionBindings = Record<CircuitActionId, CircuitActionBinding>;

export interface CircuitDesignerPreferencesV1 {
  schema_version: 1;
  wheel_bindings_version?: 1;
  ui: {
    inspector_open: boolean;
    timing_overlay_visible: boolean;
    theme_id?: string;
  };
  layout: CircuitLayoutPreferences;
  action_bindings: CircuitActionBindings;
}

const keyboardDefaults: Partial<Record<CircuitActionId, string>> = {
  "new-document": "Mod+N",
  "open-document": "Mod+O",
  "save-document": "Mod+S",
  undo: "Mod+Z",
  redo: "Mod+Shift+Z",
  "delete-selection": "Delete",
  "select-all": "Mod+A",
  "clear-selection": "Escape",
  "pan-canvas": "Space",
};

const mouseDefaults: Partial<Record<CircuitActionId, CircuitMouseShortcut>> = {
  "pan-canvas": "primary-drag",
  "pan-up": "wheel-up",
  "pan-down": "wheel-down",
  "zoom-in": "ctrl-wheel-up",
  "zoom-out": "ctrl-wheel-down",
};

export function createDefaultCircuitActionBindings(): CircuitActionBindings {
  return Object.fromEntries(circuitActionIds.map((actionId) => [actionId, {
    keyboard: keyboardDefaults[actionId] ?? "",
    mouse: mouseDefaults[actionId] ?? "none",
  }])) as CircuitActionBindings;
}

export function createDefaultCircuitLayoutPreferences(): CircuitLayoutPreferences {
  return {
    preset: "manual-first",
    arrange_placement: "bfs-rank",
    arrange_routing: "astar-grid",
    incremental_placement: "fixed-grid",
    incremental_routing: "astar-grid",
    dynamic_mode: "off",
    dynamic_node_limit: DEFAULT_DYNAMIC_LAYOUT_NODE_LIMIT,
    dynamic_preserve: "pinned",
    routing_quality: "balanced",
    crossing_avoidance: "preferred",
  };
}

export function createDefaultCircuitDesignerPreferences(): CircuitDesignerPreferencesV1 {
  return {
    schema_version: 1,
    wheel_bindings_version: 1,
    ui: { inspector_open: false, timing_overlay_visible: true, theme_id: "blueprint-slate" },
    layout: createDefaultCircuitLayoutPreferences(),
    action_bindings: createDefaultCircuitActionBindings(),
  };
}

export type CircuitPreferenceValidationResult =
  | { valid: true; preferences: CircuitDesignerPreferencesV1 }
  | { valid: false; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isOneOf<T extends string>(allowed: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

function validateLayoutPreferences(value: unknown):
  | { valid: true; layout: CircuitLayoutPreferences }
  | { valid: false; message: string } {
  const layout = createDefaultCircuitLayoutPreferences();
  if (value === undefined) return { valid: true, layout };
  if (!isRecord(value)) {
    return { valid: false, message: "Circuit Designer preferences.layout must be an object." };
  }
  if (value.preset !== undefined) {
    if (!isOneOf(circuitLayoutPresets, value.preset)) {
      return { valid: false, message: `Unsupported layout preset: ${String(value.preset)}.` };
    }
    layout.preset = value.preset;
  }
  if (value.arrange_placement !== undefined) {
    if (!isOneOf(circuitPlacementAlgorithms, value.arrange_placement)) {
      return { valid: false, message: `Unsupported arrange placement algorithm: ${String(value.arrange_placement)}.` };
    }
    layout.arrange_placement = value.arrange_placement;
  }
  if (value.arrange_routing !== undefined) {
    if (!isOneOf(circuitRoutingAlgorithms, value.arrange_routing)) {
      return { valid: false, message: `Unsupported arrange routing algorithm: ${String(value.arrange_routing)}.` };
    }
    layout.arrange_routing = value.arrange_routing;
  }
  if (value.incremental_placement !== undefined) {
    if (!isOneOf(circuitIncrementalPlacementAlgorithms, value.incremental_placement)) {
      return { valid: false, message: `Unsupported incremental placement algorithm: ${String(value.incremental_placement)}.` };
    }
    layout.incremental_placement = value.incremental_placement;
  }
  if (value.incremental_routing !== undefined) {
    if (!isOneOf(circuitRoutingAlgorithms, value.incremental_routing)) {
      return { valid: false, message: `Unsupported incremental routing algorithm: ${String(value.incremental_routing)}.` };
    }
    layout.incremental_routing = value.incremental_routing;
  }
  if (value.dynamic_mode !== undefined) {
    if (!isOneOf(circuitDynamicLayoutModes, value.dynamic_mode)) {
      return { valid: false, message: `Unsupported dynamic layout mode: ${String(value.dynamic_mode)}.` };
    }
    layout.dynamic_mode = value.dynamic_mode;
  }
  if (value.dynamic_node_limit !== undefined) {
    if (
      typeof value.dynamic_node_limit !== "number"
      || !Number.isInteger(value.dynamic_node_limit)
      || value.dynamic_node_limit < MIN_DYNAMIC_LAYOUT_NODE_LIMIT
      || value.dynamic_node_limit > MAX_DYNAMIC_LAYOUT_NODE_LIMIT
    ) {
      return {
        valid: false,
        message: `Circuit Designer preferences.layout.dynamic_node_limit must be an integer between ${MIN_DYNAMIC_LAYOUT_NODE_LIMIT} and ${MAX_DYNAMIC_LAYOUT_NODE_LIMIT}.`,
      };
    }
    layout.dynamic_node_limit = value.dynamic_node_limit;
  }
  if (value.dynamic_preserve !== undefined) {
    if (!isOneOf(circuitDynamicPreserveModes, value.dynamic_preserve)) {
      return { valid: false, message: `Unsupported dynamic preserve mode: ${String(value.dynamic_preserve)}.` };
    }
    layout.dynamic_preserve = value.dynamic_preserve;
  }
  if (value.routing_quality !== undefined) {
    if (!isOneOf(circuitRoutingQualities, value.routing_quality)) {
      return { valid: false, message: `Unsupported routing quality: ${String(value.routing_quality)}.` };
    }
    layout.routing_quality = value.routing_quality;
  }
  if (value.crossing_avoidance !== undefined) {
    if (!isOneOf(circuitCrossingAvoidanceModes, value.crossing_avoidance)) {
      return { valid: false, message: `Unsupported crossing avoidance mode: ${String(value.crossing_avoidance)}.` };
    }
    layout.crossing_avoidance = value.crossing_avoidance;
  }
  return { valid: true, layout };
}

export function validateCircuitDesignerPreferences(value: unknown): CircuitPreferenceValidationResult {
  if (!isRecord(value) || value.schema_version !== 1) {
    return { valid: false, message: "Circuit Designer preferences must use schema_version 1." };
  }
  if (!isRecord(value.ui) || typeof value.ui.inspector_open !== "boolean") {
    return { valid: false, message: "Circuit Designer preferences.ui.inspector_open must be boolean." };
  }
  if (!isRecord(value.action_bindings)) {
    return { valid: false, message: "Circuit Designer preferences.action_bindings must be an object." };
  }
  const checkedLayout = validateLayoutPreferences(value.layout);
  if (!checkedLayout.valid) return checkedLayout;
  const knownActions = new Set<string>(circuitActionIds);
  const legacyActionAliases: Record<string, CircuitActionId> = { "open-assistant": "run-primary-tool" };
  const knownMouseShortcuts = new Set<string>(circuitMouseShortcuts);
  for (const [actionId, binding] of Object.entries(value.action_bindings)) {
    if (actionId === "begin-edit") continue;
    if (!knownActions.has(actionId) && !(actionId in legacyActionAliases)) {
      return { valid: false, message: `Unknown Circuit Designer action: ${actionId}.` };
    }
    if (!isRecord(binding) || typeof binding.keyboard !== "string" || binding.keyboard.length > 64) {
      return { valid: false, message: `Action ${actionId} must have a keyboard shortcut of at most 64 characters.` };
    }
    if (typeof binding.mouse !== "string" || !knownMouseShortcuts.has(binding.mouse)) {
      return { valid: false, message: `Action ${actionId} has an unsupported mouse shortcut.` };
    }
  }
  const preferences = createDefaultCircuitDesignerPreferences();
  preferences.ui.inspector_open = value.ui.inspector_open;
  preferences.ui.timing_overlay_visible = typeof value.ui.timing_overlay_visible === "boolean" ? value.ui.timing_overlay_visible : true;
  preferences.ui.theme_id = typeof value.ui.theme_id === "string" ? value.ui.theme_id : "blueprint-slate";
  preferences.layout = checkedLayout.layout;
  for (const actionId of circuitActionIds) {
    const legacyId = Object.entries(legacyActionAliases).find(([, next]) => next === actionId)?.[0];
    const binding = value.action_bindings[actionId] ?? (legacyId ? value.action_bindings[legacyId] : undefined);
    if (!isRecord(binding)) continue;
    preferences.action_bindings[actionId] = {
      keyboard: binding.keyboard as string,
      mouse: binding.mouse as CircuitMouseShortcut,
    };
  }
  if (value.wheel_bindings_version !== 1) {
    const bindings = preferences.action_bindings;
    for (const [zoom, pan, wheel, ctrlWheel] of [
      ["zoom-in", "pan-up", "wheel-up", "ctrl-wheel-up"],
      ["zoom-out", "pan-down", "wheel-down", "ctrl-wheel-down"],
    ] as const) {
      if (bindings[zoom].mouse === wheel) bindings[zoom].mouse = ctrlWheel;
      if (bindings[pan].mouse === "none" && !Object.values(bindings).some(binding => binding.mouse === wheel)) {
        bindings[pan].mouse = wheel;
      }
    }
  }
  return { valid: true, preferences };
}
