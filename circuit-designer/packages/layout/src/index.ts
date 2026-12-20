import type {
  CircuitCrossingAvoidanceMode,
  CircuitDocument,
  CircuitGraphView as CircuitGraphSnapshot,
  CircuitPlacementAlgorithm,
  CircuitRoutingAlgorithm,
  CircuitRoutingQuality,
  CircuitTerminalView as CircuitTerminal,
  DiagramLayoutView as DiagramLayout,
  NetRoute,
  NodeGeometry,
  Point,
  TerminalPlacement,
} from "@spec2gds/circuit-core";
import {
  circuitFrameGeometry,
  circuitFrameRoutingBounds,
  circuitTerminalPoint,
  circuitTerminalSide,
  circuitTerminalStubPoint,
  clone,
  effectiveCircuitTerminalPlacements,
  effectiveCircuitTiming,
  projectDocument,
  reanchorRouteEndpoints,
  resolveVisualTerminalPoint,
  simplifyRoute,
  sortedCycleEdges,
  stageForHorizontalSpan,
  type EndpointAnchor,
} from "@spec2gds/circuit-core";
import type { OrthogonalRouterOptions, RouteObstacle, RouteRequest } from "./interfaces";
import { lockedRouteNodeIds, nodeDimensions, routeHasLocks, snapToGrid } from "./placers/placement-helpers";
import { defaultLayoutRegistry } from "./registry";
import { routeIntersectsGeometry } from "./routers/route-helpers";

export * from "./interfaces";
export * from "./registry";
export * from "./metrics";
export * from "./router";
export * from "./fsm";
export * from "./fsm-drawing";
export * from "./worker-protocol";
export * from "./worker-client";
export { BfsRankPlacer } from "./placers/bfs-rank-placer";
export { SugiyamaPlacer } from "./placers/sugiyama-placer";
export {
  DEFAULT_INSTANCE_HEIGHT,
  DEFAULT_INSTANCE_WIDTH,
  FixedGridIncrementalPlacer,
} from "./placers/fixed-grid-incremental-placer";
export { NeighborAwareIncrementalPlacer } from "./placers/neighbor-incremental-placer";
export { AStarGridRouter } from "./routers/astar-grid-router";
export { AStarRipUpRouter } from "./routers/astar-ripup-router";
export { VisibilityGraphRouter } from "./routers/visibility-graph-router";

export interface LayoutOptions {
  direction?: "RIGHT" | "DOWN";
  nodeWidth?: number;
  nodeHeight?: number;
  spacing?: number;
  gridSize?: number;
  preserveNodeGeometry?: "all" | "pinned" | "none";
  placementAlgorithm?: CircuitPlacementAlgorithm;
  routingAlgorithm?: CircuitRoutingAlgorithm;
  crossingAvoidance?: CircuitCrossingAvoidanceMode;
  routingQuality?: CircuitRoutingQuality;
  routingOnly?: boolean;
}

export interface RouteCircuitOptions {
  routingAlgorithm?: CircuitRoutingAlgorithm;
  crossingAvoidance?: CircuitCrossingAvoidanceMode;
  routingQuality?: CircuitRoutingQuality;
  gridSize?: number;
}

export interface LayoutResult {
  layout: DiagramLayout;
  boundary_geometry: Record<string, NodeGeometry>;
  container_geometry: NodeGeometry;
  elapsed_ms: number;
}

/** Attach the displayed positions and routes to a disposable render document. */
export function materializeCircuitLayout(document: CircuitDocument, result: LayoutResult): CircuitDocument {
  return {
    ...document,
    layout: {
      ...document.layout,
      direction: result.layout.direction,
      instance_geometry: result.layout.node_geometry,
      terminal_placements: result.layout.terminal_placements,
      net_routes: result.layout.net_routes,
    },
  };
}

export interface CircuitDocumentLayoutResult extends LayoutResult {
  document: CircuitDocument;
}

const DEFAULT_PLACEMENT_ALGORITHM: CircuitPlacementAlgorithm = "bfs-rank";
const DEFAULT_ROUTING_ALGORITHM: CircuitRoutingAlgorithm = "astar-grid";
const DEFAULT_CROSSING_AVOIDANCE: CircuitCrossingAvoidanceMode = "preferred";
const DEFAULT_ROUTING_QUALITY: CircuitRoutingQuality = "balanced";
const DEFAULT_GRID_SIZE = 20;
const FRAME_EXPANSION_STEP = 80;
const FRAME_EXPANSION_ATTEMPTS = 4;

