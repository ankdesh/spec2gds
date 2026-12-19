import { circuitEndpointLabel, circuitTerminalLabel, ConnectionValidationError, endpointTerminalKey, planConnection, terminalBitWidth, type CircuitDocument, type Diagnostic, type NetEndpoint } from "@spec2gds/circuit-core";

export interface ConnectionPort { id: string; label?: string; width?: number | string; direction?: string }

export function wholePortWidthIssue(source: ConnectionPort | undefined, target: ConnectionPort | undefined): string | undefined {
  const from = terminalBitWidth(source?.width);
  const to = terminalBitWidth(target?.width);
  if (from === undefined || to === undefined || from === to) return;
  const bits = (width: number) => `${width} ${width === 1 ? "bit" : "bits"}`;
  return `${source?.label ?? "Source"} and ${target?.label ?? "target"} have different widths (${bits(from)} → ${bits(to)}). Choose a matching port, or use Advanced to select bits.`;
}

export function connectionDiagnosticMessage(document: CircuitDocument, issue: Diagnostic, endpoints: NetEndpoint[]): string {
  const labels = endpoints.map(endpoint => circuitEndpointLabel(document, endpoint));
  const ports = new Intl.ListFormat("en", { type: "conjunction" }).format(labels);
  switch (issue.code) {
    case "multiple_net_sources": return `The connection between ${ports} has more than one driving port. Choose one driving port.`;
    case "net_without_source": return `The connection between ${ports} needs a driving port.`;
    case "width_mismatch": return `${ports} have different widths. Use matching widths or select matching bits.`;
    case "slice_requires_numeric_width": return `To select bits on ${ports}, use ports with known widths.`;
    case "slice_out_of_range": return `The bit selection for the connection between ${ports} exceeds a port width.`;
    case "terminal_slice_in_multiple_nets": return `A port or bit selection in the connection between ${ports} already belongs to another connection.`;
    case "unknown_endpoint": return `A port in the connection between ${ports} is no longer available.`;
    default: return `Review the ports and existing connections for ${ports}.`;
  }
}

export function connectionErrorMessage(document: CircuitDocument, error: unknown): string {
  if (!(error instanceof ConnectionValidationError)) return error instanceof Error ? error.message : String(error);
  return error.diagnostics.map(issue => {
    const affected = issue.element_key === error.net.id ? error.net
      : document.design.nets.find(net => net.id === issue.element_key);
    return connectionDiagnosticMessage(document, issue, affected?.endpoints ?? error.net.endpoints);
  }).join(" ");
}

/** Preview the same constraints used on commit. This never changes the document. */
export function connectionIssue(document: CircuitDocument | undefined, ports: ConnectionPort[], from: string, to: string,
  lsb: number, lsbB: number, width: number, existingNetId?: string): string | undefined {
  if (!document || !to || (existingNetId === undefined && !from)) return;
  if (existingNetId === "") return "Choose an existing net.";
  if (![lsb, lsbB, width].every(Number.isInteger) || Math.min(lsb, lsbB, width) < 0) return "Use whole numbers of zero or more for offsets and width.";
  if (!width && (lsb || lsbB)) return "Enter a positive width when selecting bits.";
  const a = ports.find(port => port.id === from);
  const b = ports.find(port => port.id === to);
  const first = document.design.nets.find(net => net.id === existingNetId)?.endpoints[0];
  const sourceWidth = existingNetId ? first?.slice?.width ?? terminalBitWidth(ports.find(port => first && endpointTerminalKey(first) === port.id)?.width) : terminalBitWidth(a?.width);
  const targetWidth = terminalBitWidth(b?.width);
  if (!width && sourceWidth !== undefined && targetWidth !== undefined && sourceWidth !== targetWidth) {
    const bits = (value: number) => `${value} ${value === 1 ? "bit" : "bits"}`;
    const sourceLabel = first ? circuitEndpointLabel(document, first) : circuitTerminalLabel(document, from);
    return `${sourceLabel} and ${circuitTerminalLabel(document, to)} have different widths (${bits(sourceWidth)} → ${bits(targetWidth)}). Choose a matching port, or use Advanced to select bits.`;
  }
  if (from === to && existingNetId === undefined) return "Choose two different ports.";
  const endpoint = (key: string, offset: number) => connectionEndpoint(key, offset, width, ports.find(port => port.id === key)?.width);
  try {
    let id = "connection_preview";
    while (document.design.nets.some(net => net.id === id)) id += "_";
    planConnection(document, existingNetId ? [endpoint(to, lsbB)] : [endpoint(from, lsb), endpoint(to, lsbB)], {
      operationId: "preview", netId: id, label: "Connection", existingNetId,
    });
  } catch (error) { return connectionErrorMessage(document, error); }
}

/** A complete numeric selection is a whole terminal, independent of its HDL shape. */
export function connectionEndpoint(key: string, lsb: number, width: number, terminalWidth?: number | string): NetEndpoint {
  const whole = lsb === 0 && width === terminalBitWidth(terminalWidth);
  const slice = width > 0 && !whole ? { slice: { lsb, width } } : {};
  if (key.startsWith("boundary:")) return { kind: "boundary", terminal_id: key.slice(9), ...slice };
  const separator = key.indexOf(":");
  return { kind: "instance", instance_id: key.slice(0, separator), terminal_id: key.slice(separator + 1), ...slice };
}

export function connectionSelectionLabel(label: string, terminalWidth: number | string | undefined, lsb: number, width: number): string {
  if (width === 0 || (lsb === 0 && terminalBitWidth(terminalWidth) === width)) return label;
  return width === 1 ? `${label}[${lsb}]` : `${label}[${lsb + width - 1}:${lsb}]`;
}
