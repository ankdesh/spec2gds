/** Failure-cue classification and triage guidance for interpreting capability failures and contract drift. */
import { classifyFailureCues, type CaseRunTelemetry } from "../focused-lists/types.js";
import type {
  CapabilityCase,
  CapabilityFailureCue,
  CapabilityRunStatus,
  TriageBucket,
} from "./types.js";

const UI_MISMATCH_PATTERN = /read-only AI Assistant chat|Review in Spec Editor|Details and diff|Send to Circuit Designer|Save to Spec|ui_contract_mismatch/i;
const ENV_PATTERN = /ENOENT|ECONNREFUSED|Chromium|verilator|AWS_REGION|AWS_DEFAULT_REGION|OPENAI_API_KEY|CredentialsProviderError|ThrottlingException|AccessDeniedException|status 5\d\d|died during startup/i;
const MODEL_ADHERENCE_CUES = new Set<CapabilityFailureCue>([
  "step_limit",
  "max_tokens",
  "tool_args_error",
  "spurious_clarification",
  "structured_output_error",
]);

export interface TriageClassification {
  readonly failureCuesDetected: readonly CapabilityFailureCue[];
  readonly firstFailureStage?: string;
  readonly triageBucket: TriageBucket;
  readonly triageSummary: string;
}

/** Classify raw errors and telemetry into normalized cues, triage bucket, and human interpretation. */
export function classifyCapabilityOutcome(params: {
  readonly testCase: CapabilityCase;
  readonly status: CapabilityRunStatus;
  readonly errorMessage?: string;
  readonly telemetry: CaseRunTelemetry;
}): TriageClassification {
  const { testCase, status, errorMessage, telemetry } = params;

  if (status === "passed") {
    return {
      failureCuesDetected: [],
      triageBucket: "passed",
      triageSummary:
        testCase.expectation_status === "drift_suspected"
          ? "Passed, though this case is flagged for contract-vs-code alignment review."
          : "Behavior matched the expected contract and service state.",
    };
  }

  if (status === "unverified") {
    return {
      failureCuesDetected: [],
      firstFailureStage: "not run",
      triageBucket: "environment_or_prerequisite",
      triageSummary: errorMessage || "Case was not executed (catalogue/dry-run or missing prerequisite).",
    };
  }

  const baseCues = classifyFailureCues(errorMessage, telemetry, testCase.clarification);
  const cues = new Set<CapabilityFailureCue>(baseCues);
  const combined = [errorMessage ?? "", ...telemetry.turns.map((t) => t.error ?? "")].join("\n");

  if (testCase.expectation_status === "drift_suspected") {
    cues.add("expectation_drift");
  }
  if (
    (testCase.category === "editor_integration" || testCase.category === "circuit_integration") &&
    UI_MISMATCH_PATTERN.test(combined)
  ) {
    cues.add("ui_contract_mismatch");
  }

  const cueList = [...cues];
  const firstFailureStage =
    telemetry.turns.some((turn) => turn.toolArgumentFailure)
      ? "tool arguments"
      : /^(?:Error|AssertionError(?: \[ERR_ASSERTION\])?): ([^:\n]+):/.exec(errorMessage ?? "")?.[1] ??
        cueList[0] ??
        "assertion_failure";

  let triageBucket: TriageBucket;
  let cueGuidance: string;

  if (cues.has("transport_or_bedrock_error") || ENV_PATTERN.test(combined)) {
    triageBucket = "environment_or_prerequisite";
    cueGuidance =
      "Environment, credential, or service-startup issue prevented normal execution; verify provider credentials, ports, and local build artifacts before blaming Assistant logic.";
  } else if (testCase.expectation_status === "drift_suspected") {
    triageBucket = "expectation_or_contract_drift";
    cueGuidance =
      "This case is pre-flagged for known code-vs-contract drift; check reevaluation_trigger and code_refs to decide whether to update the contract/prompt or fix the UI/backend.";
  } else if (cues.has("ui_contract_mismatch") || (testCase.track === "ui" && cues.has("playwright_timeout"))) {
    triageBucket = "ui_integration_defect";
    cueGuidance =
      "A Spec Editor, Circuit Designer, or Assistant UI control/state transition failed or timed out; inspect Playwright screenshots/trace and service logs.";
  } else if (cueList.some((c) => MODEL_ADHERENCE_CUES.has(c))) {
    triageBucket = "model_or_prompt_adherence";
    cueGuidance =
      "Model behavior or prompt/tool-schema adherence failed (e.g., step_limit, tool_args_error, structured_output, or spurious clarification); inspect JSONL tool/call & turn/end events.";
  } else {
    triageBucket = "product_or_service_bug";
    cueGuidance =
      "Deterministic service validation, persistence, isolation, or RTL verification invariant failed; inspect service logs and saved .spec snapshot.";
  }

  return {
    failureCuesDetected: cueList,
    firstFailureStage,
    triageBucket,
    triageSummary: `${cueGuidance} ${testCase.failure_meaning}`,
  };
}
