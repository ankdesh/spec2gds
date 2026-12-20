import type {
  CircuitIncrementalPlacementAlgorithm,
  CircuitPlacementAlgorithm,
  CircuitRoutingAlgorithm,
} from "@spec2gds/circuit-core";
import type {
  IncrementalPlacer,
  InstancePlacer,
  LayoutAlgorithmDescriptor,
  NetRouter,
} from "./interfaces";
import { BfsRankPlacer } from "./placers/bfs-rank-placer";
import { FixedGridIncrementalPlacer } from "./placers/fixed-grid-incremental-placer";
import { NeighborAwareIncrementalPlacer } from "./placers/neighbor-incremental-placer";
import { SugiyamaPlacer } from "./placers/sugiyama-placer";
import { AStarGridRouter } from "./routers/astar-grid-router";
import { AStarRipUpRouter } from "./routers/astar-ripup-router";
import { VisibilityGraphRouter } from "./routers/visibility-graph-router";

const OPTIONAL_PHASE3_DESCRIPTORS: ReadonlyArray<LayoutAlgorithmDescriptor<CircuitPlacementAlgorithm | CircuitRoutingAlgorithm>> = [
  {
    id: "elk-layered",
    label: "ELK Layered (Optional)",
    description: "Optional Phase 3 worker engine using elkjs (EPL-2.0). Not installed in Phases 1–2.",
    availability: "optional-worker",
    costTier: "high",
  },
  {
    id: "elk-orthogonal",
    label: "ELK Orthogonal (Optional)",
    description: "Optional Phase 3 hyperedge router using elkjs (EPL-2.0). Not installed in Phases 1–2.",
    availability: "optional-worker",
    costTier: "high",
  },
  {
    id: "libavoid-wasm",
    label: "libavoid WASM (Optional)",
    description: "Optional Phase 3 obstacle-avoiding router using libavoid-js (MIT). Not installed in Phases 1–2.",
    availability: "optional-worker",
    costTier: "high",
  },
];

/** Central registry mapping preference IDs to concrete placement and routing implementations. */
export class LayoutAlgorithmRegistry {
  private readonly placers = new Map<CircuitPlacementAlgorithm, InstancePlacer>();
  private readonly routers = new Map<CircuitRoutingAlgorithm, NetRouter>();
  private readonly incrementalPlacers = new Map<CircuitIncrementalPlacementAlgorithm, IncrementalPlacer>();

  registerPlacer(placer: InstancePlacer): this {
    this.placers.set(placer.descriptor.id, placer);
    return this;
  }

  registerRouter(router: NetRouter): this {
    this.routers.set(router.descriptor.id, router);
    return this;
  }

  registerIncrementalPlacer(placer: IncrementalPlacer): this {
    this.incrementalPlacers.set(placer.descriptor.id, placer);
    return this;
  }

  getPlacer(id: CircuitPlacementAlgorithm): InstancePlacer {
    const placer = this.placers.get(id);
    if (!placer) {
      const optional = OPTIONAL_PHASE3_DESCRIPTORS.find((item) => item.id === id);
      if (optional) {
        throw new Error(`Placement algorithm "${id}" is an optional engine and is not installed.`);
      }
      throw new Error(`Unknown placement algorithm: "${id}".`);
    }
    return placer;
  }

  getRouter(id: CircuitRoutingAlgorithm): NetRouter {
    const router = this.routers.get(id);
    if (!router) {
      const optional = OPTIONAL_PHASE3_DESCRIPTORS.find((item) => item.id === id);
      if (optional) {
        throw new Error(`Routing algorithm "${id}" is an optional engine and is not installed.`);
      }
      throw new Error(`Unknown routing algorithm: "${id}".`);
    }
    return router;
  }

  getIncrementalPlacer(id: CircuitIncrementalPlacementAlgorithm): IncrementalPlacer {
    const placer = this.incrementalPlacers.get(id);
    if (!placer) {
      throw new Error(`Unknown incremental placement algorithm: "${id}".`);
    }
    return placer;
  }

  listPlacers(): LayoutAlgorithmDescriptor<CircuitPlacementAlgorithm>[] {
    return [
      ...[...this.placers.values()].map((item) => item.descriptor),
      ...(OPTIONAL_PHASE3_DESCRIPTORS.filter((item) => item.id === "elk-layered") as LayoutAlgorithmDescriptor<CircuitPlacementAlgorithm>[]),
    ];
  }

  listRouters(): LayoutAlgorithmDescriptor<CircuitRoutingAlgorithm>[] {
    return [
      ...[...this.routers.values()].map((item) => item.descriptor),
      ...(OPTIONAL_PHASE3_DESCRIPTORS.filter((item) => item.id !== "elk-layered") as LayoutAlgorithmDescriptor<CircuitRoutingAlgorithm>[]),
    ];
  }

  listIncrementalPlacers(): LayoutAlgorithmDescriptor<CircuitIncrementalPlacementAlgorithm>[] {
    return [...this.incrementalPlacers.values()].map((item) => item.descriptor);
  }
}

export function createDefaultLayoutRegistry(): LayoutAlgorithmRegistry {
  return new LayoutAlgorithmRegistry()
    .registerPlacer(new BfsRankPlacer())
    .registerPlacer(new SugiyamaPlacer())
    .registerRouter(new AStarGridRouter())
    .registerRouter(new AStarRipUpRouter())
    .registerRouter(new VisibilityGraphRouter())
    .registerIncrementalPlacer(new FixedGridIncrementalPlacer())
    .registerIncrementalPlacer(new NeighborAwareIncrementalPlacer());
}

export const defaultLayoutRegistry = createDefaultLayoutRegistry();
