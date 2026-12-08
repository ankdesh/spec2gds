# spec2hw Core Path: From Your First Spec to a Saved Circuit

This document defines the flagship instructional video tutorial for **spec2hw**. It provides an end-to-end, ~3.5-minute visual walkthrough covering the **9 Core Guides** of the spec2hw curriculum: creating an authoritative hardware Spec, authoring combinational and sequential modules, co-designing with the AI Assistant, visual circuit wiring, automated RTL generation, and durable changes.

---

## 1. Episode Metadata & Curriculum Mapping

* **Episode ID**: `core_path_flagship`
* **Title**: *From Your First Spec to a Saved Circuit*
* **Target Audience**: Digital hardware engineers and ASIC/FPGA designers new to spec2hw.
* **Target Resolution**: 1920x1080 (30 fps CFR, yuv420p)
* **Estimated Runtime**: 210 seconds (~3.5 minutes across 18 atomic scenes)
* **Target Audio Normalization**: -16.0 LUFS (±0.5 LUFS), True Peak $\le -1.5\text{ dBTP}$
* **Default Voice Model**: Kokoro-ONNX (`am_michael`) with fallback to Piper (`en_US-ljspeech-high`)
* **Reference Example**: 16-bit modulo adder with enabled register (`docs/tutorials/example.json`)

### Core Guide Alignment

| Chapter | Lesson Title | Covered Capabilities | Result Check |
|---|---|---|---|
| **Ch. 1** | **Create your first Spec** (`01-first-spec.html`) | Spec Editor launch, New Spec dialog, document naming, run folder storage, Contents panel navigation. | Document cover shows readable name and empty Components/Designs groups. |
| **Ch. 2** | **Define a Component and its ports** (`02-component-ports.html`) | New Component `add16`, scalar vs vector ranges (`15:0`), port duplication, Save to Spec. | Interface table shows `a[15:0]`, `b[15:0]`, and `y[15:0]`. |
| **Ch. 3** | **Add hardware behavior** (`03-hardware-behavior.html`) | SystemVerilog section `assign y = a + b;`, explicit Verilator lint check, Diagnostics drawer inspection. | Diagnostics badge turns green with zero errors or warnings. |
| **Ch. 4** | **Create a Component with AI Assistant** (`04-assistant-register.html`) | AI Assistant panel, bound Spec context, requesting sequential `reg16`, architecture plan review, AST diff approval. | Assistant commits enabled register Component `reg16` into Spec. |
| **Ch. 5** | **Compose a Design from Components** (`05-compose-design.html`) | Top Component `registered_adder`, internal Design `registered_adder_impl`, instantiating `u_add` and `u_reg`. | Design inspector displays two bound child instances. |
| **Ch. 6** | **Connect and save a circuit** (`06-connect-save.html`) | Launching Circuit Designer, node arrangement, routing 7 explicit nets, bus width check, **Save to Spec**. | Seven explicit nets committed back to logical Spec. |
| **Ch. 7** | **Generate an RTL project** (`07-generate-rtl.html`) | Activity tab in Spec Editor, starting `rtl.generate` job, streaming build logs, downloading packaged ZIP. | Generated SystemVerilog package verified on disk. |
| **Ch. 8** | **Export and reopen your work** (`08-export-reopen.html`) | Circuit standalone JSON and vector SVG exports, closing and reopening `.spec` archive. | Reopened Spec restores identical topology and hierarchy. |
| **Ch. 9** | **Make a change independently** (`09-independent-change.html`) | Rejecting an invalid draft, editing bit widths, confirming durable save without click-by-click crutches. | Modified Spec passes lint and verification checks. |

---

## 2. Declarative Storyboard Script (`core_path.yaml`)

This declarative YAML script represents the exact source ingested by the tutorial production engine:

