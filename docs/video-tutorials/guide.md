# spec2hw Video Tutorial Production Guide

This guide defines the end-to-end, zero-drift, 100% free and local recipe for producing crisp, well-paced video tutorials for **spec2hw** on Ubuntu Linux. It adapts the automated tutorial video pipeline for the `spec2gds` codebase, enforcing strict audio-visual synchronization, headless virtual displays, DOM-anchored annotations, and automated quality verification.

---

## 1. Core Guarantees & Design Principles

When authoring or maintaining video tutorials in this repository, enforce these five core invariants:

1. **Audio-First, Scene-Segmented Timing (Zero Cumulative Drift)**:
   Never record a continuous variable-frame-rate (VFR) browser session and attempt to overlay a post-hoc narration track. Instead, split every tutorial into atomic scenes (one user intent, 4–12 seconds each). Synthesize and measure audio durations *first*, capture each scene at a locked constant frame rate (30 fps CFR), and mathematically lock video and audio durations per scene before concatenation.
2. **Stateful Browser, Stateless Clips**:
   Maintain a single live browser instance across all scenes in an episode so authentication, SPA state, and multi-step hardware authoring workflows stay completely intact—while starting and stopping clean per-scene capture clips.
3. **DOM-Anchored Vector Annotations**:
   Never hardcode static `(x, y, w, h)` pixel coordinates in post-processing. Inject a transparent, non-interactive SVG overlay directly into the browser and dynamically anchor shapes (rectangles, circles, spotlights, arrows) to runtime element bounding boxes via `element.getBoundingClientRect()`.
4. **Minimal Visual Polish**:
   Enforce clean 1080p capture (1920x1080), crisp geometric focus shapes, subtle synthetic cursor glide and click feedback, broadcast-standard loudness (-16.0 LUFS), and millisecond-accurate `.vtt` / `.srt` subtitles. No distracting transitions or visual clutter.
5. **Review Before Rendering**:
   Support a fast dry-run mode (`--preview`) that computes audio timing and captures annotated PNG keyframes per scene, stitching them into a contact sheet so narration and visual framing are verified in seconds before full video encoding.

---

## 2. Architecture Overview

```text
[Declarative Episode YAML] + [Pronunciation Dictionary]
            │
            ▼
[Local TTS Engine (Kokoro-ONNX / Piper)]
    ├─► scene_01.wav ... scene_N.wav (48 kHz, -16 LUFS normalized)
    └─► timing_manifest.json (exact durations via ffprobe)
            │
            ▼
[Headed Chromium in Xvfb (:99, 1920x1080)]
    ├─► Setup Hook (seed test .spec, start services, login — NOT recorded)
    └─► For each scene i (preserving live SPA state):
          ├─► Start FFmpeg x11grab (30 fps CFR) → scene_i_raw.mp4
          ├─► Render DOM-anchored SVG annotations via window.__tut
          ├─► Execute Playwright actions (click, type, hover, wait)
          ├─► Pacing Hold: Wait until UI settled AND elapsed >= target_min_dur
          └─► Stop FFmpeg cleanly (send 'q' to stdin)
            │
            ▼
[Per-Scene Duration Lock & Mux]
    └─► Pad video tail (tpad) or audio tail (apad) → |V - A| < 20 ms
    └─► scene_01_final.mp4 ... scene_N_final.mp4
            │
            ▼
[Assembly & Automated QA Gate]
    ├─► FFmpeg concat demuxer → tutorial.mp4 + subtitles (.vtt / .srt)
    └─► Automated QA: Verify CFR (30/1), A/V delta (<50ms), -16 LUFS, no dead frames
```

---

## 3. Toolchain & Directory Layout

### 3.1 Ubuntu Linux Toolchain

The pipeline relies exclusively on free, local tools without external cloud APIs:

```bash
sudo apt-get update
sudo apt-get install -y \
  ffmpeg \
  xvfb \
  espeak-ng \
  fonts-dejavu-core
```

### 3.2 Python Environment (`uv`)

Following repository constitution rules, all Python dependencies and virtual environments are managed using `uv`:

```bash
# Create and sync virtual environment
uv venv
source .venv/bin/activate

# Core automation, audio, and image libraries
uv pip install \
  playwright \
  pyyaml \
  soundfile \
  pillow \
  kokoro-onnx \
  piper-tts

# Install Chromium browser binaries
uv run playwright install chromium
```

#### TTS Engine Selection Rule
* **Primary: Kokoro-ONNX** (`kokoro-onnx` with `kokoro-v1.0.onnx` and `voices-v1.0.bin`, e.g., `am_michael` or `af_sarah`): Recommended default for natural prosody, clear articulation, and fast CPU inference.
* **Fallback: Piper TTS** (`piper-tts` with `en_US-ljspeech-high` or `en_US-lessac-medium`): Ultra-lightweight, deterministic offline voice when running in memory-constrained CI environments.

