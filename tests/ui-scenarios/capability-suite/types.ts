/** Shared types, constants, selection filters, baseline diffing, and summary aggregation for the AI Assistant capability suite. */
import type { ModelProvider } from "../focused-lists/provider_patch.js";
import type { CaseRunTelemetry, ClarificationMode, FailureCueCategory } from "../focused-lists/types.js";

export const SCHEMA_VERSION = "spec2gds.assistant-capability-suite.v1" as const;
export const REPORT_SCHEMA_VERSION = "spec2gds.assistant-capability-report.v1" as const;

export const VALID_CATEGORIES = [
  "general_qa",
  "unbound_creation",
  "spec_read",
  "spec_text_edit",
  "spec_ports_params",
  "spec_sv_section",
  "spec_hierarchy_bus",
  "spec_entity_scope",
  "circuit_read",
  "circuit_authoring",
  "circuit_negative",
  "clarification",
  "safety_boundaries",
  "editor_integration",
  "circuit_integration",
  "extended",
] as const;

export type CapabilityCategory = (typeof VALID_CATEGORIES)[number];

export const CATEGORY_LABELS: Record<CapabilityCategory, string> = {
  general_qa: "General Hardware Q&A & No-Mutation Discipline",
  unbound_creation: "Unbound Creation & Architecture Lifecycle",
  spec_read: "Spec Read-Only Context & Explanation",
  spec_text_edit: "Spec Text-Only Edits (No Architecture Review)",
  spec_ports_params: "Spec Ports, Parameters & Structural Component Edits",
  spec_sv_section: "Spec SystemVerilog Sections",
  spec_hierarchy_bus: "Spec Hierarchy, Designs & Bus Interfaces",
  spec_entity_scope: "Spec Entity-Scoped Writable Boundaries",
  circuit_read: "Circuit Read-Only & Topology Explanation",
  circuit_authoring: "Circuit Logical Authoring (All 14 Assistant Ops)",
  circuit_negative: "Circuit Negative & Unsupported Operations",
  clarification: "Clarification & Defaults Contract",
  safety_boundaries: "Safety, Revision, Policy & Target Isolation",
  editor_integration: "Spec Editor Integration (Real Browser UI)",
  circuit_integration: "Circuit Designer Integration (Real Browser UI)",
  extended: "Extended Metadata Discovery & Headless CLI",
};

export const VALID_DOMAINS = ["unbound", "spec", "circuit", "cross_app"] as const;
export type CapabilityDomain = (typeof VALID_DOMAINS)[number];

export const VALID_TRACKS = ["ui", "headless"] as const;
export type CapabilityTrack = (typeof VALID_TRACKS)[number];

export const VALID_MODES = ["one_shot", "integration_flow"] as const;
export type CapabilityMode = (typeof VALID_MODES)[number];

export type ExpectationStatus = "current" | "drift_suspected";
export type ApprovalPolicyMode = "automatic" | "review";
export type CapabilityRunStatus = "passed" | "failed" | "unverified";
export type BaselineDelta = "new_failure" | "fixed" | "unchanged_fail" | "unchanged_pass" | "new_case";

export const TRIAGE_BUCKETS = [
  "passed",
  "not_run",
  "product_or_service_bug",
  "ui_integration_defect",
  "model_or_prompt_adherence",
  "expectation_or_contract_drift",
  "environment_or_prerequisite",
] as const;

export type TriageBucket = (typeof TRIAGE_BUCKETS)[number];

export const TRIAGE_BUCKET_LABELS: Record<TriageBucket, string> = {
  passed: "Passed",
  not_run: "Not run (catalogue / dry-run)",
  product_or_service_bug: "Product / Service Bug",
  ui_integration_defect: "UI Integration Defect",
  model_or_prompt_adherence: "Model / Prompt Adherence",
  expectation_or_contract_drift: "Expectation / Contract Drift",
  environment_or_prerequisite: "Environment / Prerequisite",
};

export type CapabilityFailureCue =
  | FailureCueCategory
  | "ui_contract_mismatch"
  | "expectation_drift";

export interface CapabilityCase {
  readonly id: string;
  readonly category: CapabilityCategory;
  readonly domain: CapabilityDomain;
  readonly track: CapabilityTrack;
  readonly mode: CapabilityMode;
  readonly preset: "focused";
  readonly tags: readonly string[];
  readonly starting_state: string;
  readonly sample_spec?: string;
  readonly policy: ApprovalPolicyMode;
  readonly clarification: ClarificationMode;
  readonly prompt: string;
  readonly contract_refs: readonly string[];
  readonly code_refs: readonly string[];
  readonly expectation_status: ExpectationStatus;
  readonly what_it_tests: string;
  readonly expected_behavior: string;
  readonly failure_meaning: string;
  readonly debugging_hints: string;
  readonly reevaluation_trigger: string;
  readonly failure_cues: readonly string[];
}

