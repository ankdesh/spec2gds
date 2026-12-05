#!/usr/bin/env python3
"""Unified CLI and Production Engine for spec2hw tutorial videos."""

import argparse
import json
import shutil
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Any

# Ensure repository root is on sys.path
REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from scripts.video.assembler import VideoAssembler
from scripts.video.config import DEFAULT_DISPLAY, DEFAULT_TEMP_DIR, TARGET_HEIGHT, TARGET_WIDTH
from scripts.video.qa import QualityAuditor
from scripts.video.recorder import VideoRecorder
from scripts.video.schema import Episode, load_episode_yaml
from scripts.video.tts import AudioEngine


def get_default_output_dir() -> Path:
    run_id = datetime.now().strftime("run-%Y%m%d-%H%M%S")
    return DEFAULT_TEMP_DIR / run_id


def resolve_episode(episode_arg: str) -> tuple[Path, Episode]:
    """Resolves an episode argument (name or YAML path) to an Episode instance."""
    path = Path(episode_arg)
    if not path.exists():
        episodes_dir = Path(__file__).parent / "video" / "episodes"
        candidate = episodes_dir / f"{episode_arg}.yaml"
        if candidate.exists():
            path = candidate
        else:
            raise FileNotFoundError(f"Episode YAML '{episode_arg}' not found in {episodes_dir} or cwd.")
    return path, load_episode_yaml(path)


def open_spec_in_browser(page: Any, spec_filename: str) -> None:
    """Opens a .spec archive via the Spec Editor UI to ensure the browser holds valid edit access."""

    print(f"[Setup] Opening staged spec via UI: {spec_filename}...")
    try:
        page.locator("button:has-text('File')").click()
        page.locator("[role='menuitem']:has-text('Open Spec')").click()
        page.wait_for_selector(".directory-browser__folders", timeout=10000)
        file_loc = page.locator(f".directory-browser__folders button:has-text('{spec_filename}')")
        file_loc.wait_for(state="visible", timeout=10000)
        file_loc.click()
        time.sleep(0.3)
        page.locator(".editor-dialog__actions button:has-text('Open Spec')").click()
        page.wait_for_selector(".spec-paper", timeout=12000)
        time.sleep(1.5)
        print(f"[Setup] Staged spec opened successfully: {spec_filename}")
    except Exception as e:
        print(f"[Setup] ERROR opening spec via UI: {e}")


def cleanup_staged_spec(episode: Episode) -> None:
    """Removes temporary staged specification archives created during production."""
    specs_to_clean = [
        REPO_ROOT / "specs" / f"tutorial_{episode.id}.spec",
        REPO_ROOT / "specs" / "my-registered-adder.spec",
        REPO_ROOT / "specs" / "my-test-spec.spec",
        REPO_ROOT / "specs" / "test-spec-component.spec",
    ]
    for target_spec in specs_to_clean:
        if target_spec.exists():
            target_spec.unlink()
        lock_file = target_spec.with_suffix(target_spec.suffix + ".lock")
        if lock_file.exists():
            lock_file.unlink()

    bindings_db = REPO_ROOT / ".spec2gds" / "editor" / "bindings.sqlite3"
    if bindings_db.exists():
        try:
            import sqlite3
            with sqlite3.connect(bindings_db) as conn:
                for target_spec in specs_to_clean:
                    conn.execute("DELETE FROM bindings WHERE path=?", (str(target_spec.resolve()),))
                conn.execute("DELETE FROM bindings WHERE path LIKE '%my-registered-adder%' OR path LIKE '%tutorial_%'")
        except Exception:
            pass

    edit_access_db = REPO_ROOT / ".spec2gds" / "editor" / "edit-access.sqlite3"
    if edit_access_db.exists():
        try:
            import sqlite3
            with sqlite3.connect(edit_access_db) as conn:
                conn.execute("DELETE FROM edit_contexts")
                conn.execute("DELETE FROM edit_participants")
                conn.execute("DELETE FROM ended_edit_contexts")
        except Exception:
            pass


def run_setup_hook(episode: Episode) -> None:
    """Executes pre-run setup hooks, such as cleaning up candidate specifications or staging checkpoints."""
    hook = episode.setup.get("hook", "")
    cleanup_staged_spec(episode)

    if hook == "clean_start":
        return

    if hook.startswith("stage_"):
        stage_num = hook.split("_")[1]
        starts_dir = REPO_ROOT / "temp" / "TEMP_tutorial_starts"
        stage_formatted = f"{int(stage_num):02d}" if stage_num.isdigit() else stage_num
        start_spec = starts_dir / f"{stage_formatted}-start.spec"
        if not start_spec.exists():
            from scripts.prepare_tutorials import prepare
            prepare(starts_dir)
        target_spec = REPO_ROOT / "specs" / f"tutorial_{episode.id}.spec"
        target_spec.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(start_spec, target_spec)

        if episode.setup.get("start_path", "").startswith("/editor"):
            episode.setup["staged_spec_filename"] = target_spec.name


