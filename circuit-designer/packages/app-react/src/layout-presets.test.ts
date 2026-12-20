import { describe, expect, test } from "vitest";
import {
  applyLayoutPreset,
  LAYOUT_PRESET_DEFINITIONS,
  shouldRunDynamicAutoLayout,
} from "./layout-presets";

describe("layout presets and dynamic auto-layout gating", () => {
  test("exposes the four approved preset cards with expected defaults", () => {
    expect(LAYOUT_PRESET_DEFINITIONS.map((item) => item.id)).toEqual([
      "manual-first",
      "dynamic-small",
      "best-quality",
      "fast-large",
    ]);

    const manual = applyLayoutPreset("manual-first");
    expect(manual.dynamic_mode).toBe("off");
    expect(manual.dynamic_node_limit).toBe(15);
    expect(manual.dynamic_preserve).toBe("pinned");
    expect(manual.arrange_placement).toBe("bfs-rank");
    expect(manual.arrange_routing).toBe("astar-grid");

    const dynamicSmall = applyLayoutPreset("dynamic-small");
    expect(dynamicSmall.dynamic_mode).toBe("small-designs");
    expect(dynamicSmall.dynamic_node_limit).toBe(15);
    expect(dynamicSmall.dynamic_preserve).toBe("pinned");
    expect(dynamicSmall.arrange_placement).toBe("sugiyama-fast");
    expect(dynamicSmall.arrange_routing).toBe("astar-ripup");

    const best = applyLayoutPreset("best-quality");
    expect(best.dynamic_mode).toBe("off");
    expect(best.routing_quality).toBe("best");
    expect(best.crossing_avoidance).toBe("strict");
    expect(best.arrange_placement).toBe("sugiyama-fast");
    expect(best.arrange_routing).toBe("astar-ripup");
    expect(best.incremental_routing).toBe("visibility-graph");

    const fastLarge = applyLayoutPreset("fast-large");
    expect(fastLarge.dynamic_mode).toBe("off");
    expect(fastLarge.routing_quality).toBe("fast");
    expect(fastLarge.arrange_routing).toBe("visibility-graph");
    expect(fastLarge.incremental_routing).toBe("visibility-graph");
  });

  test("gates dynamic auto-layout strictly by mode and 15-instance threshold", () => {
    const manual = applyLayoutPreset("manual-first");
    expect(shouldRunDynamicAutoLayout(manual, 1)).toBe(false);

    const dynamicSmall = applyLayoutPreset("dynamic-small");
    expect(shouldRunDynamicAutoLayout(dynamicSmall, 0)).toBe(true);
    expect(shouldRunDynamicAutoLayout(dynamicSmall, 15)).toBe(true);
    expect(shouldRunDynamicAutoLayout(dynamicSmall, 16)).toBe(false);

    expect(shouldRunDynamicAutoLayout({ ...dynamicSmall, dynamic_mode: "always" }, 100)).toBe(true);
  });
});
