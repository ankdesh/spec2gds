import type {
  CircuitCrossingAvoidanceMode,
  CircuitDocument,
  CircuitGraphView as CircuitGraphSnapshot,
  CircuitIncrementalPlacementAlgorithm,
  CircuitPlacementAlgorithm,
  CircuitRoutingAlgorithm,
  CircuitRoutingQuality,
  NetRoute,
  NodeGeometry,
  Point,
  TerminalPlacement,
} from "@spec2gds/circuit-core";
import type { LayoutResult } from "./index";

export type LayoutAlgorithmAvailability = "builtin" | "optional-worker";
export type LayoutAlgorithmCostTier = "fast" | "medium" | "high";

export interface LayoutAlgorithmDescriptor<TId extends string = string> {
  id: TId;
  label: string;
  description: string;
  availability: LayoutAlgorithmAvailability;
  costTier: LayoutAlgorithmCostTier;
}

export interface NodePlacementOptions {
  direction: "RIGHT" | "DOWN";
  nodeWidth: number;
  nodeHeight: number;
  spacing: number;
  gridSize: number;
  preserveNodeGeometry: "all" | "pinned" | "none";
  routingQuality: CircuitRoutingQuality;
}

export interface InstancePlacer {
  readonly descriptor: LayoutAlgorithmDescriptor<CircuitPlacementAlgorithm>;
  place(
    graph: CircuitGraphSnapshot,
    placements: Record<string, TerminalPlacement>,
    options: NodePlacementOptions,
  ): Promise<Record<string, NodeGeometry>> | Record<string, NodeGeometry>;
}

export interface RouteAnchor {
  terminalId: string;
  point: Point;
  stub: Point;
  source: boolean;
}

export interface RouteRequest {
  netId: string;
  anchors: RouteAnchor[];
}

export interface RouteObstacle {
  id: string;
  geometry: NodeGeometry;
}

export interface OrthogonalRouterOptions {
  gridSize?: number;
  onUnroutable?: (id: string) => void;
  clearance?: number;
  fixedRoutes?: Record<string, NetRoute>;
  /** Optional drawing boundary; it does not act as a filled obstacle. */
  bounds?: { minX: number; minY: number; maxX: number; maxY: number };
  crossingAvoidance?: CircuitCrossingAvoidanceMode;
  routingQuality?: CircuitRoutingQuality;
}

export interface NetRouter {
  readonly descriptor: LayoutAlgorithmDescriptor<CircuitRoutingAlgorithm>;
  route(
    requests: RouteRequest[],
    obstacles: RouteObstacle[],
    options: OrthogonalRouterOptions,
  ): Promise<Record<string, NetRoute>> | Record<string, NetRoute>;
}

export interface IncrementalPlacementContext {
  document: CircuitDocument;
  layout?: LayoutResult;
  placementPoint?: Point;
  peerInstanceIds?: string[];
  width?: number;
  height?: number;
}

export interface IncrementalPlacer {
  readonly descriptor: LayoutAlgorithmDescriptor<CircuitIncrementalPlacementAlgorithm>;
  placeNew(context: IncrementalPlacementContext): NodeGeometry;
}

export interface LayoutQualityMetrics {
  elapsed_ms: number;
  crossings: number;
  total_length: number;
  bend_count: number;
  obstacle_violations: number;
  unrouted_count: number;
  canvas_area: number;
}
