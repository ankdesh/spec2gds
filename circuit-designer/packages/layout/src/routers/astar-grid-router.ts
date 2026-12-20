import type { CircuitRoutingQuality, NetRoute, Point } from "@spec2gds/circuit-core";
import type { LayoutAlgorithmDescriptor, NetRouter, OrthogonalRouterOptions, RouteObstacle, RouteRequest } from "../interfaces";
import {
  addGraphEdge,
  addPathToAdjacency,
  blockedGridPoints,
  compactRoute,
  edgeKey,
  MinHeap,
  occupyRoute,
  pointKey,
  searchBounds,
  sortRequestAnchors,
  sortRouteRequests,
  type SearchBounds,
} from "./route-helpers";

type Direction = "H" | "V" | "";
interface SearchState {
  point: Point;
  direction: Direction;
  cost: number;
  score: number;
  key: string;
}

const MAX_HEURISTIC_SAMPLES = 96;
const STRICT_BATCH_DEFAULT_LIMIT = 64;

const BEND_COST: Record<CircuitRoutingQuality, number> = {
  fast: 6,
  balanced: 8,
  best: 12,
};

const NEIGHBOR_COST: Record<CircuitRoutingQuality, number> = {
  fast: 1,
  balanced: 2,
  best: 3,
};

export interface GridPathOptions {
  grid: number;
  permitCrossing: boolean;
  congestionPenalty: number;
  bendCost: number;
  neighborCost: number;
  historyEdgeCost?: Map<string, number>;
  historyPointCost?: Map<string, number>;
}

// Sampling large trees bounds scoring cost; this heuristic is a drawing aid,
// not a guarantee that the returned path is the globally shortest route.
function heuristic(point: Point, goals: Point[], grid: number): number {
  let best = Number.POSITIVE_INFINITY;
  const stride = Math.max(1, Math.floor(goals.length / MAX_HEURISTIC_SAMPLES));
  for (let index = 0; index < goals.length; index += stride) {
    const goal = goals[index];
    best = Math.min(best, (Math.abs(point.x - goal.x) + Math.abs(point.y - goal.y)) / grid);
  }
  return best;
}

/**
 * Orientation-aware rectilinear A* attaching `start` to any point in `tree`.
 * Shared between `AStarGridRouter` and `AStarRipUpRouter`.
 */
export function findGridPath(
  start: Point,
  tree: Set<string>,
  bounds: SearchBounds,
  blocked: Set<string>,
  occupiedPoints: Set<string>,
  occupiedEdges: Set<string>,
  options: GridPathOptions,
): Point[] | undefined {
  const { grid, permitCrossing, congestionPenalty, bendCost, neighborCost, historyEdgeCost, historyPointCost } = options;
  if (tree.has(pointKey(start))) return [start];
  const goals = [...tree].map((key) => {
    const [x, y] = key.split(":").map(Number);
    return { x, y };
  });
  const queue = new MinHeap<SearchState>();
  const best = new Map<string, number>();
  const previous = new Map<string, string>();
  const states = new Map<string, SearchState>();
  const startPointKey = pointKey(start);
  const startKey = `${startPointKey}:`;
  const initial: SearchState = {
    point: start,
    direction: "",
    cost: 0,
    score: heuristic(start, goals, grid),
    key: startKey,
  };
  queue.push(initial);
  best.set(startKey, 0);
  states.set(startKey, initial);
  const moves: ReadonlyArray<{ x: number; y: number; direction: Direction }> = [
    { x: grid, y: 0, direction: "H" },
    { x: -grid, y: 0, direction: "H" },
    { x: 0, y: grid, direction: "V" },
    { x: 0, y: -grid, direction: "V" },
  ];

  while (queue.length) {
    const current = queue.pop()!;
    if (current.cost !== best.get(current.key)) continue;
    if (tree.has(pointKey(current.point))) {
      const path: Point[] = [];
      let key: string | undefined = current.key;
      while (key) {
        path.push(states.get(key)!.point);
        key = previous.get(key);
      }
      return path.reverse();
    }
    for (const move of moves) {
      const next = { x: current.point.x + move.x, y: current.point.y + move.y };
      const nextPointKey = pointKey(next);
      if (next.x < bounds.minX || next.x > bounds.maxX || next.y < bounds.minY || next.y > bounds.maxY) continue;
      if (blocked.has(nextPointKey) && nextPointKey !== startPointKey && !tree.has(nextPointKey)) continue;
      const stepEdgeKey = edgeKey(current.point, next);
      const congested = occupiedPoints.has(nextPointKey) || occupiedEdges.has(stepEdgeKey);
      if (congested && !permitCrossing && !tree.has(nextPointKey)) continue;
      let cost = current.cost + 1;
      if (current.direction && current.direction !== move.direction) cost += bendCost;
      if (congested && !tree.has(nextPointKey)) cost += congestionPenalty;
      if (!tree.has(nextPointKey)) {
        if (historyEdgeCost) cost += historyEdgeCost.get(stepEdgeKey) ?? 0;
        if (historyPointCost) cost += historyPointCost.get(nextPointKey) ?? 0;
      }
      if (moves.some((near) => occupiedPoints.has(pointKey({ x: next.x + near.x, y: next.y + near.y })))) {
        cost += neighborCost;
      }
      const key = `${nextPointKey}:${move.direction}`;
      if (cost >= (best.get(key) ?? Number.POSITIVE_INFINITY)) continue;
      const state: SearchState = {
        point: next,
        direction: move.direction,
        cost,
        score: cost + heuristic(next, goals, grid),
        key,
      };
      best.set(key, cost);
      previous.set(key, current.key);
      states.set(key, state);
      queue.push(state);
    }
  }
  return undefined;
}

