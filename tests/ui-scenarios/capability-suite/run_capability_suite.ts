/** CLI runner for the AI Assistant capability & Spec Editor / Circuit Designer integration reference suite. */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "@playwright/test";
import {
  DEFAULT_MAX_STEPS_PER_TURN,
  ensureTempDirectory,
  readSessionTelemetry,
  REPO_ROOT,
  UI_SCENARIOS_ROOT,
} from "../focused-lists/harness_env.js";
import {
  DEFAULT_BEDROCK_MODEL,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_PROVIDER,
  resolveProviderEnvironment,
  type ModelProvider,
} from "../focused-lists/provider_patch.js";
import { CIRCUIT_CASE_HANDLERS } from "./cases_circuit.js";
import { INTEGRATION_CASE_HANDLERS } from "./cases_integration.js";
import { SPEC_CASE_HANDLERS, type CapabilityCaseHandler } from "./cases_spec.js";
import { redactSecrets, renderCapabilityHtmlReport } from "./html_report.js";
import { classifyCapabilityOutcome } from "./triage.js";
import {
  computeBaselineDelta,
  REPORT_SCHEMA_VERSION,
  SCHEMA_VERSION,
  selectCapabilityCases,
  summarizeCapabilityResults,
  VALID_CATEGORIES,
  VALID_DOMAINS,
  VALID_TRACKS,
  type CapabilityCase,
  type CapabilityCategory,
  type CapabilityCliOptions,
  type CapabilityDomain,
  type CapabilityManifest,
  type CapabilityRunResult,
  type CapabilityRunStatus,
  type CapabilitySuiteSummary,
  type CapabilityTrack,
} from "./types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
export const CAPABILITY_MANIFEST_PATH = resolve(HERE, "manifest.json");
const DEFAULT_MAX_OUTPUT_TOKENS = 16384;

export const ALL_CASE_HANDLERS: Readonly<Record<string, CapabilityCaseHandler>> = {
  ...SPEC_CASE_HANDLERS,
  ...CIRCUIT_CASE_HANDLERS,
  ...INTEGRATION_CASE_HANDLERS,
};

export function loadCapabilityManifest(): CapabilityManifest {
  const parsed = JSON.parse(readFileSync(CAPABILITY_MANIFEST_PATH, "utf8")) as CapabilityManifest;
  if (parsed.schema_version !== SCHEMA_VERSION || parsed.preset !== "focused") {
    throw new Error(`Unsupported capability suite manifest schema: ${parsed.schema_version}`);
  }
  return parsed;
}

export function parseCapabilityCli(argv: readonly string[]): CapabilityCliOptions {
  let provider: ModelProvider = DEFAULT_PROVIDER;
  let model: string | undefined;
  const categories: CapabilityCategory[] = [];
  const domains: CapabilityDomain[] = [];
  const tracks: CapabilityTrack[] = [];
  const tags: string[] = [];
  const caseIds: string[] = [];
  let repeats = 1;
  let outputDir = resolve(REPO_ROOT, "temp", `TEMP_ai_capability_suite_${Date.now()}`);
  let baselinePath: string | undefined;
  let dryRun = false;
  let catalogOnly = false;
  let headed = false;

  const splitCsv = (raw: string): string[] => raw.split(",").map((s) => s.trim()).filter(Boolean);

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--") continue;
    if (token === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (token === "--catalog-only") {
      catalogOnly = true;
      continue;
    }
    if (token === "--headed") {
      headed = true;
      continue;
    }
    if (
      ["--provider", "--model", "--category", "--domain", "--track", "--tag", "--case", "--repeats", "--output", "--baseline"].includes(
        token,
      )
    ) {
      const value = argv[++i];
      if (!value) throw new Error(`${token} requires a value`);
      if (token === "--provider") {
        if (value !== "amazon-bedrock" && value !== "openai") {
          throw new Error(`Invalid --provider "${value}". Use amazon-bedrock or openai.`);
        }
        provider = value;
      } else if (token === "--model") {
        model = value.trim();
      } else if (token === "--category") {
        for (const item of splitCsv(value) as CapabilityCategory[]) {
          if (!VALID_CATEGORIES.includes(item)) throw new Error(`Unknown --category "${item}"`);
          categories.push(item);
        }
      } else if (token === "--domain") {
        for (const item of splitCsv(value) as CapabilityDomain[]) {
          if (!VALID_DOMAINS.includes(item)) throw new Error(`Unknown --domain "${item}"`);
          domains.push(item);
        }
      } else if (token === "--track") {
        for (const item of splitCsv(value) as CapabilityTrack[]) {
          if (!VALID_TRACKS.includes(item)) throw new Error(`Unknown --track "${item}"`);
          tracks.push(item);
        }
      } else if (token === "--tag") {
        tags.push(...splitCsv(value));
      } else if (token === "--case") {
        caseIds.push(...splitCsv(value));
      } else if (token === "--repeats") {
        const parsed = Number(value);
        if (!Number.isInteger(parsed) || parsed < 1) {
          throw new Error(`--repeats must be a positive integer, got ${value}`);
        }
        repeats = parsed;
      } else if (token === "--output") {
        outputDir = isAbsolute(value) ? value : resolve(UI_SCENARIOS_ROOT, value);
      } else if (token === "--baseline") {
        baselinePath = isAbsolute(value) ? value : resolve(UI_SCENARIOS_ROOT, value);
      }
      continue;
    }
    throw new Error(`Unsupported CLI option: ${token}`);
  }

  return {
    provider,
    model,
    categories,
    domains,
    tracks,
    tags,
    caseIds,
    repeats,
    outputDir,
    baselinePath,
    dryRun,
    catalogOnly,
    headed,
  };
}