const round = (value: number) => Math.round(value * 100) / 100;

export const terminalSide = circuitTerminalSide;

export function terminalOffset(placement: TerminalPlacement): number {
  return 60 + placement.order * 20;
}

export function terminalPoint(
  _terminal: CircuitTerminal,
  geometry: NodeGeometry,
  placement: TerminalPlacement,
): Point {
  return circuitTerminalPoint(geometry, placement);
}

export const terminalStubPoint = circuitTerminalStubPoint;

const effectivePlacements = effectiveCircuitTerminalPlacements;

function terminalAnchors(
  terminalIds: string[],
  terminals: Map<string, CircuitTerminal>,
  nodeGeometry: Record<string, NodeGeometry>,
  boundaryGeometry: Record<string, NodeGeometry>,
  placements: Record<string, TerminalPlacement>,
  collapsedStructPorts: ReadonlySet<string>,
): Record<string, EndpointAnchor> {
  const sideCounts = new Map<string, number>();
  for (const terminal of terminals.values()) {
    if (!terminal.node_id) continue;
    const p = placements[terminal.id];
    if (!p) continue;
    if (terminal.member_of && collapsedStructPorts.has(terminal.member_of)) continue;
    const k = `${terminal.node_id}:${p.side}`;
    sideCounts.set(k, (sideCounts.get(k) ?? 0) + 1);
  }
  return Object.fromEntries(terminalIds.map((id) => {
    const terminal = terminals.get(id)!;
    const effectiveId = terminal.member_of && collapsedStructPorts.has(terminal.member_of) ? terminal.member_of : id;
    const geometry = terminal.node_id ? nodeGeometry[terminal.node_id] : boundaryGeometry[id];
    const placement = placements[effectiveId] ?? placements[id] ?? { side: terminalSide(terminal), order: 0, locked: false };
    const sideCount = terminal.node_id ? sideCounts.get(`${terminal.node_id}:${placement.side}`) ?? 1 : 1;
    const point = geometry
      ? resolveVisualTerminalPoint(geometry, placement, sideCount, Boolean(terminal.node_id)).point
      : terminalPoint(terminal, geometry, placement);
    return [id, { point, stub: terminalStubPoint(point, placement) }];
  }));
}

function routeRequests(
  graph: CircuitGraphSnapshot,
  netIds: Set<string>,
  nodeGeometry: Record<string, NodeGeometry>,
  boundaryGeometry: Record<string, NodeGeometry>,
  placements: Record<string, TerminalPlacement>,
): RouteRequest[] {
  const terminals = new Map(graph.terminals.map((terminal) => [terminal.id, terminal]));
  const collapsedStructPorts = new Set(graph.layout?.collapsed_struct_ports ?? []);
  return graph.nets.filter((net) => netIds.has(net.id)).map((net) => {
    const ids = net.endpoints.map((endpoint) => endpoint.terminal_id);
    const anchors = terminalAnchors(ids, terminals, nodeGeometry, boundaryGeometry, placements, collapsedStructPorts);
    return {
      netId: net.id,
      anchors: ids.map((id) => {
        const terminal = terminals.get(id)!;
        return {
          terminalId: id,
          ...anchors[id],
          source: terminal.direction === "out" || terminal.role === "initiator" || (!terminal.node_id && terminal.direction === "in"),
        };
      }),
    };
  });
}

function obstacles(nodeGeometry: Record<string, NodeGeometry>, boundaryGeometry: Record<string, NodeGeometry>): RouteObstacle[] {
  return [
    ...Object.entries(nodeGeometry).map(([id, geometry]) => ({ id, geometry })),
    ...Object.entries(boundaryGeometry).map(([id, geometry]) => ({ id: `boundary:${id}`, geometry })),
  ];
}

function invokeRouter(
  algorithm: CircuitRoutingAlgorithm,
  requests: RouteRequest[],
  routeObstacles: RouteObstacle[],
  options: OrthogonalRouterOptions,
): Promise<Record<string, NetRoute>> | Record<string, NetRoute> {
  return defaultLayoutRegistry.getRouter(algorithm).route(requests, routeObstacles, options);
}

