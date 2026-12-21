"""Unit tests for the zero-drift spec2hw video tutorial production pipeline."""

import math

import pytest

pytest.importorskip("PIL")

from scripts.video.assembler import (
    format_timestamp_srt,
    format_timestamp_vtt,
)
from scripts.video.config import REPO_ROOT, TARGET_FPS
from scripts.video.schema import load_episode_yaml
from scripts.video.tts import normalize_narration_text


def test_core_path_ch1_schema_validation() -> None:
    """Verifies that the first chapter declarative YAML parses correctly into structured dataclasses."""
    yaml_path = REPO_ROOT / "scripts" / "video" / "episodes" / "core_path_ch1.yaml"
    assert yaml_path.exists(), f"Missing episode file: {yaml_path}"

    ep = load_episode_yaml(yaml_path)
    assert ep.id == "core_path_ch1"
    assert len(ep.scenes) == 4

    for scene in ep.scenes:
        assert scene.id.startswith("ch1_")
        assert len(scene.narration) > 10
        assert scene.pre_pad > 0
        assert scene.post_pad > 0
        assert len(scene.actions) > 0 or len(scene.annotations) > 0


def test_core_path_flagship_schema_validation() -> None:
    """Verifies that the 9-chapter Core Path YAML parses into 18 structured scenes."""
    yaml_path = REPO_ROOT / "scripts" / "video" / "episodes" / "core_path.yaml"
    assert yaml_path.exists(), f"Missing episode file: {yaml_path}"

    ep = load_episode_yaml(yaml_path)
    assert ep.id == "core_path"
    assert len(ep.scenes) == 18

    # Ensure all 9 chapters are represented
    chapters = {s.chapter for s in ep.scenes if s.chapter}
    assert len(chapters) == 9, f"Expected 9 chapters, found: {chapters}"


def test_pronunciation_normalization() -> None:
    """Verifies that technical terms and acronyms are correctly substituted for TTS speech."""
    raw = "Welcome to spec2hw. Notice the SystemVerilog RTL and clk signal in JSON."
    spoken = normalize_narration_text(raw)

    assert "spec to hardware" in spoken
    assert "System Verilog" in spoken
    assert "R T L" in spoken
    assert "clock" in spoken
    assert "Jason" in spoken
    assert "spec2hw" not in spoken


def test_subtitle_timestamp_formatting() -> None:
    """Verifies millisecond-accurate timestamp formatting for WebVTT (period) and SRT (comma)."""
    seconds = 3723.456  # 1 hr, 2 mins, 3 secs, 456 ms

    vtt = format_timestamp_vtt(seconds)
    srt = format_timestamp_srt(seconds)

    assert vtt == "01:02:03.456"
    assert srt == "01:02:03,456"

    # Boundary: zero
    assert format_timestamp_vtt(0.0) == "00:00:00.000"
    assert format_timestamp_srt(0.0) == "00:00:00,000"


def test_frame_boundary_rounding() -> None:
    """Verifies that locked scene durations always land exactly on 1/30s CFR frame boundaries."""
    durations = [4.123, 7.891, 5.001, 10.555]

    for raw in durations:
        locked = math.ceil(raw * TARGET_FPS) / TARGET_FPS
        # Check that locked * 30 is an exact integer within floating point tolerance
        frame_idx = round(locked * TARGET_FPS)
        assert abs(frame_idx - (locked * TARGET_FPS)) < 1e-6
        assert locked >= raw


def test_overlay_js_integrity() -> None:
    """Verifies that overlay.js is present and defines the required window.__tut methods."""
    overlay_path = REPO_ROOT / "scripts" / "video" / "overlay.js"
    assert overlay_path.exists()
    content = overlay_path.read_text(encoding="utf-8")

    assert "window.__tut" in content
    assert "drawRect" in content
    assert "drawCircle" in content
    assert "drawSpotlight" in content
    assert "drawArrow" in content
    assert "clear" in content


def test_dynamic_action_and_min_duration_schema() -> None:
    """Verifies that dynamic highlight, clear_annotations, and min_duration parse cleanly."""
    from scripts.video.schema import Action, Scene

    act_hl = Action.from_dict({
        "highlight": {
            "type": "rect",
            "selector": "button:has-text('File')",
            "label": "File Menu",
            "color": "#00E5FF",
        }
    })
    assert act_hl.type == "highlight"
    assert act_hl.annotation is not None
    assert act_hl.annotation.type == "rect"
    assert act_hl.annotation.label == "File Menu"

    act_clr = Action.from_dict({"clear_annotations": True})
    assert act_clr.type == "clear_annotations"

    act_type = Action.from_dict({
        "type_slow": {
            "selector": "#name",
            "value": "Test",
            "delay": 60,
        }
    })
    assert act_type.type == "type_slow"
    assert act_type.delay == 60

    scene = Scene.from_dict({
        "id": "s1",
        "narration": "Hello world testing.",
        "min_duration": 7.5,
        "actions": [{"clear_annotations": True}],
    })
    assert scene.min_duration == 7.5
    assert len(scene.actions) == 1


def test_all_episode_yamls_parse() -> None:
    """Verifies that all 10 episode YAML storyboards (ch1-ch9 + core_path) parse without error."""
    episodes_dir = REPO_ROOT / "scripts" / "video" / "episodes"
    expected = [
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
    for ep_id in expected:
        yaml_path = episodes_dir / f"{ep_id}.yaml"
        assert yaml_path.exists(), f"Missing episode file: {yaml_path}"
        ep = load_episode_yaml(yaml_path)
        assert ep.id == ep_id
        assert len(ep.scenes) > 0
        for sc in ep.scenes:
            assert sc.id
            assert sc.narration
            assert sc.pre_pad >= 0
            assert sc.post_pad >= 0


def test_setup_hook_staging() -> None:
    """Verifies that run_setup_hook stages a checkpoint spec and cleanup removes it."""
    import zipfile

    from scripts.produce_videos import cleanup_staged_spec, run_setup_hook

    yaml_path = REPO_ROOT / "scripts" / "video" / "episodes" / "core_path_ch2.yaml"
    ep = load_episode_yaml(yaml_path)

    run_setup_hook(ep)
    target_spec = REPO_ROOT / "specs" / f"tutorial_{ep.id}.spec"
    try:
        assert target_spec.exists()
        with zipfile.ZipFile(target_spec, "r") as z:
            assert "manifest.json" in z.namelist()
            assert "document/document.json" in z.namelist()
    finally:
        cleanup_staged_spec(ep)
        assert not target_spec.exists()
