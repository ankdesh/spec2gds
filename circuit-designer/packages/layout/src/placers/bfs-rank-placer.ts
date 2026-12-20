import type {
  CircuitGraphView as CircuitGraphSnapshot,
  NodeGeometry,
  TerminalPlacement,
} from "@spec2gds/circuit-core";
import type { InstancePlacer, LayoutAlgorithmDescriptor, NodePlacementOptions } from "../interfaces";
import {
  DEFAULT_COMPONENT_GAP,
  DEFAULT_INTRA_RANK_GAP_EXTRA,
  DEFAULT_NODE_ORIGIN,
  DEFAULT_RANK_GAP_EXTRA,
  directedOwners,
  nodeDimensions,
  restorePreservedAndResolveCollisions,
  snapToGrid,
  weakComponents,
} from "./placement-helpers";

/** Baseline deterministic BFS-rank placer preserving legacy Circuit Designer geometry. */
export class BfsRankPlacer implements InstancePlacer {
  readonly descriptor: LayoutAlgorithmDescriptor<"bfs-rank"> = {
    id: "bfs-rank",
    label: "BFS Rank (Baseline)",
    description: "Fast deterministic breadth-first rank placement with lexicographic intra-rank ordering.",
    availability: "builtin",
    costTier: "fast",
  };

  place(
    graph: CircuitGraphSnapshot,
    placements: Record<string, TerminalPlacement>,
    options: NodePlacementOptions,
  ): Record<string, NodeGeometry> {
    const { adjacency, incoming } = directedOwners(graph);
    const components = weakComponents(graph.nodes.map((node) => node.id), adjacency);
    const result: Record<string, NodeGeometry> = {};
    let componentOffset = DEFAULT_NODE_ORIGIN;

    for (const component of components) {
      const roots = component.filter((id) => (incoming.get(id) ?? 0) === 0);
      const queue = (roots.length ? roots : [component[0]]).map((id) => ({ id, rank: 0 }));
      const rank = new Map<string, number>();
      while (queue.length) {
        const current = queue.shift()!;
        if (rank.has(current.id) && rank.get(current.id)! <= current.rank) continue;
        rank.set(current.id, current.rank);
        const neighbours = new Set<string>(adjacency.get(current.id) ?? []);
        for (const [candidate, targets] of adjacency) {
          if (targets.has(current.id)) neighbours.add(candidate);
        }
        for (const neighbour of neighbours) {
          if (component.includes(neighbour) && !rank.has(neighbour)) {
            queue.push({ id: neighbour, rank: current.rank + 1 });
          }
        }
      }

      const ranks = new Map<number, string[]>();
      for (const id of component) {
        const value = rank.get(id) ?? 0;
        if (!ranks.has(value)) ranks.set(value, []);
        ranks.get(value)!.push(id);
      }

      let componentExtent = 0;
      let primary = DEFAULT_NODE_ORIGIN;
      for (const [, ids] of [...ranks].sort((a, b) => a[0] - b[0])) {
        ids.sort();
        let secondary = componentOffset;
        let primaryExtent = 0;
        for (const id of ids) {
          const dimensions = nodeDimensions(graph, placements, id, options.nodeWidth, options.nodeHeight);
          result[id] = options.direction === "RIGHT"
            ? { x: snapToGrid(primary, options.gridSize), y: snapToGrid(secondary, options.gridSize), ...dimensions, pinned: false }
            : { x: snapToGrid(secondary, options.gridSize), y: snapToGrid(primary, options.gridSize), ...dimensions, pinned: false };
          const secondarySpan = options.direction === "RIGHT" ? dimensions.height : dimensions.width;
          const primarySpan = options.direction === "RIGHT" ? dimensions.width : dimensions.height;
          componentExtent = Math.max(componentExtent, secondary + secondarySpan);
          secondary += secondarySpan + options.spacing + DEFAULT_INTRA_RANK_GAP_EXTRA;
          primaryExtent = Math.max(primaryExtent, primarySpan);
        }
        primary += primaryExtent + options.spacing + DEFAULT_RANK_GAP_EXTRA;
      }
      componentOffset = snapToGrid(componentExtent + options.spacing + DEFAULT_COMPONENT_GAP, options.gridSize);
    }

    return restorePreservedAndResolveCollisions(graph, result, options);
  }
}
