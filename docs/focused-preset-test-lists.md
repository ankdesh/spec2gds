# AI Assistant `focused` Preset Test Lists

This catalog defines the **multi-turn end-to-end regression suite** (35 cases) for the **AI Assistant** `focused` preset in **spec2hw**. It separates **UI-based execution** (Playwright over real Assistant, **Spec Editor**, and **Circuit Designer** interfaces) from **Headless / API execution** (`spec2gds-assistant`, `ai-assistant/scripts/request.mjs`, and HTTP/Harness endpoints).

For the separate **comprehensive one-shot capability & Spec Editor / Circuit Designer integration reference suite** (79 cases with a zero-JS static `report.html` triage matrix), see the [AI Assistant Capability & Integration Reference Suite](ai-assistant-capability-suite.md).

Both tracks run against **Amazon Bedrock** (`amazon-bedrock`) via a test-runner-generated `--patch` overlay (`SPEC2GDS_TEST_PATCH`), with Bedrock also the default product configuration in [cordis.patch.yml](../ai-assistant/profile/cordis.patch.yml).

## Clarification and Failure-Cue Rules

- **Designer requests**. Describe the design and desired result in UI prompts. Test code can check internal behavior without naming AI Assistant tools, internal formats, or clarification controls in the request.
- **Strict clarification contract**: Well-specified requests must complete without spurious `ask_user_question` or `required_fields` interruptions; an unexpected clarification wait fails the case. Dedicated clarification cases (`UI-L2-04`, `UI-L4-03`, `HL-L4-02`) intentionally omit a required detail and provide deterministic answers.
- **Evidence retention**: Every run writes `summary.json`, `failure-cues.md`, native JSONL transcripts, SQLite records, `.spec` snapshots, and (for UI runs) Playwright traces and final screenshots captured before service shutdown under `temp/TEMP_focused_eval_*`.
- **Canonical manifest**: [manifest.json](../tests/ui-scenarios/focused-lists/manifest.json) is the machine-readable source of truth consumed by `ui_runner.ts`, `headless_runner.ts`, and `manifest.test.ts`.

---

## Track A — UI Execution (`UI-L1` to `UI-L4`)

Executed by [ui_runner.ts](../tests/ui-scenarios/focused-lists/ui_runner.ts) with real Chromium pages.

### List 1 (2–3 Turns): Spec Development from Scratch (`list1`)

| ID | Turns | Starting State | Scenario & Assertions | Primary Failure Cues |
| :--- | :---: | :--- | :--- | :--- |
| `UI-L1-01` | 2 | Unbound `/launch` | Create an empty **Spec** via the new-conversation dialog (`flow_create_empty_spec`), open the bound **conversation**, send a text-only overview/title update (`flow_edit_spec`), and confirm the saved `.spec` file in **Spec Editor**. | Unbound dialog flow start, destination binding handoff, first-edit completion |
| `UI-L1-02` | 3 | Unbound `/launch` | Create a new **Spec** containing an 8-bit combinational adder **Component** (`flow_create_spec_with_component`), click **Approve architecture**, then open **Spec Editor** to run **Verify Component** and **Generate RTL**, asserting lint and Verilator simulation pass. | Bedrock `structured_output` adherence, port range formatting (`7:0` vs scalar `null`), RTL validity |
| `UI-L1-03` | 3 | Unbound `/launch` | Create a new **Spec** containing a 16-bit up/down counter **Component**, click **Approve architecture**, click **Open Spec conversation**, and append a description note (`flow_edit_spec`), asserting saved description updates while SV bytes stay verbatim. | Sequential SV generation, destination conversation continuation, SV preservation |
| `UI-L1-04` | 3 | Unbound `/launch` (`--require-designer-approval`) | Create a 4-bit priority encoder **Spec** under restricted policy, click **Approve architecture**, confirm `.spec` stays unchanged while `ready`, follow **Review in Spec Editor**, and click **Approve** in **AI Assistant submission history**, confirming Assistant shows `Saved`. | Restricted policy UI sync, Spec Editor approval receipt polling |
| `UI-L1-05` | 3 | Unbound `/launch` | Request a timer **Component**, click **Revise architecture** with feedback, verify replacement review renders, and click **Approve architecture**, asserting only one `.spec` file is created and revision feedback is applied. | Architecture revision flow ancestry, stale review isolation |

### List 2 (2–3 Turns): Circuit Design with Spec (`list2`)

