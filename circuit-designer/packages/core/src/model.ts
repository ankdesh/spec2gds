import { availableHumanName, cleanHumanName } from "./naming";
import type {
  CircuitDocument,
  CircuitLayout,
  CircuitNet,
  ComponentDefinition,
  Diagnostic,
  NetEndpoint,
  NetRoute,
  NodeGeometry,
  ParameterDefinition,
  ParameterValue,
  TerminalDefinition,
  TerminalPlacement,
} from "./types.generated";
import { validateCircuitTiming } from "./timing";

export interface CircuitDesignViewRef {
  id: string;
  label: string;
}

export interface CircuitComponentView {
  id: string;
  label: string;
  renderer_key: string;
}

export interface CircuitNodeView {
  id: string;
  label: string;
  component_id: string;
  component_vlnv?: string;
  terminal_ids: string[];
  display_name?: string;
  configuration_values: Record<string, string>;
}

export interface CircuitTerminalView {
  id: string;
  node_id?: string;
  label: string;
  kind: "interface" | "port" | "boundary_interface" | "boundary_port";
  direction?: "in" | "out" | "inout";
  width: number | string;
  wire_range?: string;
  role?: string;
  struct_type?: string;
  member_of?: string;
  struct_members?: Array<{ name: string; left: number | null; right: number | null }>;
}

export interface CircuitNetView {
  id: string;
  label: string;
  kind: "ad_hoc";
  endpoints: Array<{ terminal_id: string }>;
}

export interface DiagramLayoutView {
  direction: "RIGHT" | "DOWN";
  node_geometry: Record<string, NodeGeometry>;
  terminal_placements: Record<string, TerminalPlacement>;
  net_routes: Record<string, NetRoute>;
  collapsed_struct_ports?: string[];
}

/** Flattened, renderer-only projection. It is never persisted or used as the public protocol. */
export interface CircuitGraphView {
  protocol_version: "circuit-designer.v1";
  document_id: string;
  revision: string;
  design: CircuitDesignViewRef;
  components: CircuitComponentView[];
  nodes: CircuitNodeView[];
  terminals: CircuitTerminalView[];
  nets: CircuitNetView[];
  layout: DiagramLayoutView;
}

export const clone = <T>(value: T): T => structuredClone(value);

export function endpointTerminalKey(endpoint: NetEndpoint): string {
  return endpoint.kind === "instance"
    ? `${endpoint.instance_id}:${endpoint.terminal_id}`
    : `boundary:${endpoint.terminal_id}`;
}

export function endpointKey(endpoint: NetEndpoint): string {
  const terminal = endpointTerminalKey(endpoint);
  return endpoint.slice ? `${terminal}[${endpoint.slice.lsb}+${endpoint.slice.width}]` : terminal;
}

/** Resolve literal bounds for electrical checks while retaining the declared range. */
export function terminalBitWidth(width: number | string | undefined): number | undefined {
  if (typeof width !== "string") return width;
  const text = width.trim();
  const range = text.startsWith("[") && text.endsWith("]") ? text.slice(1, -1) : text;
  const bounds = /^\s*([+-]?\d[\d_]*)\s*:\s*([+-]?\d[\d_]*)\s*$/.exec(range);
  if (!bounds) return undefined;
  const left = Number(bounds[1].replaceAll("_", ""));
  const right = Number(bounds[2].replaceAll("_", ""));
  const bits = Math.abs(left - right) + 1;
  return Number.isSafeInteger(left) && Number.isSafeInteger(right) && Number.isSafeInteger(bits) ? bits : undefined;
}

export function emptyLayout(): CircuitLayout {
  return {
    grid_size: 20,
    direction: "RIGHT",
    instance_geometry: {},
    terminal_placements: {},
    net_routes: {},
    label_geometry: {},
  };
}