### 3.3 Output Quarantine (`AGENTS.md` Compliance)

In strict compliance with repository constitution (`AGENTS.md`), **never** write temporary recordings, intermediate audio clips, or render caches directly into tracked source directories or the repository root.

All media generation artifacts are quarantined inside the ignored `temp/TEMP_*` directory structure:

```text
temp/TEMP_tutorial_videos/<run-id>/
├── audio/                 # Raw and -16 LUFS normalized WAV cues
├── clips/                 # Raw x11grab MP4s and duration-locked scene clips
├── previews/              # Per-scene PNG keyframes for fast dry-run review
├── contact_sheet.png      # Stitched visual review contact sheet
├── timing_manifest.json   # Machine-readable scene duration manifest
├── <episode_id>.srt       # Generated SubRip subtitles
├── <episode_id>.vtt       # Generated WebVTT subtitles
├── <episode_id>.mp4       # Final assembled 1080p MP4 tutorial
└── qa_report.json         # Automated QA gate verification receipts
```

---

## 4. Scriptwriting & Canonical Terminology

### 4.1 Canonical Terminology (`docs/TERMINOLOGY.md`)

All narration, UI text, and subtitle tracks **must** strictly adhere to `docs/TERMINOLOGY.md`:

| Concept | Required Term | Prohibited / Deprecated Terms |
|---|---|---|
| Product Name | **spec2hw** | spec2gds (in user-facing UI/narration) |
| Repository Name | **spec2gds** | (Keep for git, paths, package names) |
| Human Persona | **designer** | user, owner, operator, client |
| Document Authoring UI | **Spec Editor** | Specification Editor, Spec App |
| Schematic UI | **Circuit Designer** | Schematic Editor, Circuit App |
| Core Action | **Save to Spec** | Commit, Save Circuit, Apply |
| Logical Document | **Spec** | Specification, spec sheet |
| Physical Bundle | **`.spec` file** | archive, project file, zip |
| Hardware Modules | **Component**, **Design** | Entity, Module, Block |
| Internal SV Block | **SystemVerilog section** | RTL block, code tab |
| Automation SDK Tool | **Activity** (job = run instance) | generator, workflow, task |
| AI Subsystem | **AI Assistant** (short: Assistant) | LLM, Copilot, Agent, Bot |
| Verification UI | **Verification Planner** | testplan-service, verif app |

### 4.2 Narration Guidelines

* **One Intent Per Scene**: Each scene answers one focused question (e.g., *"How do I add an input port?"*, *"Where do I inspect Verilator lint errors?"*).
* **Word Budget**: Target 10–22 words per scene (approx. 4–9 seconds of speech at ~150 words per minute). Never exceed 25 words in a single scene.
* **Say Why, Not Just What**:
  * *Avoid*: "Now click on the blue button on the top right."
  * *Prefer*: "Click Save to Spec to commit your schematic wiring back to the document." (The spotlight or rectangle annotation highlights the control!)
* **Active, Second-Person Present Tense**: Use direct action verbs: *"Select..."*, *"Notice that..."*, *"Inspect the Diagnostics drawer..."*.

### 4.3 Phonetic Pronunciation Dictionary

Technical acronyms and EDA jargon must be converted phonetically for TTS synthesis while keeping standard spelling in `.srt` / `.vtt` subtitles:

```yaml
# Phonetic substitutions applied to TTS text
replacements:
  "\\bspec2hw\\b": "spec to hardware"
  "\\bspec2gds\\b": "spec to G D S"
  "\\bSystemVerilog\\b": "System Verilog"
  "\\bRTL\\b": "R T L"
  "\\bFIFO\\b": "fie-foe"
  "\\bFIFOs\\b": "fie-foes"
  "\\bIP-XACT\\b": "I P exact"
  "\\bVerilator\\b": "verilator"
  "\\bclk\\b": "clock"
  "\\bdin\\b": "D in"
  "\\bdout\\b": "D out"
  "\\bmodulo\\b": "modulo"
  "\\breset_n\\b": "reset N"
  "\\bALU\\b": "A L U"
  "\\bJSON\\b": "Jason"
  "\\bYAML\\b": "yammel"
  "\\bSVG\\b": "S V G"
  "\\bPNG\\b": "P N G"
  "\\bAPI\\b": "A P I"
  "\\bUI\\b": "U I"
  "\\bAST\\b": "A S T"
  "\\bIR\\b": "I R"
  "\\bTLM\\b": "T L M"
```

---

## 5. Declarative Storyboard Schema (`episode.yaml`)

Every tutorial episode is authored as a declarative YAML file, cleanly separating instructional design from browser automation mechanics:

