import type { CircuitRoutingQuality, NetRoute, NodeGeometry, Point } from "@spec2gds/circuit-core";
import type { LayoutAlgorithmDescriptor, NetRouter, OrthogonalRouterOptions, RouteObstacle, RouteRequest } from "../interfaces";
import {
  addGraphEdge,
  addPathToAdjacency,
  compactRoute,
  MinHeap,
  searchBounds,
  sortRequestAnchors,
  sortRouteRequests,
  type SearchBounds,
} from "./route-helpers";

interface SparseHeapItem {
  state: number;
  cost: number;
  score: number;
}

const MAX_AXIS_LINES = 160;
const BEND_PENALTY: Record<CircuitRoutingQuality, number> = {
  fast: 40,
  balanced: 80,
  best: 120,
};
const CONGESTION_UNIT_COST = 400;
const MAX_SAMPLE_GOALS = 64;

/** Build sorted unique axis coordinates while preserving mandatory anchor/bound lines first. */
function buildAxisLines(
  mandatory: Set<number>,
  optional: Set<number>,
  minBound: number,
  maxBound: number,
): number[] {
  const inRange = (v: number) => Number.isFinite(v) && v >= minBound && v <= maxBound;
  const kept = new Set<number>([...mandatory].filter(inRange));
  const extra = [...optional].filter((v) => inRange(v) && !kept.has(v)).sort((a, b) => a - b);
  const budget = Math.max(0, MAX_AXIS_LINES - kept.size);
  if (extra.length <= budget) {
    for (const v of extra) kept.add(v);
  } else if (budget > 0) {
    const stride = extra.length / budget;
    for (let i = 0; i < budget; i += 1) {
      kept.add(extra[Math.floor(i * stride)]);
    }
  }
  return [...kept].sort((a, b) => a - b);
}

function insideObstacle(x: number, y: number, obstacles: RouteObstacle[], clearance: number): boolean {
  for (const { geometry } of obstacles) {
    if (
      x > geometry.x - clearance
      && x < geometry.x + geometry.width + clearance
      && y > geometry.y - clearance
      && y < geometry.y + geometry.height + clearance
    ) {
      return true;
    }
  }
  return false;
}

function segmentCrossesObstacleInterior(x1: number, y1: number, x2: number, y2: number, geometry: NodeGeometry): boolean {
  if (x1 === x2) {
    return x1 > geometry.x && x1 < geometry.x + geometry.width
      && Math.max(Math.min(y1, y2), geometry.y) < Math.min(Math.max(y1, y2), geometry.y + geometry.height);
  }
  if (y1 === y2) {
    return y1 > geometry.y && y1 < geometry.y + geometry.height
      && Math.max(Math.min(x1, x2), geometry.x) < Math.min(Math.max(x1, x2), geometry.x + geometry.width);
  }
  return false;
}

function anySegmentBlocked(x1: number, y1: number, x2: number, y2: number, obstacles: RouteObstacle[], clearance: number): boolean {
  for (const { geometry } of obstacles) {
    const inflated: NodeGeometry = {
      x: geometry.x - clearance,
      y: geometry.y - clearance,
      width: geometry.width + clearance * 2,
      height: geometry.height + clearance * 2,
    };
    if (segmentCrossesObstacleInterior(x1, y1, x2, y2, inflated)) return true;
  }
  return false;
}