/** Create a valid empty document without coupling product code to test fixtures. */
export function createEmptyCircuitDocument(documentId: string, label = "Untitled circuit"): CircuitDocument {
  return {
    protocol_version: "circuit-designer.v1",
    document_id: documentId,
    label,
    components: [],
    design: {
      id: "top",
      label,
      boundary_terminals: [],
      instances: [],
      nets: [],
    },
    layout: emptyLayout(),
  };
}

export function terminalDefaultPlacement(direction: TerminalDefinition["direction"], order: number): TerminalPlacement {
  const side = direction === "input" ? "WEST" : direction === "output" ? "EAST" : "SOUTH";
  return { side, order, locked: false };
}

export function projectDocument(document: CircuitDocument, revision = "draft"): CircuitGraphView {
  const components = new Map(document.components.map((component) => [component.id, component]));
  const terminals: CircuitTerminalView[] = [];
  const nodes: CircuitNodeView[] = [];
  for (const instance of document.design.instances) {
    const component = components.get(instance.component_id);
    if (!component) continue;
    const terminalIds = component.terminals.map((terminal) => `${instance.id}:${terminal.id}`);
    nodes.push({
      id: instance.id,
      label: instance.label,
      component_id: component.id,
      component_vlnv: component.appearance.renderer_key,
      terminal_ids: terminalIds,
      configuration_values: Object.fromEntries(
        Object.entries(instance.parameter_values).map(([key, value]) => [key, String(value)]),
      ),
    });
    terminals.push(...component.terminals.map((terminal) => ({
      id: `${instance.id}:${terminal.id}`,
      node_id: instance.id,
      label: terminal.label,
      kind: terminal.category === "interface" ? "interface" as const : "port" as const,
      direction: terminal.direction === "input" ? "in" as const
        : terminal.direction === "output" ? "out" as const
          : "inout" as const,
      width: terminal.width,
      ...(terminal.wire_range ? { wire_range: terminal.wire_range } : {}),
      ...(terminal.struct_type ? { struct_type: terminal.struct_type } : {}),
      ...(terminal.member_of ? { member_of: `${instance.id}:${terminal.member_of}` } : {}),
      ...(terminal.struct_members ? { struct_members: terminal.struct_members } : {}),
    })));
  }
  terminals.push(...document.design.boundary_terminals.map((terminal) => ({
    id: `boundary:${terminal.id}`,
    label: terminal.label,
    kind: terminal.category === "interface" ? "boundary_interface" as const : "boundary_port" as const,
    direction: terminal.direction === "input" ? "in" as const
      : terminal.direction === "output" ? "out" as const
        : "inout" as const,
    width: terminal.width,
    ...(terminal.wire_range ? { wire_range: terminal.wire_range } : {}),
    ...(terminal.struct_type ? { struct_type: terminal.struct_type } : {}),
    ...(terminal.member_of ? { member_of: `boundary:${terminal.member_of}` } : {}),
    ...(terminal.struct_members ? { struct_members: terminal.struct_members } : {}),
  })));
  return {
    protocol_version: "circuit-designer.v1",
    document_id: document.document_id,
    revision,
    design: { id: document.design.id, label: document.design.label },
    components: document.components.map((component) => ({
      id: component.id,
      label: component.label,
      renderer_key: component.appearance.renderer_key,
    })),
    nodes,
    terminals,
    nets: document.design.nets.map((net) => ({
      id: net.id,
      label: net.label,
      kind: "ad_hoc",
      endpoints: [...new Set(net.endpoints.map(endpointTerminalKey))].map((terminal_id) => ({ terminal_id })),
    })),
    layout: {
      direction: document.layout.direction,
      node_geometry: clone(document.layout.instance_geometry),
      terminal_placements: clone(document.layout.terminal_placements),
      net_routes: clone(document.layout.net_routes),
      ...(document.layout.collapsed_struct_ports?.length ? { collapsed_struct_ports: [...document.layout.collapsed_struct_ports] } : {}),
    },
  };
}

function duplicates(values: string[]): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) repeated.add(value);
    seen.add(value);
  }
  return [...repeated].sort();
}

