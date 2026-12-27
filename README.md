# spec2hw

spec2hw is a specification-first hardware design platform.
It combines a structured Spec Editor, an independent Circuit Designer, an integrated Verification Planner, and an AI Assistant with service-validated transactions.

## Learn the system

Start with the [hands-on HTML tutorials](docs/tutorials/index.html). Nine core guides
take a 16-bit adder from its first Spec to a saved circuit and an RTL project.
Each guide includes a prepared start, action-by-action expected results, and a saved-state check. Optional guides
cover Diagnostics, Activity outputs, Catalog reuse, Circuit Designer, AI Assistant controls, Verification Planner, and SystemC.
See [environment setup and checkpoints](docs/tutorials/setup.html) before starting.

## System at a Glance

```mermaid
flowchart LR
    SE[Spec Editor] --> S[Spec service]
    S -->|projection and Save to Spec| C[Circuit Designer]
    S -->|Activity Snapshot| V[Verification Planner]
    A[AI Assistant] -->|validated changes| S
    A -->|reviewed proposals| C
```

```mermaid
flowchart LR
    User["Designer"] --> SpecUI["Spec Editor"]
    SpecUI --> SpecAPI["Spec API"]
    SpecAPI --> Package[".spec Package<br/>IP-XACT + Narrative + Annotations"]
    SpecAPI -->|"Source-Owned Projection"| CircuitAPI["Circuit Service"]
    CircuitUI["Circuit Designer"] --> CircuitAPI
    CircuitAPI --> CircuitFile[".circuit.json<br/>Independent Circuits"]
    CircuitAPI -->|"Validated Source Commit"| SpecAPI
    User --> CircuitUI
    Assistant["AI Assistant"] -->|"Validated Submissions"| SpecAPI
    Assistant -->|"Reviewed Proposals"| CircuitAPI
```

### Source of Truth Rules
- A `.spec` package is authoritative and saved by the Spec API.
- A local circuit is managed by the Circuit client and saved as `.circuit.json`.
- A source-bound circuit is an editable projection; **Save to Spec** commits validated changes back to the `.spec` container.
- Leaf Component interface previews are read-only. Circuit Designer can open or create the Component's implementation when the designer has edit access.
- Valid Spec assistant proposals save automatically by default. Launch with `--require-designer-approval` to require manual review.
- On a source-bound circuit, accepting a proposal stages a private draft; **Save to Spec** commits to the `.spec` file.

See the [Documentation Index](docs/README.md) for architecture and flow references.

### Core Documentation Guides
- **Architecture**: [System Architecture](docs/architecture.md) and [End-to-End Flows](docs/flows.md).
- **Spec Editor**: [Spec Editor and Specification Service](docs/spec-editor.md).
- **Circuit Designer**: [Circuit Designer](docs/circuit-designer.md) and [Spec-Circuit Integration Architecture](docs/spec-circuit-integration-architecture.md).
- **Verification Planner**: [Verification Planner](docs/verification-planner.md).
- **AI Assistant**: [System Contract](docs/ai-assistant.md), [Operations & Verification](docs/ai-assistant-operations.md), and [Reusable Flows](docs/ai-assistant-flows.md).
- **Activities & Code Generation**: [Activity SDK](docs/activity-sdk.md), [Deterministic RTL Generation](docs/rtl-generation.md), [RTL Language Examples](docs/rtl-language-examples.md), and [SystemC Activities](docs/systemc-activities.md).
- **Development & Standards**: [Development Guide](docs/development.md), [Python Code Guide](docs/python-code-guide.md), [Testing Strategy](docs/testing-strategy.md), and [Canonical Terminology](docs/TERMINOLOGY.md).

### Verification Planner Service
The independent **Verification Planner** (`testplan-service`, port `6016`) provides snapshot-bound Test Plan authoring, Coverage & Evidence evaluation, and reference artifact generation.
Run it separately in the root virtual environment:

