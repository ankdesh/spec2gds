import type { NetRoute, NodeGeometry, Point, RouteVertex } from "@spec2gds/circuit-core";
import type { RouteObstacle, RouteRequest } from "../interfaces";

export interface SearchBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface ScoredHeapItem {
  score: number;
}

export const pointKey = (point: Point): string => `${point.x}:${point.y}`;
export const edgeKey = (a: Point, b: Point): string => [pointKey(a), pointKey(b)].sort().join("|");
export const snapDown = (value: number, grid: number): number => Math.floor(value / grid) * grid;
export const snapUp = (value: number, grid: number): number => Math.ceil(value / grid) * grid;

/** Generic binary min-heap keyed by numeric `score`. */
export class MinHeap<T extends ScoredHeapItem> {
  private values: T[] = [];

  get length(): number {
    return this.values.length;
  }

  push(value: T): void {
    this.values.push(value);
    let index = this.values.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (this.values[parent].score <= value.score) break;
      this.values[index] = this.values[parent];
      index = parent;
    }
    this.values[index] = value;
  }

  pop(): T | undefined {
    const first = this.values[0];
    const last = this.values.pop();
    if (!first || !last || this.values.length === 0) return first;
    let index = 0;
    while (true) {
      const left = index * 2 + 1;
      const right = left + 1;
      if (left >= this.values.length) break;
      const child = right < this.values.length && this.values[right].score < this.values[left].score ? right : left;
      if (this.values[child].score >= last.score) break;
      this.values[index] = this.values[child];
      index = child;
    }
    this.values[index] = last;
    return first;
  }
}

export function pointsOnSegment(start: Point, end: Point, grid: number): Point[] {
  if (start.x !== end.x && start.y !== end.y) return [];
  const distance = Math.abs(end.x - start.x) + Math.abs(end.y - start.y);
  const steps = Math.max(1, Math.ceil(distance / grid));
  return Array.from({ length: steps + 1 }, (_, index) => ({
    x: start.x + ((end.x - start.x) * index) / steps,
    y: start.y + ((end.y - start.y) * index) / steps,
  }));
}

export function occupyRoute(route: NetRoute, points: Set<string>, edges: Set<string>, grid: number): void {
  const vertices = new Map(route.vertices.map((vertex) => [vertex.id, vertex.point]));
  for (const segment of route.segments) {
    const start = vertices.get(segment.from_vertex);
    const end = vertices.get(segment.to_vertex);
    if (!start || !end) continue;
    const samples = pointsOnSegment(start, end, grid);
    for (const sample of samples) points.add(pointKey(sample));
    for (let index = 1; index < samples.length; index += 1) {
      edges.add(edgeKey(samples[index - 1], samples[index]));
    }
  }
}

export function blockedGridPoints(
  obstacles: RouteObstacle[],
  bounds: SearchBounds,
  grid: number,
  clearance: number,
): Set<string> {
  const result = new Set<string>();
  for (const { geometry } of obstacles) {
    const left = geometry.x - clearance;
    const right = geometry.x + geometry.width + clearance;
    const top = geometry.y - clearance;
    const bottom = geometry.y + geometry.height + clearance;
    for (let x = Math.max(bounds.minX, snapDown(left, grid)); x <= Math.min(bounds.maxX, snapUp(right, grid)); x += grid) {
      for (let y = Math.max(bounds.minY, snapDown(top, grid)); y <= Math.min(bounds.maxY, snapUp(bottom, grid)); y += grid) {
        if (x > left && x < right && y > top && y < bottom) result.add(pointKey({ x, y }));
      }
    }
  }
  return result;
}