def cmd_narrate(args: argparse.Namespace) -> int:
    output_dir = Path(args.output)
    _, episode = resolve_episode(args.episode)
    print(f"[CLI] Narrating episode: {episode.id} ('{episode.title}')")

    if args.dry_run:
        print("[CLI] Dry-run: skipped audio synthesis.")
        return 0

    audio_dir = output_dir / "audio" / episode.id
    engine = AudioEngine()
    speed = float(episode.tts.get("speed", 1.0))

    print(f"[TTS] Synthesizing {len(episode.scenes)} scenes for {episode.id}...")
    for scene in episode.scenes:
        wav_path = audio_dir / f"{scene.id}.wav"
        print(f"  -> {scene.id}: '{scene.narration[:40]}...'")
        engine.synthesize_scene(scene, wav_path, speed=speed)

    manifest = engine.build_timing_manifest(episode, audio_dir)
    manifest_path = output_dir / f"{episode.id}_timing_manifest.json"
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"[TTS] Timing manifest written: {manifest_path} (Target total: {manifest['total_target_duration']}s)")
    return 0


def cmd_preview(args: argparse.Namespace) -> int:
    output_dir = Path(args.output)
    _, episode = resolve_episode(args.episode)
    print(f"[CLI] Generating dry-run preview contact sheet for {episode.id}...")

    # 1. Narrate if audio manifest missing
    manifest_path = output_dir / f"{episode.id}_timing_manifest.json"
    if not manifest_path.exists():
        cmd_narrate(args)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    if args.dry_run:
        print("[CLI] Dry-run: skipped browser capture.")
        return 0

    # 2. Run browser actions and capture preview PNGs
    run_setup_hook(episode)
    previews_dir = output_dir / "previews" / episode.id
    recorder = VideoRecorder(output_dir=output_dir, display=args.display)

    preview_pngs = []
    from playwright.sync_api import sync_playwright

    print(f"[Preview] Capturing {len(episode.scenes)} scene keyframes...")
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                headless=True,
                args=["--kiosk", f"--window-size={episode.viewport.get('width', 1920)},{episode.viewport.get('height', 1080)}"],
            )
            page = browser.new_page(viewport={"width": 1920, "height": 1080})
            page.add_init_script(recorder.overlay_js)

            start_url = f"{episode.base_url}{episode.setup.get('start_path', '/editor')}"
            page.goto(start_url)
            page.wait_for_selector("button:has-text('File'), .react-flow", timeout=15000)
            if episode.setup.get("staged_spec_filename"):
                open_spec_in_browser(page, episode.setup["staged_spec_filename"])

            for scene in episode.scenes:
                png_path = previews_dir / f"{scene.id}.png"
                print(f"  -> Keyframe: {scene.id}")
                recorder.preview_scene(page, scene, png_path)
                preview_pngs.append(png_path)

            browser.close()
    finally:
        cleanup_staged_spec(episode)

    # 3. Stitch contact sheet
    contact_sheet = output_dir / f"{episode.id}_contact_sheet.png"
    recorder.generate_contact_sheet(preview_pngs, manifest, contact_sheet)
    print(f"[Preview] Contact sheet generated: {contact_sheet}")
    return 0


