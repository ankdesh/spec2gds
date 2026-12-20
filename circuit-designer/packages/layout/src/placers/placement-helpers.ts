import type {
  CircuitGraphView as CircuitGraphSnapshot,
  NetRoute,
  NodeGeometry,
  Point,
  TerminalPlacement,
} from "@spec2gds/circuit-core";
import { circuitTerminalPoint, circuitTerminalSide, circuitTerminalStubPoint } from "@spec2gds/circuit-core";
import type { NodePlacementOptions } from "../interfaces";

export const DEFAULT_NODE_ORIGIN = 80;
export const DEFAULT_COMPONENT_GAP = 80;
export const DEFAULT_RANK_GAP_EXTRA = 100;
export const DEFAULT_INTRA_RANK_GAP_EXTRA = 40;
export const MIN_NODE_BASE_WIDTH = 120;
export const MIN_NODE_BASE_HEIGHT = 80;
export const PORT_STEP_SIZE = 20;

export function snapToGrid(value: number, grid: number): number {
  return Math.round(value / grid) * grid;
}

export function routeHasLocks(route: NetRoute | undefined): boolean {
  return Boolean(
    route?.segments.some((segment) => segment.locked)
    || route?.vertices.some((vertex) => vertex.locked),
  );
}

export function nodeDimensions(
  graph: CircuitGraphSnapshot,
  placements: Record<string, TerminalPlacement>,
  nodeId: string,
  minimumWidth: number,
  minimumHeight: number,
): Pick<NodeGeometry, "width" | "height"> {
  const counts: Record<TerminalPlacement["side"], number> = { NORTH: 0, EAST: 0, SOUTH: 0, WEST: 0 };
  for (const terminal of graph.terminals.filter((item) => item.node_id === nodeId)) {
    const placement = placements[terminal.id] ?? { side: circuitTerminalSide(terminal), order: 0, locked: false };
    counts[placement.side] = Math.max(counts[placement.side], placement.order + 1);
  }
  return {
    width: Math.max(minimumWidth, MIN_NODE_BASE_WIDTH + Math.max(counts.NORTH, counts.SOUTH) * PORT_STEP_SIZE),
    height: Math.max(minimumHeight, MIN_NODE_BASE_HEIGHT + Math.max(counts.EAST, counts.WEST) * PORT_STEP_SIZE),
  };
}

/** Build directed instance-to-instance adjacency without inventing dependencies between shared boundary sinks. */
export function directedOwners(
  graph: CircuitGraphSnapshot,
): { adjacency: Map<string, Set<string>>; incoming: Map<string, number> } {
  const nodeIds = new Set(graph.nodes.map((node) => node.id));
  const terminals = new Map(graph.terminals.map((terminal) => [terminal.id, terminal]));
  const adjacency = new Map([...nodeIds].map((id) => [id, new Set<string>()]));
  const incoming = new Map([...nodeIds].map((id) => [id, 0]));
  for (const net of graph.nets) {
    const owners = [...new Set(
      net.endpoints
        .map((endpoint) => terminals.get(endpoint.terminal_id)?.node_id)
        .filter((id): id is string => Boolean(id && nodeIds.has(id))),
    )];
    if (owners.length < 2) continue;
    const sources = owners.filter((owner) => net.endpoints.some((endpoint) => {
      const terminal = terminals.get(endpoint.terminal_id);
      return terminal?.node_id === owner && (terminal.direction === "out" || terminal.role === "initiator");
    }));
    for (const source of sources) {
      for (const target of owners) {
        if (source === target || adjacency.get(source)!.has(target)) continue;
        adjacency.get(source)!.add(target);
        incoming.set(target, (incoming.get(target) ?? 0) + 1);
      }
    }
  }
  return { adjacency, incoming };
}

/** Build directed node edges weighted by distinct net count, for crossing minimization and ordering. */
export function weightedDirectedEdges(
  graph: CircuitGraphSnapshot,
): Array<{ source: string; target: string; weight: number; sourcePortOrder: number; targetPortOrder: number }> {
  const nodeIds = new Set(graph.nodes.map((node) => node.id));
  const terminals = new Map(graph.terminals.map((terminal) => [terminal.id, terminal]));
  const pairs = new Map<string, { source: string; target: string; weight: number; sourceOrderSum: number; targetOrderSum: number }>();
  const placements = graph.layout?.terminal_placements ?? {};
  for (const net of graph.nets) {
    const sources = net.endpoints
      .map((endpoint) => terminals.get(endpoint.terminal_id))
      .filter((terminal): terminal is NonNullable<typeof terminal> => Boolean(
        terminal?.node_id && nodeIds.has(terminal.node_id) && (terminal.direction === "out" || terminal.role === "initiator"),
      ));
    const targets = net.endpoints
      .map((endpoint) => terminals.get(endpoint.terminal_id))
      .filter((terminal): terminal is NonNullable<typeof terminal> => Boolean(
        terminal?.node_id && nodeIds.has(terminal.node_id) && !(terminal.direction === "out" || terminal.role === "initiator"),
      ));
    for (const source of sources) {
      for (const target of targets) {
        if (source.node_id === target.node_id) continue;
        const key = `${source.node_id}\u0000${target.node_id}`;
        const existing = pairs.get(key) ?? {
          source: source.node_id!,
          target: target.node_id!,
          weight: 0,
          sourceOrderSum: 0,
          targetOrderSum: 0,
        };
        existing.weight += 1;
        existing.sourceOrderSum += placements[source.id]?.order ?? 0;
        existing.targetOrderSum += placements[target.id]?.order ?? 0;
        pairs.set(key, existing);
      }
    }
  }
  return [...pairs.values()]
    .map((entry) => ({
      source: entry.source,
      target: entry.target,
      weight: entry.weight,
      sourcePortOrder: entry.sourceOrderSum / entry.weight,
      targetPortOrder: entry.targetOrderSum / entry.weight,
    }))
    .sort((a, b) => a.source.localeCompare(b.source) || a.target.localeCompare(b.target));
}