function markRouteOnSparseGrid(
  route: NetRoute,
  xIndex: Map<number, number>,
  yIndex: Map<number, number>,
  xs: number[],
  ys: number[],
  nodeOccupied: Uint16Array,
  hEdgeOccupied: Uint16Array,
  vEdgeOccupied: Uint16Array,
): void {
  const nx = xs.length;
  const ny = ys.length;
  const vertices = new Map(route.vertices.map((vertex) => [vertex.id, vertex.point]));
  for (const segment of route.segments) {
    const start = vertices.get(segment.from_vertex);
    const end = vertices.get(segment.to_vertex);
    if (!start || !end) continue;
    if (start.y === end.y) {
      const iy = yIndex.get(start.y);
      if (iy === undefined) continue;
      const minX = Math.min(start.x, end.x);
      const maxX = Math.max(start.x, end.x);
      for (let ix = 0; ix < nx; ix += 1) {
        if (xs[ix] >= minX && xs[ix] <= maxX) {
          nodeOccupied[ix * ny + iy] += 1;
          if (ix + 1 < nx && xs[ix + 1] <= maxX) {
            hEdgeOccupied[ix * ny + iy] += 1;
          }
        }
      }
    } else if (start.x === end.x) {
      const ix = xIndex.get(start.x);
      if (ix === undefined) continue;
      const minY = Math.min(start.y, end.y);
      const maxY = Math.max(start.y, end.y);
      for (let iy = 0; iy < ny; iy += 1) {
        if (ys[iy] >= minY && ys[iy] <= maxY) {
          nodeOccupied[ix * ny + iy] += 1;
          if (iy + 1 < ny && ys[iy + 1] <= maxY) {
            vEdgeOccupied[ix * ny + iy] += 1;
          }
        }
      }
    }
  }
}

function sparseHeuristic(x: number, y: number, goalIndices: number[], xs: number[], ys: number[], ny: number): number {
  let best = Number.POSITIVE_INFINITY;
  const stride = Math.max(1, Math.floor(goalIndices.length / MAX_SAMPLE_GOALS));
  for (let i = 0; i < goalIndices.length; i += stride) {
    const nodeIdx = goalIndices[i];
    const gx = xs[Math.floor(nodeIdx / ny)];
    const gy = ys[nodeIdx % ny];
    best = Math.min(best, Math.abs(x - gx) + Math.abs(y - gy));
  }
  return best;
}

/**
 * Sparse Orthogonal Visibility Graph (OVG) + orientation-aware A* router.
 * Avoids dense grid memory blowup on large or wide-span schematics.
 */