```yaml
id: "core_path_flagship"
title: "From Your First Spec to a Saved Circuit"
base_url: "http://localhost:3000"
viewport:
  width: 1920
  height: 1080
  zoom: 1.0
tts:
  engine: "kokoro"
  voice: "am_michael"
  speed: 1.02
setup:
  hook: "seed_clean_tutorial_run"
  start_path: "/"

scenes:
  # =========================================================================
  # Chapter 1: Create your first Spec (01-first-spec.html)
  # =========================================================================
  - id: "01_spec_editor_intro"
    chapter: "Chapter 1: Create your first Spec"
    narration: "Welcome to spec2hw. In this guide, you will build and verify a registered adder from a fresh document."
    pre_pad: 0.35
    post_pad: 0.40
    annotations:
      - type: "spotlight"
        selector: "[data-testid='spec-editor-root']"
        dim_opacity: 0.35
    actions:
      - wait_visible: "[data-testid='spec-menu-file']"

  - id: "02_new_spec_dialog"
    chapter: "Chapter 1: Create your first Spec"
    narration: "Open File, select New Spec, and name the document My registered adder."
    pre_pad: 0.25
    post_pad: 0.45
    annotations:
      - type: "rect"
        selector: "[data-testid='spec-menu-file']"
        color: "#00E5FF"
      - type: "rect"
        selector: "[data-testid='spec-new-name-input']"
        color: "#FF5722"
        label: "Spec Name"
    actions:
      - move_and_click: "[data-testid='spec-menu-file']"
      - move_and_click: "[data-testid='spec-menu-new']"
      - wait_visible: "[data-testid='spec-new-name-input']"
      - fill:
          selector: "[data-testid='spec-new-name-input']"
          value: "My registered adder"
      - move_and_click: "[data-testid='spec-new-create-button']"
      - wait_visible: "[data-testid='document-cover']"

  # =========================================================================
  # Chapter 2: Define a Component and its ports (02-component-ports.html)
  # =========================================================================
  - id: "03_create_add16_component"
    chapter: "Chapter 2: Define a Component and its ports"
    narration: "Create a new Component named add16 to represent a 16-bit combinational modulo adder."
    pre_pad: 0.25
    post_pad: 0.40
    annotations:
      - type: "circle"
        selector: "[data-testid='btn-add-component']"
        color: "#00E5FF"
        label: "New Component"
    actions:
      - move_and_click: "[data-testid='btn-add-component']"
      - wait_visible: "[data-testid='component-id-input']"
      - fill:
          selector: "[data-testid='component-id-input']"
          value: "add16"
      - fill:
          selector: "[data-testid='component-name-input']"
          value: "16-bit modulo adder"
      - move_and_click: "[data-testid='btn-save-component']"

  - id: "04_define_vector_ports"
    chapter: "Chapter 2: Define a Component and its ports"
    narration: "In the Ports section, add inputs a and b, and output y, each with range fifteen down to zero."
    pre_pad: 0.25
    post_pad: 0.50
    annotations:
      - type: "rect"
        selector: "[data-testid='section-ports-table']"
        color: "#22C55E"
        label: "Vector Ports: 15:0"
        padding: 8
    actions:
      - move_and_click: "[data-testid='tab-ports']"
      - wait_visible: "[data-testid='btn-add-port']"
      - move_and_click: "[data-testid='btn-add-port']"
      - fill:
          selector: "[data-testid='port-0-name']"
          value: "a"
      - fill:
          selector: "[data-testid='port-0-range']"
          value: "15:0"
      - move_and_click: "[data-testid='btn-add-port']"
      - fill:
          selector: "[data-testid='port-1-name']"
          value: "b"
      - fill:
          selector: "[data-testid='port-1-range']"
          value: "15:0"
      - move_and_click: "[data-testid='btn-add-port']"
      - fill:
          selector: "[data-testid='port-2-name']"
          value: "y"
      - select:
          selector: "[data-testid='port-2-direction']"
          value: "out"
      - fill:
          selector: "[data-testid='port-2-range']"
          value: "15:0"
      - move_and_click: "[data-testid='btn-save-draft']"

  # =========================================================================
  # Chapter 3: Add hardware behavior (03-hardware-behavior.html)
  # =========================================================================
  - id: "05_systemverilog_behavior"
    chapter: "Chapter 3: Add hardware behavior"
    narration: "Switch to the SystemVerilog section and add assign y equals a plus b."
    pre_pad: 0.25
    post_pad: 0.45
    annotations:
      - type: "rect"
        selector: "[data-testid='monaco-sv-editor']"
        color: "#00E5FF"
        label: "SystemVerilog Section"
    actions:
      - move_and_click: "[data-testid='tab-systemverilog']"
      - wait_visible: "[data-testid='monaco-sv-editor']"
      - type_slow:
          selector: "[data-testid='monaco-sv-editor']"
          value: "assign y = a + b;\n"
      - move_and_click: "[data-testid='btn-save-draft']"

  - id: "06_verilator_diagnostics_lint"
    chapter: "Chapter 3: Add hardware behavior"
    narration: "Run an explicit Verilator lint check. The Diagnostics drawer confirms clean syntax."
    pre_pad: 0.25
    post_pad: 0.45
    annotations:
      - type: "circle"
        selector: "[data-testid='btn-run-lint']"
        color: "#22C55E"
      - type: "rect"
        selector: "[data-testid='diagnostics-drawer']"
        color: "#22C55E"
        label: "Zero Errors"
    actions:
      - move_and_click: "[data-testid='btn-run-lint']"
      - wait_visible: "[data-testid='status-lint-clean']"

  # =========================================================================
  # Chapter 4: Create a Component with AI Assistant (04-assistant-register.html)
  # =========================================================================
  - id: "07_assistant_request_reg16"
    chapter: "Chapter 4: Create a Component with AI Assistant"
    narration: "Open the AI Assistant drawer and request an enabled sixteen bit register with synchronous reset."
    pre_pad: 0.25
    post_pad: 0.40
    annotations:
      - type: "rect"
        selector: "[data-testid='assistant-panel']"
        color: "#FACC15"
        label: "AI Assistant"
    actions:
      - move_and_click: "[data-testid='btn-toggle-assistant']"
      - wait_visible: "[data-testid='assistant-input']"
      - fill:
          selector: "[data-testid='assistant-input']"
          value: "Create a 16-bit register component reg16 with synchronous active-high reset and enable."
      - move_and_click: "[data-testid='assistant-send']"
      - wait_visible: "[data-testid='assistant-plan-review']"

  - id: "08_assistant_approve_and_save"
    chapter: "Chapter 4: Create a Component with AI Assistant"
    narration: "Review the proposed architecture plan, approve the syntax diff, and save the register to the Spec."
    pre_pad: 0.25
    post_pad: 0.50
    annotations:
      - type: "rect"
        selector: "[data-testid='diff-viewer']"
        color: "#00E5FF"
        label: "AST Diff Approval"
      - type: "circle"
        selector: "[data-testid='btn-approve-assistant-diff']"
        color: "#22C55E"
    actions:
      - move_and_click: "[data-testid='btn-approve-assistant-plan']"
      - wait_visible: "[data-testid='diff-viewer']"
      - move_and_click: "[data-testid='btn-approve-assistant-diff']"
      - wait_visible: "[data-testid='component-reg16-saved']"

  # =========================================================================
  # Chapter 5: Compose a Design from Components (05-compose-design.html)
  # =========================================================================
  - id: "09_create_containing_design"
    chapter: "Chapter 5: Compose a Design from Components"
    narration: "Create a top level Component and a containing Design named registered adder implementation."
    pre_pad: 0.25
    post_pad: 0.45
    annotations:
      - type: "rect"
        selector: "[data-testid='btn-new-design']"
        color: "#00E5FF"
        label: "New Design"
    actions:
      - move_and_click: "[data-testid='nav-designs']"
      - move_and_click: "[data-testid='btn-new-design']"
      - fill:
          selector: "[data-testid='design-id-input']"
          value: "registered_adder_impl"
      - fill:
          selector: "[data-testid='design-name-input']"
          value: "Registered adder implementation"
      - move_and_click: "[data-testid='btn-save-design']"

  - id: "10_instantiate_children"
    chapter: "Chapter 5: Compose a Design from Components"
    narration: "Instantiate u add and u reg inside the Design to reference your two reusable Components."
    pre_pad: 0.25
    post_pad: 0.45
    annotations:
      - type: "rect"
        selector: "[data-testid='design-instances-table']"
        color: "#FF5722"
        label: "u_add + u_reg"
    actions:
      - move_and_click: "[data-testid='btn-add-instance']"
      - fill:
          selector: "[data-testid='instance-0-id']"
          value: "u_add"
      - select:
          selector: "[data-testid='instance-0-component']"
          value: "add16"
      - move_and_click: "[data-testid='btn-add-instance']"
      - fill:
          selector: "[data-testid='instance-1-id']"
          value: "u_reg"
      - select:
          selector: "[data-testid='instance-1-component']"
          value: "reg16"
      - move_and_click: "[data-testid='btn-save-design-draft']"

  # =========================================================================
  # Chapter 6: Connect and save a circuit (06-connect-save.html)
  # =========================================================================
  - id: "11_launch_circuit_designer"
    chapter: "Chapter 6: Connect and save a circuit"
    narration: "Select Open in Circuit Designer to transition from logical specification to schematic wiring."
    pre_pad: 0.25
    post_pad: 0.40
    annotations:
      - type: "circle"
        selector: "[data-testid='btn-open-circuit-designer']"
        color: "#00E5FF"
        label: "Launch Circuit Designer"
    actions:
      - move_and_click: "[data-testid='btn-open-circuit-designer']"
      - wait_visible: "[data-testid='circuit-canvas']"

  - id: "12_wire_nets_and_save_to_spec"
    chapter: "Chapter 6: Connect and save a circuit"
    narration: "Route seven explicit wires between the adder and register, then click Save to Spec."
    pre_pad: 0.25
    post_pad: 0.55
    annotations:
      - type: "rect"
        selector: "[data-testid='circuit-canvas']"
        color: "#00E5FF"
        label: "7 Explicit Connections"
      - type: "circle"
        selector: "[data-testid='btn-save-to-spec']"
        color: "#22C55E"
        label: "Save to Spec"
    actions:
      - move_and_click: "[data-testid='wire-tool']"
      - move_and_click: "[data-testid='port-u_add-y']"
      - move_and_click: "[data-testid='port-u_reg-din']"
      - move_and_click: "[data-testid='btn-save-to-spec']"
      - wait_visible: "[data-testid='status-spec-synchronized']"

  # =========================================================================
  # Chapter 7: Generate an RTL project (07-generate-rtl.html)
  # =========================================================================
  - id: "13_start_rtl_activity"
    chapter: "Chapter 7: Generate an RTL project"
    narration: "Return to Spec Editor, open the Activity drawer, and launch the rtl generate activity."
    pre_pad: 0.25
    post_pad: 0.40
    annotations:
      - type: "circle"
        selector: "[data-testid='tab-activity']"
        color: "#00E5FF"
      - type: "rect"
        selector: "[data-testid='btn-run-rtl-generate']"
        color: "#FF5722"
        label: "rtl.generate"
    actions:
      - move_and_click: "[data-testid='nav-spec-editor']"
      - move_and_click: "[data-testid='tab-activity']"
      - wait_visible: "[data-testid='btn-run-rtl-generate']"
      - move_and_click: "[data-testid='btn-run-rtl-generate']"

  - id: "14_download_and_verify_rtl"
    chapter: "Chapter 7: Generate an RTL project"
    narration: "Stream the live generation logs, then download the validated SystemVerilog project archive."
    pre_pad: 0.25
    post_pad: 0.50
    annotations:
      - type: "rect"
        selector: "[data-testid='activity-terminal']"
        color: "#00E5FF"
        label: "Live Build Stream"
      - type: "circle"
        selector: "[data-testid='btn-download-rtl-zip']"
        color: "#22C55E"
    actions:
      - wait_visible: "[data-testid='activity-completed-success']"
      - move_and_click: "[data-testid='btn-download-rtl-zip']"

  # =========================================================================
  # Chapter 8: Export and reopen your work (08-export-reopen.html)
  # =========================================================================
  - id: "15_export_circuit_assets"
    chapter: "Chapter 8: Export and reopen your work"
    narration: "Circuit Designer exports standalone JSON netlists, vector SVG schematics, and high resolution PNGs."
    pre_pad: 0.25
    post_pad: 0.45
    annotations:
      - type: "rect"
        selector: "[data-testid='circuit-export-menu']"
        color: "#00E5FF"
        label: "JSON, SVG, PNG"
    actions:
      - move_and_click: "[data-testid='nav-circuit-designer']"
      - move_and_click: "[data-testid='circuit-export-menu']"
      - hover: "[data-testid='circuit-export-svg']"

  - id: "16_reopen_and_verify_roundtrip"
    chapter: "Chapter 8: Export and reopen your work"
    narration: "Reopen the saved spec archive. All hierarchy, behavior, and connections return identically."
    pre_pad: 0.25
    post_pad: 0.45
    annotations:
      - type: "spotlight"
        selector: "[data-testid='document-cover']"
        dim_opacity: 0.35
    actions:
      - move_and_click: "[data-testid='nav-spec-editor']"
      - move_and_click: "[data-testid='spec-menu-file']"
      - move_and_click: "[data-testid='spec-menu-open']"
      - move_and_click: "[data-testid='spec-file-item-my-adder']"
      - wait_visible: "[data-testid='document-cover']"

  # =========================================================================
  # Chapter 9: Make a change independently (09-independent-change.html)
  # =========================================================================
  - id: "17_recover_from_rejected_draft"
    chapter: "Chapter 9: Make a change independently"
    narration: "A draft is never a saved Spec. When experimenting, cancel drafts to discard unwanted modifications."
    pre_pad: 0.25
    post_pad: 0.40
    annotations:
      - type: "circle"
        selector: "[data-testid='btn-cancel-draft']"
        color: "#EF4444"
        label: "Discard Draft"
    actions:
      - move_and_click: "[data-testid='tab-ports']"
      - move_and_click: "[data-testid='btn-cancel-draft']"
      - wait_visible: "[data-testid='status-clean']"

  - id: "18_conclusion"
    chapter: "Chapter 9: Make a change independently"
    narration: "You have completed the core path, from your first Spec to a verified, linted hardware circuit."
    pre_pad: 0.30
    post_pad: 0.80
    annotations:
      - type: "spotlight"
        selector: "[data-testid='spec-editor-root']"
        dim_opacity: 0.30
    actions:
      - wait_visible: "[data-testid='document-cover']"
```

---

## 3. Production Verification & Evidence Checklist

To build and verify this tutorial video using the pipeline:

```bash
# 1. Synthesize audio cues and inspect contact sheet
uv run python scripts/produce_videos.py preview --episode core_path_flagship

# 2. Inspect generated contact sheet keyframes
# Location: temp/TEMP_tutorial_videos/<run-id>/contact_sheet.png

# 3. Full render and automated QA gate
uv run python scripts/produce_videos.py all --episode core_path_flagship
```

### Expected Deliverables

* Final Video: `temp/TEMP_tutorial_videos/<run-id>/core_path_flagship.mp4` (1080p, 30 fps CFR, H.264 / AAC)
* Subtitles: `temp/TEMP_tutorial_videos/<run-id>/core_path_flagship.vtt` & `core_path_flagship.srt`
* Timing Manifest: `temp/TEMP_tutorial_videos/<run-id>/timing_manifest.json`
* QA Pass Report: `temp/TEMP_tutorial_videos/<run-id>/qa_report.json`
