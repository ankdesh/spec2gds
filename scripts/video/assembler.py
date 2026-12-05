"""Timeline duration locking, per-scene audio-video muxing, and lossless concatenation."""

import shutil
import subprocess
from pathlib import Path
from typing import Optional

from scripts.video.config import (
    AUDIO_BITRATE,
    AUDIO_CODEC,
    AUDIO_SAMPLE_RATE,
    TARGET_FPS,
    VIDEO_CODEC,
    VIDEO_CRF,
    VIDEO_PIXEL_FORMAT,
    VIDEO_PRESET,
)
from scripts.video.schema import Scene


def format_timestamp_vtt(seconds: float) -> str:
    """Formats seconds to WebVTT timestamp (HH:MM:SS.mmm)."""
    hrs = int(seconds // 3600)
    mins = int((seconds % 3600) // 60)
    secs = int(seconds % 60)
    msec = int(round((seconds - int(seconds)) * 1000))
    return f"{hrs:02d}:{mins:02d}:{secs:02d}.{msec:03d}"


def format_timestamp_srt(seconds: float) -> str:
    """Formats seconds to SubRip SRT timestamp (HH:MM:SS,mmm)."""
    hrs = int(seconds // 3600)
    mins = int((seconds % 3600) // 60)
    secs = int(seconds % 60)
    msec = int(round((seconds - int(seconds)) * 1000))
    return f"{hrs:02d}:{mins:02d}:{secs:02d},{msec:03d}"


class VideoAssembler:
    """Coordinates per-scene duration locking, audio-video muxing, and lossless assembly."""

    def __init__(self) -> None:
        self.ffmpeg_bin = shutil.which("ffmpeg")
        self.ffprobe_bin = shutil.which("ffprobe")
        if not self.ffmpeg_bin or not self.ffprobe_bin:
            raise FileNotFoundError("FFmpeg and FFprobe are required for VideoAssembler.")

    def get_duration(self, media_path: Path) -> float:
        """Probes media duration in seconds via ffprobe."""
        cmd = [
            self.ffprobe_bin,
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(media_path),
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, check=True)
        return float(res.stdout.strip())

    def align_and_mux_scene(
        self,
        raw_video: Path,
        audio_wav: Path,
        pre_pad: float,
        post_pad: float,
        target_dur: float,
        output_final: Path,
    ) -> Path:
        """Pads video tail (tpad) or audio tail (apad) so video and audio match target_dur exactly."""
        output_final.parent.mkdir(parents=True, exist_ok=True)
        v_dur = self.get_duration(raw_video)

        pre_ms = int(pre_pad * 1000)
        video_pad = max(0.0, target_dur - v_dur + 0.1)

        filter_complex = (
            f"[0:v]fps={TARGET_FPS},tpad=stop_mode=clone:stop_duration={video_pad:.3f},"
            f"trim=duration={target_dur:.3f},setpts=PTS-STARTPTS[v];"
            f"[1:a]adelay={pre_ms}|{pre_ms},apad=whole_dur={target_dur:.3f},"
            f"atrim=0:{target_dur:.3f},asetpts=PTS-STARTPTS[a]"
        )

        cmd = [
            self.ffmpeg_bin,
            "-y",
            "-i",
            str(raw_video),
            "-i",
            str(audio_wav),
            "-filter_complex",
            filter_complex,
            "-map",
            "[v]",
            "-map",
            "[a]",
            "-c:v",
            VIDEO_CODEC,
            "-preset",
            VIDEO_PRESET,
            "-crf",
            str(VIDEO_CRF),
            "-pix_fmt",
            VIDEO_PIXEL_FORMAT,
            "-r",
            str(TARGET_FPS),
            "-c:a",
            AUDIO_CODEC,
            "-b:a",
            AUDIO_BITRATE,
            "-ar",
            str(AUDIO_SAMPLE_RATE),
            "-ac",
            "2",
            "-movflags",
            "+faststart",
            str(output_final),
        ]

        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if proc.returncode != 0:
            raise RuntimeError(f"FFmpeg scene alignment failed: {proc.stderr}")

        return output_final

    def concat_scenes(
        self,
        scene_clips: list[Path],
        output_mp4: Path,
        subtitle_srt: Optional[Path] = None,
    ) -> Path:
        """Concatenates duration-locked scene MP4s with continuous audio and optional embedded subtitles."""
        output_mp4.parent.mkdir(parents=True, exist_ok=True)
        scenes_txt = output_mp4.parent / "scenes.txt"

        lines = [f"file '{clip.resolve()}'" for clip in scene_clips]
        scenes_txt.write_text("\n".join(lines), encoding="utf-8")

        cmd = [
            self.ffmpeg_bin,
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(scenes_txt),
        ]

        if subtitle_srt and subtitle_srt.exists():
            cmd.extend(["-i", str(subtitle_srt)])

        cmd.extend([
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-b:a",
            AUDIO_BITRATE,
            "-ar",
            str(AUDIO_SAMPLE_RATE),
        ])

        if subtitle_srt and subtitle_srt.exists():
            cmd.extend([
                "-c:s",
                "mov_text",
                "-metadata:s:s:0",
                "language=eng",
            ])

        cmd.extend([
            "-movflags",
            "+faststart",
            str(output_mp4),
        ])

        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if proc.returncode != 0:
            raise RuntimeError(f"FFmpeg concatenation failed: {proc.stderr}")

        return output_mp4

    def generate_subtitles(
        self,
        scenes: list[Scene],
        scene_durations: list[float],
        audio_durations: list[float],
        output_vtt: Path,
        output_srt: Path,
    ) -> None:
        """Generates millisecond-accurate WebVTT and SubRip SRT subtitles from locked timeline."""
        output_vtt.parent.mkdir(parents=True, exist_ok=True)
        output_srt.parent.mkdir(parents=True, exist_ok=True)

        vtt_lines = ["WEBVTT - spec2hw Tutorial Series", ""]
        srt_lines = []

        cursor = 0.0
        for idx, (scene, target_dur, audio_dur) in enumerate(
            zip(scenes, scene_durations, audio_durations), start=1
        ):
            start = cursor + scene.pre_pad
            end = cursor + scene.pre_pad + audio_dur

            # VTT
            vtt_lines.append(f"{format_timestamp_vtt(start)} --> {format_timestamp_vtt(end)}")
            vtt_lines.append(scene.narration)
            vtt_lines.append("")

            # SRT
            srt_lines.append(str(idx))
            srt_lines.append(f"{format_timestamp_srt(start)} --> {format_timestamp_srt(end)}")
            srt_lines.append(scene.narration)
            srt_lines.append("")

            cursor += target_dur

        output_vtt.write_text("\n".join(vtt_lines), encoding="utf-8")
        output_srt.write_text("\n".join(srt_lines), encoding="utf-8")
