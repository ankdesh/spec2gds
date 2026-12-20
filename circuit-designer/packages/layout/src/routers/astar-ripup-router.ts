import type { CircuitRoutingQuality, NetRoute } from "@spec2gds/circuit-core";
import type { LayoutAlgorithmDescriptor, NetRouter, OrthogonalRouterOptions, RouteObstacle, RouteRequest } from "../interfaces";
import { findGridPath } from "./astar-grid-router";
import {
  addGraphEdge,
  addPathToAdjacency,
  blockedGridPoints,
  compactRoute,
  edgeKey,
  occupyRoute,
  pointKey,
  pointsOnSegment,
  searchBounds,
  sortRequestAnchors,
  sortRouteRequests,
  type SearchBounds,
} from "./route-helpers";

const MAX_ITERATIONS: Record<CircuitRoutingQuality, number> = {
  fast: 3,
  balanced: 6,
  best: 12,
};

const LARGE_BATCH_LIMIT = 64;
const LARGE_BATCH_ITERATION_CAP = 2;
const HISTORY_POINT_BUMP = 25;
const HISTORY_EDGE_BUMP = 60;
const BASE_CONGESTION_PENALTY = 250;
const BEND_COST = 10;
const NEIGHBOR_COST = 2;

interface RouteGridFootprint {
  points: Set<string>;
  edges: Set<string>;
}

function footprintOf(route: NetRoute, grid: number): RouteGridFootprint {
  const points = new Set<string>();
  const edges = new Set<string>();
  const vertices = new Map(route.vertices.map((vertex) => [vertex.id, vertex.point]));
  for (const segment of route.segments) {
    const start = vertices.get(segment.from_vertex);
    const end = vertices.get(segment.to_vertex);
    if (!start || !end) continue;
    const samples = pointsOnSegment(start, end, grid);
    for (const sample of samples) points.add(pointKey(sample));
    for (let i = 1; i < samples.length; i += 1) edges.add(edgeKey(samples[i - 1], samples[i]));
  }
  return { points, edges };
}

function routeLengthAndBends(routes: Record<string, NetRoute>): number {
  let score = 0;
  for (const route of Object.values(routes)) {
    const vertices = new Map(route.vertices.map((vertex) => [vertex.id, vertex.point]));
    score += route.vertices.filter((vertex) => vertex.kind === "bend").length * 50;
    for (const segment of route.segments) {
      const start = vertices.get(segment.from_vertex);
      const end = vertices.get(segment.to_vertex);
      if (start && end) score += Math.abs(end.x - start.x) + Math.abs(end.y - start.y);
    }
  }
  return score;
}

function analyzeConflicts(
  routes: Record<string, NetRoute>,
  fixedRoutes: Record<string, NetRoute>,
  grid: number,
): {
  totalConflicts: number;
  conflictsByNet: Map<string, number>;
  sharedPoints: Set<string>;
  sharedEdges: Set<string>;
  footprints: Map<string, RouteGridFootprint>;
} {
  const pointOwners = new Map<string, string[]>();
  const edgeOwners = new Map<string, string[]>();
  const footprints = new Map<string, RouteGridFootprint>();

  const register = (netId: string, route: NetRoute, isFixed: boolean) => {
    const key = isFixed ? `__fixed__:${netId}` : netId;
    const fp = footprintOf(route, grid);
    if (!isFixed) footprints.set(netId, fp);
    for (const pt of fp.points) {
      const list = pointOwners.get(pt) ?? [];
      list.push(key);
      pointOwners.set(pt, list);
    }
    for (const ed of fp.edges) {
      const list = edgeOwners.get(ed) ?? [];
      list.push(key);
      edgeOwners.set(ed, list);
    }
  };

  for (const [netId, route] of Object.entries(fixedRoutes)) register(netId, route, true);
  for (const [netId, route] of Object.entries(routes)) register(netId, route, false);

  const conflictsByNet = new Map<string, number>();
  const sharedPoints = new Set<string>();
  const sharedEdges = new Set<string>();
  let totalConflicts = 0;

  for (const [pt, owners] of pointOwners) {
    if (owners.length < 2) continue;
    sharedPoints.add(pt);
    const unlocked = owners.filter((id) => !id.startsWith("__fixed__:"));
    if (!unlocked.length) continue;
    totalConflicts += owners.length - 1;
    for (const id of unlocked) conflictsByNet.set(id, (conflictsByNet.get(id) ?? 0) + (owners.length - 1));
  }
  for (const [ed, owners] of edgeOwners) {
    if (owners.length < 2) continue;
    sharedEdges.add(ed);
    const unlocked = owners.filter((id) => !id.startsWith("__fixed__:"));
    if (!unlocked.length) continue;
    totalConflicts += (owners.length - 1) * 2;
    for (const id of unlocked) conflictsByNet.set(id, (conflictsByNet.get(id) ?? 0) + (owners.length - 1) * 2);
  }

  return { totalConflicts, conflictsByNet, sharedPoints, sharedEdges, footprints };
}