export class VisibilityGraphRouter implements NetRouter {
  readonly descriptor: LayoutAlgorithmDescriptor<"visibility-graph"> = {
    id: "visibility-graph",
    label: "Visibility Graph (Sparse)",
    description: "Routes over a sparse orthogonal corner-and-anchor graph; scales cleanly on large or wide canvases.",
    availability: "builtin",
    costTier: "medium",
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
    const bounds: SearchBounds = options.bounds ?? searchBounds(requests, obstacles, fixedRoutes, grid);

    const mandatoryX = new Set<number>([bounds.minX, bounds.maxX]);
    const mandatoryY = new Set<number>([bounds.minY, bounds.maxY]);
    const optionalX = new Set<number>();
    const optionalY = new Set<number>();

    const snapDown = (v: number) => Math.floor(v / grid) * grid;
    const snapUp = (v: number) => Math.ceil(v / grid) * grid;

    for (const request of requests) {
      for (const anchor of request.anchors) {
        mandatoryX.add(anchor.stub.x);
        mandatoryY.add(anchor.stub.y);
        optionalX.add(anchor.stub.x - grid);
        optionalX.add(anchor.stub.x + grid);
        optionalY.add(anchor.stub.y - grid);
        optionalY.add(anchor.stub.y + grid);
      }
    }
    for (const route of Object.values(fixedRoutes)) {
      for (const vertex of route.vertices) {
        optionalX.add(vertex.point.x);
        optionalY.add(vertex.point.y);
      }
    }
    for (const { geometry } of obstacles) {
      optionalX.add(snapDown(geometry.x - clearance));
      optionalX.add(snapUp(geometry.x + geometry.width + clearance));
      optionalY.add(snapDown(geometry.y - clearance));
      optionalY.add(snapUp(geometry.y + geometry.height + clearance));
    }

    const xs = buildAxisLines(mandatoryX, optionalX, bounds.minX, bounds.maxX);
    const ys = buildAxisLines(mandatoryY, optionalY, bounds.minY, bounds.maxY);
    const nx = xs.length;
    const ny = ys.length;
    const xIndex = new Map(xs.map((x, index) => [x, index]));
    const yIndex = new Map(ys.map((y, index) => [y, index]));

    const nodeCount = nx * ny;
    const nodeBlocked = new Uint8Array(nodeCount);
    const hEdgeBlocked = new Uint8Array(nodeCount);
    const vEdgeBlocked = new Uint8Array(nodeCount);

    for (let ix = 0; ix < nx; ix += 1) {
      for (let iy = 0; iy < ny; iy += 1) {
        if (insideObstacle(xs[ix], ys[iy], obstacles, clearance)) nodeBlocked[ix * ny + iy] = 1;
        if (ix + 1 < nx && anySegmentBlocked(xs[ix], ys[iy], xs[ix + 1], ys[iy], obstacles, clearance)) {
          hEdgeBlocked[ix * ny + iy] = 1;
        }
        if (iy + 1 < ny && anySegmentBlocked(xs[ix], ys[iy], xs[ix], ys[iy + 1], obstacles, clearance)) {
          vEdgeBlocked[ix * ny + iy] = 1;
        }
      }
    }

    const nodeOccupied = new Uint16Array(nodeCount);
    const hEdgeOccupied = new Uint16Array(nodeCount);
    const vEdgeOccupied = new Uint16Array(nodeCount);
    for (const route of Object.values(fixedRoutes)) {
      markRouteOnSparseGrid(route, xIndex, yIndex, xs, ys, nodeOccupied, hEdgeOccupied, vEdgeOccupied);
    }

    const bendCost = BEND_PENALTY[quality];
    const tryZeroCrossingFirst = crossingAvoidance === "strict"
      || (crossingAvoidance === "preferred" && requests.length <= 64);
    const congestionPenalty = crossingAvoidance === "off"
      ? 25
      : crossingAvoidance === "strict"
        ? CONGESTION_UNIT_COST * 2
        : CONGESTION_UNIT_COST;

    // Two orientations per node: state = nodeIdx * 2 + dir (0 = horizontal, 1 = vertical).
    const stateCount = nodeCount * 2;
    const gScore = new Float64Array(stateCount);
    const parent = new Int32Array(stateCount);

    const findSparsePath = (
      startIdx: number,
      treeSet: Uint8Array,
      goalIndices: number[],
      permitCrossing: boolean,
    ): Point[] | undefined => {
      if (treeSet[startIdx]) {
        return [{ x: xs[Math.floor(startIdx / ny)], y: ys[startIdx % ny] }];
      }
      gScore.fill(Number.POSITIVE_INFINITY);
      parent.fill(-1);
      const heap = new MinHeap<SparseHeapItem>();

      const sx = xs[Math.floor(startIdx / ny)];
      const sy = ys[startIdx % ny];
      const h0 = sparseHeuristic(sx, sy, goalIndices, xs, ys, ny);
      for (let dir = 0; dir < 2; dir += 1) {
        const s = startIdx * 2 + dir;
        gScore[s] = 0;
        heap.push({ state: s, cost: 0, score: h0 });
      }

      while (heap.length) {
        const current = heap.pop()!;
        if (current.cost !== gScore[current.state]) continue;
        const nodeIdx = current.state >> 1;
        const dir = current.state & 1;
        if (treeSet[nodeIdx]) {
          const path: Point[] = [];
          let cursor = current.state;
          while (cursor !== -1) {
            const idx = cursor >> 1;
            path.push({ x: xs[Math.floor(idx / ny)], y: ys[idx % ny] });
            cursor = parent[cursor];
          }
          return path.reverse();
        }

        const ix = Math.floor(nodeIdx / ny);
        const iy = nodeIdx % ny;
        const x = xs[ix];
        const y = ys[iy];

        // 4 axis-aligned sparse neighbors
        for (let step = 0; step < 4; step += 1) {
          let nextIx = ix;
          let nextIy = iy;
          let moveDir = 0;
          let edgeBlocked = false;
          let edgeCongested = false;

          if (step === 0) {
            if (ix + 1 >= nx) continue;
            nextIx = ix + 1;
            moveDir = 0;
            edgeBlocked = hEdgeBlocked[nodeIdx] === 1;
            edgeCongested = hEdgeOccupied[nodeIdx] > 0;
          } else if (step === 1) {
            if (ix - 1 < 0) continue;
            nextIx = ix - 1;
            moveDir = 0;
            const edgeIdx = (ix - 1) * ny + iy;
            edgeBlocked = hEdgeBlocked[edgeIdx] === 1;
            edgeCongested = hEdgeOccupied[edgeIdx] > 0;
          } else if (step === 2) {
            if (iy + 1 >= ny) continue;
            nextIy = iy + 1;
            moveDir = 1;
            edgeBlocked = vEdgeBlocked[nodeIdx] === 1;
            edgeCongested = vEdgeOccupied[nodeIdx] > 0;
          } else {
            if (iy - 1 < 0) continue;
            nextIy = iy - 1;
            moveDir = 1;
            const edgeIdx = ix * ny + (iy - 1);
            edgeBlocked = vEdgeBlocked[edgeIdx] === 1;
            edgeCongested = vEdgeOccupied[edgeIdx] > 0;
          }

          const nextNodeIdx = nextIx * ny + nextIy;
          const isGoal = treeSet[nextNodeIdx] === 1;
          if ((edgeBlocked || nodeBlocked[nextNodeIdx]) && !isGoal) continue;
          const congested = edgeCongested || nodeOccupied[nextNodeIdx] > 0;
          if (congested && !permitCrossing && !isGoal) continue;

          const nxCoord = xs[nextIx];
          const nyCoord = ys[nextIy];
          let stepCost = Math.abs(nxCoord - x) + Math.abs(nyCoord - y);
          if (dir !== moveDir) stepCost += bendCost;
          if (congested && !isGoal) stepCost += congestionPenalty;

          const nextState = nextNodeIdx * 2 + moveDir;
          const nextCost = current.cost + stepCost;
          if (nextCost >= gScore[nextState]) continue;
          gScore[nextState] = nextCost;
          parent[nextState] = current.state;
          heap.push({
            state: nextState,
            cost: nextCost,
            score: nextCost + sparseHeuristic(nxCoord, nyCoord, goalIndices, xs, ys, ny),
          });
        }
      }
      return undefined;
    };

    const result: Record<string, NetRoute> = {};
    const ordered = sortRouteRequests(requests);

    requestLoop: for (const request of ordered) {
      if (request.anchors.length < 2) continue;
      const anchors = sortRequestAnchors(request);
      const startIx = xIndex.get(anchors[0].stub.x);
      const startIy = yIndex.get(anchors[0].stub.y);
      if (startIx === undefined || startIy === undefined) {
        if (!options.onUnroutable) throw new Error(`Anchor stub out of bounds for net ${request.netId}.`);
        options.onUnroutable(request.netId);
        continue;
      }

      const adjacency = new Map<string, Set<string>>();
      const treeSet = new Uint8Array(nodeCount);
      const goalIndices: number[] = [];
      const firstIdx = startIx * ny + startIy;
      treeSet[firstIdx] = 1;
      goalIndices.push(firstIdx);
      addGraphEdge(adjacency, anchors[0].point, anchors[0].stub);

      for (const anchor of anchors.slice(1)) {
        const ax = xIndex.get(anchor.stub.x);
        const ay = yIndex.get(anchor.stub.y);
        if (ax === undefined || ay === undefined) {
          if (!options.onUnroutable) throw new Error(`Anchor stub out of bounds for net ${request.netId}.`);
          options.onUnroutable(request.netId);
          continue requestLoop;
        }
        addGraphEdge(adjacency, anchor.point, anchor.stub);
        const stubIdx = ax * ny + ay;
        let path = tryZeroCrossingFirst ? findSparsePath(stubIdx, treeSet, goalIndices, false) : undefined;
        path ??= findSparsePath(stubIdx, treeSet, goalIndices, true);
        if (!path) {
          if (!options.onUnroutable) throw new Error(`Unable to find an orthogonal visibility-graph route for net ${request.netId}.`);
          options.onUnroutable(request.netId);
          continue requestLoop;
        }
        addPathToAdjacency(adjacency, path);
        for (const pt of path) {
          const px = xIndex.get(pt.x);
          const py = yIndex.get(pt.y);
          if (px === undefined || py === undefined) continue;
          const idx = px * ny + py;
          if (!treeSet[idx]) {
            treeSet[idx] = 1;
            goalIndices.push(idx);
          }
        }
      }

      const route = compactRoute(request, adjacency);
      result[request.netId] = route;
      markRouteOnSparseGrid(route, xIndex, yIndex, xs, ys, nodeOccupied, hEdgeOccupied, vEdgeOccupied);
    }

    return result;
  }
}
