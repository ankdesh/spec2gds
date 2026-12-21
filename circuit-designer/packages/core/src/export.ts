import type {
  CircuitDocument,
  ComponentDefinition,
  NodeGeometry,
  Point,
  TerminalDefinition,
  TerminalPlacement,
} from "./types.generated";
import { endpointTerminalKey, terminalDefaultPlacement, projectDocument } from "./model";
import {
  circuitFrameGeometry,
  reanchorCircuitFrameRoutes,
  circuitTerminalPoint,
  collapsedSideAnchor,
  effectiveCircuitTerminalPlacements,
  isSideCollapsed,
  CIRCUIT_FRAME_HEADER_HEIGHT,
  type CircuitContainerPresentation,
} from "./frame";
import { analyzeCircuitTiming, effectiveCircuitTiming, sortedCycleEdges, stageLabel, timingNetLabels } from "./timing";
import { blueprintSlateTheme, type CircuitThemeDefinition } from "./theme";
import { componentTitlePresentation } from "./presentation";

export interface SvgRendererContext {
  component: ComponentDefinition;
  geometry: NodeGeometry;
  label: string;
}

export type SvgComponentRenderer = (context: SvgRendererContext) => string;

export class RendererRegistry {
  private readonly svgRenderers = new Map<string, SvgComponentRenderer>();

  registerSvg(key: string, renderer: SvgComponentRenderer): void {
    this.svgRenderers.set(key, renderer);
  }

  svg(key: string): SvgComponentRenderer {
    return this.svgRenderers.get(key) ?? genericSvgRenderer;
  }
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&apos;");
}

const genericSvgRenderer: SvgComponentRenderer = ({ geometry, label, component }) => {
  const displayName = component.label || component.id;
  const title = componentTitlePresentation(geometry.width, geometry.height);
  const maxChars = Math.max(1, Math.floor((geometry.width - 24) / (title.fontSize * .58)));
  const caption = compactCircuitInstanceLabel(label, maxChars);
  return [
    `<rect x="${geometry.x}" y="${geometry.y}" width="${geometry.width}" height="${geometry.height}" rx="5" class="component" data-component-id="${escapeXml(component.id)}"/>`,
    `<title>${escapeXml(displayName)} · Instance ${escapeXml(label)}</title>`,
    ...(title.visible ? [`<text x="${geometry.x + 12}" y="${geometry.y + 12 + title.fontSize}" class="component-label" style="font-size:${title.fontSize}px">${escapeXml(caption)}</text>`] : []),
  ].join("");
};

export const defaultRendererRegistry = new RendererRegistry();
for (const key of ["generic", "buffer", "not", "and", "nand", "or", "nor", "xor", "xnor", "mux", "register", "constant", "splitter", "combiner"]) {
  defaultRendererRegistry.registerSvg(key, genericSvgRenderer);
}

export type SvgElementChange = "added" | "removed" | "changed";

export interface SvgExportOptions {
  elementChanges?: ReadonlyMap<string, SvgElementChange>;
  selection?: string[];
  padding?: number;
  showTimingOverlay?: boolean;
  registry?: RendererRegistry;
  /** Effective boundary boxes from the same layout pass used by the canvas. */
  boundaryGeometry?: Record<string, NodeGeometry>;
  containerGeometry?: NodeGeometry;
  /** False for a Component interface preview or an explicitly frameless embed. */
  container?: CircuitContainerPresentation | false;
  /** Explicit render profile. Defaults to the Blueprint Slate canvas palette. */
  theme?: CircuitThemeDefinition;
}

type ExportTerminal = {
  key: string;
  definition: Pick<TerminalDefinition, "id" | "label" | "direction" | "width" | "member_of" | "struct_type">;
  geometry: NodeGeometry;
  placement: TerminalPlacement;
};

export function circuitTerminalDisplayLabel(terminal: Pick<TerminalDefinition, "label" | "width">): string {
  return typeof terminal.width === "string" ? `${terminal.label} ${terminal.width}` : terminal.width > 1 ? `${terminal.label} · ${terminal.width} bits` : terminal.label;
}

