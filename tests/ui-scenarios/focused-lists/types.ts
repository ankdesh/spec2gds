/** Shared types, filtering helpers, and failure-cue classification for focused-preset evaluation suites. */

export type Track = "ui" | "headless";
export type ListId = "list1" | "list2" | "list3" | "list4";
export type ClarificationMode = "none" | "scripted";

export const VALID_LIST_IDS: readonly ListId[] = ["list1", "list2", "list3", "list4"] as const;
export const SCHEMA_VERSION = "spec2gds.focused-preset-tests.v1" as const;

export interface ManifestCase {
  readonly id: string;
  readonly track: Track;
  readonly list: ListId;
  readonly turns: number;
  readonly title: string;
  readonly starting_state: string;
  readonly sample_spec?: string;
  readonly clarification: ClarificationMode;
  readonly default_repeats?: number;
  readonly requirements: readonly string[];
  readonly failure_cues: readonly string[];
}

export interface ManifestDocument {
  readonly schema_version: string;
  readonly preset: string;
  readonly provider: string;
  readonly default_model: string;
  readonly cases: readonly ManifestCase[];
}

export type FailureCueCategory =
  | "step_limit"
  | "max_tokens"
  | "tool_args_error"
  | "spurious_clarification"
  | "structured_output_error"
  | "schema_validation_error"
  | "missing_input_stop"
  | "stale_revision"
  | "restricted_policy_sync"
  | "rtl_verification_error"
  | "playwright_timeout"
  | "transport_or_bedrock_error"
  | "assertion_failure";

