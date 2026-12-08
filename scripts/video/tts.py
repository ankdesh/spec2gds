"""TTS audio synthesis, phonetic dictionary, and EBU R128 loudness normalization."""

import hashlib
import math
import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any, Optional

from scripts.video.config import (
    AUDIO_SAMPLE_RATE,
    DEFAULT_MODELS_DIR,
    DEFAULT_VOICE_MODEL,
    MODEL_JSON_FILENAME,
    MODEL_ONNX_FILENAME,
    REPO_ROOT,
    TARGET_FPS,
    TARGET_LRA,
    TARGET_LUFS,
    TARGET_PEAK_DBTP,
)
from scripts.video.schema import Episode, Scene

# Canonical phonetic pronunciation substitutions for spec2hw
PRONUNCIATION_SUBSTITUTIONS: dict[str, str] = {
    "spec2hw": "spec to hardware",
    "spec2gds": "spec to G D S",
    "SystemVerilog": "System Verilog",
    "RTL": "R T L",
    "FIFO": "fie-foe",
    "FIFOs": "fie-foes",
    "IP-XACT": "I P exact",
    "Verilator": "verilator",
    "clk": "clock",
    "din": "D in",
    "dout": "D out",
    "modulo": "modulo",
    "reset_n": "reset N",
    "ALU": "A L U",
    "JSON": "Jason",
    "YAML": "yammel",
    "SVG": "S V G",
    "PNG": "P N G",
    "API": "A P I",
    "UI": "U I",
    "VTT": "V T T",
    "SRT": "S R T",
    "LUFS": "L U F S",
    "UUID": "U U I D",
    "AST": "A S T",
    "IR": "I R",
    "TLM": "T L M",
    "Playwright": "playwright",
    "Chromium": "chromium",
}


def normalize_narration_text(text: str) -> str:
    """Substitutes technical terms and acronyms with phonetic pronunciations for speech synthesis."""
    normalized = text
    for term, replacement in PRONUNCIATION_SUBSTITUTIONS.items():
        pattern = re.compile(rf"\b{re.escape(term)}\b", flags=re.IGNORECASE)
        normalized = pattern.sub(replacement, normalized)
    return normalized


