/** Derived drawing geometry. A frame is never part of circuit connectivity. */
import type { CircuitGraphView, CircuitTerminalView } from "./model";
import type { NetRoute, NodeGeometry, Point, TerminalPlacement } from "./types.generated";
import { reanchorRouteEndpoints } from "./route-editor";

export const CIRCUIT_FRAME_HEADER_HEIGHT = 60;
export const PORT_SLOT_START = 60;
export const PORT_SLOT_STEP = 20;
export const PORT_EDGE_MARGIN = 20;
export const MIN_INSTANCE_WIDTH = 80;
export const MIN_INSTANCE_HEIGHT = 40;

export interface CircuitContainerPresentation {
  label: string;
  description: string;
}

export interface StructPortVisualGroup {
  kind: "struct";
  parent: CircuitTerminalView;
  members: CircuitTerminalView[];
  collapsed: boolean;
}

export interface WirePortVisualItem {
  kind: "wire";
  terminal: CircuitTerminalView;
}

export type SidePortVisualItem = WirePortVisualItem | StructPortVisualGroup;

export function oppositeTerminalSide(side: TerminalPlacement["side"]): TerminalPlacement["side"] {
  return ({ NORTH: "SOUTH", SOUTH: "NORTH", EAST: "WEST", WEST: "EAST" } as const)[side];
}

/** Boundary placements describe the inward connection direction, as before. */
export function circuitTerminalSide(terminal: CircuitTerminalView): TerminalPlacement["side"] {
  if (!terminal.node_id) {
    if (terminal.role === "initiator" || terminal.direction === "in") return "EAST";
    if (terminal.role === "target" || terminal.direction === "out") return "WEST";
    return "NORTH";
  }
  if (terminal.role === "initiator" || terminal.direction === "out") return "EAST";
  if (terminal.role === "target" || terminal.direction === "in") return "WEST";
  return "SOUTH";
}

export function effectiveCircuitTerminalPlacements(graph: CircuitGraphView): Record<string, TerminalPlacement> {
  const result: Record<string, TerminalPlacement> = {};
  const nextOrder = new Map<string, number>();
  for (const terminal of [...graph.terminals].sort((a, b) => a.id.localeCompare(b.id))) {
    const saved = graph.layout.terminal_placements[terminal.id];
    const side = saved?.side ?? circuitTerminalSide(terminal);
    const key = `${terminal.node_id ?? "boundary"}:${side}`;
    const order = saved?.order ?? nextOrder.get(key) ?? 0;
    result[terminal.id] = saved ?? { side, order, locked: false };
    nextOrder.set(key, Math.max(nextOrder.get(key) ?? 0, order + 1));
  }
  return result;
}

/** Compact order values on every side of an owner into contiguous 0..N-1 slots. */
export function normalizeSideOrders(
  terminals: CircuitTerminalView[],
  placements: Record<string, TerminalPlacement>,
): Record<string, TerminalPlacement> {
  const bySide: Record<TerminalPlacement["side"], CircuitTerminalView[]> = { NORTH: [], EAST: [], SOUTH: [], WEST: [] };
  for (const terminal of terminals) {
    const placement = placements[terminal.id];
    if (placement) bySide[placement.side].push(terminal);
  }
  const next: Record<string, TerminalPlacement> = { ...placements };
  for (const [side, items] of Object.entries(bySide) as Array<[TerminalPlacement["side"], CircuitTerminalView[]]>) {
    items.sort((a, b) => (next[a.id]?.order ?? 0) - (next[b.id]?.order ?? 0) || a.id.localeCompare(b.id));
    items.forEach((item, index) => {
      next[item.id] = { side, order: index, locked: next[item.id]?.locked ?? false };
    });
  }
  return next;
}

/** Minimum edge length required to show `count` port slots cleanly without collapsing. */
export function requiredSideLength(count: number): number {
  if (count <= 1) return PORT_EDGE_MARGIN * 2;
  return PORT_SLOT_START + (count - 1) * PORT_SLOT_STEP + PORT_EDGE_MARGIN;
}

/** True when a side has multiple ports and the Instance box lacks room to render them separately. */
export function isSideCollapsed(geometry: NodeGeometry, side: TerminalPlacement["side"], count: number): boolean {
  if (count <= 1) return false;
  const available = side === "EAST" || side === "WEST" ? geometry.height : geometry.width;
  return available < requiredSideLength(count);
}