function diagnostic(
  severity: Diagnostic["severity"],
  code: string,
  message: string,
  element_key?: string,
  path?: string,
): Diagnostic {
  return { severity, code, message, ...(element_key ? { element_key } : {}), ...(path ? { path } : {}) };
}

function parameterValid(definition: ParameterDefinition, value: ParameterValue): boolean {
  if (definition.type === "string") return typeof value === "string";
  if (definition.type === "boolean") return typeof value === "boolean";
  if (definition.type === "number") {
    return typeof value === "number"
      && (definition.minimum === undefined || value >= definition.minimum)
      && (definition.maximum === undefined || value <= definition.maximum);
  }
  return typeof value === "string" && definition.values.includes(value);
}

function terminalForEndpoint(
  document: CircuitDocument,
  endpoint: NetEndpoint,
): (TerminalDefinition & { key: string; parentKey?: string }) | undefined {
  if (endpoint.kind === "boundary") {
    const terminal = document.design.boundary_terminals.find((item) => item.id === endpoint.terminal_id);
    return terminal && { ...terminal, key: endpointTerminalKey(endpoint),
      parentKey: terminal.member_of ? endpointTerminalKey({ ...endpoint, terminal_id: terminal.member_of }) : undefined };
  }
  const instance = document.design.instances.find((item) => item.id === endpoint.instance_id);
  const component = document.components.find((item) => item.id === instance?.component_id);
  const terminal = component?.terminals.find((item) => item.id === endpoint.terminal_id);
  return terminal && { ...terminal, key: endpointTerminalKey(endpoint),
      parentKey: terminal.member_of ? endpointTerminalKey({ ...endpoint, terminal_id: terminal.member_of }) : undefined };
}

function rangesOverlap(
  first: { lsb: number; width: number },
  second: { lsb: number; width: number },
): boolean {
  return first.lsb < second.lsb + second.width && second.lsb < first.lsb + first.width;
}