class AudioEngine:
    """Synthesizes per-scene narration audio and applies EBU R128 loudness normalization."""

    def __init__(
        self,
        models_dir: Optional[Path] = None,
        cache_dir: Optional[Path] = None,
    ) -> None:
        self.models_dir = models_dir or DEFAULT_MODELS_DIR
        self.model_onnx = self.models_dir / MODEL_ONNX_FILENAME
        self.model_json = self.models_dir / MODEL_JSON_FILENAME
        self.cache_dir = cache_dir or (self.models_dir.parent / "audio_cache")
        self.cache_dir.mkdir(parents=True, exist_ok=True)

        self.ffmpeg_bin = shutil.which("ffmpeg")
        self.ffprobe_bin = shutil.which("ffprobe")
        if not self.ffmpeg_bin or not self.ffprobe_bin:
            raise FileNotFoundError("FFmpeg and FFprobe are required for AudioEngine.")

    def get_piper_executable(self) -> Path:
        """Finds the local or virtualenv piper binary."""
        venv_piper = REPO_ROOT / ".venv" / "bin" / "piper"
        if venv_piper.exists() and os.access(venv_piper, os.X_OK):
            return venv_piper
        system_bin = shutil.which("piper")
        if system_bin:
            return Path(system_bin)
        raise FileNotFoundError("Piper executable not found in .venv/bin/piper or PATH.")

    def synthesize_scene(
        self,
        scene: Scene,
        output_wav: Path,
        speed: float = 1.0,
        use_cache: bool = True,
    ) -> Path:
        """Synthesizes, trims, and normalizes a single scene's narration."""
        output_wav.parent.mkdir(parents=True, exist_ok=True)
        spoken_text = normalize_narration_text(scene.narration)

        # Cache key based on normalized text and speed
        cache_key = hashlib.sha256(
            f"{spoken_text}:{DEFAULT_VOICE_MODEL}:{speed}".encode("utf-8")
        ).hexdigest()
        cached_wav = self.cache_dir / f"{cache_key}.wav"

        if use_cache and cached_wav.exists() and cached_wav.stat().st_size > 0:
            shutil.copy2(cached_wav, output_wav)
            return output_wav

        if not self.model_onnx.exists():
            raise FileNotFoundError(f"Model ONNX missing at {self.model_onnx}")

        raw_wav = output_wav.with_name(f"{output_wav.stem}_raw.wav")
        piper_bin = self.get_piper_executable()
        cmd = [
            str(piper_bin),
            "-m",
            str(self.model_onnx),
            "-c",
            str(self.model_json),
            "-f",
            str(raw_wav),
        ]
        if speed != 1.0:
            cmd.extend(["--length-scale", str(1.0 / speed)])

        proc = subprocess.run(
            cmd,
            input=spoken_text,
            text=True,
            capture_output=True,
            check=False,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"Piper TTS synthesis failed: {proc.stderr or proc.stdout}")

        # Silence trimming and EBU R128 loudness normalization (-16.0 LUFS, -1.5 dBTP)
        filter_str = (
            "silenceremove=start_periods=1:start_silence=0.05:start_threshold=-45dB,"
            "areverse,"
            "silenceremove=start_periods=1:start_silence=0.05:start_threshold=-45dB,"
            "areverse,"
            f"loudnorm=I={TARGET_LUFS}:TP={TARGET_PEAK_DBTP}:LRA={TARGET_LRA}"
        )
        norm_cmd = [
            self.ffmpeg_bin,
            "-y",
            "-i",
            str(raw_wav),
            "-af",
            filter_str,
            "-ar",
            str(AUDIO_SAMPLE_RATE),
            "-ac",
            "2",
            "-c:a",
            "pcm_s16le",
            str(output_wav),
        ]
        proc_norm = subprocess.run(norm_cmd, capture_output=True, text=True, check=False)
        if proc_norm.returncode != 0:
            raise RuntimeError(f"FFmpeg audio normalization failed: {proc_norm.stderr}")

        # Clean up intermediate raw wav
        if raw_wav.exists():
            raw_wav.unlink()

        # Cache normalized result
        shutil.copy2(output_wav, cached_wav)
        return output_wav

    def measure_duration(self, wav_path: Path) -> float:
        """Measures exact audio duration in seconds using ffprobe."""
        cmd = [
            self.ffprobe_bin,
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(wav_path),
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, check=True)
        return float(res.stdout.strip())

    def build_timing_manifest(
        self,
        episode: Episode,
        audio_dir: Path,
    ) -> dict[str, Any]:
        """Measures all synthesized scene audio cues and returns the timing manifest."""
        manifest: dict[str, Any] = {
            "episode_id": episode.id,
            "title": episode.title,
            "scenes": [],
            "total_audio_duration": 0.0,
            "total_target_duration": 0.0,
        }

        total_audio = 0.0
        total_target = 0.0

        for scene in episode.scenes:
            wav_path = audio_dir / f"{scene.id}.wav"
            if not wav_path.exists():
                raise FileNotFoundError(f"Missing audio file for scene {scene.id}: {wav_path}")

            audio_dur = self.measure_duration(wav_path)
            raw_target = max(
                scene.pre_pad + audio_dur + scene.post_pad,
                getattr(scene, "min_duration", 0.0) or 0.0,
            )
            # Round up to frame boundary (1/30th sec)
            locked_dur = math.ceil(raw_target * TARGET_FPS) / TARGET_FPS

            total_audio += audio_dur
            total_target += locked_dur

            manifest["scenes"].append(
                {
                    "scene_id": scene.id,
                    "chapter": scene.chapter,
                    "narration": scene.narration,
                    "audio_path": str(wav_path),
                    "audio_duration": round(audio_dur, 4),
                    "pre_pad": scene.pre_pad,
                    "post_pad": scene.post_pad,
                    "target_duration": round(locked_dur, 4),
                }
            )

        manifest["total_audio_duration"] = round(total_audio, 4)
        manifest["total_target_duration"] = round(total_target, 4)
        return manifest