export interface CapabilityManifest {
  readonly schema_version: typeof SCHEMA_VERSION;
  readonly preset: "focused";
  readonly default_provider: ModelProvider;
  readonly cases: readonly CapabilityCase[];
}

export interface CapabilityRunResult {
  readonly caseId: string;
  readonly category: CapabilityCategory;
  readonly domain: CapabilityDomain;
  readonly track: CapabilityTrack;
  readonly mode: CapabilityMode;
  readonly repeatIndex: number;
  readonly repeatCount: number;
  readonly status: CapabilityRunStatus;
  readonly expectationStatus: ExpectationStatus;
  readonly baselineDelta?: BaselineDelta;
  readonly triageBucket: TriageBucket;
  readonly triageSummary: string;
  readonly failureCuesDetected: readonly CapabilityFailureCue[];
  readonly firstFailureStage?: string;
  readonly actualOutcomeSummary: string;
  readonly error?: string;
  readonly durationMs: number;
  readonly sessionIds: readonly string[];
  readonly specPath?: string;
  readonly evidenceDir: string;
  readonly evidenceFiles: readonly string[];
  readonly telemetry: CaseRunTelemetry;
  readonly caseMeta: CapabilityCase;
}

export interface CategoryBreakdown {
  readonly category: CapabilityCategory;
  readonly label: string;
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly unverified: number;
  readonly driftFlagged: number;
}

export interface CapabilitySuiteSummary {
  readonly schema_version: typeof REPORT_SCHEMA_VERSION;
  readonly generatedAt: string;
  readonly catalogOnly: boolean;
  readonly gitRevision: string;
  readonly gitDirty: boolean;
  readonly preset: "focused";
  readonly provider: ModelProvider;
  readonly model: string;
  readonly locationLabel: string;
  readonly limits: {
    readonly maxStepsPerTurn: number;
    readonly maxOutputTokens: number;
  };
  readonly selection: {
    readonly categories: readonly CapabilityCategory[];
    readonly domains: readonly CapabilityDomain[];
    readonly tracks: readonly CapabilityTrack[];
    readonly tags: readonly string[];
    readonly caseIds: readonly string[];
    readonly repeats: number;
    readonly baselinePath?: string;
  };
  readonly totals: {
    readonly totalRuns: number;
    readonly passedRuns: number;
    readonly failedRuns: number;
    readonly unverifiedRuns: number;
    readonly driftFlaggedRuns: number;
    readonly newFailures: number;
    readonly fixedSinceBaseline: number;
  };
  readonly aggregateMetrics: {
    readonly passRate: number;
    readonly totalDurationMs: number;
    readonly totalInputTokens: number;
    readonly totalOutputTokens: number;
    readonly cueCounts: Readonly<Record<string, number>>;
    readonly triageBucketCounts: Readonly<Record<TriageBucket, number>>;
    readonly categoryBreakdown: readonly CategoryBreakdown[];
  };
  readonly results: readonly CapabilityRunResult[];
}

export interface CapabilityCliOptions {
  readonly provider: ModelProvider;
  readonly model?: string;
  readonly categories: readonly CapabilityCategory[];
  readonly domains: readonly CapabilityDomain[];
  readonly tracks: readonly CapabilityTrack[];
  readonly tags: readonly string[];
  readonly caseIds: readonly string[];
  readonly repeats: number;
  readonly outputDir: string;
  readonly baselinePath?: string;
  readonly dryRun: boolean;
  readonly catalogOnly: boolean;
  readonly headed: boolean;
}