```bash
uv sync --all-packages
uv run verification-planner --host 127.0.0.1 --port 6016 --storage-dir verification-data
uv run python -m pytest testplan-service/tests -q
```

## Prerequisites

Install these tools before setting up the repository:

- Python 3.12 or newer and [`uv`](https://docs.astral.sh/uv/);
- Node.js 24.2+ for the combined stack (Circuit alone requires 24+;
  Assistant alone also supports 22.19+ in the 22.x line);
- `lsof`, which the combined launcher uses to verify listener processes and
  report port conflicts; and
- GNU Make and Verilator 5.x when running the complete Python/RTL test suite.

`uv` creates and manages the root `.venv`; the AI Assistant is a Node/Harness
product and has no Python environment.
The combined `scripts/serve-all.sh` launcher targets Linux or WSL. It uses
`/proc` to identify the processes it starts.

## Set up and run everything

Install the root Python project and the JavaScript workspaces from a clean checkout.
Setup installs the committed `@ankdesh` package archives and compiles the Assistant bundles.
GitHub package credentials are not required. Public npm dependencies still need network access.

```bash
# Run the complete environment setup (Python, Circuit Designer, and AI Assistant)
scripts/setup-all.sh
```

See [Assistant operations](docs/ai-assistant-operations.md#setup-and-package-release) for
package setup, tests, state, and packaging. The application uses published
Harness packages; a local Harness checkout is not required.
See [Harness package releases](docs/harness-packages.md) for package publication and adoption details.

The focused Python CLIs use the root uv environment and the built internal Harness
product. See [CLI flows](docs/ai-assistant-operations.md#cli-flows) for architecture
approval, restricted content decisions, exact-file targets, conflicts, and run records.

For model-backed replies, configure credentials for Amazon Bedrock, the default
provider, before launch. To use OpenAI, set `ASSISTANT_MODEL_PROVIDER=openai`
and configure `OPENAI_API_KEY`. You can open the applications without model
credentials. See [model configuration](docs/ai-assistant-operations.md#configuration-and-limits).

```bash
scripts/serve-all.sh start
```

The launcher prints browser URLs using the detected LAN IPv4 address. From
another computer, open the printed Spec Editor (`6010`), Circuit Designer
(`6012`), or AI Assistant (`6013`) URL. If automatic detection selects the
wrong interface, set the bind address to the LAN IP of this machine:

```bash
scripts/serve-all.sh start --host 192.168.1.50
```

Use `--public-host` to set the address advertised for wildcard-configured
services. Most services bind to `0.0.0.0` by default. The Assistant binds to
the detected LAN address and the launcher checks readiness at that address.
Verification Planner uses a wildcard bind when selected through the combined
launcher with the standard configuration. If the host firewall is enabled, allow
the configured TCP ports for LAN access. Run snapshots, logs, and process records are under
`temp/TEMP_serve-all/`. To include Verification Planner, Log Viewer, and
Tutorials, use `--services all`. To choose services, assign ports from a range,
or host a tutorial video release, see the [combined launcher guide](docs/development.md#combined-launcher).
Open the printed AI Assistant URL directly or launch it from Spec Editor or
Circuit Designer. The Assistant uses a shared Web identity and checks the
browser's Host and Origin.

```bash
scripts/serve-all.sh stop
```

After rebuilding or changing source, replace the running development stack so
the browser cannot remain attached to an older Assistant bundle:

```bash
scripts/serve-all.sh restart
```

`start` checks the effective addresses and ports. It reports untracked conflicts
with their PIDs and leaves those listeners running.

### Shared hosting

One hosted environment supports independent work in multiple browsers and tabs.
The default Spec root is `specs/` in this repository. To use another existing
directory, start with:

```bash
scripts/serve-all.sh start --spec-root /srv/specs
```

Each designer creates a directory below that root. The picker and Spec API can
open and create `.spec` files only in the root and its subdirectories. Spec names
must be unique within one directory. Lists and directories remain shared.

An in-use file opens read-only in an independent tab and shows the active
participants and time remaining. Select **Resume editing** to acquire available
access, **Take over editing** to end the active editing context after confirmation,
or **Create Copy…** to start from a copy of the saved Spec. Closing just the
Spec Editor tab lets linked views and jobs retain access. **File → Close Spec**
ends access for the entire context. See [shared hosting and edit access](docs/spec-editor.md#shared-hosting-and-edit-access).

Generated output is stored under `<file>.spec.artifacts/generated/`. Circuit
Designer preferences are saved in the browser. Existing standalone Circuits,
Test Plans, and Assistant conversations remain shared when deliberately opened.
This environment has no designer accounts or authentication.

Verification Planner can also start independently. Use `--host 0.0.0.0` when
it must accept LAN connections.

The commands above use the tracked defaults in `config/services.json`. See
the [Development Guide](docs/development.md#2-shared-service-configuration) before using different
addresses or ports.

## Configure service addresses

The combined spec2hw launcher, its applications, and the Spec Catalog service read
[`config/services.json`](config/services.json).
It contains the bind host, port, and base path for each service and UI,
including `spec_editor.dev_ui`, `spec_catalog`, `verification_planner`, and `logging.viewer`.
For the combined launcher, use [serve-all.toml](config/serve-all.toml) for common
options. The command line takes precedence over TOML. Use `--service-config PATH`
to select a detailed JSON file. Omitted fields use the shared packaged defaults.
An explicitly selected missing file or invalid value fails startup.

```bash
scripts/serve-all.sh start --service-config "$PWD/config/services.json" \
  --public-host design-host.example --spec-port 6420 --circuit-port 6421 \
  --circuit-ui-port 6422 --assistant-port 6423 --catalog-port 6427
```

The combined launcher also accepts `--host` for the selected listeners. Individual
listeners accept `--host`, `--port`, `--public-host`, and `--service-config`.
A Spec service or Assistant override updates its service and UI addresses together.
Their configured service/UI listener fields must agree. Circuit Designer keeps
separate service and UI listeners; its combined `npm run dev --` command uses
`--host`/`--port` for the service and `--ui-host`/`--ui-port` for the UI.
Development and preview servers fail if the selected port is occupied.

Concrete endpoint hosts remain authoritative. Wildcard binds (`0.0.0.0` or `::`)
use `public_host` in browser links and the matching loopback address in local
checks and proxies. The Assistant is the exception for local checks because
it requires a concrete bind address. `public_host: "auto"` detects the preferred outbound IPv4
address, with a hostname fallback. The combined launcher resolves it once per run.
IPv6 authorities use brackets in URLs.

Network environment settings, including `SPEC2GDS_SERVICE_CONFIG`,
`SPEC2GDS_PUBLIC_HOST`, service host/port/URL aliases, Assistant allowlists,
and browser `VITE_*` endpoints, have no effect. Credential, storage, and
logging environment settings retain their existing rules.

Unified file logging is disabled by default. Enable concise operational logs
with `SPEC2GDS_LOGGING=ON`; add boundary data and model request/response
objects with `SPEC2GDS_LOG_LEVEL=debug`. All applications append to the single
file configured under `logging.file`. At its configured size limit the file is
compacted in place so only the newest complete entries remain; no backups are
created. Start the color-coded local viewer with:

```bash
uv run spec2gds-log-viewer
```

See the [Development Guide](docs/development.md#3-unified-logging-system) for filters, redaction, and the event
format.

The Circuit service reads the shared configuration on direct startup:

```bash
cd circuit-designer
npm run service -- --service-config ../config/services.json --port 6421
npm run dev -- --service-config ../config/services.json --port 6421 --ui-port 6422
npm run preview:standalone -- --service-config ../config/services.json
```

The Circuit UI reads Assistant links from the service directory. Use
`--no-shared-directory` for a Circuit service that does not need that optional
integration. Independent capabilities remain available at
`GET /api/circuit-designer/v1/capabilities`.

The Spec Editor exposes **AI Assistant ↗** in its toolbar; Circuit Designer
uses **Tools → AI Assistant**. Circuit Designer opens a conversation bound to
the active Circuit. Spec Editor opens a conversation bound to the current Spec,
or an unbound conversation when no Spec is open. A Spec-bound conversation can
create and refine supported content throughout that Spec. Use **Options →
Explore with AI Assistant** on a Component or Design for a narrower conversation.

Unbound Assistant conversations discuss general hardware topics and create a new
specification document. Editing an existing document requires an exact document binding.
The system contract defines approval, scope, and validation rules.

Use `uv run spec2gds-spec-service --require-designer-approval` or
`scripts/serve-all.sh start --require-designer-approval` for restricted Spec content
saves. Idle views follow incoming changes. Inline drafts retain their text and
original revision. See [Spec Editor and Specification Service](docs/spec-editor.md#4-spec-service-revisions-and-approval-modes)
and [Assistant acceptance checks](docs/ai-assistant-operations.md#acceptance-matrix).
Configuration and execution limits are defined in
[Assistant operations](docs/ai-assistant-operations.md#configuration-and-limits).

## Run only the Spec Editor

Python development uses `uv` and the repository virtual environment.

```bash
uv sync --all-packages
uv run spec2gds-server
```

Open `http://SERVER_IP:6010/editor`. Use **File → New Spec** to enter a name
and get a suggested filename. Use **File → Open Spec** to browse files under
Spec root. **More options** accepts an exact server-local path. Edit the
display name on the document cover. **Save to Spec** validates and saves each
draft. See [Spec Editor menu operations](docs/spec-editor.md#menu-operations).

Use the top-level **Components → Options → Add component** and **Designs →
Options → Add design** commands to create name-only IP-XACT entities. New
entities use the editor defaults `spec2gds.local:work:<name>:1.0`, and new
designs become entry designs. These underlying IP-XACT identity fields are not
shown in the normal document view. Component and design sections provide
**Edit text** for the introductory paragraph beneath the heading. Entry-design
sections also provide **Add component instance**: enter a unique instance name
and choose any component defined at the specification’s top level.
Every design section begins with a revision-derived SVG circuit preview before
its authoritative instance and connection tables. The preview uses the same
automatic layout and visual exporter as Circuit Designer, can be expanded or
downloaded, or opened directly in Circuit Designer for round-trip editing. It
is regenerated after every accepted source change without
adding an image asset to the `.spec` package. Unsupported interface topology
is reported beside the preview; a connection that cannot be represented safely
shows an unavailable message while leaving the source tables accessible.
Saved Circuit Designer cycle edges appear in this preview and in SVG/PNG
exports. They divide the canvas into pipeline stages, default to
one implicit `clk` domain, and are persisted as validated semantic timing
annotations; see [the Circuit Designer guide](docs/circuit-designer.md#4-pipeline-stages-and-timing-analysis).
Leaf Component Sections support wire ports and named packed struct ports.
Define shared types and Spec-wide parameters in the Spec overview. Then use the
Ports options to select a type and enter its parameter bindings. Transactional
ports remain visible and read-only. Wire and member ranges can use an expression
such as `DATA_WIDTH-1:0`. Use
**Save to Spec** to validate and save a draft, or **Cancel** to discard it.

Components and designs also expose **Options → Add SystemVerilog section…**.
The optional singleton is an IEEE 1800-2017 module body, edited with CodeMirror
and validated with Verilator 5.x when available. Saved bodies render inline;
Edit preserves rejected/stale drafts and Delete requires confirmation. See
[Spec Editor sections](docs/spec-editor.md#3-component-and-design-sections) for package layout, API, limits,
validation, and extension instructions.

The **Circuit** menu lists available designs and components. Eligible document
sections also expose **Options → Open in Circuit Designer** beside their headings, while
**Options** lists AI Assistant exploration, registered actions, and compatible Activities directly. The Overview section provides **Options → Edit overview text…** for authoring specification notes directly into the document. Empty menus show **No options available**. The server exposes
interactive API docs at `http://SERVER_IP:6010/docs`.

Launching a leaf Component shows its interface preview. Open its SystemVerilog
section or create an implementation from Circuit Designer. A Component with an
internal Design or an FSM opens that implementation. See [Circuit Designer](docs/circuit-designer.md#3-application-menubar).

The current editor intentionally accepts the narrow IP-XACT profile authored
by spec2hw. To keep the document focused, it does not display bus interfaces,
port maps, channels, interface connections, or bus/abstraction protocol
definitions. The `.spec` file preserves those values. Circuit Designer can
connect whole structs and individual struct members. Unused transactional and
empty legacy struct ports appear in the projection’s omission report.

## Combined launcher details

After completing [the setup above](#set-up-and-run-everything), start the Spec
Editor, Circuit Designer service and UI, AI Assistant, and Spec Catalog together:

```bash
scripts/serve-all.sh start
```

Use `scripts/serve-all.sh restart` after rebuilding or changing configuration.
Stop the recorded process groups with:

```bash
scripts/serve-all.sh stop
```

Stop and restart use saved process identities and group IDs, even after the
configuration changes. They retain unrelated listeners. Startup failures clean
up only the processes created by that run. Run evidence is in `temp/TEMP_serve-all/`.

## Build specification Activities

Python teams can build host-neutral Activities against a deterministic, full
source snapshot. Activity code selects information through the stable
`context.spec.high` query API or the detailed typed `context.spec.low` API, and
returns a validated report, artifacts, and optional review-gated source
proposals. It never reads or mutates the live editor session.

The public contracts live in `spec2gds.spec.activities`. See the
[Activity SDK guide](docs/activity-sdk.md). The SDK intentionally does not
choose a queue, worker process, storage service, or monitoring mechanism.

In Spec Editor, open a Spec and select an Activity from **Options**. The menu
shows availability warnings and disables unavailable Activities. Open
**Activity** to see job progress and cancel queued or running jobs. The report
shows the server path for Activities that publish a directory. For a successful RTL job,
select **Download RTL project** in **Activity**. Extract the ZIP and run
`make lint` and `make smoke` with Verilator 5.x, GNU Make, and a C++ compiler.

The host persists its single-worker queue in
`generated/.spec2gds/activity-jobs.sqlite3` and immutable run inputs under
`generated/.spec2gds/snapshots/` by default. Queued work survives a service
restart, interrupted running work is requeued from its saved snapshot, and
terminal provenance is saved inside the `.spec` package without changing its
source revision hash. Configure the root and optional extension registrations
through the `activities` object in `config/services.json`.

The deterministic `systemc.generate_at_skeleton` Activity generates a
structural C++17/SystemC TLM 2.0 AT project for one selected design. It preserves
reachable hierarchy, creates supported initiator/target socket bindings, and
publishes a managed project beside the active package under
`<spec-folder>/systemc-at/<document-name>/<entity-name>/`. The Activity returns a
typed report and JSON report artifact. Phase one has no LLM dependency or inferred
performance behavior. Packaged Jinja2 templates format normalized render
contexts while all topology and naming decisions remain in deterministic
Python code. See the [SystemC Activities guide](docs/systemc-activities.md)
for invocation, supported topology, template constraints, and build
instructions.

The `systemc.generate_cycle_accurate` Activity generates a native SystemC
`SC_MODULE` project from a selected design's wire hierarchy and stored
SystemVerilog bodies. It uses a configured Slang-enabled CIRCT installation and
a CIRCT-linked emitter, and publishes separately under
`<spec-folder>/systemc-rtl/<document-name>/<entity-name>/`. Set `CIRCT_PREFIX` to
the installation containing `circt-verilog` and `spec2gds-systemc-emit`; build
the generated project against SystemC 2.3.3 or later. The
[SystemC Activities guide](docs/systemc-activities.md) gives
the source profile, setup, invocation, and build instructions.

The deterministic `rtl.generate` Activity generates a SystemVerilog 2017
project for any selected design. It emits one reusable module per
reachable component, preserves component-owned hierarchy, connects supported
ad-hoc physical wire nets, and publishes a managed project under
`<spec-folder>/rtl/<document-name>/<entity-name>/`. Leaf outputs use explicit
compile-safe defaults unless explicit component/design SV bodies provide
behavior; no clocks, resets, parameters, or testbench are inferred. Bus
interfaces, non-wire ports, symbolic ranges, and
unsupported net shapes are rejected during preflight. See the
[Deterministic RTL Generation guide](docs/rtl-generation.md) for the exact
source profile, report contract, invocation, semantics, and required Verilator 5.x lint
flow. Generate examples under the configured Activity scratch directory with:

```bash
uv run python scripts/generate_rtl_examples.py --check
uv run python scripts/generate_rtl_examples.py --update
```

For frontend work:

```bash
# terminal 1
uv run spec2gds-server --reload

# terminal 2
cd circuit-designer
npm install
npm run dev:editor
```

Open `http://SERVER_IP:6015`. Rebuild the Python-packaged editor with
`npm run build:editor` before committing UI changes.

The sample **Export target details (JSON)** Activity exports all source Sections
for the selected Component or Design and its dependencies. Use **Download JSON**
on its `spec.summary` artifact in the Activity view. The export uses an immutable
saved snapshot, includes hidden protocol details and SystemVerilog content, and
does not run a compiler or change source.

## Run only Circuit Designer

Node.js 24 or newer is required.

```bash
cd circuit-designer
npm install
npm run dev
```

Open `http://SERVER_IP:6012`. The app starts with an empty circuit. Use
**Edit → Begin editing** to edit it, **File → Save changes** to accept the
draft and download a canonical file, or **File → Open circuit** to load an
existing `.circuit.json`.

The canvas has no separate interaction modes. Its compact menubar contains
File, Edit, Components, Selection, Connect, Route, Timing, View, Tools, and Help; the
Inspector defaults closed so the canvas can span the window. Direct gestures
include dragging between free ports, dragging a selected route, wheel zoom,
left-drag pan on empty canvas, and target-aware right-click menus for canvas,
components, selections, routes, bends, junctions, and ports. The Context Menu
key and Shift+F10 provide the same menus from the keyboard. Use **Edit →
Preferences → Actions and shortcuts** to configure shared keyboard and mouse
inputs; right-click itself is reserved for context menus. See the
[Circuit Designer guide](docs/circuit-designer.md).

To use **Open circuit** from the Spec Editor, run both services. A
design projection supports **Edit → Begin Editing** and **Save to
Specification**; the save validates and atomically updates IP-XACT topology and
its semantic layout annotation. Leaf-component previews remain read-only. The
default Spec API (`6010`) and Circuit service (`6011`) already use compatible
settings from `config/services.json`. See the
[Spec-Circuit Integration Architecture](docs/spec-circuit-integration-architecture.md) for
save, conflict, layout, and recovery behavior.

## Run only the optional AI Assistant

```bash
# Setup all workspaces including AI Assistant packages
scripts/setup-all.sh

cd ai-assistant
export OPENAI_API_KEY="..."
npm run dev
```

Open `http://SERVER_IP:6013`. Repeat `npm run build` after changing Assistant
server or web code.

The AI Assistant is optional and does not sit on either editor's critical path.
It checks the configured Spec and Circuit health endpoints when its workspace
chooser opens. Circuit chats can prepare reviewed logical proposals for
component definitions and instances, top-level ports, nets, and endpoint
connections. Spec chats can be bound either to the complete document for
top-level creation or to one existing entity for focused edits. See
[ai-assistant/README.md](ai-assistant/README.md).

## Verify changes

Use the test groups selected for the implementation plan. Fast is the routine
choice. Select Full regression for a batch of changes, a release, or an unchanged
revision that needs a fresh result.

```bash
scripts/test-all.sh fast
scripts/test-all.sh browser-smoke
scripts/test-all.sh live-smoke
scripts/test-all.sh integration --scope spec,assistant
scripts/test-all.sh regression
scripts/test-all.sh regression --dry-run
scripts/test-all.sh integration --scope spec --coverage
```

Fast runs a small set of deterministic Python, JavaScript, fixture, and schema
checks. Use Node.js 24.2+ for the named profiles. Set `OPENAI_API_KEY` for Live
model smoke and Full regression. Tutorial maintenance has a separate selection. Missing required prerequisites produce an incomplete
result and nonzero exit status. Each run writes a report to an ignored repository
`temp/TEMP_tests-*` directory by default; `--output` selects a new or empty directory
under an ignored repository `temp/TEMP_*` folder. See
[the software testing strategy](docs/testing-strategy.md) for scope selection,
coverage limits, and capability matrix.

The legacy fundamental and extensive tiers remain available. The two tiers
are complementary; `all` retains its legacy meaning and runs each once.

```bash
scripts/test-all.sh fundamental       # legacy default: broad Python and JS unit/API checks
scripts/test-all.sh extensive         # toolchains, CLI, Harness integration, browsers
scripts/test-all.sh all               # both tiers
scripts/test-all.sh extensive --no-browser
scripts/test-all.sh all --dry-run      # inspect the selected commands
```

Run `scripts/setup-all.sh` first. Fundamental does not build frontends or run
hardware simulations. Extensive requires Verilator 5.x and GNU Make; optional
SystemC/CIRCT tests retain their configuration-based skips. Browser dependencies
come from Circuit Designer setup, including the Assistant's browser checks.
Both tiers use deterministic model fixtures and require no model API key.
See [the test-tier guide](docs/development.md#5-testing-and-validation-strategy) for selection rules,
prerequisites, and separately invoked Spec service/Spec Editor scenarios and evaluations.

The existing focused and full-suite commands remain available:

```bash
uv run python -m pytest -q tests testplan-service/tests
uv run ruff check spec2gds runtime/src
uv run vulture spec2gds runtime/src --min-confidence 90

cd circuit-designer
npm run generate:check
npm test
npm run test:e2e          # Circuit Designer only
npm run test:e2e:editor   # Spec Editor only

cd ../ai-assistant
npm run typecheck
npm test
npm run build
npm run test:harness
# Browser dependency setup: docs/ai-assistant-operations.md#browser-checks
npm run test:ui

# Separately invoked Spec service, capability reference, and editor UI scenarios
cd ..
npm --prefix tests/ui-scenarios run test:capabilities -- --catalog-only --output ../../temp/TEMP_ai_capability_catalog
bash tests/ui-scenarios/run-test.sh --scenario automatic
bash tests/ui-scenarios/run-test.sh --scenario restricted --approval-mode review
```

Detailed source locations and focused commands are in
[docs/development.md](docs/development.md).

Readable document and entity names are independent of stable internal IDs and hardware symbols.
Creation accepts a Name; display renames preserve the saved source path. See
[Names and identifiers](docs/naming-and-identifiers.md) for naming rules, migration,
name-based commands, and technical details.

## Spec Catalog

The [Spec Catalog service](spec_catalog_service/README.md) starts with `scripts/serve-all.sh start` on port 6017. It contains 96 published, verified, bit-exact library components across Phases 1, 2, and 3 covering basic logic, registers & counters, storage, streaming protocols, clock & CDC synchronizers, arithmetic & saturation units, multipliers/dividers, fixed-point DSP/CORDIC, data integrity (CRC/LFSR/SECDED), and hardware monitoring/control. In Spec Editor, select **Components → Options → Import from catalog…** to copy a published Component into the loaded Spec. **Options → Generate RTL** verifies the saved target before starting the Activity.