def cmd_record(args: argparse.Namespace) -> int:
    output_dir = Path(args.output)
    _, episode = resolve_episode(args.episode)
    print(f"[CLI] Recording episode clips for: {episode.id}...")

    manifest_path = output_dir / f"{episode.id}_timing_manifest.json"
    if not manifest_path.exists():
        cmd_narrate(args)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    if args.dry_run:
        print("[CLI] Dry-run: skipped video recording.")
        return 0

    recorder = VideoRecorder(output_dir=output_dir, display=args.display)
    xephyr_proc = recorder.start_virtual_display()
    run_setup_hook(episode)

    try:
        from playwright.sync_api import sync_playwright

        clips_dir = output_dir / "clips" / episode.id
        target_durs = {sc["scene_id"]: sc["target_duration"] for sc in manifest["scenes"]}

        env = dict(sys.modules["os"].environ)
        env["DISPLAY"] = args.display

        user_data_dir = output_dir / ".browser_profile"
        if user_data_dir.exists():
            shutil.rmtree(user_data_dir, ignore_errors=True)
        user_data_dir.mkdir(parents=True, exist_ok=True)

        start_url = f"{episode.base_url}{episode.setup.get('start_path', '/editor')}"

        with sync_playwright() as p:
            ctx = p.chromium.launch_persistent_context(
                user_data_dir=str(user_data_dir),
                headless=False,
                args=[
                    f"--app={start_url}",
                    "--window-position=0,0",
                    f"--window-size={TARGET_WIDTH},{TARGET_HEIGHT}",
                    "--disable-infobars",
                    "--no-first-run",
                    "--no-default-browser-check",
                ],
                env=env,
                no_viewport=True,
            )
            ctx.add_init_script(recorder.overlay_js)
            page = ctx.pages[0] if ctx.pages else ctx.new_page()
            page.evaluate(recorder.overlay_js)
            page.wait_for_selector("button:has-text('File'), .react-flow", timeout=15000)
            if episode.setup.get("staged_spec_filename"):
                open_spec_in_browser(page, episode.setup["staged_spec_filename"])

            print(f"[Record] Recording {len(episode.scenes)} scene clips to {clips_dir}...")
            for scene in episode.scenes:
                raw_clip = clips_dir / f"{scene.id}_raw.mp4"
                locked_dur = target_durs[scene.id]
                print(f"  -> Recording scene {scene.id} (target: {locked_dur:.2f}s)...")
                recorder.capture_scene(page, scene, locked_dur, raw_clip)

            ctx.close()
    finally:
        if xephyr_proc:
            xephyr_proc.terminate()
            xephyr_proc.wait()
        cleanup_staged_spec(episode)

    print("[CLI] Recording finished.")
    return 0


def cmd_compose(args: argparse.Namespace) -> int:
    output_dir = Path(args.output)
    _, episode = resolve_episode(args.episode)
    print(f"[CLI] Assembling episode: {episode.id}...")

    manifest_path = output_dir / f"{episode.id}_timing_manifest.json"
    if not manifest_path.exists():
        raise FileNotFoundError(f"Missing timing manifest: {manifest_path}")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    if args.dry_run:
        print("[CLI] Dry-run: skipped video assembly.")
        return 0

    assembler = VideoAssembler()
    clips_dir = output_dir / "clips" / episode.id
    audio_dir = output_dir / "audio" / episode.id

    final_clips = []
    scene_durs = []
    audio_durs = []

    print("[Compose] Aligning and duration-locking per-scene clips...")
    for sc_info in manifest["scenes"]:
        sc_id = sc_info["scene_id"]
        raw_clip = clips_dir / f"{sc_id}_raw.mp4"
        audio_wav = audio_dir / f"{sc_id}.wav"
        output_final = clips_dir / f"{sc_id}_final.mp4"

        locked_dur = float(sc_info["target_duration"])
        audio_dur = float(sc_info["audio_duration"])
        pre_pad = float(sc_info["pre_pad"])
        post_pad = float(sc_info["post_pad"])

        assembler.align_and_mux_scene(raw_clip, audio_wav, pre_pad, post_pad, locked_dur, output_final)
        final_clips.append(output_final)
        scene_durs.append(locked_dur)
        audio_durs.append(audio_dur)

    # Subtitles
    vtt_path = output_dir / f"{episode.id}.vtt"
    srt_path = output_dir / f"{episode.id}.srt"
    assembler.generate_subtitles(episode.scenes, scene_durs, audio_durs, vtt_path, srt_path)
    print(f"[Compose] Generated subtitles: {vtt_path} and {srt_path}")

    # Concat scenes into final MP4 with continuous audio stream
    final_mp4 = output_dir / f"{episode.id}.mp4"
    assembler.concat_scenes(final_clips, final_mp4)
    print(f"[Compose] Concatenated final tutorial video: {final_mp4}")
    return 0


def cmd_qa(args: argparse.Namespace) -> int:
    output_dir = Path(args.output)
    _, episode = resolve_episode(args.episode)
    print(f"[CLI] Running automated QA verification on {episode.id}...")

    final_mp4 = output_dir / f"{episode.id}.mp4"
    manifest_path = output_dir / f"{episode.id}_timing_manifest.json"

    if not final_mp4.exists():
        raise FileNotFoundError(f"Rendered video not found: {final_mp4}")
    if not manifest_path.exists():
        raise FileNotFoundError(f"Timing manifest not found: {manifest_path}")

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    auditor = QualityAuditor()
    report_path = output_dir / f"{episode.id}_qa_report.json"
    report = auditor.audit_episode(final_mp4, manifest, report_path)

    print("\n--- QA Verification Results ---")
    for check_name, passed in report["checks"].items():
        status = "PASS" if passed else "FAIL"
        print(f"  [{status}] {check_name}")

    if not report["passed"]:
        print(f"\nError: QA verification failed. See {report_path}")
        return 1

    print(f"\n[QA] All checks passed successfully! Report: {report_path}")
    return 0


