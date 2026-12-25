/** Deterministic unit validation for the focused-preset test manifest and failure taxonomy. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  classifyFailureCues,
  SCHEMA_VERSION,
  selectManifestCases,
  summarizeResults,
  type CaseRunTelemetry,
  type ManifestDocument,
} from "./types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");
const MANIFEST_PATH = resolve(HERE, "manifest.json");

function loadManifest(): ManifestDocument {
  return JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as ManifestDocument;
}

function emptyTelemetry(overrides: Partial<CaseRunTelemetry> = {}): CaseRunTelemetry {
  return {
    turns: [],
    totalSteps: 0,
    spuriousClarifications: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    ...overrides,
  };
}

test("manifest.json schema, sample files, and track coverage are consistent", () => {
  const manifest = loadManifest();
  assert.equal(manifest.schema_version, SCHEMA_VERSION);
  assert.equal(manifest.preset, "focused");
  assert.equal(manifest.provider, "amazon-bedrock");
  assert.equal(manifest.default_model, "us.anthropic.claude-sonnet-4-6");

  const contract = readFileSync(resolve(REPO_ROOT, "docs/ai-assistant.md"), "utf8");
  for (const item of manifest.cases) {
    assert.ok(item.requirements.length > 0, `${item.id} must have a requirement mapping`);
    for (const requirement of item.requirements) {
      assert.ok(contract.includes(`id="${requirement.toLowerCase()}"`), `${item.id} maps to unknown requirement ${requirement}`);
    }
  }

  const ids = manifest.cases.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length, "Case IDs must be unique.");

  const uiCases = manifest.cases.filter((item) => item.track === "ui");
  const headlessCases = manifest.cases.filter((item) => item.track === "headless");
  assert.equal(uiCases.length, 18);
  assert.equal(headlessCases.length, 17);

  for (const listId of ["list1", "list2", "list3", "list4"] as const) {
    assert.ok(uiCases.some((item) => item.list === listId), `Missing UI cases for ${listId}`);
    assert.ok(headlessCases.some((item) => item.list === listId), `Missing headless cases for ${listId}`);
  }

  for (const item of manifest.cases) {
    assert.ok(item.turns >= 2, `${item.id} must cover multi-step (>= 2 turns) behavior`);
    assert.ok(item.failure_cues.length > 0, `${item.id} must declare failure cues`);
    if (item.sample_spec) {
      assert.equal(
        existsSync(resolve(REPO_ROOT, item.sample_spec)),
        true,
        `Missing sample_spec fixture for ${item.id}: ${item.sample_spec}`,
      );
    }
  }

  const scripted = manifest.cases.filter((item) => item.clarification === "scripted").map((item) => item.id).sort();
  assert.deepEqual(scripted, ["HL-L4-02", "UI-L2-04", "UI-L4-03"]);
});

test("selectManifestCases filters strictly by track, list, and explicit case selection", () => {
  const manifest = loadManifest();
  const uiList123 = selectManifestCases(manifest, "ui", ["list1", "list2", "list3"], []);
  assert.equal(uiList123.length, 13);
  assert.ok(uiList123.every((item) => item.track === "ui" && item.list !== "list4"));

  const explicit = selectManifestCases(manifest, "headless", [], ["HL-L1-01", "HL-L3-02"]);
  assert.deepEqual(explicit.map((item) => item.id), ["HL-L1-01", "HL-L3-02"]);

  assert.throws(() => selectManifestCases(manifest, "ui", [], ["HL-L1-01"]), /Unknown ui --case/);
  assert.throws(() => selectManifestCases(manifest, "ui", [], ["UI-L1-01", "UI-L1-01"]), /Duplicate --case/);
});

test("classifyFailureCues and summarizeResults bucket Bedrock and Harness diagnostics", () => {
  const stepLimitCues = classifyFailureCues(
    "Turn failed: step-limit exceeded maxStepsPerTurn=3",
    emptyTelemetry({ totalSteps: 3 }),
    "none",
  );
  assert.deepEqual(stepLimitCues, ["step_limit"]);

  const spuriousCues = classifyFailureCues(
    undefined,
    emptyTelemetry({ spuriousClarifications: 1 }),
    "none",
  );
  assert.deepEqual(spuriousCues, ["spurious_clarification"]);

  const scriptedOkCues = classifyFailureCues(
    undefined,
    emptyTelemetry({ spuriousClarifications: 0 }),
    "scripted",
  );
  assert.deepEqual(scriptedOkCues, []);

  const summary = summarizeResults([
    {
      caseId: "HL-L1-01",
      track: "headless",
      list: "list1",
      title: "pass",
      repeatIndex: 1,
      repeatCount: 1,
      status: "passed",
      failureCuesDetected: [],
      expectedFailureCues: ["unbound_flow_api"],
      durationMs: 1200,
      sessionIds: ["s1"],
      evidenceDir: "temp/TEMP_x/HL-L1-01",
      telemetry: emptyTelemetry({ totalSteps: 2, totalInputTokens: 150, totalOutputTokens: 40 }),
    },
    {
      caseId: "HL-L2-02",
      track: "headless",
      list: "list2",
      title: "fail",
      repeatIndex: 1,
      repeatCount: 1,
      status: "failed",
      failureCuesDetected: ["step_limit", "tool_args_error"],
      expectedFailureCues: ["circuit_schema_bedrock"],
      error: "step-limit and ToolArgsError",
      durationMs: 2400,
      sessionIds: ["s2"],
      evidenceDir: "temp/TEMP_x/HL-L2-02",
      telemetry: emptyTelemetry({ totalSteps: 3, spuriousClarifications: 1, totalInputTokens: 200, totalOutputTokens: 50 }),
    },
  ]);
  assert.equal(summary.totals.totalRuns, 2);
  assert.equal(summary.totals.passedRuns, 1);
  assert.equal(summary.totals.failedRuns, 1);
  assert.equal(summary.aggregateMetrics.passRate, 0.5);
  assert.equal(summary.aggregateMetrics.stepLimitCount, 1);
  assert.equal(summary.aggregateMetrics.toolArgsErrorCount, 1);
  assert.equal(summary.aggregateMetrics.spuriousClarificationCount, 1);
  assert.equal(summary.aggregateMetrics.totalInputTokens, 350);
  assert.equal(summary.aggregateMetrics.totalOutputTokens, 90);
});
