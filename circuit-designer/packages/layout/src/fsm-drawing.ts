import type { FsmGraph, FsmPoint, NodeGeometry } from "@spec2gds/circuit-core";
import { projectFsmAnchor, routeFsmTransitions } from "./fsm";

interface Circle {
  center: FsmPoint;
  radius: number;
}

interface Arc extends Circle {
  start: number;
  sweep: number;
}

export interface FsmTransitionDrawing {
  path: string;
  label: FsmPoint;
  extent: FsmPoint[];
}

const turn = Math.PI * 2;
const distance = (a: FsmPoint, b: FsmPoint) => Math.hypot(a.x - b.x, a.y - b.y);
const pointAt = ({ center, radius }: Circle, angle: number): FsmPoint =>
  ({ x: center.x + radius * Math.cos(angle), y: center.y + radius * Math.sin(angle) });
const circleFor = ({ x, y, width }: NodeGeometry): Circle =>
  ({ center: { x: x + width / 2, y: y + width / 2 }, radius: width / 2 });

function coversAngle(arc: Arc, angle: number): boolean {
  const offset = (angle - arc.start) * Math.sign(arc.sweep);
  return ((offset % turn) + turn) % turn <= Math.abs(arc.sweep);
}

function crossesState(arc: Arc, state: Circle): boolean {
  const facing = Math.atan2(state.center.y - arc.center.y, state.center.x - arc.center.x);
  const limit = state.radius + 5;
  return [arc.start, arc.start + arc.sweep, ...(coversAngle(arc, facing) ? [facing] : [])]
    .some(angle => distance(state.center, pointAt(arc, angle)) < limit);
}

function between(from: Circle, to: Circle, bend: number): Arc | undefined {
  const span = distance(from.center, to.center);
  if (span <= from.radius + to.radius) return undefined;
  const offset = span * (bend / 2 - 1 / (8 * bend));
  const center = {
    x: (from.center.x + to.center.x) / 2 - offset * (to.center.y - from.center.y) / span,
    y: (from.center.y + to.center.y) / 2 + offset * (to.center.x - from.center.x) / span,
  };
  const radius = distance(center, from.center);
  const direction = -Math.sign(bend);
  // The arc passes through both centers. Trim it at each state circumference.
  const trimFrom = 2 * Math.asin(from.radius / (2 * radius));
  const trimTo = 2 * Math.asin(to.radius / (2 * radius));
  const sweep = 4 * Math.atan(2 * Math.abs(bend)) - trimFrom - trimTo;
  if (sweep <= 0) return undefined;
  return { center, radius, sweep: direction * sweep,
    start: Math.atan2(from.center.y - center.y, from.center.x - center.x) + direction * trimFrom };
}

function selfLoop(state: Circle, lane: number, angle: number): Arc {
  const radius = 25 + lane * 9;
  const gap = state.radius + radius * 0.55;
  const center = pointAt({ center: state.center, radius: gap }, angle);
  const cut = Math.acos((gap * gap + radius * radius - state.radius * state.radius) / (2 * gap * radius));
  // Follow the long side of the circle, which is outside the state.
  return { center, radius, start: angle + Math.PI + cut, sweep: turn - 2 * cut };
}

function describe(arc: Arc): FsmTransitionDrawing {
  const start = pointAt(arc, arc.start);
  const end = pointAt(arc, arc.start + arc.sweep);
  const large = Number(Math.abs(arc.sweep) > Math.PI);
  const clockwise = Number(arc.sweep > 0);
  return {
    path: `M ${start.x} ${start.y} A ${arc.radius} ${arc.radius} 0 ${large} ${clockwise} ${end.x} ${end.y}`,
    label: pointAt(arc, arc.start + arc.sweep / 2),
    extent: [start, end, ...[0, Math.PI / 2, Math.PI, -Math.PI / 2]
      .filter(angle => coversAngle(arc, angle)).map(angle => pointAt(arc, angle))],
  };
}

function approach(from: FsmPoint, towards: FsmPoint, amount: number): FsmPoint {
  const fraction = amount / distance(from, towards);
  return { x: from.x + (towards.x - from.x) * fraction, y: from.y + (towards.y - from.y) * fraction };
}

function roundedRoute(points: FsmPoint[]): FsmTransitionDrawing {
  let path = `M ${points[0].x} ${points[0].y}`;
  let longest = 0;
  let label = points[0];
  for (let index = 1; index < points.length; index++) {
    const prev = points[index - 1], point = points[index], next = points[index + 1];
    const length = distance(prev, point);
    if (length > longest) {
      longest = length;
      label = approach(prev, point, length / 2);
    }
    const corner = next ? (point.x - prev.x) * (next.y - point.y) - (point.y - prev.y) * (next.x - point.x) : 0;
    if (next && corner) {
      const radius = Math.min(8, length / 2, distance(point, next) / 2);
      const start = approach(point, prev, radius);
      const end = approach(point, next, radius);
      path += ` L ${start.x} ${start.y} A ${radius} ${radius} 0 0 ${Number(corner > 0)} ${end.x} ${end.y}`;
    } else {
      path += ` L ${point.x} ${point.y}`;
    }
  }
  return { path, label, extent: points };
}

export function drawFsmTransitions(graph: FsmGraph, geometry: Record<string, NodeGeometry>) {
  const states = new Map(Object.entries(geometry).map(([id, box]) => [id, circleFor(box)]));
  const drawings: Record<string, FsmTransitionDrawing> = Object.create(null);
  const fallback = new Set<string>();
  const endpoints = new Map<string, [string, string]>();
  for (const [source, state] of Object.entries(graph.states)) {
    const from = states.get(source);
    if (!from) continue;
    const occupied = new Map<string, Set<number>>();
    for (const edge of state.transitions) {
      const to = states.get(edge.target);
      if (!to) continue;
      const used = occupied.get(edge.target) ?? new Set<number>();
      occupied.set(edge.target, used);
      const loop = source === edge.target;
      const alternatives = loop ? [0, -1, 1, -2, 2] : [0.12, 0.21, 0.30, 0.39, 0.48, 0.59];
      for (const option of alternatives) {
        const lane = loop ? used.size : option;
        if (!loop && used.has(lane)) continue;
        const arc = loop ? selfLoop(from, lane, -Math.PI / 2 + option * Math.PI / 4) : between(from, to, lane);
        if (!arc || [...states].some(([id, circle]) => id !== source && id !== edge.target && crossesState(arc, circle))) continue;
        drawings[edge.id] = describe(arc);
        used.add(lane);
        break;
      }
      if (!drawings[edge.id]) {
        fallback.add(edge.id);
        endpoints.set(edge.id, [source, edge.target]);
      }
    }
  }
  if (!fallback.size) return { drawings, failures: [] };
  const { paths, failures } = routeFsmTransitions(graph, geometry, fallback);
  for (const [id, path] of Object.entries(paths)) {
    const [source, target] = endpoints.get(id)!;
    const points = [...path];
    points[0] = projectFsmAnchor(geometry[source], points[0]);
    points[points.length - 1] = projectFsmAnchor(geometry[target], points[points.length - 1]);
    drawings[id] = roundedRoute(points);
  }
  return { drawings, failures };
}
