import { describe, expect, test } from "vitest";
import {
  circuitActionIds,
  createDefaultCircuitDesignerPreferences,
  validateCircuitDesignerPreferences,
} from "../src/index";

describe("Circuit Designer preferences", () => {
  test("provides complete standard action defaults with a closed inspector", () => {
    const preferences = createDefaultCircuitDesignerPreferences();
    expect(preferences.ui.inspector_open).toBe(false);
    expect(Object.keys(preferences.action_bindings)).toHaveLength(circuitActionIds.length);
    expect(preferences.action_bindings["new-document"].keyboard).toBe("Mod+N");
    expect(preferences.action_bindings.undo.keyboard).toBe("Mod+Z");
    expect(preferences.action_bindings["pan-canvas"].mouse).toBe("primary-drag");
  });

  test("merges missing known actions from defaults", () => {
    const checked = validateCircuitDesignerPreferences({
      schema_version: 1,
      ui: { inspector_open: true },
      action_bindings: { "fit-circuit": { keyboard: "F", mouse: "none" } },
    });
    expect(checked.valid).toBe(true);
    if (!checked.valid) return;
    expect(checked.preferences.ui.inspector_open).toBe(true);
    expect(checked.preferences.action_bindings["fit-circuit"].keyboard).toBe("F");
    expect(checked.preferences.action_bindings["select-all"].keyboard).toBe("Mod+A");
  });

  test("migrates the former assistant action to the host-tool action", () => {
    const checked = validateCircuitDesignerPreferences({
      schema_version: 1,
      ui: { inspector_open: false, timing_overlay_visible: true },
      action_bindings: { "open-assistant": { keyboard: "Mod+J", mouse: "none" } },
    });
    expect(checked.valid).toBe(true);
    if (!checked.valid) return;
    expect(checked.preferences.action_bindings["run-primary-tool"].keyboard).toBe("Mod+J");
  });

  test("migrates legacy wheel bindings once and preserves saved overrides", () => {
    const defaults = createDefaultCircuitDesignerPreferences();
    const checked = validateCircuitDesignerPreferences({
      ...defaults, wheel_bindings_version: undefined,
      action_bindings: {
        ...defaults.action_bindings,
        "pan-up": { keyboard: "I", mouse: "none" },
        "pan-down": { keyboard: "", mouse: "middle-click" },
        "zoom-in": { keyboard: "", mouse: "wheel-up" },
        "zoom-out": { keyboard: "O", mouse: "none" },
      },
    });
    if (!checked.valid) throw new Error(checked.message);
    const { preferences } = checked;
    expect(preferences.action_bindings["pan-up"]).toEqual({ keyboard: "I", mouse: "wheel-up" });
    expect(preferences.action_bindings["pan-down"].mouse).toBe("middle-click");
    expect(preferences.action_bindings["zoom-in"].mouse).toBe("ctrl-wheel-up");
    expect(preferences.action_bindings["zoom-out"]).toEqual({ keyboard: "O", mouse: "none" });
    preferences.action_bindings["pan-up"].mouse = "none";
    preferences.action_bindings["zoom-in"].mouse = "wheel-up";
    expect(validateCircuitDesignerPreferences(preferences)).toEqual({ valid: true, preferences });
  });

  test("rejects unknown actions, invalid mouse inputs, and oversized keys", () => {
    const defaults = createDefaultCircuitDesignerPreferences();
    expect(validateCircuitDesignerPreferences({
      ...defaults,
      action_bindings: { ...defaults.action_bindings, surprise: { keyboard: "", mouse: "none" } },
    }).valid).toBe(false);
    expect(validateCircuitDesignerPreferences({
      ...defaults,
      action_bindings: { ...defaults.action_bindings, undo: { keyboard: "", mouse: "telepathy" } },
    }).valid).toBe(false);
    expect(validateCircuitDesignerPreferences({
      ...defaults,
      action_bindings: { ...defaults.action_bindings, undo: { keyboard: "x".repeat(65), mouse: "none" } },
    }).valid).toBe(false);
  });

  test("defaults theme_id to blueprint-slate and preserves customized theme_id", () => {
    const defaults = createDefaultCircuitDesignerPreferences();
    expect(defaults.ui.theme_id).toBe("blueprint-slate");

    const validatedDefault = validateCircuitDesignerPreferences({
      schema_version: 1,
      ui: { inspector_open: false },
      action_bindings: {},
    });
    expect(validatedDefault.valid).toBe(true);
    if (!validatedDefault.valid) return;
    expect(validatedDefault.preferences.ui.theme_id).toBe("blueprint-slate");

    const validatedCustom = validateCircuitDesignerPreferences({
      schema_version: 1,
      ui: { inspector_open: true, theme_id: "obsidian" },
      action_bindings: {},
    });
    expect(validatedCustom.valid).toBe(true);
    if (!validatedCustom.valid) return;
    expect(validatedCustom.preferences.ui.theme_id).toBe("obsidian");
  });

  test("defaults layout preferences to manual-first with a 15-instance dynamic threshold", () => {
    const defaults = createDefaultCircuitDesignerPreferences();
    expect(defaults.layout).toEqual({
      preset: "manual-first",
      arrange_placement: "bfs-rank",
      arrange_routing: "astar-grid",
      incremental_placement: "fixed-grid",
      incremental_routing: "astar-grid",
      dynamic_mode: "off",
      dynamic_node_limit: 15,
      dynamic_preserve: "pinned",
      routing_quality: "balanced",
      crossing_avoidance: "preferred",
    });

    const migrated = validateCircuitDesignerPreferences({
      schema_version: 1,
      ui: { inspector_open: false },
      action_bindings: {},
    });
    expect(migrated.valid).toBe(true);
    if (!migrated.valid) return;
    expect(migrated.preferences.layout).toEqual(defaults.layout);

    const custom = validateCircuitDesignerPreferences({
      schema_version: 1,
      ui: { inspector_open: false },
      layout: {
        preset: "dynamic-small",
        arrange_placement: "sugiyama-fast",
        arrange_routing: "astar-ripup",
        incremental_placement: "neighbor-aware",
        incremental_routing: "visibility-graph",
        dynamic_mode: "small-designs",
        dynamic_node_limit: 12,
        dynamic_preserve: "pinned",
        routing_quality: "best",
        crossing_avoidance: "strict",
      },
      action_bindings: {},
    });
    expect(custom.valid).toBe(true);
    if (!custom.valid) return;
    expect(custom.preferences.layout.preset).toBe("dynamic-small");
    expect(custom.preferences.layout.dynamic_node_limit).toBe(12);
    expect(custom.preferences.layout.arrange_placement).toBe("sugiyama-fast");
  });

  test("rejects invalid layout algorithms and out-of-range dynamic node limits", () => {
    const defaults = createDefaultCircuitDesignerPreferences();
    expect(validateCircuitDesignerPreferences({
      ...defaults,
      layout: { ...defaults.layout, arrange_placement: "magic-placer" },
    }).valid).toBe(false);
    expect(validateCircuitDesignerPreferences({
      ...defaults,
      layout: { ...defaults.layout, arrange_routing: "diagonal-router" },
    }).valid).toBe(false);
    expect(validateCircuitDesignerPreferences({
      ...defaults,
      layout: { ...defaults.layout, dynamic_node_limit: 0 },
    }).valid).toBe(false);
    expect(validateCircuitDesignerPreferences({
      ...defaults,
      layout: { ...defaults.layout, dynamic_node_limit: 201 },
    }).valid).toBe(false);
    expect(validateCircuitDesignerPreferences({
      ...defaults,
      layout: { ...defaults.layout, dynamic_node_limit: 12.5 },
    }).valid).toBe(false);
    expect(validateCircuitDesignerPreferences({
      ...defaults,
      layout: "invalid",
    }).valid).toBe(false);
  });
});

