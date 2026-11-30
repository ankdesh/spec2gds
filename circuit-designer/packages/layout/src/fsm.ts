import type { FsmDraftValue, FsmGraph, FsmPoint, NetRoute, NodeGeometry } from "@spec2gds/circuit-core";
import { routeOrthogonalNets, routeIntersectsGeometry, type RouteAnchor } from "./router";

export const fsmGrid = 8;
const gapX = 144;
const gapY = 96;
const stateWidth = 112;
const stateHeight = stateWidth;

type Side = "north" | "south" | "east" | "west";

function snap(value: number): number {
  return Math.round(value / fsmGrid) * fsmGrid;
}

function overlaps(point: FsmPoint, other: FsmPoint): boolean {
  return Math.abs(point.x - other.x) < stateWidth + fsmGrid * 2
    && Math.abs(point.y - other.y) < stateHeight + fsmGrid * 2;
}

export function freeFsmPoint(points: Record<string, FsmPoint>, preferred: FsmPoint = { x: 48, y: 96 }): FsmPoint {
  const point = { x: snap(preferred.x), y: snap(preferred.y) };
  const occupied = Object.values(points);
  while (occupied.some(other => overlaps(point, other))) point.y += stateHeight + gapY;
  return point;
}

/** Place reachable states by shortest directed distance. Each remaining group starts a new row band. */
export function placeFsmStates(graph: FsmGraph, saved: Record<string, FsmPoint> = {}): Record<string, FsmPoint> {
  const ids = Object.keys(graph.states).sort();
  const points = Object.fromEntries(ids.filter(id => saved[id]).map(id => [id, saved[id]]));
  const remaining = new Set(ids);
  let band = 96;
  while (remaining.size) {
    const seed = remaining.has(graph.reset_state) ? graph.reset_state : remaining.values().next().value!;
    const queue = [{ id: seed, rank: 0 }];
    const ranks = new Map<number, string[]>();
    remaining.delete(seed);
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const { id, rank } = queue[cursor];
      const column = ranks.get(rank) ?? [];
      column.push(id);
      ranks.set(rank, column);
      for (const edge of graph.states[id].transitions) {
        if (remaining.delete(edge.target)) queue.push({ id: edge.target, rank: rank + 1 });
      }
    }
    let bottom = band;
    for (const [rank, column] of ranks) {
      column.sort().forEach((id, row) => {
        if (points[id]) return;
        const point = freeFsmPoint(points, { x: 48 + rank * (stateWidth + gapX), y: band + row * (stateHeight + gapY) });
        points[id] = point;
        bottom = Math.max(bottom, point.y);
      });
    }
    band = bottom + stateHeight + gapY;
  }
  return points;
}

function sides(source: NodeGeometry, target: NodeGeometry, loop: boolean): [Side, Side] {
  if (loop) return ["north", "north"];
  if (source.x + source.width <= target.x) return ["east", "west"];
  if (target.x + target.width <= source.x) return ["south", "south"];
  return source.y < target.y ? ["south", "north"] : ["west", "west"];
}

function anchor(box: NodeGeometry, side: Side, index: number, total: number, id: string, source: boolean): RouteAnchor {
  const horizontal = side === "north" || side === "south";
  const start = horizontal ? box.x : box.y;
  const length = horizontal ? box.width : box.height;
  const at = start + length * (index + 1) / (total + 1);
  const outer = side === "north" ? box.y : side === "south" ? box.y + box.height
    : side === "west" ? box.x : box.x + box.width;
  const direction = side === "north" || side === "west" ? -1 : 1;
  const stubOuter = snap(outer) + direction * fsmGrid * 3;
  return {
    terminalId: id,
    source,
    point: horizontal ? { x: at, y: outer } : { x: outer, y: at },
    stub: horizontal ? { x: snap(at), y: stubOuter } : { x: stubOuter, y: snap(at) },
  };
}