export interface TurnTelemetry {
  readonly turnIndex: number;
  readonly prompt: string;
  readonly stepCount: number;
  readonly clarificationCount: number;
  readonly clarificationDetected: boolean;
  readonly flowId?: string;
  readonly flowStatus?: string;
  readonly proposalId?: string;
  readonly stopReason?: string;
  readonly toolArgumentFailure?: boolean;
  readonly error?: string;
  readonly durationMs: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface CaseRunTelemetry {
  readonly available?: boolean;
  readonly turns: readonly TurnTelemetry[];
  readonly totalSteps: number;
  readonly spuriousClarifications: number;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
}

export interface CaseRunResult {
  readonly caseId: string;
  readonly track: Track;
  readonly list: ListId;
  readonly title: string;
  readonly repeatIndex: number;
  readonly repeatCount: number;
  readonly status: "passed" | "failed";
  readonly failureCuesDetected: readonly FailureCueCategory[];
  readonly firstFailureStage?: string;
  readonly expectedFailureCues: readonly string[];
  readonly error?: string;
  readonly durationMs: number;
  readonly sessionIds: readonly string[];
  readonly specPath?: string;
  readonly evidenceDir: string;
  readonly telemetry: CaseRunTelemetry;
}

export interface AggregateMetrics {
  readonly passRate: number;
  readonly telemetryUnavailableRuns?: number;
  readonly stepLimitCount: number;
  readonly maxTokensCount: number;
  readonly toolArgsErrorCount: number;
  readonly spuriousClarificationCount: number;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
}

export interface SuiteSummary {
  readonly generatedAt: string;
  readonly preset: string;
  readonly provider: string;
  readonly model: string;
  readonly track: Track;
  readonly selectedLists: readonly ListId[];
  readonly selectedCases: readonly string[];
  readonly repeatsOverride?: number;
  readonly totals: {
    readonly totalRuns: number;
    readonly passedRuns: number;
    readonly failedRuns: number;
  };
  readonly aggregateMetrics: AggregateMetrics;
  readonly results: readonly CaseRunResult[];
}

export interface CliSelectionOptions {
  readonly track: Track;
  readonly lists: readonly ListId[];
  readonly caseIds: readonly string[];
  readonly repeats?: number;
  readonly model?: string;
  readonly outputDir: string;
  readonly headed?: boolean;
}

const CUE_PATTERNS: ReadonlyArray<{ readonly category: FailureCueCategory; readonly pattern: RegExp }> = [
  { category: "step_limit", pattern: /\bstep[-_ ]limit\b|maxStepsPerTurn|exceeded.*step/i },
  { category: "max_tokens", pattern: /\bmax[-_ ]tokens\b|token[-_ ]limit|context_length_exceeded/i },
  { category: "tool_args_error", pattern: /ToolArgsError|invalid tool arguments|argument validation/i },
  { category: "spurious_clarification", pattern: /spurious clarification|ask_user_question|required_fields/i },
  { category: "structured_output_error", pattern: /structured_output|failed to parse json|invalid structured|missing required property|must be an array/i },
  { category: "schema_validation_error", pattern: /schema validation|PrepareCircuitProposal|validation_failed/i },
  { category: "missing_input_stop", pattern: /missing[-_ ]input|needs_input/i },
  { category: "stale_revision", pattern: /STALE_REVISION|stale revision|revision mismatch/i },
  { category: "restricted_policy_sync", pattern: /require[-_ ]human[-_ ]approval|restricted.*policy|submission.*ready/i },
  { category: "rtl_verification_error", pattern: /verilator|rtl\.generate|spec\.verify|lint.*failed|simulation.*failed/i },
  { category: "playwright_timeout", pattern: /Timeout \d+ms exceeded|waiting for selector|locator\.|expect\(/i },
  { category: "transport_or_bedrock_error", pattern: /bedrock|ThrottlingException|AccessDeniedException|CredentialsProviderError|ECONNREFUSED|status 5\d\d/i },
];

/** Filter manifest cases cleanly and fail early on unknown list or case IDs. */
export function selectManifestCases(
  manifest: ManifestDocument,
  track: Track,
  lists: readonly ListId[],
  caseIds: readonly string[],
): ManifestCase[] {
  const trackCases = manifest.cases.filter((item) => item.track === track);
  if (caseIds.length > 0) {
    if (new Set(caseIds).size !== caseIds.length) {
      throw new Error("Duplicate --case identifiers are not allowed.");
    }
    return caseIds.map((id) => {
      const found = trackCases.find((item) => item.id === id);
      if (!found) {
        throw new Error(`Unknown ${track} --case identifier: ${id}`);
      }
      return found;
    });
  }
  const effectiveLists = lists.length > 0 ? lists : VALID_LIST_IDS;
  for (const listId of effectiveLists) {
    if (!VALID_LIST_IDS.includes(listId)) {
      throw new Error(`Unknown --list identifier: ${listId}`);
    }
  }
  const listSet = new Set<ListId>(effectiveLists);
  return trackCases.filter((item) => listSet.has(item.list));
}

/** Classify raw error text and turn telemetry into normalized failure cue buckets. */
export function classifyFailureCues(
  errorMessage: string | undefined,
  telemetry: CaseRunTelemetry,
  clarificationContract: ClarificationMode,
): FailureCueCategory[] {
  const cues = new Set<FailureCueCategory>();
  if (telemetry.turns.some((turn) => turn.toolArgumentFailure)) cues.add("tool_args_error");
  const combinedText = [
    errorMessage ?? "",
    ...telemetry.turns.map((turn) => turn.error ?? ""),
  ].join("\n");

  if (clarificationContract === "none" && telemetry.spuriousClarifications > 0) {
    cues.add("spurious_clarification");
  }
  for (const { category, pattern } of CUE_PATTERNS) {
    if (pattern.test(combinedText)) {
      cues.add(category);
    }
  }
  if (cues.size === 0 && errorMessage) {
    cues.add("assertion_failure");
  }
  return [...cues];
}

/** Aggregate per-run results into high-level pass rate and harness telemetry metrics. */
export function summarizeResults(results: readonly CaseRunResult[]): {
  totals: SuiteSummary["totals"];
  aggregateMetrics: AggregateMetrics;
} {
  const totalRuns = results.length;
  const passedRuns = results.filter((item) => item.status === "passed").length;
  const failedRuns = totalRuns - passedRuns;
  const countCue = (cue: FailureCueCategory): number =>
    results.filter((item) => item.failureCuesDetected.includes(cue)).length;

  return {
    totals: { totalRuns, passedRuns, failedRuns },
    aggregateMetrics: {
      telemetryUnavailableRuns: results.filter((item) => item.telemetry.available === false).length,
    passRate: totalRuns === 0 ? 0 : Number((passedRuns / totalRuns).toFixed(4)),
      stepLimitCount: countCue("step_limit"),
      maxTokensCount: countCue("max_tokens"),
      toolArgsErrorCount: countCue("tool_args_error"),
      spuriousClarificationCount: results.reduce((sum, item) => sum + item.telemetry.spuriousClarifications, 0),
      totalInputTokens: results.reduce((sum, item) => sum + item.telemetry.totalInputTokens, 0),
      totalOutputTokens: results.reduce((sum, item) => sum + item.telemetry.totalOutputTokens, 0),
    },
  };
}
