import { describe, expect, it } from "vitest";
import type { FsmGraph, FsmTransition } from "@spec2gds/circuit-core";
import { freeFsmPoint, fsmGeometry, placeFsmStates, routeFsmTransitions } from "../src/fsm";
import { drawFsmTransitions } from "../src/fsm-drawing";

const edge = (id: string, target: string): FsmTransition => ({ id, target, guard: null, outputs: {} });
const graph: FsmGraph = {
  version: 1, clock: "", reset: "", reset_mode: "sync", reset_active: 0, reset_state: "idle", defaults: {},
  states: {
    done: { name: "Done", transitions: [edge("return", "idle")] },
    isolated: { name: "Isolated", transitions: [] },
    idle: { name: "Idle", transitions: [edge("first", "busy"), edge("parallel", "busy"), edge("loop", "idle")] },
    busy: { name: "Busy", transitions: [edge("finish", "done")] },
  },
};

describe("FSM layout", () => {
  it("places by directed distance from reset, independently of state enumeration", () => {
    const result = placeFsmStates(graph);
    expect(result.idle.x).toBeLessThan(result.busy.x);
    expect(result.busy.x).toBeLessThan(result.done.x);
    expect(result.isolated.y).toBeGreaterThan(result.idle.y);
    const reversed = { ...graph, states: Object.fromEntries(Object.entries(graph.states).reverse()) };
    expect(placeFsmStates(reversed)).toEqual(result);
    const saved = { idle: { x: 49, y: 97 } };
    expect(placeFsmStates(graph, saved).idle).toEqual(saved.idle);
    expect(freeFsmPoint(saved, saved.idle).y).toBeGreaterThan(saved.idle.y + 72);
  });

  it("routes directed, separated parallel arrows and distinct self-loop anchors", () => {
    const geometry = fsmGeometry({ graph, points: { idle: { x: 49, y: 97 } } });
    const { paths, failures } = routeFsmTransitions(graph, geometry);
    expect(failures).toEqual([]);
    expect(paths.first[0]).not.toEqual(paths.parallel[0]);
    expect(paths.first.at(-1)).not.toEqual(paths.parallel.at(-1));
    expect(paths.loop[0]).not.toEqual(paths.loop.at(-1));
    expect(paths.loop.some(point => point.y < geometry.idle.y)).toBe(true);
    for (const path of Object.values(paths)) {
      expect(path.every((point, index) => !index || point.x === path[index - 1].x || point.y === path[index - 1].y)).toBe(true);
    }
  });

  it("reports a blocked transition and keeps other paths available", () => {
    const geometry = fsmGeometry({ graph, points: { idle: { x: 48, y: 96 }, busy: { x: 48, y: 96 } } });
    const { paths, failures } = routeFsmTransitions(graph, geometry);
    expect(failures).toContain("first");
    expect(paths.first).toBeUndefined();
  });
});

describe("FSM arc drawings", () => {
  it("uses circular arcs with distinct endpoints for parallel arrows and a self-loop", () => {
    const geometry = fsmGeometry({ graph, points: {} });
    const { drawings, failures } = drawFsmTransitions(graph, geometry);
    expect(failures).toEqual([]);
    for (const drawing of Object.values(drawings)) {
      const match = drawing.path.match(/ A ([\d.]+) ([\d.]+) /);
      expect(match?.[1]).toBeTruthy();
      expect(match?.[1]).toBe(match?.[2]);
      expect(drawing.path).not.toContain(" L ");
    }
    expect(drawings.first.extent[0]).not.toEqual(drawings.parallel.extent[0]);
    expect(drawings.first.label).not.toEqual(drawings.parallel.label);
    expect(drawings.loop.label.y).toBeLessThan(geometry.idle.y);
    expect(drawings.loop.extent[0]).not.toEqual(drawings.loop.extent[1]);
    for (const [edgeId, sourceId, targetId] of [["first", "idle", "busy"], ["loop", "idle", "idle"]]) {
      for (const [point, box] of [[drawings[edgeId].extent[0], geometry[sourceId]], [drawings[edgeId].extent[1], geometry[targetId]]] as const) {
        const radius = box.width / 2;
        expect(Math.hypot(point.x - box.x - radius, point.y - box.y - radius)).toBeCloseTo(radius);
      }
    }
  });

  it("takes a wider arc when a state blocks the usual path", () => {
    const points = { idle: { x: 48, y: 96 }, busy: { x: 352, y: 96 },
      isolated: { x: 200, y: 115 }, done: { x: 600, y: 96 } };
    const drawing = drawFsmTransitions(graph, fsmGeometry({ graph, points })).drawings.first;
    expect(drawing.path).toContain(" A ");
    expect(drawing.label.y).toBeGreaterThan(points.isolated.y + 112);
  });

  it("uses circular corners on the routed fallback when every direct arc is blocked", () => {
    const withObstacle = { ...graph, states: { ...graph.states, barrier: { name: "Barrier", transitions: [] } } };
    const points = { idle: { x: 48, y: 96 }, busy: { x: 352, y: 96 },
      isolated: { x: 200, y: 124 }, barrier: { x: 200, y: 244 }, done: { x: 600, y: 96 } };
    const { drawings, failures } = drawFsmTransitions(withObstacle, fsmGeometry({ graph: withObstacle, points }));
    expect(failures).toEqual([]);
    expect(drawings.first.path).toContain(" L ");
    expect(drawings.first.path).toContain(" A ");
  });
});
