import {
  projectDocument,
  renderCircuitSvg,
  type CircuitDiff,
  type CircuitDocument,
  type SvgElementChange,
} from "@spec2gds/circuit-core";
import { layoutCircuitGraph, materializeCircuitLayout } from "./index";

export async function renderCircuitProposalSvg(
  document: CircuitDocument,
  diff: Partial<CircuitDiff>,
  side: "before" | "after",
): Promise<string> {
  const changes = new Map<string, SvgElementChange>();
  for (const item of diff.changed ?? []) changes.set(`${item.kind}:${item.id}`, "changed");
  for (const id of diff.connections_changed ?? []) changes.set(`net:${id}`, "changed");
  const change = side === "before" ? "removed" : "added";
  for (const item of diff[change] ?? []) changes.set(`${item.kind}:${item.id}`, change);
  const layout = await layoutCircuitGraph(projectDocument(document), { preserveNodeGeometry: "all" });
  return renderCircuitSvg(materializeCircuitLayout(document, layout), {
    boundaryGeometry: layout.boundary_geometry,
    containerGeometry: layout.container_geometry,
    elementChanges: changes,
  });
}
