import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";

import { join } from "node:path";
import { test } from "node:test";
import { REPO_ROOT, readSessionTelemetry } from "./harness_env.js";

test("reads DSH v4 session events and records prompt, steps, and token usage", () => {
  const temp = join(REPO_ROOT, "temp");
  mkdirSync(temp, { recursive: true });
  const stateDir = mkdtempSync(join(temp, "TEMP_focused_telemetry-"));
  try {
    const sessionDir = join(stateDir, "sessions", "session-live-1");
    const events = [
      { type: "session", id: "session-live-1" },
      { type: "turn/start", time: 1000, data: { turn: 1 } },
      { type: "user/message", time: 1001, data: { content: [{ type: "text", text: "Explain this Circuit." }] } },
      { type: "step/start", time: 1002, data: { turn: 1, step: 1 } },
      { type: "assistant/message", time: 1010, data: { usage: { inputTokens: 120, outputTokens: 30 } } },
      { type: "tool/call", seq: 4, data: { name: "prepare_circuit_proposal", turn: 1 } },
      { type: "tool/result", sourceEventSeqs: [4], data: { message: { isError: false, content: [
        { type: "text", text: JSON.stringify({ success: false, error: {
          error_code: "SERVICE_REJECTED", details: "Endpoint bogus_pin does not exist", correlation_id: "call-4",
        } }) },
      ] } } },
      { type: "turn/end", time: 1020, data: { turn: 1, reason: { kind: "completed" } } },
    ];
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(join(sessionDir, "session.v4.jsonl"), `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);

    const telemetry = readSessionTelemetry(stateDir, ["session-live-1"]);
    assert.deepEqual(telemetry.sessionIds, ["session-live-1"]);
    assert.equal(telemetry.turns.length, 1);
    assert.equal(telemetry.turns[0].prompt, "Explain this Circuit.");
    assert.equal(telemetry.turns[0].stepCount, 1);
    assert.equal(telemetry.turns[0].stopReason, "completed");
    assert.match(telemetry.turns[0].error ?? "", /SERVICE_REJECTED.*bogus_pin.*call-4/);
    assert.equal(telemetry.events.filter(event => event.data?.name === "prepare_circuit_proposal").length, 1);
    assert.deepEqual(telemetry.events.find(event => event.type === "tool/result")?.sourceEventSeqs, [4]);
    assert.equal(telemetry.totalInputTokens, 120);
    assert.equal(telemetry.totalOutputTokens, 30);
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});