function gitStatus(): { revision: string; dirty: boolean } {
  const rev = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" });
  const dirty = spawnSync("git", ["status", "--porcelain"], { cwd: REPO_ROOT, encoding: "utf8" });
  return {
    revision: rev.status === 0 ? rev.stdout.trim() : "unknown",
    dirty: dirty.status === 0 ? dirty.stdout.trim().length > 0 : false,
  };
}

function loadBaselineStatuses(baselinePath?: string): Map<string, CapabilityRunStatus> | undefined {
  if (!baselinePath) return undefined;
  const raw = JSON.parse(readFileSync(baselinePath, "utf8")) as CapabilitySuiteSummary;
  const map = new Map<string, CapabilityRunStatus>();
  for (const row of raw.results ?? []) {
    map.set(row.caseId, row.status);
  }
  return map;
}

function listRelativeEvidenceFiles(caseDir: string): string[] {
  if (!existsSync(caseDir)) return [];
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "assistant-scratch" || entry.name === "spec-state") continue;
        walk(full);
      } else if (
        entry.name.endsWith(".png") ||
        entry.name === "trace.zip" ||
        entry.name === "browser-console.log" ||
        entry.name === "evaluation-report.json" ||
        entry.name === "last-run.json" ||
        entry.name.endsWith(".spec")
      ) {
        found.push(relative(caseDir, full));
      }
    }
  };
  walk(caseDir);
  return found.sort();
}

function writeReports(
  outDir: string,
  options: CapabilityCliOptions,
  resolvedProvider: { provider: ModelProvider; model: string; locationLabel: string },
  results: readonly CapabilityRunResult[],
): CapabilitySuiteSummary {
  const { totals, aggregateMetrics } = summarizeCapabilityResults(results);
  const git = gitStatus();
  const summary: CapabilitySuiteSummary = {
    schema_version: REPORT_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    catalogOnly: options.catalogOnly,
    gitRevision: git.revision,
    gitDirty: git.dirty,
    preset: "focused",
    provider: resolvedProvider.provider,
    model: resolvedProvider.model,
    locationLabel: resolvedProvider.locationLabel,
    limits: {
      maxStepsPerTurn: Number(process.env.ASSISTANT_MAX_STEPS_PER_TURN || DEFAULT_MAX_STEPS_PER_TURN),
      maxOutputTokens: Number(process.env.ASSISTANT_MAX_OUTPUT_TOKENS || DEFAULT_MAX_OUTPUT_TOKENS),
    },
    selection: {
      categories: options.categories,
      domains: options.domains,
      tracks: options.tracks,
      tags: options.tags,
      caseIds: options.caseIds,
      repeats: options.repeats,
      baselinePath: options.baselinePath,
    },
    totals,
    aggregateMetrics,
    results,
  };
  const safeJson = redactSecrets(JSON.stringify(summary, null, 2) + "\n");
  writeFileSync(join(outDir, "report.json"), safeJson, "utf8");
  const safeSummary = JSON.parse(safeJson) as CapabilitySuiteSummary;
  writeFileSync(join(outDir, "report.html"), renderCapabilityHtmlReport(safeSummary), "utf8");
  return safeSummary;
}

