import { describe, expect, test } from "vitest";
import {
  fixtures,
  projectDocument,
  setAllRouteLocks,
  simpleDocumentFixture,
  validateNetRoute,
  type CircuitPlacementAlgorithm,
  type CircuitRoutingAlgorithm,
} from "@spec2gds/circuit-core";
import {
  defaultLayoutRegistry,
  layoutCircuitDocument,
  layoutCircuitGraph,
  measureLayoutQuality,
  routeIntersectsGeometry,
} from "../src/index";

const BUILTIN_PLACERS: CircuitPlacementAlgorithm[] = ["bfs-rank", "sugiyama-fast"];
const BUILTIN_ROUTERS: CircuitRoutingAlgorithm[] = ["astar-grid", "astar-ripup", "visibility-graph"];

function crossoverDagDocument() {
  const doc = simpleDocumentFixture();
  const ids = ["src_a", "src_b", "src_c", "dst_a", "dst_b", "dst_c"];
  const edges: Array<[string, string]> = [
    ["src_a", "dst_c"],
    ["src_b", "dst_b"],
    ["src_c", "dst_a"],
    ["src_a", "dst_b"],
    ["src_c", "dst_c"],
  ];
  doc.components = ids.map((id) => ({
    id,
    label: id,
    origin: "local" as const,
    editable: true,
    parameters: [],
    appearance: { renderer_key: "generic", properties: {} },
    terminals: edges.flatMap(([s, t], i) => (
      s === id
        ? [{ id: `o${i}`, label: `o${i}`, direction: "output" as const, width: 1, category: "port" as const }]
        : t === id
          ? [{ id: `i${i}`, label: `i${i}`, direction: "input" as const, width: 1, category: "port" as const }]
          : []
    )),
  }));
  doc.design.instances = ids.map((id) => ({ id, label: id, component_id: id, parameter_values: {} }));
  doc.design.boundary_terminals = [];
  doc.design.nets = edges.map(([s, t], i) => ({
    id: `n${i}`,
    label: `n${i}`,
    endpoints: [
      { kind: "instance" as const, instance_id: s, terminal_id: `o${i}` },
      { kind: "instance" as const, instance_id: t, terminal_id: `i${i}` },
    ],
  }));
  doc.layout.instance_geometry = {};
  doc.layout.net_routes = {};
  doc.layout.terminal_placements = {};
  return doc;
}