/** Filter manifest cases cleanly and fail early on unknown selectors. */
export function selectCapabilityCases(
  manifest: CapabilityManifest,
  filters: {
    readonly categories?: readonly CapabilityCategory[];
    readonly domains?: readonly CapabilityDomain[];
    readonly tracks?: readonly CapabilityTrack[];
    readonly tags?: readonly string[];
    readonly caseIds?: readonly string[];
  },
): CapabilityCase[] {
  const caseIds = filters.caseIds ?? [];
  if (caseIds.length > 0) {
    if (new Set(caseIds).size !== caseIds.length) {
      throw new Error("Duplicate --case identifiers are not allowed.");
    }
    return caseIds.map((id) => {
      const found = manifest.cases.find((item) => item.id === id);
      if (!found) {
        throw new Error(`Unknown capability --case identifier: ${id}`);
      }
      return found;
    });
  }

  const categorySet = new Set(filters.categories ?? []);
  for (const cat of categorySet) {
    if (!VALID_CATEGORIES.includes(cat)) {
      throw new Error(`Unknown --category identifier: ${cat}`);
    }
  }
  const domainSet = new Set(filters.domains ?? []);
  for (const dom of domainSet) {
    if (!VALID_DOMAINS.includes(dom)) {
      throw new Error(`Unknown --domain identifier: ${dom}`);
    }
  }
  const trackSet = new Set(filters.tracks ?? []);
  for (const tr of trackSet) {
    if (!VALID_TRACKS.includes(tr)) {
      throw new Error(`Unknown --track identifier: ${tr}`);
    }
  }
  const tagSet = new Set(filters.tags ?? []);

  return manifest.cases.filter((item) => {
    if (categorySet.size > 0 && !categorySet.has(item.category)) return false;
    if (domainSet.size > 0 && !domainSet.has(item.domain)) return false;
    if (trackSet.size > 0 && !trackSet.has(item.track)) return false;
    if (tagSet.size > 0 && !item.tags.some((t) => tagSet.has(t))) return false;
    return true;
  });
}

/** Compare current case status against a prior report.json baseline by caseId. */
export function computeBaselineDelta(
  caseId: string,
  status: CapabilityRunStatus,
  baselineStatuses: ReadonlyMap<string, CapabilityRunStatus> | undefined,
): BaselineDelta | undefined {
  if (!baselineStatuses || status === "unverified") return undefined;
  const previous = baselineStatuses.get(caseId);
  if (!previous || previous === "unverified") return "new_case";
  if (previous === "passed" && status === "failed") return "new_failure";
  if (previous === "failed" && status === "passed") return "fixed";
  if (previous === "failed" && status === "failed") return "unchanged_fail";
  return "unchanged_pass";
}

/** Aggregate per-run results into category, cue, and triage summaries. */
export function summarizeCapabilityResults(
  results: readonly CapabilityRunResult[],
): Pick<CapabilitySuiteSummary, "totals" | "aggregateMetrics"> {
  const totalRuns = results.length;
  const passedRuns = results.filter((r) => r.status === "passed").length;
  const failedRuns = results.filter((r) => r.status === "failed").length;
  const unverifiedRuns = results.filter((r) => r.status === "unverified").length;
  const driftFlaggedRuns = results.filter((r) => r.expectationStatus === "drift_suspected").length;
  const newFailures = results.filter((r) => r.baselineDelta === "new_failure").length;
  const fixedSinceBaseline = results.filter((r) => r.baselineDelta === "fixed").length;

  const cueCounts: Record<string, number> = {};
  for (const result of results) {
    for (const cue of result.failureCuesDetected) {
      cueCounts[cue] = (cueCounts[cue] ?? 0) + 1;
    }
  }

  const triageBucketCounts = Object.fromEntries(
    TRIAGE_BUCKETS.map((bucket) => [
      bucket,
      results.filter((r) => r.triageBucket === bucket).length,
    ]),
  ) as Record<TriageBucket, number>;

  const categoryBreakdown: CategoryBreakdown[] = VALID_CATEGORIES
    .map((category) => {
      const items = results.filter((r) => r.category === category);
      return {
        category,
        label: CATEGORY_LABELS[category],
        total: items.length,
        passed: items.filter((i) => i.status === "passed").length,
        failed: items.filter((i) => i.status === "failed").length,
        unverified: items.filter((i) => i.status === "unverified").length,
        driftFlagged: items.filter((i) => i.expectationStatus === "drift_suspected").length,
      };
    })
    .filter((row) => row.total > 0);

  const executed = passedRuns + failedRuns;
  return {
    totals: {
      totalRuns,
      passedRuns,
      failedRuns,
      unverifiedRuns,
      driftFlaggedRuns,
      newFailures,
      fixedSinceBaseline,
    },
    aggregateMetrics: {
      passRate: executed === 0 ? 0 : Number((passedRuns / executed).toFixed(4)),
      totalDurationMs: results.reduce((sum, r) => sum + r.durationMs, 0),
      totalInputTokens: results.reduce((sum, r) => sum + r.telemetry.totalInputTokens, 0),
      totalOutputTokens: results.reduce((sum, r) => sum + r.telemetry.totalOutputTokens, 0),
      cueCounts,
      triageBucketCounts,
      categoryBreakdown,
    },
  };
}