export function searchBounds(
  requests: RouteRequest[],
  obstacles: RouteObstacle[],
  fixedRoutes: Record<string, NetRoute>,
  grid: number,
): SearchBounds {
  const points: Point[] = [];
  for (const request of requests) for (const anchor of request.anchors) points.push(anchor.point, anchor.stub);
  for (const obstacle of obstacles) {
    const { x, y, width, height } = obstacle.geometry;
    points.push({ x, y }, { x: x + width, y: y + height });
  }
  for (const route of Object.values(fixedRoutes)) points.push(...route.vertices.map((vertex) => vertex.point));
  const laneCount = Math.min(24, requests.length + Object.keys(fixedRoutes).length + 4);
  const margin = laneCount * grid;
  return {
    minX: snapDown(Math.min(...points.map((point) => point.x), 0) - margin, grid),
    minY: snapDown(Math.min(...points.map((point) => point.y), 0) - margin, grid),
    maxX: snapUp(Math.max(...points.map((point) => point.x), 0) + margin, grid),
    maxY: snapUp(Math.max(...points.map((point) => point.y), 0) + margin, grid),
  };
}

export function addGraphEdge(adjacency: Map<string, Set<string>>, a: Point, b: Point): void {
  const aKey = pointKey(a);
  const bKey = pointKey(b);
  if (aKey === bKey) return;
  if (!adjacency.has(aKey)) adjacency.set(aKey, new Set());
  if (!adjacency.has(bKey)) adjacency.set(bKey, new Set());
  adjacency.get(aKey)!.add(bKey);
  adjacency.get(bKey)!.add(aKey);
}

export function addPathToAdjacency(adjacency: Map<string, Set<string>>, path: Point[]): void {
  for (let index = 1; index < path.length; index += 1) {
    addGraphEdge(adjacency, path[index - 1], path[index]);
  }
}

/**
 * Collapse straight degree-two vertices while preserving terminal stubs, bends,
 * and junctions. Ensures valid acyclic route-tree structure when possible.
 */
export function compactRoute(request: RouteRequest, adjacency: Map<string, Set<string>>): NetRoute {
  const pointByKey = new Map<string, Point>();
  for (const key of adjacency.keys()) {
    const [x, y] = key.split(":").map(Number);
    pointByKey.set(key, { x, y });
  }
  const endpointByKey = new Map(request.anchors.map((anchor) => [pointKey(anchor.point), anchor.terminalId]));
  const required = new Set(request.anchors.flatMap((anchor) => [pointKey(anchor.point), pointKey(anchor.stub)]));
  const important = new Set<string>();
  for (const [key, neighbours] of adjacency) {
    if (required.has(key) || neighbours.size !== 2) {
      important.add(key);
      continue;
    }
    const [a, b] = [...neighbours].map((neighbour) => pointByKey.get(neighbour)!);
    const point = pointByKey.get(key)!;
    if (!((a.x === point.x && point.x === b.x) || (a.y === point.y && point.y === b.y))) important.add(key);
  }
  const idByKey = new Map<string, string>();
  const vertices: RouteVertex[] = [...important].sort().map((key) => {
    const terminalId = endpointByKey.get(key);
    const degree = adjacency.get(key)?.size ?? 0;
    const id = terminalId ? `endpoint:${terminalId}` : `route:${request.netId}:${key}`;
    idByKey.set(key, id);
    return {
      id,
      kind: terminalId ? "endpoint" : degree >= 3 ? "junction" : "bend",
      point: pointByKey.get(key)!,
      ...(terminalId ? { terminal_id: terminalId } : {}),
    } as RouteVertex;
  });
  const segments: NetRoute["segments"] = [];
  const visited = new Set<string>();
  for (const startKey of important) {
    for (const firstKey of adjacency.get(startKey) ?? []) {
      const firstEdge = [startKey, firstKey].sort().join("|");
      if (visited.has(firstEdge)) continue;
      let previous = startKey;
      let current = firstKey;
      visited.add(firstEdge);
      while (!important.has(current)) {
        const next = [...(adjacency.get(current) ?? [])].find((key) => key !== previous);
        if (!next) break;
        visited.add([current, next].sort().join("|"));
        previous = current;
        current = next;
      }
      if (!important.has(current)) continue;
      segments.push({
        id: `segment:${request.netId}:${segments.length}`,
        from_vertex: idByKey.get(startKey)!,
        to_vertex: idByKey.get(current)!,
      });
    }
  }
  return { vertices, segments };
}

