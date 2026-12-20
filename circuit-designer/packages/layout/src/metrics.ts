import type { CircuitGraphView as CircuitGraphSnapshot } from "@spec2gds/circuit-core";
import type { LayoutResult } from "./index";
import type { LayoutQualityMetrics } from "./interfaces";
import { countRouteCrossings, segmentIntersectsGeometry } from "./routers/route-helpers";

/** Compute deterministic geometric quality metrics for benchmarking layout algorithms. */
export function measureLayoutQuality(
  graph: CircuitGraphSnapshot,
  result: LayoutResult,
): LayoutQualityMetrics {
  const routes = result.layout.net_routes ?? {};
  const netIds = graph.nets.map((net) => net.id);
  const nodeBoxes = Object.values(result.layout.node_geometry ?? {});

  let crossings = 0;
  for (let i = 0; i < netIds.length; i += 1) {
    const first = routes[netIds[i]];
    if (!first) continue;
    for (let j = i + 1; j < netIds.length; j += 1) {
      const second = routes[netIds[j]];
      if (!second) continue;
      crossings += countRouteCrossings(first, second);
    }
  }

  let totalLength = 0;
  let bendCount = 0;
  let obstacleViolations = 0;
  let unroutedCount = 0;

  for (const net of graph.nets) {
    const route = routes[net.id];
    if (!route) {
      if (net.endpoints.length >= 2) unroutedCount += 1;
      continue;
    }
    const vertices = new Map(route.vertices.map((vertex) => [vertex.id, vertex.point]));
    bendCount += route.vertices.filter((vertex) => vertex.kind === "bend").length;
    for (const segment of route.segments) {
      const start = vertices.get(segment.from_vertex);
      const end = vertices.get(segment.to_vertex);
      if (!start || !end) continue;
      totalLength += Math.abs(end.x - start.x) + Math.abs(end.y - start.y);
      for (const box of nodeBoxes) {
        if (segmentIntersectsGeometry(start, end, box)) obstacleViolations += 1;
      }
    }
  }

  const container = result.container_geometry;
  return {
    elapsed_ms: result.elapsed_ms,
    crossings,
    total_length: totalLength,
    bend_count: bendCount,
    obstacle_violations: obstacleViolations,
    unrouted_count: unroutedCount,
    canvas_area: Math.max(0, container.width) * Math.max(0, container.height),
  };
}