| ID | Turns | Starting State | Scenario & Assertions | Primary Failure Cues |
| :--- | :---: | :--- | :--- | :--- |
| `UI-L2-01` | 3 | Seeded Spec (`add16`, `reg16`, empty entry **Design**) | Open the **Design** in **Circuit Designer**, launch **AI Assistant** (`/launch/circuit`), place both **Component** instances and wire their data/control nets via `prepare_circuit_proposal`, click **Send to Circuit Designer**, accept draft, and click **Save to Spec**. | `focused` 3-step budget (`get_bound_context` + `prepare_circuit_proposal`), Circuit-to-Spec save |
| `UI-L2-02` | 3 | Copy of [hierarchy.spec](../samples/hierarchical_add_invert8/hierarchy.spec) | Open `design_add_invert8_impl` in **Circuit Designer**, launch **AI Assistant**, ask a read-only topology explanation, then request adding a boundary status port and net, click **Send to Circuit Designer**, and **Save to Spec**, asserting leaf SV stays untouched. | Read-only vs write turn distinction, boundary terminal addition |
| `UI-L2-03` | 3 | Seeded `add32` leaf + empty 64-bit wrapper **Design** | Launch **Circuit Designer** **AI Assistant**, place `u_low` and `u_high` instances of `add32` with `{lsb, width}` subrange slices (`31:0`, `63:32`) and carry chain, **Send to Circuit Designer**, **Save to Spec**, then run **Verify Design** and **Generate RTL** in **Spec Editor**. | Endpoint slice object `{lsb, width}` formatting, hierarchical RTL generation |
| `UI-L2-04` | 3 | Seeded Spec + **Design** in **Circuit Designer** | Submit an underspecified Circuit request omitting instance and boundary port names, confirm the `required_fields` or `ask_user_question` card appears, submit concrete values in the UI, and complete **Send to Circuit Designer** and **Save to Spec**. | Circuit `required_fields` form submission, `3 + 1` clarification step allowance |

### List 3 (2–3 Turns): Starting from a Stable Spec & Adding More (`list3`)

| ID | Turns | Starting State | Scenario & Assertions | Primary Failure Cues |
| :--- | :---: | :--- | :--- | :--- |
| `UI-L3-01` | 2 | Copy of [single_component_with_rtl.spec](../samples/minimal/single_component_with_rtl.spec) | Open in **Spec Editor**, launch document-bound **AI Assistant**, add an active-high `enable` scalar input port gating the output logic, click **Approve architecture**, and verify saved ports and **Verify Component** pass. | Existing-port preservation on `upsert_component_port`, SV gating |
| `UI-L3-02` | 3 | Copy of [and_reg32write.spec](../samples/basic_and_reg32write/and_reg32write.spec) | Launch document-bound **AI Assistant**, add a new parity-checker leaf **Component** (`flow_add_component`), approve architecture, then add an instance of it to `design_hello_top_*` (`flow_edit_spec`), preserving existing **Components** and SV. | `flow_add_component` vs `flow_edit_spec`, VLNV reuse, multi-entity preservation |
| `UI-L3-03` | 3 | Copy of [round-robin-arbiter.spec](../samples/arbiter/round-robin-arbiter.spec) | Launch **Component**-scoped **AI Assistant** (`/launch/spec`), append a behavior note (must skip architecture review and preserve SV bytes), then request creating a second top-level **Component** and verify scope-boundary refusal with zero writes. | `scope=entity` writable boundary enforcement, text-only detection |
| `UI-L3-04` | 3 | Copy of [system.spec](../samples/parameterized_top/system.spec) | Launch document-bound **AI Assistant**, append a narrative block and refine the **Component** description while preserving all parameters and constant context, then run **Verify Component** and **Generate RTL** in **Spec Editor**. | Parameterized Spec context fidelity, parameter preservation |

### List 4 (4–6+ Turns): Extended Multi-Turn, Reload & Failure/Recovery Bounds (`list4`)