describe("pluggable layout registry, algorithms, and quality metrics", () => {
  test("registry fails explicitly on optional uninstalled Phase 3 engines", () => {
    expect(() => defaultLayoutRegistry.getPlacer("elk-layered")).toThrow(/not installed/i);
    expect(() => defaultLayoutRegistry.getRouter("elk-orthogonal")).toThrow(/not installed/i);
    expect(() => defaultLayoutRegistry.getRouter("libavoid-wasm")).toThrow(/not installed/i);
  });

  test("registry lists built-in and optional Phase 3 descriptors accurately", () => {
    expect(defaultLayoutRegistry.listPlacers().map((item) => [item.id, item.availability])).toEqual([
      ["bfs-rank", "builtin"],
      ["sugiyama-fast", "builtin"],
      ["elk-layered", "optional-worker"],
    ]);
    expect(defaultLayoutRegistry.listRouters().map((item) => [item.id, item.availability])).toEqual([
      ["astar-grid", "builtin"],
      ["astar-ripup", "builtin"],
      ["visibility-graph", "builtin"],
      ["elk-orthogonal", "optional-worker"],
      ["libavoid-wasm", "optional-worker"],
    ]);
  });

  for (const placer of BUILTIN_PLACERS) {
    for (const router of BUILTIN_ROUTERS) {
      test(`${placer} + ${router} satisfies invariants across core fixtures`, async () => {
        for (const [name, build] of Object.entries(fixtures)) {
          if (name === "large") continue;
          const graph = build();
          const result = await layoutCircuitGraph(graph, {
            placementAlgorithm: placer,
            routingAlgorithm: router,
            preserveNodeGeometry: "none",
          });
          const metrics = measureLayoutQuality(graph, result);
          expect(metrics.obstacle_violations, `${name} (${placer}+${router}) obstacle violations`).toBe(0);
          expect(metrics.unrouted_count, `${name} (${placer}+${router}) unrouted nets`).toBe(0);

          const geometries = Object.values(result.layout.node_geometry);
          for (let i = 0; i < geometries.length; i += 1) {
            for (let j = i + 1; j < geometries.length; j += 1) {
              const a = geometries[i];
              const b = geometries[j];
              const overlap = a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
              expect(overlap, `${name} (${placer}+${router}) node overlap`).toBe(false);
            }
          }
          for (const net of graph.nets) {
            const route = result.layout.net_routes[net.id];
            expect(validateNetRoute(graph, net.id, route), `${name} (${placer}+${router}) net ${net.id}`).toEqual([]);
            for (const box of geometries) {
              expect(routeIntersectsGeometry(route, box)).toBe(false);
            }
          }

          // Repeatability check (ignoring elapsed_ms).
          const repeat = await layoutCircuitGraph(graph, {
            placementAlgorithm: placer,
            routingAlgorithm: router,
            preserveNodeGeometry: "none",
          });
          expect(repeat.layout).toEqual(result.layout);
        }
      });
    }
  }

  test("preserves pinned nodes, locked routes, and locked timing cycle edges across all built-in pairs", async () => {
    for (const placer of BUILTIN_PLACERS) {
      for (const router of BUILTIN_ROUTERS) {
        const doc = simpleDocumentFixture();
        doc.layout.instance_geometry = {
          producer_0: { x: 80, y: 80, width: 180, height: 100, pinned: true },
          consumer_0: { x: 520, y: 120, width: 180, height: 100, pinned: false },
        };
        doc.timing = {
          schema_version: 1,
          clock_domains: [{ id: "default", label: "clk" }],
          cycle_edges: [{ id: "edge", x: 340, locked: true }],
          subject_domain_overrides: {},
        };
        const initial = await layoutCircuitDocument(doc, {
          placementAlgorithm: placer,
          routingAlgorithm: router,
          preserveNodeGeometry: "pinned",
        });
        initial.document.layout.net_routes.data = setAllRouteLocks(initial.document.layout.net_routes.data, true);
        const arranged = await layoutCircuitDocument(initial.document, {
          placementAlgorithm: placer,
          routingAlgorithm: router,
          preserveNodeGeometry: "pinned",
        });
        expect(arranged.document.layout.instance_geometry.producer_0).toEqual(doc.layout.instance_geometry.producer_0);
        expect(arranged.document.timing!.cycle_edges).toEqual(doc.timing.cycle_edges);
        for (const segment of initial.document.layout.net_routes.data.segments) {
          expect(arranged.document.layout.net_routes.data.segments.find((item) => item.id === segment.id)?.locked).toBe(true);
        }
      }
    }
  });

  test("sugiyama-fast + astar-ripup achieves fewer or equal crossings than bfs-rank + astar-grid on crossover DAG", async () => {
    const graph = projectDocument(crossoverDagDocument(), "layout");
    const baseline = await layoutCircuitGraph(graph, {
      placementAlgorithm: "bfs-rank",
      routingAlgorithm: "astar-grid",
      preserveNodeGeometry: "none",
    });
    const improved = await layoutCircuitGraph(graph, {
      placementAlgorithm: "sugiyama-fast",
      routingAlgorithm: "astar-ripup",
      preserveNodeGeometry: "none",
      routingQuality: "best",
      crossingAvoidance: "strict",
    });
    const baselineMetrics = measureLayoutQuality(graph, baseline);
    const improvedMetrics = measureLayoutQuality(graph, improved);
    expect(improvedMetrics.obstacle_violations).toBe(0);
    expect(improvedMetrics.unrouted_count).toBe(0);
    expect(improvedMetrics.crossings).toBeLessThanOrEqual(baselineMetrics.crossings);
  });

  test("visibility-graph handles wide sparse node coordinates quickly with zero violations", async () => {
    const graph = fixtures.simple();
    graph.layout = {
      direction: "RIGHT",
      terminal_placements: {},
      net_routes: {},
      node_geometry: {
        producer_0: { x: 80, y: 80, width: 180, height: 100, pinned: true },
        consumer_0: { x: 4080, y: 2080, width: 180, height: 100, pinned: true },
      },
    };
    const result = await layoutCircuitGraph(graph, {
      routingAlgorithm: "visibility-graph",
      preserveNodeGeometry: "all",
    });
    const metrics = measureLayoutQuality(graph, result);
    expect(metrics.obstacle_violations).toBe(0);
    expect(metrics.unrouted_count).toBe(0);
    expect(metrics.elapsed_ms).toBeLessThan(1000);
  });

  test("handles 200-node large fixture with visibility-graph and sugiyama-fast", async () => {
    const graph = fixtures.large();
    const result = await layoutCircuitGraph(graph, {
      placementAlgorithm: "sugiyama-fast",
      routingAlgorithm: "visibility-graph",
      preserveNodeGeometry: "none",
      routingQuality: "fast",
    });
    const metrics = measureLayoutQuality(graph, result);
    expect(Object.keys(result.layout.node_geometry)).toHaveLength(200);
    expect(metrics.unrouted_count).toBe(0);
    expect(metrics.obstacle_violations).toBe(0);
  }, 20_000);

  test("neighbor-aware incremental placer positions new Instances near connected peers", () => {
    const doc = simpleDocumentFixture();
    doc.layout.instance_geometry = {
      producer_0: { x: 80, y: 400, width: 180, height: 100, pinned: true },
    };
    const placer = defaultLayoutRegistry.getIncrementalPlacer("neighbor-aware");
    const candidate = placer.placeNew({
      document: doc,
      peerInstanceIds: ["producer_0"],
    });
    expect(candidate.x).toBeGreaterThanOrEqual(260);
    expect(Math.abs(candidate.y - 400)).toBeLessThanOrEqual(40);
    expect(candidate.pinned).toBe(false);
  });
});