/** Center anchor along one edge of an Instance geometry. */
export function collapsedSideAnchor(geometry: NodeGeometry, side: TerminalPlacement["side"]): Point {
  if (side === "EAST") return { x: geometry.x + geometry.width, y: geometry.y + geometry.height / 2 };
  if (side === "WEST") return { x: geometry.x, y: geometry.y + geometry.height / 2 };
  if (side === "NORTH") return { x: geometry.x + geometry.width / 2, y: geometry.y };
  return { x: geometry.x + geometry.width / 2, y: geometry.y + geometry.height };
}

/** Group terminals on one side into plain wire ports and structured port boxes. */
export function groupTerminalsByStruct(
  terminalsOnSide: CircuitTerminalView[],
  collapsedStructPorts: ReadonlySet<string> = new Set(),
): SidePortVisualItem[] {
  const membersByParent = new Map<string, CircuitTerminalView[]>();
  const parentIds = new Set<string>();
  for (const terminal of terminalsOnSide) {
    if (terminal.struct_type) parentIds.add(terminal.id);
    if (terminal.member_of) {
      const list = membersByParent.get(terminal.member_of) ?? [];
      list.push(terminal);
      membersByParent.set(terminal.member_of, list);
    }
  }
  const items: SidePortVisualItem[] = [];
  for (const terminal of terminalsOnSide) {
    if (terminal.member_of && parentIds.has(terminal.member_of)) continue;
    if (terminal.struct_type) {
      items.push({
        kind: "struct",
        parent: terminal,
        members: membersByParent.get(terminal.id) ?? [],
        collapsed: collapsedStructPorts.has(terminal.id),
      });
    } else {
      items.push({ kind: "wire", terminal });
    }
  }
  return items;
}

/** Compute the nearest edge and insertion slot index when dragging a port label. */
export function computePortDropTarget(
  box: NodeGeometry,
  pointerPoint: Point,
  terminalsOnOwner: CircuitTerminalView[],
  placements: Record<string, TerminalPlacement>,
  isBoundary: boolean,
  draggedTerminalIds: ReadonlySet<string>,
  precise = false,
): { visualSide: TerminalPlacement["side"]; placementSide: TerminalPlacement["side"]; slotIndex: number; previewPoint: Point; offset: number } {
  const distNorth = Math.abs(pointerPoint.y - box.y);
  const distSouth = Math.abs(pointerPoint.y - (box.y + box.height));
  const distWest = Math.abs(pointerPoint.x - box.x);
  const distEast = Math.abs(pointerPoint.x - (box.x + box.width));
  const minDist = Math.min(distNorth, distSouth, distWest, distEast);
  const visualSide: TerminalPlacement["side"] =
    minDist === distWest ? "WEST"
      : minDist === distEast ? "EAST"
        : minDist === distNorth ? "NORTH"
          : "SOUTH";
  const placementSide = isBoundary ? oppositeTerminalSide(visualSide) : visualSide;
  const remaining = terminalsOnOwner
    .filter(item => !draggedTerminalIds.has(item.id) && placements[item.id]?.side === placementSide)
    .sort((a, b) => (placements[a.id]?.order ?? 0) - (placements[b.id]?.order ?? 0) || a.id.localeCompare(b.id));
  const vertical = visualSide === "EAST" || visualSide === "WEST";
  const sideLength = vertical ? box.height : box.width;
  const coord = vertical ? pointerPoint.y - box.y : pointerPoint.x - box.x;
  const offsets = remaining.map(item => {
    const p = placements[item.id]!;
    return terminalEdgeOffset(box, { ...p, side: visualSide });
  });
  let slotIndex = remaining.length;
  for (let i = 0; i < offsets.length; i += 1) {
    if (coord < offsets[i]) {
      slotIndex = i;
      break;
    }
  }
  const rawPreviewOffset = offsets.length === 0
    ? PORT_SLOT_START
    : slotIndex === 0
      ? offsets[0] - PORT_SLOT_STEP / 2
      : slotIndex >= offsets.length
        ? offsets[offsets.length - 1] + PORT_SLOT_STEP / 2
        : (offsets[slotIndex - 1] + offsets[slotIndex]) / 2;
  const margin = precise ? Math.min(PORT_EDGE_MARGIN, sideLength / 2) : PORT_EDGE_MARGIN / 2;
  const previewOffset = Math.max(margin, Math.min(precise ? coord : rawPreviewOffset, sideLength - margin));
  const previewPoint: Point =
    visualSide === "WEST" ? { x: box.x, y: box.y + previewOffset }
      : visualSide === "EAST" ? { x: box.x + box.width, y: box.y + previewOffset }
        : visualSide === "NORTH" ? { x: box.x + previewOffset, y: box.y }
          : { x: box.x + previewOffset, y: box.y + box.height };
  return { visualSide, placementSide, slotIndex, previewPoint, offset: previewOffset / sideLength };
}

