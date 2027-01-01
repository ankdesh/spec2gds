import { planConnection } from "./connections";
import { applyOperations } from "./engine";
import { endpointTerminalKey, terminalBitWidth } from "./model";
import type { CircuitDocument, CircuitOperation, NetEndpoint } from "./types.generated";

type BusSlice = { lsb: number; width: number };

export type BusConnection =
  | { kind: "concatenate"; sources: NetEndpoint[]; target: NetEndpoint; destinationOffsets?: number[] }
  | { kind: "replicate"; source: NetEndpoint; copies: number; target: NetEndpoint }
  | { kind: "split"; source: NetEndpoint; targets: NetEndpoint[] };

export function busPortWidth(widthValue: number | string | undefined, declaredRange = widthValue): number | undefined {
  const width = terminalBitWidth(widthValue);
  if (!width || !Number.isSafeInteger(width)) return;
  if (typeof declaredRange !== "string" || /^\[?\s*\d[\d_]*\s*:\s*0\s*\]?$/.test(declaredRange.trim())) return width;
}

export function planBusConnection(document: CircuitDocument, request: BusConnection, operationId: string) {
  function selection(endpoint: NetEndpoint, source: boolean): BusSlice {
    const terminal = endpoint.kind === "boundary"
      ? document.design.boundary_terminals.find(item => item.id === endpoint.terminal_id)
      : document.components.find(item => item.id === document.design.instances.find(
        instance => instance.id === endpoint.instance_id,
      )?.component_id)?.terminals.find(item => item.id === endpoint.terminal_id);
    const width = busPortWidth(terminal?.width, terminal?.wire_range);
    if (!terminal || !width || terminal.struct_type || terminal.member_of || terminal.category === "interface") {
      throw new Error("Use scalar wires or zero-based buses with known widths.");
    }
    const direction = source === (endpoint.kind === "boundary") ? "input" : "output";
    if (terminal.direction !== direction) throw new Error("Choose a driving port for each source and a receiving port for each destination.");
    const bits = endpoint.slice ?? { lsb: 0, width };
    if (!Number.isSafeInteger(bits.lsb) || !Number.isSafeInteger(bits.width)
      || bits.lsb < 0 || bits.width < 1 || bits.lsb + bits.width > width) {
      throw new Error("The selected bit range must fit the port.");
    }
    return bits;
  }

  function allocateRanges(bus: BusSlice, widths: number[]): BusSlice[] {
    if (widths.reduce((sum, width) => sum + width, 0) !== bus.width) {
      throw new Error("The selected widths must cover the bus range exactly.");
    }
    let next = bus.lsb + bus.width;
    return widths.map(width => {
      next -= width;
      return { lsb: next, width };
    });
  }

  const mappings: { source: NetEndpoint; target: NetEndpoint }[] = [];
  if (request.kind === "split") {
    if (request.targets.length < 2) throw new Error("Choose at least two destinations.");
    const widths = request.targets.map(target => selection(target, false).width);
    const ranges = allocateRanges(selection(request.source, true), widths);
    request.targets.forEach((target, index) => {
      mappings.push({ source: { ...request.source, slice: ranges[index] }, target });
    });
  } else {
    const bus = selection(request.target, false);
    let sources: NetEndpoint[];
    if (request.kind === "replicate") {
      const width = selection(request.source, true).width;
      if (!Number.isSafeInteger(request.copies) || request.copies < 1) throw new Error("Enter a positive whole number of copies.");
      if (request.copies * width !== bus.width) throw new Error("The copies must fill the destination bus exactly.");
      sources = Array.from({ length: request.copies }, () => request.source);
    } else {
      if (request.sources.length < 2) throw new Error("Choose at least two sources.");
      sources = request.sources;
    }
    const widths = sources.map(source => selection(source, true).width);
    let ranges: BusSlice[];
    if (request.kind === "concatenate" && request.destinationOffsets) {
      if (request.destinationOffsets.length !== sources.length) throw new Error("Choose a destination offset for each source.");
      ranges = request.destinationOffsets.map((lsb, index) => {
        const width = widths[index];
        if (!Number.isSafeInteger(lsb) || lsb < bus.lsb || lsb + width > bus.lsb + bus.width) {
          throw new Error(`The range for source ${index + 1} must fit the destination.`);
        }
        return { lsb, width };
      });
      const ordered = ranges.slice().sort((a, b) => a.lsb - b.lsb);
      if (ordered.some((range, index) => index > 0 && ordered[index - 1].lsb + ordered[index - 1].width > range.lsb)) {
        throw new Error("Choose destination ranges that do not overlap.");
      }
    } else {
      ranges = allocateRanges(bus, widths);
    }
    sources.forEach((source, index) => {
      mappings.push({ source, target: { ...request.target, slice: ranges[index] } });
    });
  }

  const operations: CircuitOperation[] = [];
  let candidate = document;
  let suffix = 1;
  for (const { source, target } of mappings) {
    if (endpointTerminalKey(source) === endpointTerminalKey(target)) throw new Error("Choose different source and destination ports.");
    let netId: string;
    do { netId = `bus_net_${suffix++}`; } while (candidate.design.nets.some(net => net.id === netId || net.label === netId));
    const operation = planConnection(candidate, [source, target], {
      netId, label: netId, operationId: `${operationId}_${operations.length + 1}`,
    });
    if (!operation) continue;
    const result = applyOperations(candidate, [operation]);
    if (!result.candidate) throw new Error(result.diagnostics.map(item => item.message).join(" · "));
    candidate = result.candidate;
    operations.push(operation);
  }
  return { mappings, operations };
}