function buildOccupancy(
  fixedRoutes: Record<string, NetRoute>,
  accepted: Record<string, NetRoute>,
  grid: number,
): { points: Set<string>; edges: Set<string> } {
  const points = new Set<string>();
  const edges = new Set<string>();
  for (const route of Object.values(fixedRoutes)) occupyRoute(route, points, edges, grid);
  for (const route of Object.values(accepted)) occupyRoute(route, points, edges, grid);
  return { points, edges };
}

function routeSingleRequest(
  request: RouteRequest,
  bounds: SearchBounds,
  blocked: Set<string>,
  occupiedPoints: Set<string>,
  occupiedEdges: Set<string>,
  grid: number,
  tryStrictFirst: boolean,
  congestionPenalty: number,
  historyEdgeCost: Map<string, number>,
  historyPointCost: Map<string, number>,
): NetRoute | undefined {
  const anchors = sortRequestAnchors(request);
  const adjacency = new Map<string, Set<string>>();
  const tree = new Set<string>([pointKey(anchors[0].stub)]);
  addGraphEdge(adjacency, anchors[0].point, anchors[0].stub);

  for (const anchor of anchors.slice(1)) {
    addGraphEdge(adjacency, anchor.point, anchor.stub);
    let path = tryStrictFirst
      ? findGridPath(anchor.stub, tree, bounds, blocked, occupiedPoints, occupiedEdges, {
        grid,
        permitCrossing: false,
        congestionPenalty,
        bendCost: BEND_COST,
        neighborCost: NEIGHBOR_COST,
        historyEdgeCost,
        historyPointCost,
      })
      : undefined;
    path ??= findGridPath(anchor.stub, tree, bounds, blocked, occupiedPoints, occupiedEdges, {
      grid,
      permitCrossing: true,
      congestionPenalty,
      bendCost: BEND_COST,
      neighborCost: NEIGHBOR_COST,
      historyEdgeCost,
      historyPointCost,
    });
    if (!path) return undefined;
    addPathToAdjacency(adjacency, path);
    for (const point of path) tree.add(pointKey(point));
  }
  return compactRoute(request, adjacency);
}