async function runSingleRepeat(params: {
  readonly testCase: CapabilityCase;
  readonly repeatIndex: number;
  readonly repeatCount: number;
  readonly outDir: string;
  readonly provider: ModelProvider;
  readonly model: string;
  readonly browser?: Browser;
  readonly baselineStatuses?: ReadonlyMap<string, CapabilityRunStatus>;
}): Promise<CapabilityRunResult> {
  const { testCase, repeatIndex, repeatCount, outDir, provider, model, browser, baselineStatuses } = params;
  const caseDir = resolve(outDir, testCase.id, `repeat_${repeatIndex}`);
  mkdirSync(caseDir, { recursive: true, mode: 0o700 });

  const handler = ALL_CASE_HANDLERS[testCase.id];
  if (!handler) {
    throw new Error(`No capability handler registered for ${testCase.id}`);
  }

  const startMs = Date.now();
  let sessionIds: string[] = [];
  let specPath: string | undefined;
  let consoleLogs: string[] = [];
  let actualOutcomeSummary = "";
  let error: string | undefined;

  const browserContext =
    testCase.track === "ui" && browser
      ? await browser.newContext({ viewport: { width: 1440, height: 900 } })
      : undefined;
  if (browserContext) {
    await browserContext.tracing.start({ screenshots: true, snapshots: true });
  }

  try {
    const out = await handler({
      testCase,
      runDir: caseDir,
      provider,
      model,
      browserContext,
    });
    sessionIds = out.sessionIds;
    specPath = out.specPath;
    consoleLogs = out.consoleLogs ?? [];
    actualOutcomeSummary = out.actualOutcomeSummary;
  } catch (err) {
    error = err instanceof Error ? err.stack || err.message : String(err);
    actualOutcomeSummary = "Case assertion or execution stopped with an error.";
    if (browserContext) {
      const pages = browserContext.pages();
      for (let i = 0; i < pages.length; i += 1) {
        await pages[i].screenshot({ path: join(caseDir, `failure-page-${i}.png`) }).catch(() => undefined);
      }
    }
  } finally {
    if (browserContext) {
      await browserContext.tracing.stop({ path: join(caseDir, "trace.zip") }).catch(() => undefined);
      if (consoleLogs.length > 0) {
        writeFileSync(join(caseDir, "browser-console.log"), consoleLogs.join("\n") + "\n", "utf8");
      }
      await browserContext.close().catch(() => undefined);
    }
  }

  const telemetryDir = join(caseDir, "assistant-state");
  const parsedTelemetry = existsSync(telemetryDir)
    ? readSessionTelemetry(telemetryDir, sessionIds)
    : { sessionIds: [], events: [], turns: [], totalSteps: 0, clarificationCount: 0, totalInputTokens: 0, totalOutputTokens: 0 };

  const telemetry = {
    available: parsedTelemetry.turns.length > 0,
    turns: parsedTelemetry.turns,
    totalSteps: parsedTelemetry.totalSteps,
    spuriousClarifications: testCase.clarification === "none" ? parsedTelemetry.clarificationCount : 0,
    totalInputTokens: parsedTelemetry.totalInputTokens,
    totalOutputTokens: parsedTelemetry.totalOutputTokens,
  };
  if (!error && testCase.clarification === "none" && parsedTelemetry.clarificationCount > 0) {
    error = `Strict clarification contract violated: ${parsedTelemetry.clarificationCount} spurious clarification(s) recorded.`;
  }

  const status: CapabilityRunStatus = error ? "failed" : "passed";
  const triage = classifyCapabilityOutcome({ testCase, status, errorMessage: error, telemetry });
  return {
    caseId: testCase.id,
    category: testCase.category,
    domain: testCase.domain,
    track: testCase.track,
    mode: testCase.mode,
    repeatIndex,
    repeatCount,
    status,
    expectationStatus: testCase.expectation_status,
    baselineDelta: computeBaselineDelta(testCase.id, status, baselineStatuses),
    triageBucket: triage.triageBucket,
    triageSummary: triage.triageSummary,
    failureCuesDetected: triage.failureCuesDetected,
    firstFailureStage: triage.firstFailureStage,
    actualOutcomeSummary,
    error,
    durationMs: Date.now() - startMs,
    sessionIds: sessionIds.length > 0 ? sessionIds : [...parsedTelemetry.sessionIds],
    specPath: specPath ? relative(REPO_ROOT, specPath) : undefined,
    evidenceDir: relative(REPO_ROOT, caseDir),
    evidenceFiles: listRelativeEvidenceFiles(caseDir),
    telemetry,
    caseMeta: testCase,
  };
}

