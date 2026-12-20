import {
  DEFAULT_DYNAMIC_LAYOUT_NODE_LIMIT,
  type CircuitLayoutPreferences,
  type CircuitLayoutPreset,
} from "@spec2gds/circuit-core";

export type SelectableLayoutPresetId = Exclude<CircuitLayoutPreset, "custom">;

export interface LayoutPresetDefinition {
  id: SelectableLayoutPresetId;
  label: string;
  badge: string;
  description: string;
  summary: string;
  layout: CircuitLayoutPreferences;
}

export const LAYOUT_PRESET_DEFINITIONS: ReadonlyArray<LayoutPresetDefinition> = [
  {
    id: "manual-first",
    label: "Manual-First (Default)",
    badge: "Manual",
    description: "Keeps existing Instances fixed during edits. Explicit Arrange runs BFS Rank placement and A* Grid routing.",
    summary: "BFS Rank · A* Grid · Fixed-Grid Insert",
    layout: {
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
    },
  },
  {
    id: "dynamic-small",
    label: "Dynamic (Small Designs)",
    badge: `Auto ≤ ${DEFAULT_DYNAMIC_LAYOUT_NODE_LIMIT}`,
    description: `Auto-arranges unlocked Instances on structural edits up to ${DEFAULT_DYNAMIC_LAYOUT_NODE_LIMIT} Instances while keeping pinned blocks fixed.`,
    summary: "Sugiyama Layered · Rip-Up & Reroute · Neighbor-Aware",
    layout: {
      preset: "dynamic-small",
      arrange_placement: "sugiyama-fast",
      arrange_routing: "astar-ripup",
      incremental_placement: "neighbor-aware",
      incremental_routing: "astar-grid",
      dynamic_mode: "small-designs",
      dynamic_node_limit: DEFAULT_DYNAMIC_LAYOUT_NODE_LIMIT,
      dynamic_preserve: "pinned",
      routing_quality: "balanced",
      crossing_avoidance: "strict",
    },
  },
  {
    id: "best-quality",
    label: "Best Quality",
    badge: "Manual · Best",
    description: "High-thoroughness Sugiyama Layered placement and Rip-Up & Reroute for Arrange, paired with sparse Visibility Graph incremental routing.",
    summary: "Sugiyama (Best) · Rip-Up & Reroute · Visibility Graph",
    layout: {
      preset: "best-quality",
      arrange_placement: "sugiyama-fast",
      arrange_routing: "astar-ripup",
      incremental_placement: "neighbor-aware",
      incremental_routing: "visibility-graph",
      dynamic_mode: "off",
      dynamic_node_limit: DEFAULT_DYNAMIC_LAYOUT_NODE_LIMIT,
      dynamic_preserve: "pinned",
      routing_quality: "best",
      crossing_avoidance: "strict",
    },
  },
  {
    id: "fast-large",
    label: "Fast / Large Designs",
    badge: "Manual · Fast",
    description: "Lightweight BFS Rank placement with sparse Visibility Graph routing tuned for wide or dense 100+ Instance schematics.",
    summary: "BFS Rank · Visibility Graph · Fixed-Grid Insert",
    layout: {
      preset: "fast-large",
      arrange_placement: "bfs-rank",
      arrange_routing: "visibility-graph",
      incremental_placement: "fixed-grid",
      incremental_routing: "visibility-graph",
      dynamic_mode: "off",
      dynamic_node_limit: DEFAULT_DYNAMIC_LAYOUT_NODE_LIMIT,
      dynamic_preserve: "pinned",
      routing_quality: "fast",
      crossing_avoidance: "preferred",
    },
  },
];

export function getLayoutPresetDefinition(id: SelectableLayoutPresetId): LayoutPresetDefinition {
  const found = LAYOUT_PRESET_DEFINITIONS.find((preset) => preset.id === id);
  if (!found) {
    throw new Error(`Unknown layout preset: "${id}".`);
  }
  return found;
}

export function applyLayoutPreset(id: SelectableLayoutPresetId): CircuitLayoutPreferences {
  return { ...getLayoutPresetDefinition(id).layout };
}

export function shouldRunDynamicAutoLayout(layout: CircuitLayoutPreferences, instanceCount: number): boolean {
  if (layout.dynamic_mode === "off") return false;
  if (layout.dynamic_mode === "always") return true;
  return instanceCount <= layout.dynamic_node_limit;
}
