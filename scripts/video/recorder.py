"""Playwright browser automation and per-scene FFmpeg x11grab video capture."""

from __future__ import annotations

import shutil
import subprocess
import time
from pathlib import Path
from typing import TYPE_CHECKING, Any, Optional

from scripts.video.config import (
    DEFAULT_DISPLAY,
    TARGET_FPS,
    TARGET_HEIGHT,
    TARGET_WIDTH,
    VIDEO_CODEC,
    VIDEO_CRF,
    VIDEO_PIXEL_FORMAT,
    VIDEO_PRESET,
)
from scripts.video.schema import Action, Annotation, Scene

if TYPE_CHECKING:
    from playwright.sync_api import Page


class VideoRecorder:
    """Controls browser actions, injected DOM annotations, and per-scene x11grab recording."""

    def __init__(self, output_dir: Path, display: str = DEFAULT_DISPLAY) -> None:
        self.output_dir = output_dir
        self.display = display
        self.overlay_js = (Path(__file__).parent / "overlay.js").read_text(encoding="utf-8")
        self.ffmpeg_bin = shutil.which("ffmpeg")
        if not self.ffmpeg_bin:
            raise FileNotFoundError("FFmpeg executable not found in PATH.")

    def start_virtual_display(self) -> Optional[subprocess.Popen]:
        """Launches a clean 1080p Xephyr virtual X server on the configured display if available."""
        xephyr = shutil.which("Xephyr")
        if not xephyr:
            return None
        cmd = [
            xephyr,
            self.display,
            "-screen",
            f"{TARGET_WIDTH}x{TARGET_HEIGHT}",
            "-ac",
            "-br",
            "-noreset",
        ]
        proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(0.8)
        return proc

    def apply_annotation(self, page: Page, ann: Annotation) -> None:
        """Invokes injected window.__tut methods to draw DOM-anchored annotations via runtime bounding boxes."""
        target_selector = ann.selector or ann.to_selector
        if not target_selector:
            return

        loc = page.locator(target_selector).first
        try:
            loc.wait_for(state="visible", timeout=6000)
            box = loc.bounding_box()
            if not box or box.get("width", 0) <= 0 or box.get("height", 0) <= 0:
                return
        except Exception:
            return

        if ann.type == "rect":
            page.evaluate(
                "([box, opt]) => window.__tut && window.__tut.drawRectBox(box, opt)",
                [
                    box,
                    {
                        "color": ann.color,
                        "label": ann.label,
                        "label_position": ann.label_position,
                        "padding": ann.padding,
                    },
                ],
            )
        elif ann.type == "circle":
            page.evaluate(
                "([box, opt]) => window.__tut && window.__tut.drawCircleBox(box, opt)",
                [box, {"color": ann.color, "padding": ann.padding}],
            )
        elif ann.type == "spotlight":
            page.evaluate(
                "([box, opt]) => window.__tut && window.__tut.drawSpotlightBox(box, opt)",
                [
                    box,
                    {
                        "padding": ann.padding,
                        "dim_opacity": ann.dim_opacity,
                        "color": ann.color,
                    },
                ],
            )
        elif ann.type == "arrow":
            page.evaluate(
                "([offset, box, opt]) => window.__tut && window.__tut.drawArrowBox(offset, box, opt)",
                [ann.from_offset or [-100, -60], box, {"color": ann.color}],
            )

    def execute_action(self, page: Page, act: Action) -> None:
        """Executes a single Playwright interaction or dynamic annotation on the live page."""
        if act.type == "highlight" and act.annotation:
            self.apply_annotation(page, act.annotation)
        elif act.type == "clear_annotations":
            page.evaluate("window.__tut && window.__tut.clear()")
        elif act.type in ("move_and_click", "click") and act.selector:
            loc = page.locator(act.selector).first
            loc.wait_for(state="visible", timeout=10000)
            try:
                loc.click(timeout=3000)
            except Exception:
                loc.click(force=True)
            time.sleep(0.25)
        elif act.type == "fill" and act.selector:
            loc = page.locator(act.selector).first
            loc.wait_for(state="visible", timeout=10000)
            loc.fill(act.value or "")
        elif act.type == "type_slow" and act.selector:
            loc = page.locator(act.selector).first
            loc.wait_for(state="visible", timeout=10000)
            loc.focus()
            loc.press_sequentially(act.value or "", delay=act.delay or 50)
        elif act.type == "hover" and act.selector:
            loc = page.locator(act.selector).first
            loc.wait_for(state="visible", timeout=10000)
            loc.hover()
        elif act.type == "select" and act.selector:
            loc = page.locator(act.selector).first
            loc.wait_for(state="visible", timeout=10000)
            loc.select_option(value=act.value)
        elif act.type == "scroll_to" and act.selector:
            loc = page.locator(act.selector).first
            loc.scroll_into_view_if_needed()
        elif act.type == "press":
            if act.selector:
                loc = page.locator(act.selector).first
                loc.wait_for(state="visible", timeout=10000)
                loc.press(act.value or "Enter")
            else:
                page.keyboard.press(act.value or "Enter")
            time.sleep(0.25)
        elif act.type == "wait_visible" and act.selector:
            page.locator(act.selector).first.wait_for(state="visible", timeout=10000)
        elif act.type == "wait_hidden" and act.selector:
            page.locator(act.selector).first.wait_for(state="hidden", timeout=10000)
        elif act.type == "pause" and act.seconds:
            time.sleep(act.seconds)

    def capture_scene(
        self,
        page: Page,
        scene: Scene,
        target_dur: float,
        raw_clip_path: Path,
    ) -> Path:
        """Records a single atomic scene clip via FFmpeg x11grab with locked CFR."""
        raw_clip_path.parent.mkdir(parents=True, exist_ok=True)

        # Clear previous annotations
        page.evaluate("window.__tut && window.__tut.clear()")

        # Start FFmpeg capturing target X display
        ffmpeg_cmd = [
            self.ffmpeg_bin,
            "-y",
            "-loglevel",
            "info",
            "-f",
            "x11grab",
            "-framerate",
            str(TARGET_FPS),
            "-video_size",
            f"{TARGET_WIDTH}x{TARGET_HEIGHT}",
            "-i",
            f"{self.display}.0",
            "-c:v",
            VIDEO_CODEC,
            "-preset",
            VIDEO_PRESET,
            "-crf",
            str(VIDEO_CRF),
            "-pix_fmt",
            VIDEO_PIXEL_FORMAT,
            "-fps_mode",
            "cfr",
            str(raw_clip_path),
        ]

        proc = subprocess.Popen(
            ffmpeg_cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )

        # Readiness gate: allow x11grab to attach cleanly
        time.sleep(0.35)
        t0 = time.monotonic()

        # Pre-action padding
        time.sleep(scene.pre_pad)

        # Render DOM vector annotations
        for ann in scene.annotations:
            self.apply_annotation(page, ann)

        # Execute actions
        for act in scene.actions:
            self.execute_action(page, act)

        # Pacing hold: keep settled UI visible until target duration elapses
        elapsed = time.monotonic() - t0
        remaining = target_dur - elapsed
        if remaining > 0:
            time.sleep(remaining)

        # Graceful stop: send 'q\n' to FFmpeg stdin to finalize moov atom
        if proc.stdin:
            try:
                proc.stdin.write(b"q\n")
                proc.stdin.flush()
            except BrokenPipeError:
                pass
        proc.wait(timeout=5)
        return raw_clip_path

    def preview_scene(
        self,
        page: Page,
        scene: Scene,
        preview_png_path: Path,
    ) -> Path:
        """Executes actions and captures a single PNG keyframe with annotations for fast review."""
        preview_png_path.parent.mkdir(parents=True, exist_ok=True)
        page.evaluate("window.__tut && window.__tut.clear()")

        for ann in scene.annotations:
            self.apply_annotation(page, ann)

        for act in scene.actions:
            self.execute_action(page, act)

        page.screenshot(path=str(preview_png_path))
        return preview_png_path

    def generate_contact_sheet(
        self,
        preview_pngs: list[Path],
        timing_manifest: dict[str, Any],
        output_sheet: Path,
    ) -> Path:
        """Stitches all scene PNG keyframes and narration into a vertical contact sheet using Pillow."""
        output_sheet.parent.mkdir(parents=True, exist_ok=True)
        if not preview_pngs:
            return output_sheet

        from PIL import Image, ImageDraw

        # Dimensions: 1/3 scale width for previews
        thumb_w = 640
        thumb_h = 360
        row_h = thumb_h + 90
        total_h = row_h * len(preview_pngs) + 60

        sheet = Image.new("RGB", (thumb_w + 500, total_h), color=(18, 18, 22))
        draw = ImageDraw.Draw(sheet)

        y = 20
        for png_path, sc_info in zip(preview_pngs, timing_manifest.get("scenes", [])):
            if png_path.exists():
                with Image.open(png_path) as im:
                    thumb = im.resize((thumb_w, thumb_h), Image.Resampling.LANCZOS)
                    sheet.paste(thumb, (20, y))

            # Draw text metadata
            sc_id = sc_info.get("scene_id", "")
            dur = sc_info.get("target_duration", 0.0)
            narration = sc_info.get("narration", "")
            chapter = sc_info.get("chapter", "")

            draw.text((thumb_w + 40, y + 10), f"Scene: {sc_id} ({dur:.1f}s)", fill=(0, 229, 255))
            if chapter:
                draw.text((thumb_w + 40, y + 40), chapter, fill=(255, 87, 34))

            # Word-wrap narration text
            words = narration.split()
            lines = []
            curr = []
            for w in words:
                curr.append(w)
                if len(" ".join(curr)) > 50:
                    lines.append(" ".join(curr))
                    curr = []
            if curr:
                lines.append(" ".join(curr))

            text_y = y + 80
            for line in lines[:4]:
                draw.text((thumb_w + 40, text_y), line, fill=(240, 240, 245))
                text_y += 24

            y += row_h

        sheet.save(output_sheet)
        return output_sheet