function prepareRouteCircuitCall(
  graph: CircuitGraphSnapshot,
  layout: DiagramLayout,
  boundaryGeometry: Record<string, NodeGeometry>,
  netIds: string[],
  preserveConstraints: boolean,
  routeOptions: RouteCircuitOptions,
): {
  algorithm: CircuitRoutingAlgorithm;
  requests: RouteRequest[];
  routeObstacles: RouteObstacle[];
  options: OrthogonalRouterOptions;
  preserved: Record<string, NetRoute>;
} {
  const selected = new Set(netIds);
  const terminals = new Map(graph.terminals.map((terminal) => [terminal.id, terminal]));
  const placements = { ...effectivePlacements(graph), ...(layout.terminal_placements ?? {}) };
  const nodeGeometry = layout.node_geometry ?? {};
  const fixedRoutes: Record<string, NetRoute> = {};
  const preserved: Record<string, NetRoute> = {};
  const reroute = new Set<string>();
  for (const net of graph.nets) {
    const previous = layout.net_routes?.[net.id];
    if (!selected.has(net.id)) {
      if (previous) fixedRoutes[net.id] = previous;
      continue;
    }
    if (preserveConstraints && previous && routeHasLocks(previous)) {
      const ids = net.endpoints.map((endpoint) => endpoint.terminal_id);
      const anchored = simplifyRoute(reanchorRouteEndpoints(previous, terminalAnchors(ids, terminals, nodeGeometry, boundaryGeometry, placements, new Set(graph.layout?.collapsed_struct_ports ?? []))));
      fixedRoutes[net.id] = anchored;
      preserved[net.id] = anchored;
    } else reroute.add(net.id);
  }
  return {
    algorithm: routeOptions.routingAlgorithm ?? DEFAULT_ROUTING_ALGORITHM,
    requests: routeRequests(graph, reroute, nodeGeometry, boundaryGeometry, placements),
    routeObstacles: obstacles(nodeGeometry, boundaryGeometry),
    options: {
      gridSize: routeOptions.gridSize ?? DEFAULT_GRID_SIZE,
      fixedRoutes,
      bounds: circuitFrameRoutingBounds(circuitFrameGeometry(graph, nodeGeometry, placements, { ...layout.net_routes, ...fixedRoutes }).container_geometry),
      crossingAvoidance: routeOptions.crossingAvoidance ?? DEFAULT_CROSSING_AVOIDANCE,
      routingQuality: routeOptions.routingQuality ?? DEFAULT_ROUTING_QUALITY,
    },
    preserved,
  };
}

/** Route selected, unlocked nets together without moving any block or port. */
export async function routeCircuitNetsAsync(
  graph: CircuitGraphSnapshot,
  layout: DiagramLayout,
  boundaryGeometry: Record<string, NodeGeometry>,
  netIds = graph.nets.map((net) => net.id),
  preserveConstraints = true,
  routeOptions: RouteCircuitOptions = {},
): Promise<Record<string, NetRoute>> {
  const prepared = prepareRouteCircuitCall(graph, layout, boundaryGeometry, netIds, preserveConstraints, routeOptions);
  const routed = await invokeRouter(prepared.algorithm, prepared.requests, prepared.routeObstacles, prepared.options);
  return { ...prepared.preserved, ...routed };
}

/** Synchronous compatibility helper for built-in synchronous routers. */
export function routeCircuitNets(
  graph: CircuitGraphSnapshot,
  layout: DiagramLayout,
  boundaryGeometry: Record<string, NodeGeometry>,
  netIds = graph.nets.map((net) => net.id),
  preserveConstraints = true,
  routeOptions: RouteCircuitOptions = {},
): Record<string, NetRoute> {
  const prepared = prepareRouteCircuitCall(graph, layout, boundaryGeometry, netIds, preserveConstraints, routeOptions);
  const routed = invokeRouter(prepared.algorithm, prepared.requests, prepared.routeObstacles, prepared.options);
  if (routed instanceof Promise) {
    throw new Error(`Routing algorithm "${prepared.algorithm}" is asynchronous; use routeCircuitNetsAsync() instead.`);
  }
  return { ...prepared.preserved, ...routed };
}

/** Reroute unlocked attached nets after a component drag; retain locked routes. */
export function reanchorRoutesForNode(
  graph: CircuitGraphSnapshot,
  layout: DiagramLayout,
  boundaryGeometry: Record<string, NodeGeometry>,
  nodeId: string,
  geometry: NodeGeometry,
  routeOptions: RouteCircuitOptions = {},
): Record<string, NetRoute> {
  const terminalIds = new Set(graph.terminals.filter((terminal) => terminal.node_id === nodeId).map((terminal) => terminal.id));
  const netIds = graph.nets.filter((net) => net.endpoints.some((endpoint) => terminalIds.has(endpoint.terminal_id))).map((net) => net.id);
  const draft = { ...layout, node_geometry: { ...(layout.node_geometry ?? {}), [nodeId]: geometry } };
  return routeCircuitNets(graph, draft, boundaryGeometry, netIds, true, routeOptions);
}

