/** Deterministic unit validation for capability-suite manifest, handler parity, provider patch, triage, and zero-JS HTML report. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { REPO_ROOT } from "../focused-lists/harness_env.js";
import { writeProviderPatchFile } from "../focused-lists/provider_patch.js";
import { renderCapabilityHtmlReport } from "./html_report.js";
import { ALL_CASE_HANDLERS, loadCapabilityManifest, parseCapabilityCli } from "./run_capability_suite.js";
import { classifyCapabilityOutcome } from "./triage.js";
import {
  computeBaselineDelta,
  REPORT_SCHEMA_VERSION,
  SCHEMA_VERSION,
  selectCapabilityCases,
  summarizeCapabilityResults,
  type CapabilityRunResult,
  type CapabilitySuiteSummary,
} from "./types.js";

test("manifest.json schema, AS-xx anchors, fixtures, code_refs, and handler parity are valid", () => {
  const manifest = loadCapabilityManifest();
  assert.equal(manifest.schema_version, SCHEMA_VERSION);
  assert.equal(manifest.preset, "focused");
  assert.equal(manifest.default_provider, "amazon-bedrock");
  assert.ok(manifest.cases.length >= 70, `Expected comprehensive case list, got ${manifest.cases.length}`);

  const contract = readFileSync(resolve(REPO_ROOT, "docs/ai-assistant.md"), "utf8");
  const ids = manifest.cases.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, "Case IDs must be unique.");

  for (const item of manifest.cases) {
    assert.equal(item.preset, "focused");
    assert.ok(item.contract_refs.length > 0, `${item.id} must map to AS-xx`);
    for (const ref of item.contract_refs) {
      assert.ok(
        contract.includes(`id="${ref.toLowerCase()}"`),
        `${item.id} references unknown contract anchor ${ref}`,
      );
    }
    assert.ok(item.code_refs.length > 0, `${item.id} must declare code_refs`);
    for (const codeRef of item.code_refs) {
      const fileOnly = codeRef.split("#")[0];
      assert.equal(
        existsSync(resolve(REPO_ROOT, fileOnly)),
        true,
        `${item.id} references missing code_ref path: ${fileOnly}`,
      );
    }
    if (item.sample_spec) {
      assert.equal(
        existsSync(resolve(REPO_ROOT, item.sample_spec)),
        true,
        `${item.id} references missing sample_spec: ${item.sample_spec}`,
      );
    }
    for (const field of [
      item.what_it_tests,
      item.expected_behavior,
      item.failure_meaning,
      item.debugging_hints,
      item.reevaluation_trigger,
      item.prompt,
    ]) {
      assert.ok(field.trim().length > 0, `${item.id} has empty descriptive field.`);
    }
    assert.ok(ALL_CASE_HANDLERS[item.id], `Missing handler for manifest case ${item.id}`);
  }

  const handlerIds = Object.keys(ALL_CASE_HANDLERS).sort();
  assert.deepEqual(handlerIds, [...ids].sort(), "Manifest IDs and registered handlers must match 1:1.");
});

test("selectCapabilityCases and parseCapabilityCli filter strictly and fail on unknown selectors", () => {
  const manifest = loadCapabilityManifest();
  const smoke = selectCapabilityCases(manifest, { tags: ["smoke"] });
  assert.ok(smoke.length >= 8 && smoke.every((c) => c.tags.includes("smoke")));

  const editorUi = selectCapabilityCases(manifest, { categories: ["editor_integration"], tracks: ["ui"] });
  assert.equal(editorUi.length, 9);

  assert.throws(() => selectCapabilityCases(manifest, { caseIds: ["CAP-QA-01", "CAP-QA-01"] }), /Duplicate/);
  assert.throws(() => selectCapabilityCases(manifest, { caseIds: ["CAP-DOES-NOT-EXIST"] }), /Unknown capability/);
  assert.throws(() => parseCapabilityCli(["--provider", "anthropic"]), /Invalid --provider/);

  const parsed = parseCapabilityCli(["--provider", "openai", "--tag", "smoke", "--catalog-only"]);
  assert.equal(parsed.provider, "openai");
  assert.deepEqual(parsed.tags, ["smoke"]);
  assert.equal(parsed.catalogOnly, true);
});

test("writeProviderPatchFile emits valid Bedrock and OpenAI Harness patch files", () => {
  const tmpBase = resolve(REPO_ROOT, "temp");
  mkdirSync(tmpBase, { recursive: true });
  const dir = mkdtempSync(join(tmpBase, "TEMP_cap_patch_test_"));
  try {
    const bedrockFile = writeProviderPatchFile(dir, "amazon-bedrock", "us.anthropic.claude-sonnet-4-6", {
      specDocumentRoot: dir,
      specAllowlist: "http://127.0.0.1:6010",
      circuitAllowlist: "http://127.0.0.1:6011/api/circuit-designer/v1",
    });
    const bedrockPatch = JSON.parse(readFileSync(bedrockFile, "utf8")) as any[];
    assert.equal(bedrockPatch[0].config.provider, "amazon-bedrock");

    const openaiFile = writeProviderPatchFile(dir, "openai", "gpt-4o-mini", {
      specDocumentRoot: dir,
      specAllowlist: "http://127.0.0.1:6010",
      circuitAllowlist: "http://127.0.0.1:6011/api/circuit-designer/v1",
    });
    const openaiPatch = JSON.parse(readFileSync(openaiFile, "utf8")) as any[];
    assert.equal(openaiPatch[0].config.provider, "openai");
    assert.equal(openaiPatch[1].config.providers.openai.apiKeyEnv, "OPENAI_API_KEY");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("triage classification, baseline diffing, secret redaction, and zero-JS HTML report rendering", () => {
  const manifest = loadCapabilityManifest();
  const driftCase = manifest.cases.find((c) => c.id === "CAP-SP-07")!;
  const normalCase = manifest.cases.find((c) => c.id === "CAP-QA-01")!;
  const emptyTelemetry = {
    available: true,
    turns: [
      {
        turnIndex: 1,
        prompt: "p",
        stepCount: 3,
        clarificationCount: 0,
        clarificationDetected: false,
        durationMs: 1000,
        inputTokens: 100,
        outputTokens: 50,
      },
    ],
    totalSteps: 3,
    spuriousClarifications: 0,
    totalInputTokens: 100,
    totalOutputTokens: 50,
  };

  const driftFail = classifyCapabilityOutcome({
    testCase: driftCase,
    status: "failed",
    errorMessage: "AS-17 verification mismatch on parameterized component",
    telemetry: emptyTelemetry,
  });
  assert.equal(driftFail.triageBucket, "expectation_or_contract_drift");
  assert.ok(driftFail.failureCuesDetected.includes("expectation_drift"));

  const uiCase = manifest.cases.find((c) => c.id === "CAP-INT-SE-01")!;
  const uiFail = classifyCapabilityOutcome({
    testCase: uiCase,
    status: "failed",
    errorMessage: 'AS-29 ui_contract_mismatch: Spec Editor displayed "Opened a read-only AI Assistant chat"',
    telemetry: emptyTelemetry,
  });
  assert.equal(uiFail.triageBucket, "ui_integration_defect");
  assert.ok(uiFail.failureCuesDetected.includes("ui_contract_mismatch"));

  const stepFail = classifyCapabilityOutcome({
    testCase: normalCase,
    status: "failed",
    errorMessage: "Turn failed: step-limit exceeded <script>alert('xss')</script>",
    telemetry: emptyTelemetry,
  });
  assert.equal(stepFail.triageBucket, "model_or_prompt_adherence");
  assert.equal(computeBaselineDelta("CAP-QA-01", "failed", new Map([["CAP-QA-01", "passed"]])), "new_failure");

  const results: CapabilityRunResult[] = [
    {
      caseId: normalCase.id,
      category: normalCase.category,
      domain: normalCase.domain,
      track: normalCase.track,
      mode: normalCase.mode,
      repeatIndex: 1,
      repeatCount: 1,
      status: "failed",
      expectationStatus: normalCase.expectation_status,
      baselineDelta: "new_failure",
      triageBucket: stepFail.triageBucket,
      triageSummary: stepFail.triageSummary,
      failureCuesDetected: stepFail.failureCuesDetected,
      firstFailureStage: stepFail.firstFailureStage,
      actualOutcomeSummary: "Hit step-limit during test.",
      error: "Turn failed: <script>alert('xss')</script> super-secret-key-9999",
      durationMs: 1200,
      sessionIds: ["s1"],
      evidenceDir: "temp/TEMP_test/CAP-QA-01/repeat_1",
      evidenceFiles: ["failure-page-0.png"],
      telemetry: emptyTelemetry,
      caseMeta: normalCase,
    },
  ];

  const { totals, aggregateMetrics } = summarizeCapabilityResults(results);
  const summary: CapabilitySuiteSummary = {
    schema_version: REPORT_SCHEMA_VERSION,
    generatedAt: "2026-12-16T00:00:00.000Z",
    catalogOnly: false,
    gitRevision: "abc1234",
    gitDirty: false,
    preset: "focused",
    provider: "amazon-bedrock",
    model: "us.anthropic.claude-sonnet-4-6",
    locationLabel: "us-east-1",
    limits: { maxStepsPerTurn: 3, maxOutputTokens: 16384 },
    selection: {
      categories: [],
      domains: [],
      tracks: [],
      tags: [],
      caseIds: [],
      repeats: 1,
    },
    totals,
    aggregateMetrics,
    results,
  };

  process.env.TEST_DUMMY_SECRET_KEY = "super-secret-key-9999";
  try {
    const html = renderCapabilityHtmlReport(summary);
    assert.equal(/<script\b/i.test(html), false, "Static report must contain zero <script> tags.");
    assert.equal(/https?:\/\//i.test(html), false, "Static report must contain zero external HTTP/HTTPS URLs.");
    assert.equal(html.includes("super-secret-key-9999"), false, "Secret must be redacted from HTML.");
    assert.ok(html.includes("[REDACTED]"));
    assert.ok(html.includes("&lt;script&gt;alert"));
    for (const heading of [
      "What It Was Supposed to Test",
      "Expected Behavior",
      "Actual Outcome",
      "What Failure Means",
      "Debug",
    ]) {
      assert.ok(html.includes(heading), `Missing HTML table heading: ${heading}`);
    }
  } finally {
    delete process.env.TEST_DUMMY_SECRET_KEY;
  }
});