/** Iterative PathFinder-style rip-up and reroute minimizing net crossings and overlaps. */
export class AStarRipUpRouter implements NetRouter {
  readonly descriptor: LayoutAlgorithmDescriptor<"astar-ripup"> = {
    id: "astar-ripup",
    label: "A* Rip-Up & Reroute",
    description: "Iteratively rips up conflicted nets and reroutes with congestion history to eliminate avoidable crossings.",
    availability: "builtin",
    costTier: "high",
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
    const crossingAvoidance = options.crossingAvoidance ?? "strict";
    const bounds = options.bounds ?? searchBounds(requests, obstacles, fixedRoutes, grid);
    const blocked = blockedGridPoints(obstacles, bounds, grid, clearance);

    const requestById = new Map(requests.map((request) => [request.netId, request]));
    const ordered = sortRouteRequests(requests).filter((request) => request.anchors.length >= 2);
    const tryStrictFirst = crossingAvoidance === "strict"
      || (crossingAvoidance === "preferred" && ordered.length <= LARGE_BATCH_LIMIT);
    const congestionPenalty = crossingAvoidance === "off"
      ? 12
      : crossingAvoidance === "preferred" && ordered.length > LARGE_BATCH_LIMIT
        ? 24
        : BASE_CONGESTION_PENALTY;
    const maxIterations = ordered.length > LARGE_BATCH_LIMIT
      ? Math.min(MAX_ITERATIONS[quality], quality === "fast" ? 1 : LARGE_BATCH_ITERATION_CAP)
      : MAX_ITERATIONS[quality];

    const historyEdgeCost = new Map<string, number>();
    const historyPointCost = new Map<string, number>();
    let current: Record<string, NetRoute> = {};
    const occupied = buildOccupancy(fixedRoutes, {}, grid);
    const unroutable = new Set<string>();

    for (const request of ordered) {
      const route = routeSingleRequest(
        request,
        bounds,
        blocked,
        occupied.points,
        occupied.edges,
        grid,
        tryStrictFirst,
        congestionPenalty,
        historyEdgeCost,
        historyPointCost,
      );
      if (!route) {
        if (!options.onUnroutable) throw new Error(`Unable to find an orthogonal route for net ${request.netId}.`);
        unroutable.add(request.netId);
        options.onUnroutable(request.netId);
        continue;
      }
      current[request.netId] = route;
      occupyRoute(route, occupied.points, occupied.edges, grid);
    }

    let bestRoutes: Record<string, NetRoute> = { ...current };
    let bestAnalysis = analyzeConflicts(bestRoutes, fixedRoutes, grid);
    let bestCost = routeLengthAndBends(bestRoutes);

    for (let iter = 1; iter < maxIterations && bestAnalysis.totalConflicts > 0; iter += 1) {
      const analysis = analyzeConflicts(current, fixedRoutes, grid);
      if (analysis.totalConflicts === 0) return current;

      // Escalate congestion history on shared cells and segments to break order cycles.
      for (const pt of analysis.sharedPoints) {
        historyPointCost.set(pt, (historyPointCost.get(pt) ?? 0) + HISTORY_POINT_BUMP * iter);
      }
      for (const ed of analysis.sharedEdges) {
        historyEdgeCost.set(ed, (historyEdgeCost.get(ed) ?? 0) + HISTORY_EDGE_BUMP * iter);
      }

      const conflictedIds = [...analysis.conflictsByNet.entries()]
        .filter(([id]) => requestById.has(id) && !unroutable.has(id))
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([id]) => id);
      if (!conflictedIds.length) break;

      const kept: Record<string, NetRoute> = {};
      const rippedSet = new Set(conflictedIds);
      for (const [id, route] of Object.entries(current)) {
        if (!rippedSet.has(id)) kept[id] = route;
      }

      const iterationOccupied = buildOccupancy(fixedRoutes, kept, grid);
      const next: Record<string, NetRoute> = { ...kept };
      const iterPenalty = congestionPenalty + iter * 60;
      let complete = true;

      for (const id of conflictedIds) {
        const request = requestById.get(id)!;
        const route = routeSingleRequest(
          request,
          bounds,
          blocked,
          iterationOccupied.points,
          iterationOccupied.edges,
          grid,
          tryStrictFirst,
          iterPenalty,
          historyEdgeCost,
          historyPointCost,
        );
        if (!route) {
          complete = false;
          break;
        }
        next[id] = route;
        occupyRoute(route, iterationOccupied.points, iterationOccupied.edges, grid);
      }

      if (!complete) break;
      current = next;
      const nextAnalysis = analyzeConflicts(current, fixedRoutes, grid);
      const nextCost = routeLengthAndBends(current);
      if (
        nextAnalysis.totalConflicts < bestAnalysis.totalConflicts
        || (nextAnalysis.totalConflicts === bestAnalysis.totalConflicts && nextCost < bestCost)
      ) {
        bestRoutes = { ...current };
        bestAnalysis = nextAnalysis;
        bestCost = nextCost;
      }
    }

    return bestRoutes;
  }
}