export function autoSizeNodeGeometry(
  graph: CircuitGraphSnapshot,
  layout: DiagramLayout,
  nodeId: string,
  minimumWidth = 180,
  minimumHeight = 100,
): NodeGeometry | undefined {
  const current = layout.node_geometry?.[nodeId];
  if (!current) return undefined;
  const placements = { ...effectivePlacements(graph), ...(layout.terminal_placements ?? {}) };
  return { ...current, ...nodeDimensions(graph, placements, nodeId, minimumWidth, minimumHeight) };
}

/** Pluggable instance placement followed by a pluggable obstacle-aware router. */
export async function layoutCircuitGraph(graph: CircuitGraphSnapshot, options: LayoutOptions = {}): Promise<LayoutResult> {
  const started = performance.now();
  const placements = effectivePlacements(graph);
  const resolved = {
    direction: graph.layout?.direction ?? options.direction ?? "RIGHT",
    nodeWidth: options.nodeWidth ?? 180,
    nodeHeight: options.nodeHeight ?? 100,
    spacing: options.spacing ?? 80,
    gridSize: options.gridSize ?? DEFAULT_GRID_SIZE,
    preserveNodeGeometry: options.routingOnly ? "all" : (options.preserveNodeGeometry ?? "all"),
    placementAlgorithm: options.placementAlgorithm ?? DEFAULT_PLACEMENT_ALGORITHM,
    routingAlgorithm: options.routingAlgorithm ?? DEFAULT_ROUTING_ALGORITHM,
    crossingAvoidance: options.crossingAvoidance ?? DEFAULT_CROSSING_AVOIDANCE,
    routingQuality: options.routingQuality ?? DEFAULT_ROUTING_QUALITY,
  } as const;

  const placer = defaultLayoutRegistry.getPlacer(resolved.placementAlgorithm);
  const router = defaultLayoutRegistry.getRouter(resolved.routingAlgorithm);
  const nodeGeometry = await placer.place(graph, placements, {
    direction: resolved.direction,
    nodeWidth: resolved.nodeWidth,
    nodeHeight: resolved.nodeHeight,
    spacing: resolved.spacing,
    gridSize: resolved.gridSize,
    preserveNodeGeometry: resolved.preserveNodeGeometry,
    routingQuality: resolved.routingQuality,
  });

  // A failed attempt can enlarge drawing space, but never change connectivity.
  let lastError: unknown;
  for (let attempt = 0; attempt < FRAME_EXPANSION_ATTEMPTS; attempt += 1) {
    const frame = circuitFrameGeometry(graph, nodeGeometry, placements, graph.layout.net_routes, resolved.gridSize, attempt * FRAME_EXPANSION_STEP);
    const boundaryGeometry = frame.boundary_geometry;
    const savedRoutes: Record<string, NetRoute> = {};
    const terminals = new Map(graph.terminals.map((terminal) => [terminal.id, terminal]));
    try {
      for (const net of graph.nets) {
        const saved = graph.layout?.net_routes?.[net.id];
        if (!saved) continue;
        if (resolved.preserveNodeGeometry !== "all" && !routeHasLocks(saved)) continue;
        const ids = net.endpoints.map((endpoint) => endpoint.terminal_id);
        const anchored = reanchorRouteEndpoints(saved, terminalAnchors(ids, terminals, nodeGeometry, boundaryGeometry, placements, new Set(graph.layout?.collapsed_struct_ports ?? [])));
        if (Object.values(nodeGeometry).some((box) => routeIntersectsGeometry(anchored, box))) {
          if (routeHasLocks(saved)) throw new Error(`Locked route ${net.id} intersects an instance. Unlock or move its route before continuing.`);
          continue;
        }
        savedRoutes[net.id] = anchored;
      }
      const missing = new Set(graph.nets.filter((net) => !savedRoutes[net.id]).map((net) => net.id));
      const automatic = await router.route(
        routeRequests(graph, missing, nodeGeometry, boundaryGeometry, placements),
        obstacles(nodeGeometry, boundaryGeometry),
        {
          gridSize: resolved.gridSize,
          fixedRoutes: savedRoutes,
          bounds: circuitFrameRoutingBounds(frame.container_geometry),
          crossingAvoidance: resolved.crossingAvoidance,
          routingQuality: resolved.routingQuality,
        },
      );
      return {
        layout: {
          direction: resolved.direction,
          node_geometry: nodeGeometry,
          terminal_placements: placements,
          net_routes: { ...savedRoutes, ...automatic },
        },
        ...frame,
        elapsed_ms: round(performance.now() - started),
      };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

/** Layout a canonical document through its flattened renderer projection. */
export async function layoutCircuitDocument(
  document: CircuitDocument,
  options: LayoutOptions = {},
): Promise<CircuitDocumentLayoutResult> {
  let result = await layoutCircuitGraph(projectDocument(document, "layout"), options);
  const updated = clone(document);
  if (document.timing?.cycle_edges.length) {
    const routeLockedNodes = lockedRouteNodeIds(projectDocument(document));
    const timing = effectiveCircuitTiming(document);
    const edges = sortedCycleEdges(timing);
    const grid = options.gridSize ?? document.layout.grid_size;
    const byStage = new Map<number, string[]>();
    for (const instance of document.design.instances) {
      const original = document.layout.instance_geometry[instance.id];
      const stage = original ? stageForHorizontalSpan(timing, original.x, original.x + original.width) : undefined;
      const resolvedStage = stage ?? Math.min(edges.length, Math.max(0, edges.filter((edge) => edge.x <= (result.layout.node_geometry[instance.id]?.x ?? 0)).length));
      byStage.set(resolvedStage, [...(byStage.get(resolvedStage) ?? []), instance.id]);
    }
    const movedEdges = edges.map((edge) => ({ ...edge }));
    const padding = Math.max(40, grid * 2);
    for (let stage = 1; stage < movedEdges.length; stage += 1) {
      const ids = byStage.get(stage) ?? [];
      if (!ids.length) continue;
      const values = ids.map((id) => result.layout.node_geometry[id]).filter(Boolean);
      const minGenerated = Math.min(...values.map((value) => value.x));
      const required = Math.max(...values.map((value) => value.x + value.width - minGenerated)) + padding * 2;
      const available = movedEdges[stage].x - movedEdges[stage - 1].x;
      if (required <= available) continue;
      if (movedEdges.slice(stage).some((edge) => edge.locked)) {
        throw new Error(`Stage ${stage} needs ${Math.ceil(required - available)} more pixels, but a following cycle edge is locked.`);
      }
      const delta = Math.ceil((required - available) / grid) * grid;
      for (let index = stage; index < movedEdges.length; index += 1) movedEdges[index].x += delta;
    }
    for (const [stage, ids] of byStage) {
      if (!ids.length) continue;
      const values = ids.map((id) => result.layout.node_geometry[id]).filter(Boolean);
      const minGenerated = Math.min(...values.map((value) => value.x));
      const left = stage === 0
        ? movedEdges[0].x - (Math.max(...values.map((value) => value.x + value.width - minGenerated)) + padding)
        : movedEdges[stage - 1]?.x + padding;
      for (const id of ids) {
        const original = document.layout.instance_geometry[id];
        const preserve = options.preserveNodeGeometry ?? "all";
        if (original && (original.pinned === true || routeLockedNodes.has(id) || preserve === "all")) continue;
        result.layout.node_geometry[id].x = snapToGrid(left + (result.layout.node_geometry[id].x - minGenerated), grid);
      }
    }
    updated.timing = { ...timing, cycle_edges: movedEdges };
    const rerouteDocument = clone(updated);
    rerouteDocument.layout.instance_geometry = result.layout.node_geometry;
    rerouteDocument.layout.terminal_placements = result.layout.terminal_placements;
    rerouteDocument.layout.net_routes = Object.fromEntries(
      Object.entries(result.layout.net_routes ?? {}).filter(([, route]) => routeHasLocks(route)),
    );
    result = await layoutCircuitGraph(projectDocument(rerouteDocument, "layout"), { ...options, preserveNodeGeometry: "all" });
  }
  // Preserve terminal placements on explicitly pinned Instances AND individually locked ports.
  const mergedPlacements = { ...result.layout.terminal_placements };
  for (const [key, placement] of Object.entries(document.layout.terminal_placements ?? {})) {
    const ownerId = key.split(":", 1)[0];
    if (placement.locked === true || (ownerId && ownerId !== "boundary" && document.layout.instance_geometry[ownerId]?.pinned === true)) {
      mergedPlacements[key] = placement;
    }
  }
  updated.layout.direction = result.layout.direction;
  updated.layout.instance_geometry = result.layout.node_geometry;
  updated.layout.terminal_placements = mergedPlacements;
  updated.layout.net_routes = result.layout.net_routes;
  return { ...result, document: updated };
}
