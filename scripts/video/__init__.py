"""spec2hw video tutorial production package."""

from scripts.video.assembler import VideoAssembler
from scripts.video.config import (
    DEFAULT_TEMP_DIR,
    REPO_ROOT,
    TARGET_FPS,
    TARGET_HEIGHT,
    TARGET_WIDTH,
)
from scripts.video.qa import QualityAuditor
from scripts.video.recorder import VideoRecorder
from scripts.video.schema import Action, Annotation, Episode, Scene, load_episode_yaml
from scripts.video.tts import AudioEngine

__all__ = [
    "Action",
    "Annotation",
    "AudioEngine",
    "DEFAULT_TEMP_DIR",
    "Episode",
    "QualityAuditor",
    "REPO_ROOT",
    "Scene",
    "TARGET_FPS",
    "TARGET_HEIGHT",
    "TARGET_WIDTH",
    "VideoAssembler",
    "VideoRecorder",
    "load_episode_yaml",
]