/** Sequential rectilinear A* maze router (baseline Circuit Designer router). */
export class AStarGridRouter implements NetRouter {
  readonly descriptor: LayoutAlgorithmDescriptor<"astar-grid"> = {
    id: "astar-grid",
    label: "A* Grid Router (Baseline)",
    description: "Fast sequential rectilinear A* routing over a fixed grid with optional crossing avoidance.",
    availability: "builtin",
    costTier: "fast",
  };

  route(
    requests: RouteRequest[],
    obstacles: RouteObstacle[],
    options: OrthogonalRouterOptions = {},
  ): Record<string, NetRoute> {
    const grid = options.gridSize ?? 20;
    const clearance = options.clearance ?? grid / 2;
    const fixedRoutes = options.fixedRoutes ?? {};
    const quality = options.routingQuality ?? "balanced";
    const crossingAvoidance = options.crossingAvoidance ?? "preferred";
    const bounds = options.bounds ?? searchBounds(requests, obstacles, fixedRoutes, grid);
    const blocked = blockedGridPoints(obstacles, bounds, grid, clearance);
    const occupiedPoints = new Set<string>();
    const occupiedEdges = new Set<string>();
    for (const route of Object.values(fixedRoutes)) occupyRoute(route, occupiedPoints, occupiedEdges, grid);

    const bendCost = BEND_COST[quality];
    const neighborCost = NEIGHBOR_COST[quality];
    const tryZeroCrossingFirst = crossingAvoidance === "strict"
      || (crossingAvoidance === "preferred" && requests.length <= STRICT_BATCH_DEFAULT_LIMIT);
    const fallbackPenalty = crossingAvoidance === "strict"
      ? 500
      : crossingAvoidance === "preferred" && requests.length <= STRICT_BATCH_DEFAULT_LIMIT
        ? 250
        : 12;

    const result: Record<string, NetRoute> = {};
    const ordered = sortRouteRequests(requests);

    requestLoop: for (const request of ordered) {
      if (request.anchors.length < 2) continue;
      const anchors = sortRequestAnchors(request);
      const adjacency = new Map<string, Set<string>>();
      const tree = new Set<string>([pointKey(anchors[0].stub)]);
      addGraphEdge(adjacency, anchors[0].point, anchors[0].stub);
      for (const anchor of anchors.slice(1)) {
        addGraphEdge(adjacency, anchor.point, anchor.stub);
        let path = tryZeroCrossingFirst
          ? findGridPath(anchor.stub, tree, bounds, blocked, occupiedPoints, occupiedEdges, {
            grid,
            permitCrossing: false,
            congestionPenalty: fallbackPenalty,
            bendCost,
            neighborCost,
          })
          : undefined;
        // A crossing relaxes drawing congestion, never the obstacle or net model.
        path ??= findGridPath(anchor.stub, tree, bounds, blocked, occupiedPoints, occupiedEdges, {
          grid,
          permitCrossing: true,
          congestionPenalty: fallbackPenalty,
          bendCost,
          neighborCost,
        });
        if (!path) {
          if (!options.onUnroutable) throw new Error(`Unable to find an orthogonal route for net ${request.netId}.`);
          options.onUnroutable(request.netId);
          continue requestLoop;
        }
        addPathToAdjacency(adjacency, path);
        for (const point of path) tree.add(pointKey(point));
      }
      const route = compactRoute(request, adjacency);
      result[request.netId] = route;
      occupyRoute(route, occupiedPoints, occupiedEdges, grid);
    }

    return result;
  }
}