def cmd_all(args: argparse.Namespace) -> int:
    print("=== Step 1: Synthesize Narration ===")
    rc = cmd_narrate(args)
    if rc != 0:
        return rc

    print("\n=== Step 2: Record Screen Interactions ===")
    rc = cmd_record(args)
    if rc != 0:
        return rc

    print("\n=== Step 3: Align and Assemble Tutorial ===")
    rc = cmd_compose(args)
    if rc != 0:
        return rc

    print("\n=== Step 4: Run Automated QA Gate ===")
    rc = cmd_qa(args)
    return rc


def cmd_produce_all(args: argparse.Namespace) -> int:
    """Renders all curriculum chapters and the full course end-to-end sequentially."""
    episodes = [
        "core_path_ch1",
        "core_path_ch2",
        "core_path_ch3",
        "core_path_ch4",
        "core_path_ch5",
        "core_path_ch6",
        "core_path_ch7",
        "core_path_ch8",
        "core_path_ch9",
        "core_path",
    ]
    base_output = Path(args.output or (REPO_ROOT / "temp" / "TEMP_tutorial_videos"))
    results = {}

    for ep_id in episodes:
        print(f"\n{'='*70}\nPRODUCING EPISODE: {ep_id}\n{'='*70}")
        ep_args = argparse.Namespace(**vars(args))
        ep_args.episode = ep_id
        ep_args.output = str(base_output / ep_id)

        # If final mp4 already exists and valid QA report exists, skip unless forced
        final_mp4 = Path(ep_args.output) / f"{ep_id}.mp4"
        qa_report = Path(ep_args.output) / f"{ep_id}_qa_report.json"
        if final_mp4.exists() and qa_report.exists():
            try:
                rep = json.loads(qa_report.read_text(encoding="utf-8"))
                if rep.get("passed"):
                    print(f"[Produce-All] {ep_id} already successfully rendered and verified. Skipping.")
                    results[ep_id] = "ALREADY_BUILT"
                    continue
            except Exception:
                pass

        rc = cmd_all(ep_args)
        if rc != 0:
            print(f"[Produce-All] ERROR: Episode {ep_id} failed with exit code {rc}")
            results[ep_id] = "FAILED"
            return rc
        results[ep_id] = "PASSED"

    print(f"\n{'='*70}\nBATCH PRODUCTION SUMMARY\n{'='*70}")
    for ep_id, status in results.items():
        print(f"  [{status}] {ep_id}")
    return 0


def main() -> int:
    parent_parser = argparse.ArgumentParser(add_help=False)
    parent_parser.add_argument("--episode", default="core_path_ch1", help="Episode ID or path to episode YAML file")
    parent_parser.add_argument("--output", default=None, help="Output directory (must reside inside temp/TEMP_*)")
    parent_parser.add_argument("--display", default=DEFAULT_DISPLAY, help="Target X display for capture (default: :99)")
    parent_parser.add_argument("--dry-run", action="store_true", help="Validate definitions without long execution")

    parser = argparse.ArgumentParser(description="spec2hw Video Tutorial Production Engine", parents=[parent_parser])
    subparsers = parser.add_subparsers(dest="command", required=True)
    subparsers.add_parser("narrate", parents=[parent_parser], help="Synthesize TTS audio and build timing manifest")
    subparsers.add_parser("preview", parents=[parent_parser], help="Capture dry-run keyframes and build contact sheet")
    subparsers.add_parser("record", parents=[parent_parser], help="Record raw per-scene video clips")
    subparsers.add_parser("compose", parents=[parent_parser], help="Align durations, mux audio/video, concatenate, and generate subtitles")
    subparsers.add_parser("qa", parents=[parent_parser], help="Run automated QA gate assertions")
    subparsers.add_parser("all", parents=[parent_parser], help="Execute complete production pipeline end-to-end")
    subparsers.add_parser("produce-all", parents=[parent_parser], help="Render all core path episodes and the full course end-to-end")

    args = parser.parse_args()

    # Enforce output directory quarantine rule (AGENTS.md)
    if args.output is None:
        args.output = get_default_output_dir()
    else:
        out_path = Path(args.output).resolve()
        if "temp" not in out_path.parts or not any(p.startswith("TEMP_") for p in out_path.parts):
            parser.error(f"Output path '{args.output}' must reside inside an ignored repository 'temp/TEMP_*' directory.")

    dispatch = {
        "narrate": cmd_narrate,
        "preview": cmd_preview,
        "record": cmd_record,
        "compose": cmd_compose,
        "qa": cmd_qa,
        "all": cmd_all,
        "produce-all": cmd_produce_all,
    }

    return dispatch[args.command](args)


if __name__ == "__main__":
    sys.exit(main())