```yaml
id: "01_core_path"
title: "Core Path: From Your First Spec to a Saved Circuit"
base_url: "http://localhost:3000"
viewport:
  width: 1920
  height: 1080
  zoom: 1.0
tts:
  engine: "kokoro"       # "kokoro" or "piper"
  voice: "am_michael"    # or "en_US-ljspeech-high"
  speed: 1.02
setup:
  hook: "prepare_clean_run"
  start_path: "/"

scenes:
  - id: "01_spec_new"
    narration: "Welcome to spec2hw. Start by creating a fresh specification in Spec Editor."
    pre_pad: 0.35
    post_pad: 0.45
    annotations:
      - type: "spotlight"
        selector: "[data-testid='spec-menu-file']"
        padding: 10
        dim_opacity: 0.40
    actions:
      - wait_visible: "[data-testid='spec-menu-file']"
      - move_and_click: "[data-testid='spec-menu-file']"
      - move_and_click: "[data-testid='spec-menu-new']"

  - id: "02_name_and_save"
    narration: "Enter My registered adder as the document name, then select Create Spec."
    pre_pad: 0.25
    post_pad: 0.50
    annotations:
      - type: "rect"
        selector: "[data-testid='new-spec-name-input']"
        color: "#00E5FF"
        label: "Document Name"
      - type: "circle"
        selector: "[data-testid='new-spec-create-button']"
        color: "#22C55E"
    actions:
      - fill:
          selector: "[data-testid='new-spec-name-input']"
          value: "My registered adder"
      - move_and_click: "[data-testid='new-spec-create-button']"
      - wait_visible: "[data-testid='document-cover']"
```

### Supported Primitives

* **Action Primitives**:
  * `move_and_click`: Glides synthetic cursor smoothly to target element and performs click.
  * `click`: Direct click without cursor animation.
  * `fill`: Populates input fields.
  * `type_slow`: Simulates human-paced typing (~45 ms/char).
  * `hover`: Positions cursor over target to trigger tooltips or menus.
  * `select`: Selects options in dropdown controls.
  * `scroll_to`: Smoothly scrolls target element into view.
  * `wait_visible` / `wait_hidden`: Awaits DOM element visibility state.
  * `pause`: Static hold in seconds.
* **Annotation Primitives** (rendered via fixed SVG overlay; auto-cleared at scene boundaries):
  * `rect`: Rounded bounding box around target element with optional high-contrast pill label.
  * `circle`: Rounded circle/ellipse enclosing target element (ideal for icons, toggles, badges).
  * `spotlight`: Darkened backdrop with transparent cutout focusing exclusively on target.
  * `arrow`: Vector arrow pointing from an offset `[dx, dy]` toward the nearest element edge.

---

## 6. Execution & Capture Mechanics

### 6.1 Audio-First Synthesis & Timing Manifest

1. Read original scene narration and apply pronunciation substitutions.
2. Synthesize scene WAV with Kokoro-ONNX or Piper.
3. Trim excess silence and standardize loudness:
   ```bash
   ffmpeg -y -i scene_raw.wav \
     -af "silenceremove=start_periods=1:start_silence=0.05:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_silence=0.05:start_threshold=-45dB,areverse,loudnorm=I=-16:TP=-1.5:LRA=11" \
     -ar 48000 -ac 2 -c:a pcm_s16le scene.wav
   ```
4. Query exact duration with `ffprobe` and record target minimum scene duration:
   $$T_{\text{target}} = P_{\text{pre}} + \text{duration}_{\text{audio}} + P_{\text{post}}$$
5. Cache audio by hash `(engine, voice, speed, tts_text)` so editing subsequent scenes does not invalidate previous audio.

### 6.2 Injected SVG Annotation Layer (`window.__tut`)

To survive full-page reloads and SPA client transitions, inject the overlay helper at page initialization:

* Creates a fixed viewport SVG layer:
  ```html
  <svg id="__tut_svg__" style="position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483647;"></svg>
  ```
* Evaluates `element.getBoundingClientRect()` dynamically to draw shapes with drop shadows for legibility on both light and dark themes.
* Includes a synthetic 24px cursor pointer with cubic easing and a 300ms expanding click ring.
* Exposes `window.__tut.clear()` to flush shapes between scenes.

### 6.3 Xvfb + Headed Chromium + Per-Scene x11grab

Playwright's internal `record_video` creates variable-frame-rate (VFR) WebM videos with unpredictable startup latency. Capturing on Ubuntu with **Xvfb + Headed Chromium + FFmpeg `x11grab`** guarantees absolute frame rate and zero drift:

1. **Virtual Display**:
   ```bash
   Xvfb :99 -screen 0 1920x1080x24 -ac +extension RANDR &
   ```
2. **Launch Chromium Headed on `:99`**:
   Set `DISPLAY=:99` and launch Chromium with flags:
   `--kiosk`, `--window-size=1920,1080`, `--window-position=0,0`, `--disable-infobars`, `--no-first-run`.
