"""Declarative schema and loader for tutorial episode storyboards."""

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional

import yaml


@dataclass
class Annotation:
    """DOM-anchored visual highlight annotation."""

    type: str  # "rect", "circle", "spotlight", "arrow"
    selector: Optional[str] = None
    to_selector: Optional[str] = None
    from_offset: Optional[list[int]] = None
    color: str = "#00E5FF"
    label: Optional[str] = None
    label_position: Optional[str] = None  # "top", "bottom", "right"
    padding: int = 8
    dim_opacity: float = 0.50

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "Annotation":
        return cls(
            type=data["type"],
            selector=data.get("selector"),
            to_selector=data.get("to_selector"),
            from_offset=data.get("from_offset"),
            color=data.get("color", "#00E5FF"),
            label=data.get("label"),
            label_position=data.get("label_position"),
            padding=data.get("padding", 8),
            dim_opacity=data.get("dim_opacity", 0.50),
        )


@dataclass
class Action:
    """Atomic browser interaction action."""

    type: str  # "move_and_click", "click", "fill", "type_slow", "hover", "select", "wait_visible", "wait_hidden", "pause", "highlight", "clear_annotations"
    selector: Optional[str] = None
    value: Optional[str] = None
    seconds: Optional[float] = None
    delay: Optional[int] = None
    annotation: Optional[Annotation] = None

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "Action":
        if "highlight" in data or "annotate" in data:
            ann_data = data.get("highlight") or data.get("annotate")
            if isinstance(ann_data, dict):
                return cls(type="highlight", annotation=Annotation.from_dict(ann_data))
        if "clear_annotations" in data or "clear_highlight" in data:
            return cls(type="clear_annotations")
        if "pause" in data:
            return cls(type="pause", seconds=float(data["pause"]))
        if "press" in data:
            val = data["press"]
            if isinstance(val, dict):
                return cls(type="press", selector=val.get("selector"), value=val.get("value"))
            if isinstance(val, str):
                return cls(type="press", value=val)
        for act_type in (
            "move_and_click",
            "click",
            "fill",
            "type_slow",
            "hover",
            "select",
            "scroll_to",
            "wait_visible",
            "wait_hidden",
        ):
            if act_type in data:
                val = data[act_type]
                if isinstance(val, dict):
                    return cls(
                        type=act_type,
                        selector=val.get("selector"),
                        value=val.get("value"),
                        delay=int(val.get("delay", 50)) if "delay" in val else None,
                    )
                if isinstance(val, str):
                    return cls(type=act_type, selector=val)
        raise ValueError(f"Unrecognized action structure: {data}")


@dataclass
class Scene:
    """Atomic scene in a tutorial episode."""

    id: str
    chapter: str
    narration: str
    pre_pad: float = 0.25
    post_pad: float = 0.45
    min_duration: Optional[float] = None
    annotations: list[Annotation] = field(default_factory=list)
    actions: list[Action] = field(default_factory=list)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "Scene":
        annotations = [Annotation.from_dict(a) for a in data.get("annotations", [])]
        actions = [Action.from_dict(a) for a in data.get("actions", [])]
        return cls(
            id=data["id"],
            chapter=data.get("chapter", ""),
            narration=data["narration"].strip(),
            pre_pad=float(data.get("pre_pad", 0.25)),
            post_pad=float(data.get("post_pad", 0.45)),
            min_duration=float(data["min_duration"]) if "min_duration" in data else None,
            annotations=annotations,
            actions=actions,
        )


@dataclass
class Episode:
    """Complete declarative tutorial episode storyboard."""

    id: str
    title: str
    base_url: str
    viewport: dict[str, Any]
    tts: dict[str, Any]
    setup: dict[str, Any]
    scenes: list[Scene]

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "Episode":
        scenes = [Scene.from_dict(s) for s in data["scenes"]]
        return cls(
            id=data["id"],
            title=data["title"],
            base_url=data.get("base_url", "http://localhost:6010"),
            viewport=data.get("viewport", {"width": 1920, "height": 1080, "zoom": 1.0}),
            tts=data.get("tts", {"engine": "piper", "voice": "en_US-ljspeech-high", "speed": 1.0}),
            setup=data.get("setup", {"hook": "clean_start", "start_path": "/editor"}),
            scenes=scenes,
        )


def load_episode_yaml(path: Path) -> Episode:
    """Loads and validates an episode from a YAML file."""
    if not path.exists():
        raise FileNotFoundError(f"Episode YAML file not found: {path}")
    raw_data = yaml.safe_load(path.read_text(encoding="utf-8"))
    return Episode.from_dict(raw_data)
