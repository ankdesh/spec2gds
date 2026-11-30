import assert from "node:assert/strict";
import test from "node:test";
import { focusedToolValidationFailed, executionLimits, proposalExecutionDenial } from "../src/execution-policy.js";
import type { EventSystemSnapshot } from "@ankdesh/ankdesh-event-system";
const configured = { maxRounds: 8, maxRequests: 48, maxTokens: 500000, maxActiveMillis: 2700000, maxMembers: 3, maxConcurrency: 2, maxPending: 100, maxEvents: 100, maxPayloadBytes: 8192, maxDepth: 8 };
const state = (mode = "orchestrated", events: unknown[] = []): EventSystemSnapshot => ({ mode, status: "active", definition: { primary: "primary" }, events }) as EventSystemSnapshot;
const event = (id: string, type: string, causation: string | null = null) => ({ id, type, causation });
test("execution bounds require explicit known values and enforce product ceilings", () => {
  assert.equal(executionLimits("orchestrated", configured, 1200).maxOutputTokens, 1200);
  assert.throws(() => executionLimits("goal", configured, 1200), /ceiling/);
  assert.throws(() => executionLimits("orchestrated", { ...configured, maxRounds: 25 }, 1200), /ceiling/);
  assert.throws(() => executionLimits("orchestrated", { ...configured, maxPending: undefined }, 1200), /positive safe integer/);
  assert.throws(() => executionLimits("orchestrated", { ...configured, maxRequests: 1.5 }, 1200), /positive safe integer/);
  assert.throws(() => executionLimits("orchestrated", { ...configured, maxConcurrency: 4 }, 1200), /capacity/);
  assert.throws(() => executionLimits("orchestrated", { ...configured, unknown: 1 }, 1200), /Unknown/);
});
test("only an active primary can prepare owner proposals", () => {
  assert.equal(proposalExecutionDenial(state("goal"), "primary"), undefined);
  assert.match(proposalExecutionDenial(state("goal"), "analyst")!, /primary/);
  for (const status of ["paused", "stopped", "needs-resume", "exhausted"] as const) assert.match(proposalExecutionDenial({ ...state("goal"), status }, "primary")!, /resume/);
});
test("orchestration requires a causal reviewer result for the latest human request", () => {
  const first = [event("request-1", "user.requested"), event("analysis-1", "analysis.ready", "request-1"), event("review-1", "review.ready", "analysis-1")];
  assert.equal(proposalExecutionDenial(state("orchestrated", first), "primary"), undefined);
  assert.match(proposalExecutionDenial(state("orchestrated", [...first, event("request-2", "user.requested")]), "primary")!, /Wait/);
  assert.match(proposalExecutionDenial(state(), "primary")!, /recorded user request/);
  assert.match(proposalExecutionDenial(state("orchestrated", [first[0], event("unrelated", "review.ready")]), "primary")!, /Wait/);
});

test("a new source observation requires its own causal reviewer result", () => {
  const events = [event("human", "user.requested"), event("old-review", "review.ready", "human"), event("source", "source.changed")];
  assert.match(proposalExecutionDenial(state("orchestrated", events), "primary")!, /Wait/);
  events.push(event("source-analysis", "analysis.ready", "source"), event("source-review", "review.ready", "source-analysis"));
  assert.equal(proposalExecutionDenial(state("orchestrated", events), "primary"), undefined);
});

test("Circuit validation failures stop the turn while a clarification can resume", () => {
  const result = (text: string, isError = false) => ({ type: "tool-result", isError, content: [{ type: "text", text }] });
  assert.equal(focusedToolValidationFailed(result('Error: missing required property "supported"', true)), true);
  assert.equal(focusedToolValidationFailed(result('Error: "assumptions" must be an array', true)), true);
  assert.equal(focusedToolValidationFailed(result('Error: "inputs.base_source_revision_hash" is not a declared property', true)), true);
  assert.equal(focusedToolValidationFailed(result('Error: "operations[1]" must match exactly one oneOf branch (matched 0)', true)), true);
  assert.equal(focusedToolValidationFailed(result('Error: Context cursor is stale or belongs to a different selection', true)), true);
  for (const error_code of ["INVALID_PROPOSAL", "SERVICE_REJECTED", "SERVICE_CONTRACT_ERROR", "STALE_REVISION"]) {
    assert.equal(focusedToolValidationFailed(result(JSON.stringify({ success: false, error: { error_code } }))), true);
  }
  assert.equal(focusedToolValidationFailed(result(JSON.stringify({ success: false, required_input: { fields: [] } }))), false);
  assert.equal(focusedToolValidationFailed(result(JSON.stringify({ success: true, state: "ready" }))), false);
  assert.equal(focusedToolValidationFailed(result(JSON.stringify({ success: false, error: { error_code: "SERVICE_UNAVAILABLE" } }))), false);
});