export function validateDocumentSemantics(document: CircuitDocument): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const names: string[] = [];
  for (const component of document.components) {
    try {
      const name = cleanHumanName(component.label), suggestion = availableHumanName(name, names);
      if (name !== suggestion) diagnostics.push(diagnostic("error", "duplicate_component_name", `Component name “${name}” already exists. Use “${suggestion}” or another name.`, component.id));
      names.push(name);
    } catch (cause) { diagnostics.push(diagnostic("error", "invalid_name", String(cause), component.id)); }
  }
  const componentIds = new Set(document.components.map((component) => component.id));
  for (const id of duplicates(document.components.map((component) => component.id))) {
    diagnostics.push(diagnostic("error", "duplicate_component_id", `Component ID is duplicated: ${id}`, id));
  }
  for (const component of document.components) {
    if (component.origin !== "local" && component.editable) {
      diagnostics.push(diagnostic("error", "invalid_component_editability", `Only local components may be editable: ${component.id}`, component.id));
    }
    for (const id of duplicates(component.terminals.map((terminal) => terminal.id))) {
      diagnostics.push(diagnostic("error", "duplicate_terminal_id", `Terminal ID is duplicated in ${component.id}: ${id}`, `${component.id}:${id}`));
    }
    for (const id of duplicates(component.parameters.map((parameter) => parameter.id))) {
      diagnostics.push(diagnostic("error", "duplicate_parameter_id", `Parameter ID is duplicated in ${component.id}: ${id}`, `${component.id}:${id}`));
    }
    for (const parameter of component.parameters) {
      if (parameter.type === "enum" && !parameter.values.includes(parameter.default)) {
        diagnostics.push(diagnostic("error", "invalid_parameter_default", `Enum default is not an allowed value: ${component.id}.${parameter.id}`, component.id));
      }
    }
  }

  const instanceIds = new Set(document.design.instances.map((instance) => instance.id));
  for (const id of duplicates(document.design.instances.map((instance) => instance.id))) {
    diagnostics.push(diagnostic("error", "duplicate_instance_id", `Instance ID is duplicated: ${id}`, id));
  }
  for (const instance of document.design.instances) {
    const component = document.components.find((item) => item.id === instance.component_id);
    if (!component) {
      diagnostics.push(diagnostic("error", "unknown_component", `Instance ${instance.id} references unknown component ${instance.component_id}.`, instance.id));
      continue;
    }
    const parameters = new Map(component.parameters.map((parameter) => [parameter.id, parameter]));
    for (const [id, value] of Object.entries(instance.parameter_values)) {
      const definition = parameters.get(id);
      if (!definition) diagnostics.push(diagnostic("error", "unknown_parameter", `Unknown parameter ${component.id}.${id}.`, instance.id));
      else if (!parameterValid(definition, value)) diagnostics.push(diagnostic("error", "invalid_parameter_value", `Invalid value for ${component.id}.${id}.`, instance.id));
    }
  }

  for (const id of duplicates(document.design.boundary_terminals.map((terminal) => terminal.id))) {
    diagnostics.push(diagnostic("error", "duplicate_boundary_terminal_id", `Boundary terminal ID is duplicated: ${id}`, id));
  }
  for (const id of duplicates(document.design.nets.map((net) => net.id))) {
    diagnostics.push(diagnostic("error", "duplicate_net_id", `Net ID is duplicated: ${id}`, id));
  }

  const occupied = new Map<string, Array<{ netId: string; range?: { lsb: number; width: number } }>>();
  const structUsage = new Map<string, Array<{ member?: string; net: string }>>();
  for (const net of document.design.nets) {
    const signatures = new Set<string>();
    let usesStruct = false;
    if (net.endpoints.length < 2) {
      diagnostics.push(diagnostic("warning", "incomplete_net", `Net ${net.id} has fewer than two endpoints.`, net.id));
    }
    const widths: Array<number | string> = [];
    let sourceCount = 0;
    for (const [index, endpoint] of net.endpoints.entries()) {
      const terminal = terminalForEndpoint(document, endpoint);
      if (!terminal) {
        diagnostics.push(diagnostic("error", "unknown_endpoint", `Net ${net.id} endpoint ${endpointTerminalKey(endpoint)} does not exist.`, net.id, `/design/nets/${net.id}/endpoints/${index}`));
        continue;
      }
      const bitWidth = terminalBitWidth(terminal.width);
      signatures.add(terminal.struct_type ? JSON.stringify(terminal.struct_members?.map(member => [member.name, member.left, member.right]) ?? []) : "wire");
      if (terminal.struct_type || terminal.member_of) {
        usesStruct = true;
        if (endpoint.slice) {
          diagnostics.push(diagnostic("error", "struct_slice", `Connect the complete struct or member ${terminal.label}.`, net.id));
          continue;
        }
        const group = terminal.parentKey ?? terminal.key;
        const used = structUsage.get(group) ?? [];
        const member = terminal.parentKey ? terminal.id : undefined;
        const conflict = used.find(item => !item.member || !member || item.member === member);
        if (conflict) diagnostics.push(diagnostic("error", "struct_overlap", `${terminal.label} overlaps a connection on ${conflict.net}.`, net.id));
        used.push({ member, net: net.id });
        structUsage.set(group, used);
      }
      if (endpoint.slice && bitWidth === undefined) {
        diagnostics.push(diagnostic(
          "error",
          "slice_requires_numeric_width",
          `Endpoint slices require a resolved numeric width on ${terminal.key}.`,
          net.id,
        ));
        continue;
      }
      const range = endpoint.slice
        ?? (bitWidth === undefined ? undefined : { lsb: 0, width: bitWidth });
      if (range && bitWidth !== undefined && range.lsb + range.width > bitWidth) {
        diagnostics.push(diagnostic("error", "slice_out_of_range", `Endpoint slice exceeds terminal width on ${terminal.key}.`, net.id));
        continue;
      }
      const prior = occupied.get(terminal.key) ?? [];
      if (prior.some((item) =>
        item.netId !== net.id
        && (!item.range || !range || rangesOverlap(item.range, range)))) {
        diagnostics.push(diagnostic("error", "terminal_slice_in_multiple_nets", `Terminal slice ${endpointKey(endpoint)} belongs to more than one net.`, net.id));
      }
      prior.push({ netId: net.id, range });
      occupied.set(terminal.key, prior);
      widths.push(range?.width ?? terminal.width);
      const isSource = endpoint.kind === "instance"
        ? terminal.direction === "output" || terminal.direction === "inout"
        : terminal.direction === "input" || terminal.direction === "inout";
      if (isSource) sourceCount += 1;
    }
    if (signatures.size > 1) diagnostics.push(diagnostic("error", "struct_shape", `Net ${net.id} requires matching whole-struct member order and bounds.`, net.id));
    const widthKeys = new Set(widths.map((width) => `${typeof width}:${width}`));
    if (widthKeys.size > 1) {
      diagnostics.push(diagnostic(
        usesStruct ? "error" : "warning",
        widths.some((width) => typeof width === "string") ? "width_unresolved" : "width_mismatch",
        widths.some((width) => typeof width === "string")
          ? `Net ${net.id} connects endpoints whose symbolic widths cannot be proven compatible.`
          : `Net ${net.id} connects endpoint slices with different widths.`,
        net.id,
      ));
    }
    if (sourceCount === 0 && net.endpoints.length > 1) diagnostics.push(diagnostic(usesStruct ? "error" : "warning", "net_without_source", `Net ${net.id} has no output/source endpoint.`, net.id));
    if (sourceCount > 1) diagnostics.push(diagnostic(usesStruct ? "error" : "warning", "multiple_net_sources", `Net ${net.id} has more than one output/source endpoint.`, net.id));
  }

  for (const key of Object.keys(document.layout.instance_geometry)) {
    if (!instanceIds.has(key)) diagnostics.push(diagnostic("error", "unknown_layout_instance", `Layout references unknown instance ${key}.`, key));
  }
  const terminalKeys = new Set<string>(document.design.boundary_terminals.map((terminal) => `boundary:${terminal.id}`));
  for (const instance of document.design.instances) {
    const component = document.components.find((item) => item.id === instance.component_id);
    for (const terminal of component?.terminals ?? []) terminalKeys.add(`${instance.id}:${terminal.id}`);
  }
  for (const key of Object.keys(document.layout.terminal_placements)) {
    if (!terminalKeys.has(key)) {
      diagnostics.push(diagnostic("error", "unknown_layout_terminal", `Layout references unknown terminal ${key}.`, key));
    }
  }
  for (const key of document.layout.collapsed_struct_ports ?? []) {
    if (!terminalKeys.has(key)) {
      diagnostics.push(diagnostic("error", "unknown_layout_terminal", `Collapsed struct port references unknown terminal ${key}.`, key));
    }
  }
  const netIds = new Set(document.design.nets.map((net) => net.id));
  for (const key of Object.keys(document.layout.net_routes)) {
    if (!netIds.has(key)) diagnostics.push(diagnostic("error", "unknown_layout_net", `Layout references unknown net ${key}.`, key));
  }
  for (const net of document.design.nets) {
    const route = document.layout.net_routes[net.id];
    if (!route) continue;
    const vertices = new Map(route.vertices.map((vertex) => [vertex.id, vertex]));
    if (vertices.size !== route.vertices.length) {
      diagnostics.push(diagnostic("error", "duplicate_route_vertex", `Route for ${net.id} contains duplicate vertex IDs.`, net.id));
      continue;
    }
    const adjacency = new Map([...vertices.keys()].map((id) => [id, new Set<string>()]));
    const segmentKeys = new Set<string>();
    for (const segment of route.segments) {
      const start = vertices.get(segment.from_vertex);
      const end = vertices.get(segment.to_vertex);
      if (!start || !end) {
        diagnostics.push(diagnostic("error", "unknown_route_vertex", `Route for ${net.id} references an unknown vertex.`, net.id));
        continue;
      }
      const segmentKey = [start.id, end.id].sort().join("|");
      if (segmentKeys.has(segmentKey)) {
        diagnostics.push(diagnostic("error", "duplicate_route_segment", `Route for ${net.id} contains a duplicate segment.`, net.id));
      }
      segmentKeys.add(segmentKey);
      if (start.id === end.id || (start.point.x === end.point.x && start.point.y === end.point.y)) {
        diagnostics.push(diagnostic("error", "zero_length_route_segment", `Route for ${net.id} contains a zero-length segment.`, net.id));
      }
      if (start.point.x !== end.point.x && start.point.y !== end.point.y) {
        diagnostics.push(diagnostic("error", "diagonal_route_segment", `Route for ${net.id} contains a diagonal segment.`, net.id));
      }
      adjacency.get(start.id)?.add(end.id);
      adjacency.get(end.id)?.add(start.id);
    }
    if (route.vertices.length && route.segments.length !== route.vertices.length - 1) {
      diagnostics.push(diagnostic("error", "invalid_route_tree", `Route for ${net.id} is not a tree.`, net.id));
    }
    if (route.vertices.length) {
      const visited = new Set<string>();
      const pending = [route.vertices[0].id];
      while (pending.length) {
        const id = pending.pop()!;
        if (visited.has(id)) continue;
        visited.add(id);
        pending.push(...(adjacency.get(id) ?? []));
      }
      if (visited.size !== route.vertices.length) {
        diagnostics.push(diagnostic("error", "disconnected_route", `Route for ${net.id} is disconnected.`, net.id));
      }
    }
    const expected = [...new Set(net.endpoints.map(endpointTerminalKey))].sort();
    const actual = route.vertices
      .filter((vertex) => vertex.kind === "endpoint")
      .flatMap((vertex) => vertex.terminal_id ? [vertex.terminal_id] : [])
      .sort();
    if (expected.join("\0") !== actual.join("\0")) {
      diagnostics.push(diagnostic("error", "route_endpoint_mismatch", `Route endpoints do not match net ${net.id}.`, net.id));
    }
    for (const vertex of route.vertices) {
      const degree = adjacency.get(vertex.id)?.size ?? 0;
      if (vertex.kind === "endpoint" && degree !== 1) {
        diagnostics.push(diagnostic("error", "invalid_endpoint_degree", `Route endpoint ${vertex.id} must have degree one.`, net.id));
      } else if (vertex.kind === "bend" && degree !== 2) {
        diagnostics.push(diagnostic("error", "invalid_bend_degree", `Route bend ${vertex.id} must have degree two.`, net.id));
      } else if (vertex.kind === "junction" && degree < 3) {
        diagnostics.push(diagnostic("error", "invalid_junction_degree", `Route junction ${vertex.id} must have degree three or greater.`, net.id));
      }
    }
  }
  for (const instance of document.design.instances) {
    if (!componentIds.has(instance.component_id)) continue;
    if (!document.layout.instance_geometry[instance.id]) diagnostics.push(diagnostic("warning", "missing_instance_geometry", `Instance ${instance.id} needs automatic placement.`, instance.id));
  }
  diagnostics.push(...validateCircuitTiming(document));
  return diagnostics;
}

export function connectedInstanceIds(document: CircuitDocument, instanceId: string): string[] {
  const connected = new Set<string>();
  for (const net of document.design.nets) {
    if (!net.endpoints.some((endpoint) => endpoint.kind === "instance" && endpoint.instance_id === instanceId)) continue;
    for (const endpoint of net.endpoints) {
      if (endpoint.kind === "instance" && endpoint.instance_id !== instanceId) connected.add(endpoint.instance_id);
    }
  }
  return [...connected].sort();
}

export function componentById(document: CircuitDocument, componentId: string): ComponentDefinition | undefined {
  return document.components.find((component) => component.id === componentId);
}

export function netById(document: CircuitDocument, netId: string): CircuitNet | undefined {
  return document.design.nets.find((net) => net.id === netId);
}