/** Shared visual terminal offset along an edge with non-negative bounds clamping. */
export function terminalEdgeOffset(geometry: NodeGeometry, placement: TerminalPlacement): number {
  const vertical = placement.side === "EAST" || placement.side === "WEST";
  const sideLength = vertical ? geometry.height : geometry.width;
  const requested = placement.offset === undefined
    ? PORT_SLOT_START + placement.order * PORT_SLOT_STEP
    : placement.offset * sideLength;
  if (sideLength <= PORT_EDGE_MARGIN * 2) return sideLength / 2;
  return Math.max(PORT_EDGE_MARGIN, Math.min(requested, sideLength - PORT_EDGE_MARGIN));
}

/** All boundary boxes stay invisible; their inward handles sit on the frame. */
export function circuitFrameGeometry(
  graph: CircuitGraphView,
  nodes: Record<string, NodeGeometry>,
  placementOverrides: Record<string, TerminalPlacement> = {},
  routes: Record<string, NetRoute> = graph.layout.net_routes,
  grid = 20,
  expansion = 0,
): { container_geometry: NodeGeometry; boundary_geometry: Record<string, NodeGeometry> } {
  // The canvas can receive a new graph before its asynchronous layout returns.
  const placements = { ...effectiveCircuitTerminalPlacements(graph), ...placementOverrides };
  const boxes = Object.values(nodes);
  const grouped: Record<TerminalPlacement["side"], CircuitTerminalView[]> = { NORTH: [], EAST: [], SOUTH: [], WEST: [] };
  for (const terminal of graph.terminals.filter(item => !item.node_id)) grouped[placements[terminal.id].side].push(terminal);
  for (const items of Object.values(grouped)) items.sort((a, b) => placements[a.id].order - placements[b.id].order || a.id.localeCompare(b.id));
  const down = (n: number) => Math.floor(n / grid) * grid;
  const up = (n: number) => Math.ceil(n / grid) * grid;
  // Endpoints follow the frame. Only route interiors can enlarge it, otherwise
  // each saved layout would move its frame farther from its own endpoints.
  const interiors = Object.values(routes).flatMap(route => route.vertices.filter(vertex => vertex.kind !== "endpoint").map(vertex => vertex.point));
  const left = down(Math.min(...boxes.map(box => box.x - 220), ...interiors.map(point => point.x - grid), boxes.length ? Infinity : -140) - expansion);
  const top = down(Math.min(...boxes.map(box => box.y - 140), ...interiors.map(point => point.y - CIRCUIT_FRAME_HEADER_HEIGHT - grid), boxes.length ? Infinity : -60) - expansion);
  const right = up(Math.max(left + 640, ...boxes.map(box => box.x + box.width + 220), ...interiors.map(point => point.x + grid), left + 120 + Math.max(grouped.NORTH.length, grouped.SOUTH.length) * 200) + expansion);
  const bottom = up(Math.max(top + 360, ...boxes.map(box => box.y + box.height + 80), ...interiors.map(point => point.y + grid), top + 140 + Math.max(grouped.EAST.length, grouped.WEST.length) * 40) + expansion);
  const container_geometry = { x: left, y: top, width: right - left, height: bottom - top, pinned: false };
  const boundary_geometry: Record<string, NodeGeometry> = {};
  for (const [side, items] of Object.entries(grouped) as Array<[TerminalPlacement["side"], CircuitTerminalView[]]>) {
    items.forEach((terminal, index) => {
      const placement = placements[terminal.id];
      const bodyGeometry = {
        ...container_geometry, y: top + CIRCUIT_FRAME_HEADER_HEIGHT,
        height: bottom - top - CIRCUIT_FRAME_HEADER_HEIGHT,
      };
      const point: Point = placement.offset !== undefined
        ? circuitTerminalPoint(bodyGeometry, { ...placement, side: oppositeTerminalSide(side) })
        : side === "EAST" ? { x: left, y: top + 100 + index * 40 }
        : side === "WEST" ? { x: right, y: top + 100 + index * 40 }
          : side === "NORTH" ? { x: left + 120 + index * 200, y: bottom }
            : { x: left + 120 + index * 200, y: top + CIRCUIT_FRAME_HEADER_HEIGHT };
      boundary_geometry[terminal.id] = {
        x: point.x - (side === "EAST" ? 40 : side === "WEST" ? 0 : 20),
        y: point.y - (side === "SOUTH" ? 40 : side === "NORTH" ? 0 : 20),
        width: 40, height: 40, pinned: false,
      };
    });
  }
  return { container_geometry, boundary_geometry };
}

