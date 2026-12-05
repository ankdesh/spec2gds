"""Automated post-render quality auditor for tutorial video deliverables."""

import json
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

from scripts.video.config import (
    LUFS_TOLERANCE,
    TARGET_FPS,
    TARGET_HEIGHT,
    TARGET_LUFS,
    TARGET_PEAK_DBTP,
    TARGET_WIDTH,
    VIDEO_PIXEL_FORMAT,
)


class QualityAuditor:
    """Verifies that rendered tutorial videos meet broadcast and sync standards."""

    def __init__(self) -> None:
        self.ffmpeg_bin = shutil.which("ffmpeg")
        self.ffprobe_bin = shutil.which("ffprobe")
        if not self.ffmpeg_bin or not self.ffprobe_bin:
            raise FileNotFoundError("FFmpeg and FFprobe are required for QualityAuditor.")

    def probe_stream_info(self, video_path: Path) -> dict[str, Any]:
        """Probes video and audio streams using ffprobe."""
        cmd = [
            self.ffprobe_bin,
            "-v",
            "error",
            "-show_streams",
            "-show_format",
            "-of",
            "json",
            str(video_path),
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, check=True)
        return json.loads(res.stdout)

    def measure_loudness(self, media_path: Path) -> tuple[float, float]:
        """Measures integrated loudness (LUFS) and true peak (dBTP) using FFmpeg ebur128."""
        cmd = [
            self.ffmpeg_bin,
            "-i",
            str(media_path),
            "-af",
            "ebur128=peak=true",
            "-f",
            "null",
            "-",
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, check=False)
        output = res.stderr

        lufs_match = re.search(r"Integrated loudness:\s+I:\s+([-\d.]+)\s+LUFS", output)
        peak_match = re.search(r"True peak:\s+Peak:\s+([-\d.]+)\s+dBFS", output)

        integrated_lufs = float(lufs_match.group(1)) if lufs_match else -99.0
        true_peak = float(peak_match.group(1)) if peak_match else 0.0
        return integrated_lufs, true_peak

    def detect_black_frames(self, video_path: Path, max_black_sec: float = 1.0) -> list[str]:
        """Detects any completely black frame sequences longer than max_black_sec."""
        cmd = [
            self.ffmpeg_bin,
            "-i",
            str(video_path),
            "-vf",
            f"blackdetect=d={max_black_sec}:pix_th=0.03",
            "-f",
            "null",
            "-",
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, check=False)
        black_segments = re.findall(r"black_start:\s*([0-9.]+)\s+black_end:\s*([0-9.]+)", res.stderr)
        return [f"black frames from {s}s to {e}s" for s, e in black_segments]

    def audit_episode(
        self,
        final_video: Path,
        timing_manifest: dict[str, Any],
        output_report: Path,
    ) -> dict[str, Any]:
        """Runs the full QA verification gate on an assembled episode."""
        output_report.parent.mkdir(parents=True, exist_ok=True)
        info = self.probe_stream_info(final_video)

        v_stream = next((s for s in info.get("streams", []) if s["codec_type"] == "video"), None)
        a_stream = next((s for s in info.get("streams", []) if s["codec_type"] == "audio"), None)

        if not v_stream:
            raise ValueError(f"No video stream found in {final_video}")
        if not a_stream:
            raise ValueError(f"No audio stream found in {final_video}")

        width = int(v_stream.get("width", 0))
        height = int(v_stream.get("height", 0))
        pix_fmt = v_stream.get("pix_fmt", "")
        r_frame_rate = v_stream.get("r_frame_rate", "")
        avg_frame_rate = v_stream.get("avg_frame_rate", "")

        duration = float(info.get("format", {}).get("duration", 0.0))
        target_total = float(timing_manifest.get("total_target_duration", 0.0))

        # Measure audio loudness
        lufs, peak = self.measure_loudness(final_video)
        black_frames = self.detect_black_frames(final_video)

        def parse_fps(rate_str: str) -> float:
            if not rate_str:
                return 0.0
            if "/" in rate_str:
                try:
                    num, den = rate_str.split("/", 1)
                    return float(num) / float(den) if float(den) != 0 else 0.0
                except ValueError:
                    return 0.0
            try:
                return float(rate_str)
            except ValueError:
                return 0.0

        r_fps = parse_fps(r_frame_rate)
        avg_fps = parse_fps(avg_frame_rate)
        cfr_passed = (r_frame_rate == f"{TARGET_FPS}/1" or abs(r_fps - TARGET_FPS) < 0.05) and abs(avg_fps - TARGET_FPS) < 0.05

        # Assertions
        checks = {
            "resolution_1080p": width == TARGET_WIDTH and height == TARGET_HEIGHT,
            "pixel_format_yuv420p": pix_fmt == VIDEO_PIXEL_FORMAT,
            "cfr_30fps": cfr_passed,
            "loudness_normalized": abs(lufs - TARGET_LUFS) <= LUFS_TOLERANCE,
            "true_peak_safe": peak <= TARGET_PEAK_DBTP + 0.5,
            "duration_sanity": abs(duration - target_total) <= 0.15,
            "no_black_frame_dropouts": len(black_frames) == 0,
        }

        passed = all(checks.values())
        report = {
            "file": str(final_video),
            "passed": passed,
            "metrics": {
                "width": width,
                "height": height,
                "pix_fmt": pix_fmt,
                "frame_rate": r_frame_rate,
                "actual_duration_seconds": round(duration, 3),
                "expected_duration_seconds": round(target_total, 3),
                "integrated_lufs": round(lufs, 2),
                "true_peak_dbtp": round(peak, 2),
                "black_frame_warnings": black_frames,
            },
            "checks": checks,
        }

        output_report.write_text(json.dumps(report, indent=2), encoding="utf-8")
        return report