3. **Execute Unrecorded Setup**:
   Initialize database/spec checkpoints and verify server status before recording.
4. **Record Scene Clip**:
   * Spawn FFmpeg recording `:99.0` at locked 30 fps CFR:
     ```bash
     ffmpeg -y -loglevel info \
       -f x11grab -framerate 30 -video_size 1920x1080 -i :99.0 \
       -c:v libx264 -preset veryfast -crf 18 -pix_fmt yuv420p \
       -fps_mode cfr \
       temp/TEMP_tutorial_videos/<run-id>/clips/scene_01_raw.mp4
     ```
   * **Readiness Gate**: Read FFmpeg stderr until `Press [q] to stop` is detected, wait 150 ms, then start scene timer.
   * Wait `pre_pad` seconds.
   * Render DOM annotations.
   * Execute Playwright actions.
   * **Pacing Hold**: Sleep for any remaining duration until $T_{\text{target}}$ is satisfied.
   * Send `q\n` to FFmpeg stdin for a clean moov atom shutdown.

---

## 7. Duration Locking & Assembly

To eliminate cumulative drift across arbitrarily long tutorials:

1. **Exact Per-Scene Alignment**:
   * Measure raw video duration $V_i$ and audio duration $A_i$.
   * Compute locked duration $T_i = \max(V_i, P_{\text{pre}} + A_i + P_{\text{post}})$.
   * Round $T_i$ up to the nearest $1/30\text{ s}$ frame boundary (`ceil(T_i * 30) / 30`).
   * Apply `tpad=stop_mode=clone` to freeze the settled last frame if video is shorter, or `apad` to pad trailing audio if async backend operations ran longer:
     ```bash
     ffmpeg -y \
       -i scene_01_raw.mp4 \
       -i scene_01.wav \
       -filter_complex "
         [0:v]fps=30,tpad=stop_mode=clone:stop_duration=${VIDEO_PAD},trim=duration=${TARGET_DUR},setpts=PTS-STARTPTS[v];
         [1:a]adelay=${PRE_MS}|${PRE_MS},apad=whole_dur=${TARGET_DUR},atrim=0:${TARGET_DUR},asetpts=PTS-STARTPTS[a]
       " \
       -map "[v]" -map "[a]" \
       -c:v libx264 -preset medium -crf 18 -pix_fmt yuv420p -r 30 \
       -c:a aac -b:a 192k -ar 48000 -ac 2 \
       -movflags +faststart \
       scene_01_final.mp4
     ```
2. **Lossless Concat Demuxer**:
   Concatenate all `scene_*_final.mp4` clips losslessly:
   ```bash
   ffmpeg -y -f concat -safe 0 -i scenes.txt -c copy tutorial.mp4
   ```
3. **Exact Subtitle Generation**:
   Generate millisecond-accurate `.srt` and `.vtt` subtitles directly from scene time stamps:
   * Start time = $\text{cumulative\_offset} + P_{\text{pre}}$
   * End time = $\text{cumulative\_offset} + P_{\text{pre}} + A_i$

---

## 8. Fast Dry-Run Review & Automated QA Gate

### 8.1 Fast Dry-Run Mode (`--preview`)

Before committing to a full video encoding run:
1. Synthesize audio and check word counts (warn if any scene exceeds 25 words or 10 seconds).
2. Run Playwright actions without video recording, capturing a PNG screenshot immediately after drawing annotations for each scene.
3. Stitch all PNG screenshots, scene IDs, and narration text into a single vertical `contact_sheet.png` using Pillow.
4. Review the contact sheet to catch misaligned highlights, obscured UI text, or phrasing issues in under a minute.

### 8.2 Automated QA Verification Gate

Every rendered tutorial must pass these automated assertions:

| Check | Metric / Tool | Pass Threshold |
|---|---|---|
| **Per-Scene A/V Sync** | `abs(video_duration - audio_duration)` | $< 0.05\text{ s}$ ($50\text{ ms}$) |
| **Frame Rate** | `avg_frame_rate` vs `r_frame_rate` | Exact `30/1` (CFR) |
| **Resolution & Format** | `width`, `height`, `pix_fmt` | `1920x1080`, `yuv420p` |
| **Audio Loudness** | FFmpeg `ebur128` / `loudnorm` filter | $-16.0 \pm 1.5\text{ LUFS}$, Peak $< -1.0\text{ dBTP}$ |
| **Audio Continuity** | Mean volume via `volumedetect` | $\text{mean\_volume} > -45\text{ dB}$ (no silence) |
| **Visual Continuity** | FFmpeg `blackdetect=d=1.0:pix_th=0.10` | 0 black frame sequences $\ge 1.0\text{ s}$ |
| **Total Duration** | `abs(final_duration - sum(scene_durations))` | $< 0.10\text{ s}$ |
