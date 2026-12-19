# AI Assistant Capability & Integration Reference Suite

This suite defines **79 real-service, real-model checks** for the **AI Assistant** `focused` preset in **spec2hw**. Unlike the compact multi-turn end-to-end regression suite, this list acts as a **living expectation reference** covering:

1. **One-shot capabilities**: Every core interaction a designer might attempt across unbound conversations, **Spec** reads/edits/structural changes, **Circuit** reads/logical authoring (all 14 Assistant operations), clarification rules, and negative/safety boundaries.
2. **Spec Editor & Circuit Designer integration**: Real Chromium UI launches, restricted approvals (`Details and diff` → **Approve** / **Reject**), live SSE refreshes, `Edit text…` private draft coexistence, `Open Spec conversation`, **Send to Circuit Designer** → **Accept** → **Cancel changes** vs. **Save to Spec**, and **Verify / Generate RTL** with Verilator.

## Separation from the Focused E2E List

Keep these two suites strictly separate:

| Suite | Location | Purpose | Cases | Execution Style |
| :--- | :--- | :--- | :---: | :--- |
| **Focused E2E Regression** | [focused-lists/](../tests/ui-scenarios/focused-lists/manifest.json) & [focused-preset-test-lists.md](focused-preset-test-lists.md) | Catch regressions quickly in fewer runs using multi-turn (`turns >= 2`) end-to-end flows | 35 | AWS Bedrock (`scripts/test-all.sh focused-live`) |
| **Comprehensive Capability & Integration Reference** | [capability-suite/](../tests/ui-scenarios/capability-suite/manifest.json) & this guide | Exhaustive one-shot capability coverage + editor integration reference + triage HTML report | 79 | AWS Bedrock (default) or OpenAI (`--provider openai`) |

## Execution Commands

All commands run from the repository root and write outputs strictly inside `temp/TEMP_*`:

```bash
# 1. Deterministic manifest, schema, contract-anchor, handler-parity & report checks
npm --prefix tests/ui-scenarios run test:fixture

# 2. Generate pure zero-JS static HTML reference catalogue (no model calls or services)
npm --prefix tests/ui-scenarios run test:capabilities -- --catalog-only --output ../../temp/TEMP_ai_capability_catalog

# 3. Validate selection & provider credentials without calling a model
npm --prefix tests/ui-scenarios run test:capabilities -- --tag smoke --dry-run

# 4. Run a smoke slice with real services + AWS Bedrock (default)
npm --prefix tests/ui-scenarios run test:capabilities -- --tag smoke --output ../../temp/TEMP_ai_capability_smoke

# 5. Run Spec Editor & Circuit Designer UI integration checks on OpenAI
npm --prefix tests/ui-scenarios run test:capabilities -- --category editor_integration,circuit_integration --provider openai --output ../../temp/TEMP_ai_capability_ui

# 6. Compare against an earlier report.json to highlight regressions/fixes
npm --prefix tests/ui-scenarios run test:capabilities -- --tag smoke --baseline ../../temp/TEMP_prev/report.json --output ../../temp/TEMP_ai_capability_cmp
```

## Interpreting `report.html`

The runner generates a **pure zero-JS, offline static HTML file** (`report.html`) alongside `report.json`:

- **Anchor jump bar & quick triage**: Jump directly to **Failures & Drift** or any of the 16 category tables.
- **What It Was Supposed to Test** & **Expected Behavior**: Exact designer interaction, prompt, and verifiable invariants.
- **Actual Outcome & Stage**: First failure stage, detected failure cues (`step_limit`, `tool_args_error`, `structured_output_error`, `ui_contract_mismatch`, `expectation_drift`, etc.), steps, and token counts.
- **What Failure Means**: Distinguishes **Product / Service Bug**, **UI Integration Defect**, **Model / Prompt Adherence**, **Expectation / Contract Drift**, and **Environment / Prerequisite**.
- **Debug & Re-evaluation**: Points to exact `code_refs`, logs/SQLite/JSONL hints, relative evidence artifacts, and the **reevaluation_trigger** explaining when a design change means updating expectations rather than fixing code.

## Updating Expectations After Code/Design Changes

Cases with `expectation_status: "drift_suspected"` highlight known gaps between code and [ai-assistant.md](ai-assistant.md) (such as `CAP-SP-07` for `AS-17` parameterized RTL vs. `spec.yaml`, `CAP-INT-SE-01` for `AS-29` vs. `App.tsx`, and `CAP-CN-03` for excluded Circuit ops like `set_fsm`). When a product change intentionally alters behavior, update the corresponding case in [manifest.json](../tests/ui-scenarios/capability-suite/manifest.json), its handler, and [ai-assistant.md](ai-assistant.md) together, then re-run `npm --prefix tests/ui-scenarios run test:fixture`.