/** Retain the instance number when repeated definitions have long names. */
export function compactCircuitInstanceLabel(label: string, limit: number): string {
  if (label.length <= limit) return label;
  const suffix = label.match(/_\d+$/)?.[0] ?? "";
  return `${label.slice(0, Math.max(1, limit - suffix.length - 1))}…${suffix}`;
}

/** Shorten only the name; numeric and symbolic width information stays intact. */
export function compactCircuitTerminalLabel(terminal: Pick<TerminalDefinition, "label" | "width">, limit: number): string {
  const suffix = typeof terminal.width === "number" && terminal.width > 1
    ? ` · ${terminal.width}b` : circuitTerminalDisplayLabel({ ...terminal, label: "" });
  const available = Math.max(1, limit - suffix.length);
  const name = terminal.label.length > available ? `${terminal.label.slice(0, Math.max(0, available - 1))}…` : terminal.label;
  return name + suffix;
}

function terminalPoint(terminal: ExportTerminal): Point {
  return circuitTerminalPoint(terminal.geometry, terminal.placement);
}

function materializeInstanceGeometry(document: CircuitDocument): Record<string, NodeGeometry> {
  const result = structuredClone(document.layout.instance_geometry);
  let placementIndex = 0;
  for (const instance of document.design.instances) {
    if (result[instance.id]) continue;
    result[instance.id] = {
      x: 80 + (placementIndex % 5) * 260,
      y: 80 + Math.floor(placementIndex / 5) * 180,
      width: 180,
      height: 100,
      pinned: false,
    };
    placementIndex += 1;
  }
  return result;
}

function exportTerminals(
  document: CircuitDocument,
  instanceGeometry: Record<string, NodeGeometry>,
  boundaryGeometry: Record<string, NodeGeometry>,
): ExportTerminal[] {
  const components = new Map(document.components.map((component) => [component.id, component]));
  const result: ExportTerminal[] = [];
  for (const instance of document.design.instances) {
    const component = components.get(instance.component_id);
    const geometry = instanceGeometry[instance.id];
    if (!component || !geometry) continue;
    for (const [order, definition] of component.terminals.entries()) {
      const key = `${instance.id}:${definition.id}`;
      result.push({
        key,
        definition,
        geometry,
        placement: document.layout.terminal_placements[key] ?? terminalDefaultPlacement(definition.direction, order),
      });
    }
  }
  for (const [order, definition] of document.design.boundary_terminals.entries()) {
    const key = `boundary:${definition.id}`;
    const geometry = boundaryGeometry[key] ?? boundaryGeometry[definition.id];
    if (!geometry) continue;
    result.push({
      key,
      definition,
      geometry,
      placement: document.layout.terminal_placements[key] ?? terminalDefaultPlacement(definition.direction, order),
    });
  }
  return result;
}

function terminalMarkup(terminal: ExportTerminal, collapsedCount?: number): string {
  const point = terminalPoint(terminal);
  const box = terminal.geometry;
  const fullLabel = circuitTerminalDisplayLabel(terminal.definition);
  const limit = terminal.key.startsWith("boundary:") ? 26 : 13;
  const label = escapeXml(
    collapsedCount !== undefined
      ? `${terminal.definition.label} [${collapsedCount}]`
      : compactCircuitTerminalLabel(terminal.definition, limit),
  );
  const side = terminal.placement.side;
  const labelPosition = terminal.key.startsWith("boundary:")
    ? side === "EAST" ? { x: point.x + 40, y: point.y - 8, anchor: "start" }
      : side === "WEST" ? { x: point.x - 40, y: point.y - 8, anchor: "end" }
        : { x: point.x + 12, y: point.y + (side === "SOUTH" ? 17 : -6), anchor: "start" }
    : side === "WEST" ? { x: box.x + 11, y: point.y + 3, anchor: "start" }
    : side === "EAST" ? { x: box.x + box.width - 11, y: point.y + 3, anchor: "end" }
      : side === "NORTH" ? { x: point.x, y: box.y + 18, anchor: "middle" }
        : { x: point.x, y: box.y + box.height - 9, anchor: "middle" };
  const handleMarkup = collapsedCount !== undefined
    ? `<rect x="${point.x - 6}" y="${point.y - 6}" width="12" height="12" class="port port--struct-collapsed" data-terminal-id="${escapeXml(terminal.key)}"/>`
    : `<circle cx="${point.x}" cy="${point.y}" r="5" class="port" data-terminal-id="${escapeXml(terminal.key)}"/>`;
  return [
    `<text x="${labelPosition.x}" y="${labelPosition.y}" text-anchor="${labelPosition.anchor}" class="port-label${terminal.key.startsWith("boundary:") ? " boundary-port-label" : ""}"><title>${escapeXml(fullLabel)}</title>${label}</text>`,
    handleMarkup,
  ].join("");
}

