"""Centralized configuration and constants for spec2hw video production."""

from pathlib import Path
from typing import Final

# Repository root
REPO_ROOT: Final[Path] = Path(__file__).resolve().parent.parent.parent

# Output directory layout (quarantined strictly inside temp/TEMP_*)
DEFAULT_TEMP_DIR: Final[Path] = REPO_ROOT / "temp" / "TEMP_tutorial_videos"
DEFAULT_MODELS_DIR: Final[Path] = DEFAULT_TEMP_DIR / "models"

# Video specifications (1080p 30fps CFR H.264)
TARGET_WIDTH: Final[int] = 1920
TARGET_HEIGHT: Final[int] = 1080
TARGET_FPS: Final[int] = 30
VIDEO_CODEC: Final[str] = "libx264"
VIDEO_PIXEL_FORMAT: Final[str] = "yuv420p"
VIDEO_CRF: Final[int] = 18
VIDEO_PRESET: Final[str] = "veryfast"

# Audio specifications (EBU R128 -16 LUFS, True Peak <= -1.5 dBTP, AAC 48kHz stereo)
TARGET_LUFS: Final[float] = -16.0
LUFS_TOLERANCE: Final[float] = 1.5
TARGET_PEAK_DBTP: Final[float] = -1.5
TARGET_LRA: Final[float] = 11.0
AUDIO_SAMPLE_RATE: Final[int] = 48000
AUDIO_CODEC: Final[str] = "aac"
AUDIO_BITRATE: Final[str] = "192k"

# Default voice model
DEFAULT_VOICE_MODEL: Final[str] = "en_US-ljspeech-high"
MODEL_ONNX_FILENAME: Final[str] = "en_US-ljspeech-high.onnx"
MODEL_JSON_FILENAME: Final[str] = "en_US-ljspeech-high.onnx.json"
MODEL_BASE_URL: Final[str] = (
    "https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/ljspeech/high/"
)

# Virtual display configuration
DEFAULT_DISPLAY: Final[str] = ":99"
