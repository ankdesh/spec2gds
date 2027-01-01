import { endpointTerminalKey, terminalBitWidth } from "./model";
import type { CircuitDocument, CircuitNet, ConvertBoundaryPortOperation, NamedWireRange } from "./types.generated";

export function namedWireRangeIssue(ranges: NamedWireRange[], width: number): string | undefined {
  const names = new Set<string>();
  const ordered = ranges.slice().sort((a, b) => a.lsb - b.lsb);
  let end = 0;
  for (const range of ordered) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(range.name)) return "Enter a valid ID for each range.";
    if (names.has(range.name)) return "Use a different ID for each range.";
    if (!Number.isSafeInteger(range.lsb) || !Number.isSafeInteger(range.width) || range.lsb < 0 || range.width < 1
      || range.lsb + range.width > width) return `${range.name} must fit within the port width.`;
    if (range.lsb < end) return `${range.name} overlaps another range.`;
    names.add(range.name);
    end = range.lsb + range.width;
  }
}

/** Convert on a disposable candidate so the operation engine can validate the full result. */
export function convertBoundaryPort(document: CircuitDocument, operation: ConvertBoundaryPortOperation): void {
  const { terminal_id, type_id, ranges } = operation;
  const port = document.design.boundary_terminals.find(item => item.id === terminal_id);
  const width = terminalBitWidth(port?.width);
  if (!port || !width || port.struct_type || port.member_of || port.category === "interface" || port.wire_range
    || port.direction === "inout") throw new Error("Choose an input or output Design port with a known, zero-based wire width.");
  const issue = namedWireRangeIssue(ranges, width);
  if (issue) throw new Error(issue);
  if (ranges.length < 2 || ranges.reduce((total, range) => total + range.width, 0) !== width) {
    throw new Error("Structured members must cover the original port width exactly.");
  }
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(type_id) || Object.hasOwn(document.struct_types ?? {}, type_id)) {
    throw new Error("Choose a new packed struct type ID.");
  }
  const ordered = ranges.slice().sort((a, b) => b.lsb - a.lsb);
  const usedIds = new Set(document.design.boundary_terminals.map(item => item.id));
  const members = ordered.map(range => {
    const base = `${port.id}_${range.name.toLowerCase()}`;
    let id = base;
    let suffix = 2;
    while (usedIds.has(id)) id = `${base}_${suffix++}`;
    usedIds.add(id);
    return { id, label: `${port.label}.${range.name}`, width: range.width, direction: port.direction, category: "port" as const, member_of: port.id };
  });
  const portKey = `boundary:${port.id}`;
  for (const net of document.design.nets) {
    if (!net.endpoints.some(endpoint => endpointTerminalKey(endpoint) === portKey)) continue;
    const route = document.layout.net_routes[net.id];
    if (route?.segments.some(item => item.locked) || route?.vertices.some(item => item.locked)) {
      throw new Error(`Unlock the route for ${net.label} before conversion.`);
    }
    net.endpoints = net.endpoints.map(endpoint => {
      if (endpointTerminalKey(endpoint) !== portKey) return endpoint;
      const slice = endpoint.slice;
      const member = slice && members[ordered.findIndex(range => range.lsb === slice.lsb && range.width === slice.width)];
      if (!member) throw new Error(`Connection ${net.label} must match one complete member before conversion.`);
      return { kind: "boundary", terminal_id: member.id };
    }) as CircuitNet["endpoints"];
    delete document.layout.net_routes[net.id];
  }
  document.struct_types = { ...document.struct_types, [type_id]: {
    name: type_id, parameters: [], members: ordered.map(range => ({
      name: range.name, description: "", range: range.width === 1 ? "" : `${range.width - 1}:0`,
    })),
  } };
  port.struct_type = type_id;
  port.struct_bindings = {};
  port.struct_members = ordered.map(range => ({
    name: range.name, left: range.width === 1 ? null : range.width - 1, right: range.width === 1 ? null : 0,
  }));
  document.design.boundary_terminals.splice(document.design.boundary_terminals.indexOf(port) + 1, 0, ...members);
  if (document.layout.named_wire_ranges) delete document.layout.named_wire_ranges[portKey];
}