export function weakComponents(nodeIds: string[], adjacency: Map<string, Set<string>>): string[][] {
  const undirected = new Map(nodeIds.map((id) => [id, new Set<string>()]));
  for (const [source, targets] of adjacency) {
    for (const target of targets) {
      undirected.get(source)?.add(target);
      undirected.get(target)?.add(source);
    }
  }
  const remaining = new Set(nodeIds);
  const result: string[][] = [];
  while (remaining.size) {
    const seed = [...remaining].sort()[0];
    const queue = [seed];
    const component: string[] = [];
    remaining.delete(seed);
    while (queue.length) {
      const current = queue.shift()!;
      component.push(current);
      for (const neighbour of undirected.get(current) ?? []) {
        if (remaining.delete(neighbour)) queue.push(neighbour);
      }
    }
    result.push(component.sort());
  }
  return result;
}

export function lockedRouteNodeIds(graph: CircuitGraphSnapshot): Set<string> {
  const nodeByTerminal = new Map(graph.terminals.map((terminal) => [terminal.id, terminal.node_id]));
  return new Set(
    graph.nets
      .filter((net) => routeHasLocks(graph.layout.net_routes[net.id]))
      .flatMap((net) => net.endpoints.flatMap((endpoint) => (
        nodeByTerminal.get(endpoint.terminal_id) ? [nodeByTerminal.get(endpoint.terminal_id)!] : []
      ))),
  );
}

export function boxesOverlap(a: NodeGeometry, b: NodeGeometry, margin = 0): boolean {
  return a.x < b.x + b.width + margin
    && a.x + a.width + margin > b.x
    && a.y < b.y + b.height + margin
    && a.y + a.height + margin > b.y;
}

/**
 * Restore saved/pinned/route-locked coordinates and shift only newly placed
 * automatic boxes clear of preserved geometry.
 */
export function restorePreservedAndResolveCollisions(
  graph: CircuitGraphSnapshot,
  result: Record<string, NodeGeometry>,
  options: NodePlacementOptions,
): Record<string, NodeGeometry> {
  const preserve = options.preserveNodeGeometry;
  const routeLockedNodes = lockedRouteNodeIds(graph);
  const preservedIds = new Set<string>();
  for (const [nodeId, geometry] of Object.entries(graph.layout?.node_geometry ?? {})) {
    // Explicit pins stay strictly locked regardless of preserve mode (even "none").
    const explicitlyPinned = geometry.pinned === true;
    if (!explicitlyPinned && !routeLockedNodes.has(nodeId) && (preserve === "none" || preserve === "pinned")) continue;
    preservedIds.add(nodeId);
    result[nodeId] = explicitlyPinned
      ? { ...geometry }
      : {
          ...geometry,
          x: snapToGrid(geometry.x, options.gridSize),
          y: snapToGrid(geometry.y, options.gridSize),
        };
  }
  const occupied = [...preservedIds].map((id) => result[id]);
  for (const [id, geometry] of Object.entries(result)) {
    if (preservedIds.has(id)) continue;
    let collisions: NodeGeometry[];
    do {
      collisions = occupied.filter((box) => boxesOverlap(geometry, box, 0));
      if (collisions.length) {
        const field = options.direction === "RIGHT" ? "y" : "x";
        const dimension = options.direction === "RIGHT" ? "height" : "width";
        geometry[field] = Math.ceil(
          (Math.max(...collisions.map((box) => box[field] + box[dimension])) + options.spacing) / options.gridSize,
        ) * options.gridSize;
      }
    } while (collisions.length);
    occupied.push(geometry);
  }
  return result;
}

export function terminalPointForPlacement(geometry: NodeGeometry, placement: TerminalPlacement): Point {
  return circuitTerminalPoint(geometry, placement);
}

export function terminalStubForPlacement(point: Point, placement: TerminalPlacement): Point {
  return circuitTerminalStubPoint(point, placement);
}