| ID | Turns | Starting State | Scenario & Assertions | Primary Failure Cues |
| :--- | :---: | :--- | :--- | :--- |
| `UI-L4-01` | 5 | Unbound `/launch` | Create leaf **Component** **Spec** → add 2nd leaf **Component** → create composite entry **Design** → open in **Circuit Designer**, add boundary port + net, **Save to Spec** → **Verify Design**, **Generate RTL**, and simulate. | Cross-surface Spec↔Circuit↔RTL roundtrip, multi-turn context freshness |
| `UI-L4-02` | 5 | Copied Spec A & Spec B | Launch **AI Assistant** on Spec A while Spec B is open in **Spec Editor**; start flow, reload **AI Assistant** mid-review, approve, restart Spec service, run follow-up edit on A, and confirm Spec B is unchanged. | Binding permanence across reload and service restart, edit-lease renewal |
| `UI-L4-03` | 4 | Unbound `/launch` | Request an underspecified counter (omitting bit width and reset polarity), verify `ask_user_question` card appears, answer in UI, verify `flow_create_spec_with_component` runs, **Approve architecture**, and verify saved `.spec`. | `clarifiedTurns` `+1` step allowance (`3 → 4`), UI question-card completion |
| `UI-L4-04` | 4 | Seeded single-component Spec | Start an `Edit text…` private draft in **Spec Editor**, mutate the **Spec** via external transaction or parallel edit, verify stale/pending-updates handling preserves the Editor draft, and verify a fresh retry succeeds. | `STALE_REVISION` handling, **Spec Editor** draft preservation |
| `UI-L4-05` | 4 | Restricted Spec + Circuit | (a) Reject restricted proposal in **Spec Editor** and confirm Assistant reports failed/rejected without false save; (b) request unsupported VLNV rename (`supported=false`); (c) request invalid Circuit endpoint and verify explicit error without silent retry. | First-failure stop, no false completion claims, structured UI diagnostics |

---

## Track B — Headless / API Execution (`HL-L1` to `HL-L4`)

Executed by [headless_runner.ts](../tests/ui-scenarios/focused-lists/headless_runner.ts) with zero browser DOM.

### List 1 (2–3 Turns): Spec Development from Scratch (`list1`)

| ID | Turns | Starting State | Scenario & Assertions | Primary Failure Cues |
| :--- | :---: | :--- | :--- | :--- |
| `HL-L1-01` | 2 | Unbound headless session | Trigger `flow_create_empty_spec` via Harness HTTP/session API, assert creation receipt and confirmed destination binding, then run text-only `flow_edit_spec` on destination session and verify disk `.spec`. | Headless unbound flow launch, destination session creation |
| `HL-L1-02` | 3 | Unbound headless session | Trigger `flow_create_spec_with_component` (8-bit adder), approve via `/spec2gds-api/architecture-reviews/:id/approve`, verify applied receipt, lint, and Verilator simulation. | Bedrock `structured_output` compliance in headless mode |
| `HL-L1-03` | 3 | Unbound + restricted Spec service | Create counter **Spec** under `--require-designer-approval`, approve architecture via API, confirm submission remains `ready` and `.spec` unchanged, then approve via Spec `/assistant/proposals/:id/approve` and assert applied receipt. | Restricted submission state transitions via API |
| `HL-L1-04` | 3 | Unbound headless session | Start creation flow, call `/revise` with feedback, assert replacement flow retains original request + feedback, then call `/cancel` and assert zero `.spec` files created. | Flow revise/cancel API invariants |

### List 2 (2–3 Turns): Circuit Design with Spec (`list2`)

| ID | Turns | Starting State | Scenario & Assertions | Primary Failure Cues |
| :--- | :---: | :--- | :--- | :--- |
| `HL-L2-01` | 2 | Seeded Spec + **Design** in Circuit | Run `ai-assistant/scripts/request.mjs --domain circuit` for a topology/port summary; assert `get_bound_context` ran, zero proposals were created, and step count `<= 3`. | Headless Circuit read-only fidelity and step budget |
| `HL-L2-02` | 3 | Seeded Spec + **Design** in Circuit | Run bound Circuit turn to place `add16` and `reg16` instances and connect net; assert `prepare_circuit_proposal` reaches `ready` in `<= 3` steps, send via `/spec2gds-api/reviews/:id/actions`, accept draft, and **Save to Spec** via Circuit API. | Circuit proposal schema validity on Bedrock, 3-step limit |
| `HL-L2-03` | 3 | Seeded `add32` + 64-bit **Design** | Propose slice wiring (`{lsb, width}` subranges) via headless Circuit turn, send and **Save to Spec** via API, and verify exact slice bounds in Spec snapshot. | `{lsb, width}` slice authoring without `interactiveForms` |
| `HL-L2-04` | 2 | Seeded Spec + **Design** (`interactiveForms: false`) | Submit an underspecified Circuit edit in headless mode; assert explicit missing-input/unsupported stop with zero mutations and no hanging `proposal_inputs` row. | Headless missing-input contract (`AS-08`) |

### List 3 (2–3 Turns): Starting from a Stable Spec & Adding More (`list3`)