async function main(): Promise<void> {
  const options = parseCapabilityCli(process.argv.slice(2));
  const manifest = loadCapabilityManifest();
  const cases = selectCapabilityCases(manifest, options);
  const baselineStatuses = loadBaselineStatuses(options.baselinePath);

  if (options.dryRun) {
    const resolved = resolveProviderEnvironment(options.provider, options.model);
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          provider: resolved.provider,
          model: resolved.model,
          location: resolved.locationLabel,
          selectedCount: cases.length,
          repeats: options.repeats,
          caseIds: cases.map((c) => c.id),
        },
        null,
        2,
      ),
    );
    return;
  }

  const outDir = ensureTempDirectory(options.outputDir);

  if (options.catalogOnly) {
    const defaultModel = options.model ?? (options.provider === "openai" ? DEFAULT_OPENAI_MODEL : DEFAULT_BEDROCK_MODEL);
    const catalogResults: CapabilityRunResult[] = cases.map((testCase) => {
      const emptyTelemetry = {
        available: false,
        turns: [],
        totalSteps: 0,
        spuriousClarifications: 0,
        totalInputTokens: 0,
        totalOutputTokens: 0,
      };
      const triage = classifyCapabilityOutcome({
        testCase,
        status: "unverified",
        errorMessage: "Catalogue reference only (not executed in --catalog-only mode).",
        telemetry: emptyTelemetry,
      });
      return {
        caseId: testCase.id,
        category: testCase.category,
        domain: testCase.domain,
        track: testCase.track,
        mode: testCase.mode,
        repeatIndex: 1,
        repeatCount: 1,
        status: "unverified",
        expectationStatus: testCase.expectation_status,
        triageBucket: triage.triageBucket,
        triageSummary: `${testCase.failure_meaning}`,
        failureCuesDetected: [],
        actualOutcomeSummary: "Not executed (--catalog-only).",
        durationMs: 0,
        sessionIds: [],
        evidenceDir: relative(REPO_ROOT, outDir),
        evidenceFiles: [],
        telemetry: emptyTelemetry,
        caseMeta: testCase,
      };
    });
    writeReports(
      outDir,
      options,
      { provider: options.provider, model: defaultModel, locationLabel: "catalogue-only (no provider call)" },
      catalogResults,
    );
    console.log(`Catalogued ${catalogResults.length} capability cases -> ${join(outDir, "report.html")}`);
    return;
  }

  const resolvedProvider = resolveProviderEnvironment(options.provider, options.model);
  const needsUi = cases.some((c) => c.track === "ui");
  if (needsUi) {
    process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(REPO_ROOT, "circuit-designer/.playwright-browsers");
  }
  const browser = needsUi ? await chromium.launch({ headless: !options.headed }) : undefined;
  const results: CapabilityRunResult[] = [];

  try {
    for (const testCase of cases) {
      for (let repeatIndex = 1; repeatIndex <= options.repeats; repeatIndex += 1) {
        console.log(`[cap] Running ${testCase.id} (${repeatIndex}/${options.repeats}) [${testCase.track}] — ${testCase.what_it_tests}`);
        const result = await runSingleRepeat({
          testCase,
          repeatIndex,
          repeatCount: options.repeats,
          outDir,
          provider: resolvedProvider.provider,
          model: resolvedProvider.model,
          browser,
          baselineStatuses,
        });
        results.push(result);
        writeReports(outDir, options, resolvedProvider, results);
        console.log(
          `[cap] ${testCase.id} (${repeatIndex}/${options.repeats}) -> ${result.status.toUpperCase()}${result.error ? `: ${result.error.split("\n")[0]}` : ""}`,
        );
      }
    }
  } finally {
    await browser?.close();
  }

  const summary = writeReports(outDir, options, resolvedProvider, results);
  console.log(
    `\nCapability report written to ${join(outDir, "report.html")} (${summary.totals.passedRuns}/${summary.totals.totalRuns} passed)`,
  );
  if (summary.totals.failedRuns > 0 || summary.totals.unverifiedRuns > 0) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