function routeMarkup(document: CircuitDocument, terminalPoints: Map<string, Point>, netId: string): string {
  const route = document.layout.net_routes[netId];
  const net = document.design.nets.find((item) => item.id === netId);
  if (!net) return "";
  if (!route) {
    const points = net.endpoints.flatMap((endpoint) => {
      const point = terminalPoints.get(endpointTerminalKey(endpoint));
      return point ? [point] : [];
    });
    if (points.length < 2) return "";
    const root = points[0];
    return points.slice(1).map((point) => {
      const middleX = (root.x + point.x) / 2;
      return `<path d="M ${root.x} ${root.y} L ${middleX} ${root.y} L ${middleX} ${point.y} L ${point.x} ${point.y}" class="net" data-net-id="${escapeXml(netId)}"/>`;
    }).join("");
  }
  const vertices = new Map(route.vertices.map((vertex) => [vertex.id, vertex]));
  const degree = new Map(route.vertices.map((vertex) => [vertex.id, 0]));
  const paths = route.segments.flatMap((segment) => {
    const start = vertices.get(segment.from_vertex)?.point;
    const end = vertices.get(segment.to_vertex)?.point;
    if (!start || !end) return [];
    degree.set(segment.from_vertex, (degree.get(segment.from_vertex) ?? 0) + 1);
    degree.set(segment.to_vertex, (degree.get(segment.to_vertex) ?? 0) + 1);
    return [`<path d="M ${start.x} ${start.y} L ${end.x} ${end.y}" class="net${segment.locked ? " net--locked" : ""}" data-net-id="${escapeXml(netId)}"/>`];
  });
  const junctions = route.vertices
    .filter((vertex) => vertex.kind === "junction" && (degree.get(vertex.id) ?? 0) >= 3)
    .map((vertex) => `<circle cx="${vertex.point.x}" cy="${vertex.point.y}" r="3.5" class="junction"/>`);
  return [...paths, ...junctions].join("");
}