export function circuitFrameRoutingBounds(frame: NodeGeometry) {
  return { minX: frame.x, minY: frame.y + CIRCUIT_FRAME_HEADER_HEIGHT, maxX: frame.x + frame.width, maxY: frame.y + frame.height };
}

/** Shared handle position for canvas layout and image rendering. */
export function circuitTerminalPoint(geometry: NodeGeometry, placement: TerminalPlacement): Point {
  const offset = terminalEdgeOffset(geometry, placement);
  if (placement.side === "EAST") return { x: geometry.x + geometry.width, y: geometry.y + offset };
  if (placement.side === "WEST") return { x: geometry.x, y: geometry.y + offset };
  if (placement.side === "NORTH") return { x: geometry.x + offset, y: geometry.y };
  return { x: geometry.x + offset, y: geometry.y + geometry.height };
}

/** Visual-only handle anchor accounting for compact side collapsing and collapsed struct ports. */
export function resolveVisualTerminalPoint(
  geometry: NodeGeometry,
  placement: TerminalPlacement,
  sideCount: number,
  isInstance: boolean,
): { point: Point; collapsed: boolean } {
  if (isInstance && isSideCollapsed(geometry, placement.side, sideCount)) {
    return { point: collapsedSideAnchor(geometry, placement.side), collapsed: true };
  }
  return { point: circuitTerminalPoint(geometry, placement), collapsed: false };
}

export function circuitTerminalStubPoint(point: Point, placement: TerminalPlacement, distance = 20): Point {
  if (placement.side === "EAST") return { x: point.x + distance, y: point.y };
  if (placement.side === "WEST") return { x: point.x - distance, y: point.y };
  if (placement.side === "NORTH") return { x: point.x, y: point.y - distance };
  return { x: point.x, y: point.y + distance };
}

/** Old saved endpoints must follow the same new anchors as the live canvas. */
export function reanchorCircuitFrameRoutes(
  graph: CircuitGraphView,
  nodes: Record<string, NodeGeometry>,
  boundaries: Record<string, NodeGeometry>,
  placements = effectiveCircuitTerminalPlacements(graph),
  collapsedStructPorts: ReadonlySet<string> = new Set(),
): Record<string, NetRoute> {
  const sideCounts = new Map<string, number>();
  for (const terminal of graph.terminals) {
    if (!terminal.node_id) continue;
    const placement = placements[terminal.id];
    if (!placement) continue;
    if (terminal.member_of && collapsedStructPorts.has(terminal.member_of)) continue;
    const key = `${terminal.node_id}:${placement.side}`;
    sideCounts.set(key, (sideCounts.get(key) ?? 0) + 1);
  }
  const anchors = Object.fromEntries(graph.terminals.flatMap(terminal => {
    const box = terminal.node_id ? nodes[terminal.node_id] : boundaries[terminal.id] ?? boundaries[terminal.id.slice(9)];
    const effectiveTerminalId = terminal.member_of && collapsedStructPorts.has(terminal.member_of) ? terminal.member_of : terminal.id;
    const placement = placements[effectiveTerminalId] ?? placements[terminal.id];
    if (!box || !placement) return [];
    const sideCount = terminal.node_id ? sideCounts.get(`${terminal.node_id}:${placement.side}`) ?? 1 : 1;
    const { point } = resolveVisualTerminalPoint(box, placement, sideCount, Boolean(terminal.node_id));
    return [[terminal.id, { point, stub: circuitTerminalStubPoint(point, placement) }]];
  }));
  return Object.fromEntries(Object.entries(graph.layout.net_routes).map(([id, route]) => [id, reanchorRouteEndpoints(route, anchors)]));
}