export function requestSpan(request: RouteRequest): number {
  const xs = request.anchors.map((anchor) => anchor.stub.x);
  const ys = request.anchors.map((anchor) => anchor.stub.y);
  return Math.max(...xs) - Math.min(...xs) + Math.max(...ys) - Math.min(...ys);
}

export function sortRouteRequests(requests: RouteRequest[]): RouteRequest[] {
  return [...requests].sort(
    (a, b) => b.anchors.length - a.anchors.length || requestSpan(b) - requestSpan(a) || a.netId.localeCompare(b.netId),
  );
}

export function sortRequestAnchors(request: RouteRequest): RouteRequest["anchors"] {
  return [...request.anchors].sort(
    (a, b) => Number(b.source) - Number(a.source) || a.terminalId.localeCompare(b.terminalId),
  );
}

export function segmentIntersectsGeometry(start: Point, end: Point, geometry: NodeGeometry): boolean {
  if (start.x === end.x) {
    return start.x > geometry.x && start.x < geometry.x + geometry.width
      && Math.max(Math.min(start.y, end.y), geometry.y) < Math.min(Math.max(start.y, end.y), geometry.y + geometry.height);
  }
  if (start.y === end.y) {
    return start.y > geometry.y && start.y < geometry.y + geometry.height
      && Math.max(Math.min(start.x, end.x), geometry.x) < Math.min(Math.max(start.x, end.x), geometry.x + geometry.width);
  }
  return false;
}

export function routeIntersectsGeometry(route: NetRoute, geometry: NodeGeometry): boolean {
  const vertices = new Map(route.vertices.map((vertex) => [vertex.id, vertex.point]));
  return route.segments.some((segment) => {
    const start = vertices.get(segment.from_vertex);
    const end = vertices.get(segment.to_vertex);
    if (!start || !end) return false;
    return segmentIntersectsGeometry(start, end, geometry);
  });
}

export function segmentsCrossOrOverlap(a1: Point, a2: Point, b1: Point, b2: Point): boolean {
  if (a1.y === a2.y && b1.y === b2.y && a1.y === b1.y
    && Math.max(Math.min(a1.x, a2.x), Math.min(b1.x, b2.x)) <= Math.min(Math.max(a1.x, a2.x), Math.max(b1.x, b2.x))) {
    return true;
  }
  if (a1.x === a2.x && b1.x === b2.x && a1.x === b1.x
    && Math.max(Math.min(a1.y, a2.y), Math.min(b1.y, b2.y)) <= Math.min(Math.max(a1.y, a2.y), Math.max(b1.y, b2.y))) {
    return true;
  }
  const horizontal = a1.y === a2.y ? [a1, a2, b1, b2] : b1.y === b2.y ? [b1, b2, a1, a2] : undefined;
  if (horizontal) {
    const [h1, h2, v1, v2] = horizontal;
    if (v1.x >= Math.min(h1.x, h2.x) && v1.x <= Math.max(h1.x, h2.x)
      && h1.y >= Math.min(v1.y, v2.y) && h1.y <= Math.max(v1.y, v2.y)) {
      return true;
    }
  }
  return false;
}

export function countRouteCrossings(first: NetRoute, second: NetRoute): number {
  const firstVertices = new Map(first.vertices.map((vertex) => [vertex.id, vertex.point]));
  const secondVertices = new Map(second.vertices.map((vertex) => [vertex.id, vertex.point]));
  let count = 0;
  for (const a of first.segments) {
    const a1 = firstVertices.get(a.from_vertex);
    const a2 = firstVertices.get(a.to_vertex);
    if (!a1 || !a2) continue;
    for (const b of second.segments) {
      const b1 = secondVertices.get(b.from_vertex);
      const b2 = secondVertices.get(b.to_vertex);
      if (!b1 || !b2) continue;
      if (segmentsCrossOrOverlap(a1, a2, b1, b2)) count += 1;
    }
  }
  return count;
}

export function routesCrossOrOverlap(first: NetRoute, second: NetRoute): boolean {
  return countRouteCrossings(first, second) > 0;
}