| ID | Turns | Starting State | Scenario & Assertions | Primary Failure Cues |
| :--- | :---: | :--- | :--- | :--- |
| `HL-L3-01` | 2 | Copy of `single_component_with_rtl.spec` | Run `uv run spec2gds-assistant` CLI with a text-only timing note append; assert a succeeded flow or a receipt wait, valid `last-run.json`, and identical SV bytes. Restart the Spec service and verify that the original proposal has one durable applied receipt at the saved revision. | `spec2gds-assistant` CLI with `SPEC2GDS_TEST_PATCH`, SV preservation |
| `HL-L3-02` | 3 | Copy of `and_reg32write.spec` | Run `uv run spec2gds-assistant` requesting a new parity checker leaf **Component**; assert exit code `2` at architecture wait, approve via flow API, and verify applied receipt plus existing **Components** intact. | CLI exit code `2` wait handoff, `flow_add_component` integrity |
| `HL-L3-03` | 3 | Copy of `hierarchy.spec` | Bound document session updating `design_add_invert8_impl` description and adding a narrative block (`flow_edit_spec`); assert applied receipt and clean RTL generation. | Composite Spec preservation during document edits |
| `HL-L3-04` | 2 | Copy of `round-robin-arbiter.spec` (`scope=entity`) | Verify entity-scoped port description update succeeds and top-level **Component** creation fails cleanly at the writable-boundary guard. | `scope=entity` boundary enforcement in headless mode |

### List 4 (4–6+ Turns): Extended Multi-Turn, Step-Budget, First-Failure Stop & Repeatability (`list4`)

| ID | Turns | Starting State | Scenario & Assertions | Primary Failure Cues |
| :--- | :---: | :--- | :--- | :--- |
| `HL-L4-01` | 5 | Unbound headless session | Multi-turn **Spec** development via API: create leaf → add second leaf → create an empty entry **Design** with architecture approval → wire the Design and save via Circuit APIs → refine narrative → run `rtl.generate` and Verilator simulation. | Long-horizon multi-turn consistency in `focused` preset |
| `HL-L4-02` | 4 | Seeded Spec + Circuit (`ask_user_question` enabled) | Deliberately omit instance/clock name in a bound turn, assert `ask_user_question` pause, supply answer via Harness user-questions API, and assert step 4 completes proposal without `step-limit` failure. | `clarifiedTurns` `+1` step budget enforcement |
| `HL-L4-03` | 4 | Seeded Spec A & Spec B | (a) Request editing Spec B from Spec A session and verify target-mismatch stop with zero B mutations; (b) bump Spec A revision externally and verify `STALE_REVISION` followed by clean fresh-context retry. | Target mismatch (`AS-04`) and stale revision (`AS-15`) |
| `HL-L4-04` | 4 | Seeded Spec + Circuit | Request invalid endpoint and unsupported VLNV rename; inspect JSONL (`tool/call`, `tool/result`, `turn/end`) to assert first-failure stop (no in-turn repair loop) and structured diagnostic fields. | First-failure stop (`AS-19`), diagnostic envelope (`AS-20`) |
| `HL-L4-05` | 4 | Fresh seeded fixtures per repeat | Configurable repeatability sweep (`--repeats`, default `3` for `HL-L4-05`) over core 2–3 step Spec and Circuit cases, emitting pass rate, `step-limit`, `max-tokens`, `ToolArgsError`, spurious clarification rate, and Bedrock token totals. | Stochastic reliability metrics on AWS Bedrock |

---

## Coverage and rollout

Each manifest entry has an `AS-xx` mapping to the [Assistant acceptance
requirements](ai-assistant.md). Test tool boundaries with fixed model responses.
Test durable source changes, access, approvals, and receipts with real services.
Use Playwright to verify the designer controls and private drafts.

The original 29 November 2026 Bedrock baseline recorded 4 of 13 UI passes and
5 of 12 headless passes. It used one repeat per case. List 4 was unverified.
Keep those results with their original evidence. Use the new profile to record
new evidence. Start interactive batches with `HL-L2-01`, `HL-L2-02`, and
`UI-L2-01`. Use fresh output for each run.


## Execution Commands

```bash
scripts/test-all.sh focused-live --dry-run
scripts/test-all.sh focused-live

# Headless/API Track (Lists 1–3, AWS Bedrock overlay)
npm --prefix tests/ui-scenarios run test:focused:headless -- --list list1,list2,list3 --output ../../temp/TEMP_focused_eval_headless_l1_l3

# UI Playwright Track (Lists 1–3, AWS Bedrock overlay)
npm --prefix tests/ui-scenarios run test:focused:ui -- --list list1,list2,list3 --output ../../temp/TEMP_focused_eval_ui_l1_l3

# Extended List 4 or targeted single case / repeat override
npm --prefix tests/ui-scenarios run test:focused:ui -- --list list4 --output ../../temp/TEMP_focused_eval_ui_l4
npm --prefix tests/ui-scenarios run test:focused:headless -- --case HL-L1-02 --repeats 3 --output ../../temp/TEMP_focused_eval_single
```
