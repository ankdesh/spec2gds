import { endpointTerminalKey, validateDocumentSemantics, type CircuitDocument } from "@spec2gds/circuit-core";
import { connectionDiagnosticMessage } from "./connection-input";

/** Keep the Inspector and creation dialog on the same width/range syntax. */
export function parseBoundaryPortWidth(value: string): number | string {
  const raw = value.trim();
  if (!raw) throw new Error("Enter a wire width or range.");
  if (/^[+-]?\d+(?:\.\d+)?$/.test(raw)) {
    const width = Number(raw);
    if (width === 0) throw new Error("Wire width must be a positive whole number. Use 1 for a scalar port.");
    if (!Number.isSafeInteger(width) || width < 1) throw new Error("Wire width must be a positive whole number.");
    return width;
  }
  if (raw.startsWith("[") && !raw.endsWith("]")) throw new Error("Close the wire range with a bracket.");
  return raw.startsWith("[") || !raw.includes(":") ? raw : `[${raw}]`;
}
export function portConnectionError(before: CircuitDocument, after: CircuitDocument, terminals: ReadonlySet<string>): string | undefined {
  const netIds = new Set(before.design.nets
    .filter(net => net.endpoints.some(endpoint => terminals.has(endpointTerminalKey(endpoint))))
    .map(net => net.id));
  if (!netIds.size) return undefined;
  const conflicts = (document: CircuitDocument) => validateDocumentSemantics(document).filter(issue =>
    issue.element_key && netIds.has(issue.element_key) && (issue.severity === "error"
      || ["width_mismatch", "multiple_net_sources", "net_without_source"].includes(issue.code)));
  const existing = conflicts(before);
  const issue = conflicts(after).find(issue => !existing.some(prior => prior.code === issue.code && prior.element_key === issue.element_key));
  const net = after.design.nets.find(item => item.id === issue?.element_key);
  return issue && net ? connectionDiagnosticMessage(after, issue, net.endpoints) : undefined;
}
