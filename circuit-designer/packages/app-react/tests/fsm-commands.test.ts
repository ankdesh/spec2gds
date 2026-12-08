import { expect, it } from "vitest";
import type { FsmGraph } from "@spec2gds/circuit-core";
import { buildCircuitContextMenu } from "../src/context-actions";
import { fsmCommandEnabled, fsmCommandSelection } from "../src/fsm-commands";
import { circuitActionDefinitions } from "../src/action-bindings";

const graph: FsmGraph = {
  version: 1, clock: "", reset: "", reset_mode: "sync", reset_active: 0, reset_state: "idle", defaults: {},
  states: { idle: { name: "Idle", transitions: [
    { id: "first", target: "idle", guard: { kind: "compare", port: "req", op: "==", value: "1" }, outputs: {} },
    { id: "fallback", target: "idle", guard: null, outputs: {} },
  ] } },
};

it("routes context actions through the same command definitions and selection", () => {
  const target = { kind: "fsm-transition", stateId: "idle", transitionId: "first" } as const;
  const entries = buildCircuitContextMenu({ target, inspectorOpen: true, fsmMode: true });
  const commands = entries.flatMap(entry => entry.kind === "action" ? [entry.commandId] : []);
  expect(commands).toContain("delete-selection");
  expect(commands).toContain("raise-fsm-priority");
  expect(commands.every(command => circuitActionDefinitions.some(definition => definition.id === command))).toBe(true);
  expect(fsmCommandSelection(target, { stateId: "other" })).toEqual({ stateId: "idle", transitionId: "first" });
});

it("keeps viewing actions available and guards edits and Else priority", () => {
  const selection = { stateId: "idle", transitionId: "first" };
  expect(fsmCommandEnabled("fit-circuit", graph, selection, false, true)).toBe(true);
  expect(fsmCommandEnabled("add-fsm-state", graph, selection, false, true)).toBe(false);
  expect(fsmCommandEnabled("delete-selection", graph, selection, true, true)).toBe(true);
  expect(fsmCommandEnabled("lower-fsm-priority", graph, selection, true, true)).toBe(false);
  expect(fsmCommandEnabled("remove-fsm", graph, selection, true, false)).toBe(false);
});

it("shares the port action and canvas controls with circuit topology", () => {
  for (const fsmMode of [false, true]) {
    const entries = buildCircuitContextMenu({ target: { kind: "canvas" }, inspectorOpen: true, fsmMode });
    expect(entries).toContainEqual({ kind: "action", commandId: "add-boundary-port", label: "Add port…" });
    expect(entries).toContainEqual(expect.objectContaining({ commandId: "toggle-inspector", checked: true }));
  }
  expect(circuitActionDefinitions).toContainEqual(expect.objectContaining({ id: "add-boundary-port" }));
  expect(fsmCommandEnabled("fit-circuit", { ...graph, states: {} }, undefined, true, false)).toBe(true);
});