function routePoints(route: NetRoute, source: RouteAnchor, target: RouteAnchor): FsmPoint[] {
  const vertices = new Map(route.vertices.map(vertex => [vertex.id, vertex]));
  const neighbours = new Map<string, string[]>();
  for (const segment of route.segments) {
    for (const [a, b] of [[segment.from_vertex, segment.to_vertex], [segment.to_vertex, segment.from_vertex]]) {
      neighbours.set(a, [...neighbours.get(a) ?? [], b]);
    }
  }
  let vertex = route.vertices.find(item => item.terminal_id === source.terminalId);
  const points: FsmPoint[] = [];
  const seen = new Set<string>();
  while (vertex && !seen.has(vertex.id)) {
    points.push(vertex.point);
    if (vertex.terminal_id === target.terminalId) {
      // Stubs sit on the routing grid. Add a small orthogonal elbow for legacy
      // coordinates and evenly spaced anchors that sit between grid lines.
      const elbow = (end: RouteAnchor, adjacent: FsmPoint): FsmPoint =>
        Math.abs(end.point.x - end.stub.x) > Math.abs(end.point.y - end.stub.y)
          ? { x: adjacent.x, y: end.point.y } : { x: end.point.x, y: adjacent.y };
      if (points.length > 2) {
        const last = points.length - 1;
        const start = elbow(source, points[1]);
        const finish = elbow(target, points[last - 1]);
        return [points[0], start, ...points.slice(1, last), finish, points[last]]
          .filter((point, index, all) => !index || point.x !== all[index - 1].x || point.y !== all[index - 1].y);
      }
      return points;
    }
    seen.add(vertex.id);
    const next = neighbours.get(vertex.id)?.find(id => !seen.has(id));
    vertex = next ? vertices.get(next) : undefined;
  }
  return [];
}

export function fsmGeometry(value: FsmDraftValue): Record<string, NodeGeometry> {
  return Object.fromEntries(Object.entries(placeFsmStates(value.graph, value.points))
    .map(([id, point]) => [id, { ...point, width: stateWidth, height: stateHeight }]));
}

/** Bring a rectangular routing anchor inward to the circle along its stub. */
export function projectFsmAnchor(box: NodeGeometry, point: FsmPoint): FsmPoint {
  const radius = box.width / 2;
  const x = box.x + radius, y = box.y + radius;
  const dx = point.x - x, dy = point.y - y;
  if (Math.abs(dx) > Math.abs(dy)) {
    return { x: x + Math.sign(dx) * Math.sqrt(Math.max(0, radius * radius - dy * dy)), y: point.y };
  }
  return { x: point.x, y: y + Math.sign(dy) * Math.sqrt(Math.max(0, radius * radius - dx * dx)) };
}

export function routeFsmTransitions(graph: FsmGraph, geometry: Record<string, NodeGeometry>, only?: ReadonlySet<string>) {
  type Endpoint = { state: string; side: Side; id: string; source: boolean };
  const groups = new Map<string, Endpoint[]>();
  const pairs = new Map<string, [Endpoint, Endpoint]>();
  for (const [source, state] of Object.entries(graph.states).sort(([a], [b]) => a.localeCompare(b))) {
    for (const edge of state.transitions) {
      if ((only && !only.has(edge.id)) || !geometry[edge.target]) continue;
      const [fromSide, toSide] = sides(geometry[source], geometry[edge.target], source === edge.target);
      const from = { state: source, side: fromSide, id: edge.id + ":from", source: true };
      const to = { state: edge.target, side: toSide, id: edge.id + ":to", source: false };
      pairs.set(edge.id, [from, to]);
      for (const end of [from, to]) {
        const key = end.state + ":" + end.side;
        const group = groups.get(key) ?? [];
        group.push(end);
        groups.set(key, group);
      }
    }
  }
  const anchors = new Map<string, RouteAnchor>();
  for (const group of groups.values()) {
    group.forEach((end, i) => anchors.set(end.id, anchor(geometry[end.state], end.side, i, group.length, end.id, end.source)));
  }
  const obstacles = Object.entries(geometry).map(([id, geometry]) => ({ id, geometry }));
  const failures = new Set<string>();
  const requests = [...pairs].flatMap(([netId, [from, to]]) => {
    const endpoints = [anchors.get(from.id)!, anchors.get(to.id)!];
    // An anchor inside another state cannot be routed without crossing that state.
    if ([from, to].some((end, i) => obstacles.some(({ id, geometry: box }) => {
      if (id === end.state) return false;
      const { point, stub } = endpoints[i];
      return Math.min(point.x, stub.x) < box.x + box.width && Math.max(point.x, stub.x) > box.x
        && Math.min(point.y, stub.y) < box.y + box.height && Math.max(point.y, stub.y) > box.y;
    }))) {
      failures.add(netId);
      return [];
    }
    return [{ netId, anchors: endpoints }];
  });
  const routed = routeOrthogonalNets(requests, obstacles, { gridSize: fsmGrid, onUnroutable: id => failures.add(id) });
  const paths: Record<string, FsmPoint[]> = {};
  for (const { netId, anchors: [source, target] } of requests) {
    const route = routed[netId];
    if (!route) continue;
    const pair = pairs.get(netId)!;
    if (obstacles.some(({ id, geometry: box }) => pair.every(end => end.state !== id) && routeIntersectsGeometry(route, box))) {
      failures.add(netId);
      continue;
    }
    const points = routePoints(route, source, target);
    if (points.length > 1) paths[netId] = points;
    else failures.add(netId);
  }
  return { paths, failures: [...failures] };
}