/** Deterministic SVG export using the same effective geometry and visual language as the React canvas. */
export function renderCircuitSvg(document: CircuitDocument, options: SvgExportOptions = {}): string {
  const instanceGeometry = materializeInstanceGeometry(document);
  const graph = projectDocument(document);
  const placements = effectiveCircuitTerminalPlacements(graph);
  document = { ...document, layout: { ...document.layout, instance_geometry: instanceGeometry, terminal_placements: placements } };
  const frame = circuitFrameGeometry(graph, instanceGeometry, placements, document.layout.net_routes, document.layout.grid_size);
  const boundaryGeometry = options.boundaryGeometry ?? frame.boundary_geometry;
  const containerGeometry = options.containerGeometry ?? frame.container_geometry;
  document = { ...document, layout: { ...document.layout, net_routes: reanchorCircuitFrameRoutes(graph, instanceGeometry, boundaryGeometry, placements) } };
  const container = options.container === false || options.selection ? undefined : options.container ?? {
    label: document.design.label, description: `Design${document.design.boundary_terminals.length ? "" : " · No ports defined"}`,
  };
  const selected = options.selection ? new Set(options.selection) : undefined;
  const instances = document.design.instances.filter((instance) => !selected || selected.has(instance.id));
  const boundaries = document.design.boundary_terminals.filter((terminal) => !selected || selected.has(terminal.id) || selected.has(`boundary:${terminal.id}`));
  const visibleKeys = new Set([
    ...instances.map((instance) => instance.id),
    ...boundaries.map((terminal) => `boundary:${terminal.id}`),
  ]);
  const boxes = [
    ...(container ? [containerGeometry] : []),
    ...instances.flatMap((instance) => instanceGeometry[instance.id] ? [instanceGeometry[instance.id]] : []),
    ...boundaries.flatMap((terminal) => boundaryGeometry[`boundary:${terminal.id}`] ?? boundaryGeometry[terminal.id]
      ? [boundaryGeometry[`boundary:${terminal.id}`] ?? boundaryGeometry[terminal.id]]
      : []),
  ];
  const collapsedStructPorts = new Set(document.layout.collapsed_struct_ports ?? []);
  const terminals = exportTerminals(document, instanceGeometry, boundaryGeometry)
    .filter((terminal) => terminal.key.startsWith("boundary:")
      ? visibleKeys.has(terminal.key)
      : visibleKeys.has(terminal.key.slice(0, terminal.key.indexOf(":"))));
  const ownerPrefixOf = (key: string) => key.startsWith("boundary:") ? "boundary:" : `${key.slice(0, key.indexOf(":"))}:`;
  const sideCounts = new Map<string, number>();
  for (const terminal of terminals) {
    if (terminal.key.startsWith("boundary:")) continue;
    const owner = ownerPrefixOf(terminal.key).slice(0, -1);
    const parentKey = terminal.definition.member_of ? `${owner}:${terminal.definition.member_of}` : undefined;
    if (parentKey && collapsedStructPorts.has(parentKey)) continue;
    const sideKey = `${owner}:${terminal.placement.side}`;
    sideCounts.set(sideKey, (sideCounts.get(sideKey) ?? 0) + 1);
  }
  const byKey = new Map(terminals.map((t) => [t.key, t]));
  const terminalPoints = new Map<string, Point>();
  for (const terminal of terminals) {
    const isBoundary = terminal.key.startsWith("boundary:");
    const ownerPrefix = ownerPrefixOf(terminal.key);
    const parentKey = terminal.definition.member_of ? `${ownerPrefix}${terminal.definition.member_of}` : undefined;
    const effective = parentKey && collapsedStructPorts.has(parentKey) ? byKey.get(parentKey) ?? terminal : terminal;
    const sideCount = isBoundary ? 1 : sideCounts.get(`${ownerPrefix.slice(0, -1)}:${effective.placement.side}`) ?? 1;
    if (!isBoundary && isSideCollapsed(effective.geometry, effective.placement.side, sideCount)) {
      terminalPoints.set(terminal.key, collapsedSideAnchor(effective.geometry, effective.placement.side));
    } else {
      terminalPoints.set(terminal.key, terminalPoint(effective));
    }
  }
  const nets = document.design.nets.filter((net) => !selected || selected.has(net.id) || net.endpoints.some((endpoint) => {
    const key = endpointTerminalKey(endpoint);
    return key.startsWith("boundary:") ? visibleKeys.has(key) : visibleKeys.has(key.slice(0, key.indexOf(":")));
  }));
  const routePoints = nets.flatMap((net) => document.layout.net_routes[net.id]?.vertices.map((vertex) => vertex.point) ?? []);
  const timing = effectiveCircuitTiming(document);
  const cycleEdges = options.showTimingOverlay !== false && document.timing ? sortedCycleEdges(timing) : [];
  const padding = options.padding ?? 40;

  const xs = [...boxes.flatMap((box) => [box.x, box.x + box.width]), ...routePoints.map((point) => point.x), ...cycleEdges.map((edge) => edge.x)];
  const ys = [...boxes.flatMap((box) => [box.y, box.y + box.height]), ...routePoints.map((point) => point.y)];
  const minX = (xs.length ? Math.min(...xs) : 0) - padding;
  const minY = (ys.length ? Math.min(...ys) : 0) - padding;
  const width = Math.max(1, (xs.length ? Math.max(...xs) : 400) - minX + padding);
  const height = Math.max(1, (ys.length ? Math.max(...ys) : 300) - minY + padding);
  const registry = options.registry ?? defaultRendererRegistry;
  const theme = options.theme ?? blueprintSlateTheme;
  const color = theme.colors;
  const components = new Map(document.components.map((component) => [component.id, component]));
  const highlight = (key: string, markup: string): string => {
    const change = options.elementChanges?.get(key);
    return change ? `<g data-circuit-change="${change}">${markup}</g>` : markup;
  };
  const netMarkup = nets.map((net) =>
    highlight(`net:${net.id}`, routeMarkup(document, terminalPoints, net.id)),
  ).join("");
  const instanceMarkup = instances.flatMap((instance) => {
    const component = components.get(instance.component_id);
    const geometry = instanceGeometry[instance.id];
    if (!component || !geometry) return [];
    return [highlight(`instance:${instance.id}`, `<g data-instance-id="${escapeXml(instance.id)}">${registry.svg(component.appearance.renderer_key)({ component, geometry, label: instance.label })}</g>`)];
  }).join("");
  const boundaryMarkup = boundaries.map(terminal => `<g data-boundary-id="${escapeXml(terminal.id)}"/>`).join("");
  const frameMarkup = container ? [
    `<g class="design-frame" data-design-frame="${escapeXml(document.design.id)}">`,
    `<rect x="${containerGeometry.x}" y="${containerGeometry.y}" width="${containerGeometry.width}" height="${containerGeometry.height}" rx="5" class="design-frame-border"/>`,
    `<rect x="${containerGeometry.x}" y="${containerGeometry.y}" width="${containerGeometry.width}" height="${CIRCUIT_FRAME_HEADER_HEIGHT}" class="design-frame-header"/>`,
    `<text x="${containerGeometry.x + 16}" y="${containerGeometry.y + 25}" class="component-label" style="font-size:14px"><title>${escapeXml(container.label)}</title>${escapeXml(compactCircuitInstanceLabel(container.label, Math.floor((containerGeometry.width - 32) / 9)))}</text>`,
    `<text x="${containerGeometry.x + 16}" y="${containerGeometry.y + 45}" class="design-frame-description">${escapeXml(container.description)}</text></g>`,
  ].join("") : "";
  const portMarkup = (() => {
    const chunks: string[] = [];
    const groupedByOwnerSide = new Map<string, ExportTerminal[]>();
    for (const terminal of terminals) {
      const ownerPrefix = ownerPrefixOf(terminal.key);
      const isBoundary = ownerPrefix === "boundary:";
      const key = `${ownerPrefix}:${isBoundary ? "boundary" : terminal.placement.side}`;
      const list = groupedByOwnerSide.get(key) ?? [];
      list.push(terminal);
      groupedByOwnerSide.set(key, list);
    }
    for (const [groupKey, groupItems] of groupedByOwnerSide) {
      const isBoundary = groupKey.endsWith(":boundary");
      const first = groupItems[0];
      const owner = first.key.startsWith("boundary:") ? "boundary" : first.key.slice(0, first.key.indexOf(":"));
      const side = first.placement.side;
      const visibleItems = groupItems.filter((item) => {
        const parentKey = item.definition.member_of ? `${owner}:${item.definition.member_of}` : undefined;
        return !(parentKey && collapsedStructPorts.has(parentKey));
      });
      if (!isBoundary && isSideCollapsed(first.geometry, side, visibleItems.length)) {
        const anchor = collapsedSideAnchor(first.geometry, side);
        const names = escapeXml(visibleItems.map((item) => circuitTerminalDisplayLabel(item.definition)).join(", "));
        chunks.push(
          `<g class="port-group-collapsed"><title>${names}</title>`
          + `<rect x="${anchor.x - 10}" y="${anchor.y - 9}" width="20" height="18" rx="9" class="port"/>`
          + `<text x="${anchor.x}" y="${anchor.y + 3.5}" text-anchor="middle" style="fill:${color.surface};font:700 10px ui-monospace,monospace">${visibleItems.length}</text></g>`,
        );
        continue;
      }
      // Draw thin rectangular slivers over port dots only for expanded structured ports.
      const membersByParent = new Map<string, ExportTerminal[]>();
      const allMembersByParent = new Map<string, ExportTerminal[]>();
      for (const item of groupItems) {
        if (item.definition.member_of) {
          const pKey = `${owner}:${item.definition.member_of}`;
          const list = allMembersByParent.get(pKey) ?? [];
          list.push(item);
          allMembersByParent.set(pKey, list);
        }
      }
      for (const item of visibleItems) {
        if (item.definition.member_of) {
          const pKey = `${owner}:${item.definition.member_of}`;
          const list = membersByParent.get(pKey) ?? [];
          list.push(item);
          membersByParent.set(pKey, list);
        }
      }
      for (const item of visibleItems) {
        if (item.definition.struct_type && !collapsedStructPorts.has(item.key)) {
          const members = membersByParent.get(item.key) ?? [];
          const pts = [item, ...members].map((m) => terminalPoint(m));
          if (pts.length) {
            const bx = first.geometry;
            const minP = Math.min(...pts.map((p) => (side === "EAST" || side === "WEST" ? p.y : p.x))) - 9;
            const maxP = Math.max(...pts.map((p) => (side === "EAST" || side === "WEST" ? p.y : p.x))) + 9;
            const sliverThickness = 15;
            if (side === "WEST" || side === "EAST") {
              const rx = side === "WEST" ? bx.x - sliverThickness / 2 : bx.x + bx.width - sliverThickness / 2;
              chunks.push(`<rect x="${rx}" y="${minP}" width="${sliverThickness}" height="${maxP - minP}" rx="2" fill="${color.primary}" fill-opacity="0.14" stroke="${color.primary}" stroke-width="1.5"/>`);
            } else {
              const ry = side === "NORTH" ? bx.y - sliverThickness / 2 : bx.y + bx.height - sliverThickness / 2;
              chunks.push(`<rect x="${minP}" y="${ry}" width="${maxP - minP}" height="${sliverThickness}" rx="2" fill="${color.primary}" fill-opacity="0.14" stroke="${color.primary}" stroke-width="1.5"/>`);
            }
          }
        }
        const collapsedCount = item.definition.struct_type && collapsedStructPorts.has(item.key)
          ? (allMembersByParent.get(item.key)?.length ?? 0)
          : undefined;
        const markup = terminalMarkup(item, collapsedCount);
        chunks.push(isBoundary
          ? highlight(`boundary_terminal:${item.key.slice("boundary:".length)}`, markup)
          : markup);
      }
    }
    return chunks.join("");
  })();
  const cycleEdgeMarkup = [
    ...(cycleEdges.length
      ? [`<text x="${minX + 8}" y="${minY + 31}" class="stage-label">${escapeXml(stageLabel(timing, 0).toUpperCase())}</text>`]
      : []),
    ...cycleEdges.map((edge, index) => [
      `<line x1="${edge.x}" y1="${minY}" x2="${edge.x}" y2="${minY + height}" class="cycle-edge${edge.locked ? " cycle-edge--locked" : ""}"/>`,
      `<text x="${edge.x + 6}" y="${minY + 16}" class="cycle-edge-label">${escapeXml(edge.label ?? `CYCLE EDGE ${index + 1}`)}</text>`,
      `<text x="${edge.x + 6}" y="${minY + 31}" class="stage-label">${escapeXml(stageLabel(timing, index + 1).toUpperCase())}</text>`,
    ].join("")),
  ].join("");
  const paths = options.showTimingOverlay === false ? [] : analyzeCircuitTiming(document, boundaryGeometry).paths;
  const pathLabels = new Map(timingNetLabels(paths).map(label => [label.netId, label]));
  const latencyMarkup = nets.flatMap((net) => {
    const label = pathLabels.get(net.id);
    if (!label) return [];
    const points = document.layout.net_routes[net.id]?.vertices.map((vertex) => vertex.point)
      ?? net.endpoints.flatMap((endpoint) => terminalPoints.get(endpointTerminalKey(endpoint)) ?? []);
    if (!points.length) return [];
    const x = points.reduce((sum, point) => sum + point.x, 0) / points.length;
    const y = Math.min(...points.map((point) => point.y)) - 9;
    const labelWidth = Math.max(50, label.text.length * 6 + 12);
    return [`<g class="latency-label latency-label--${label.status}"><title>${escapeXml(label.detail)}</title><rect x="${x - labelWidth / 2}" y="${y - 11}" width="${labelWidth}" height="16" rx="4"/><text x="${x}" y="${y}" text-anchor="middle">${escapeXml(label.text)}</text></g>`];
  }).join("");
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(width)}" height="${Math.ceil(height)}" viewBox="${minX} ${minY} ${width} ${height}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${escapeXml(document.label)}">`,
    `<defs><pattern id="canvas-grid" width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="${color.grid}"/></pattern><filter id="component-shadow" x="-20%" y="-20%" width="140%" height="160%"><feDropShadow dx="0" dy="1" stdDeviation="1.5" flood-color="${color.chrome}" flood-opacity="0.08"/></filter></defs>`,
    `<style>.design-frame-border{fill:none;stroke:${color.border_strong};stroke-width:1.5}.design-frame-header{fill:${color.surface};stroke:${color.border_strong};stroke-width:1}.canvas-background{fill:${color.canvas}}.component{fill:${color.surface};stroke:${color.border_strong};stroke-width:1.5;filter:url(#component-shadow)}.component-eyebrow,.design-frame-description{fill:${color.text_muted};font:11px ui-monospace,SFMono-Regular,Consolas,monospace}.component-label{fill:${color.text};font:600 16px Inter,system-ui,sans-serif}.component-symbol{fill:${color.primary};font:12px ui-monospace,monospace}.net{fill:none;stroke:${color.net};stroke-width:1.8}.net--locked{stroke:${color.net};stroke-width:2;stroke-dasharray:7 3}.junction{fill:${color.net}}.port{fill:${color.primary};stroke:${color.surface};stroke-width:2}.port-label{fill:${color.text_muted};font:10px ui-monospace,monospace}.boundary-port-label{font-size:11px}.cycle-edge{stroke:${color.net};stroke-width:2;stroke-dasharray:8 7}.cycle-edge--locked{stroke:${color.net};stroke-width:2.5}.cycle-edge-label{fill:${color.net};font:600 10px Inter,system-ui,sans-serif}.stage-label{fill:${color.text_muted};font:600 10px Inter,system-ui,sans-serif}.latency-label rect{fill:${color.surface};stroke:${color.border_strong}}.latency-label text{fill:${color.text};font:600 10px Inter,system-ui,sans-serif}.latency-label--cdc rect,.latency-label--backward rect,.latency-label--unavailable rect{fill:${color.warning_surface};stroke:${color.warning}}.latency-label--cdc text,.latency-label--backward text,.latency-label--unavailable text{fill:${color.warning}}</style>`,
    options.elementChanges?.size ? `<style>
      [data-circuit-change="added"]{--change:#12815c}
      [data-circuit-change="removed"]{--change:#cd4758}
      [data-circuit-change="changed"]{--change:#b76b13}
      [data-circuit-change] :is(.component,.net,.port){stroke:var(--change);stroke-width:2.8}
      [data-circuit-change] :is(.junction,.port){fill:var(--change)}
    </style>` : "",
    `<rect x="${minX}" y="${minY}" width="${width}" height="${height}" class="canvas-background"/>`,
    `<rect x="${minX}" y="${minY}" width="${width}" height="${height}" fill="url(#canvas-grid)"/>`,
    `${frameMarkup}<g class="cycle-edges">${cycleEdgeMarkup}</g><g class="nets">${netMarkup}</g><g class="instances">${instanceMarkup}${boundaryMarkup}</g><g class="ports">${portMarkup}</g><g class="latencies">${latencyMarkup}</g>`,
    "</svg>",
  ].join("");
}

export function exportCircuitJson(document: CircuitDocument): string {
  return `${JSON.stringify(document, null, 2)}\n`;
}

/** Browser PNG derivation from the exact SVG export. */
export async function renderCircuitPng(document: CircuitDocument, options: SvgExportOptions = {}): Promise<Blob> {
  if (typeof globalThis.document === "undefined" || typeof Image === "undefined") {
    throw new Error("PNG rasterization requires a browser canvas implementation.");
  }
  const svg = renderCircuitSvg(document, options);
  const image = new Image();
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("Unable to decode generated SVG."));
      image.src = url;
    });
    const canvas = globalThis.document.createElement("canvas");
    canvas.width = Math.max(1, image.naturalWidth);
    canvas.height = Math.max(1, image.naturalHeight);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Unable to create a PNG drawing context.");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Unable to encode PNG.")), "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
}
