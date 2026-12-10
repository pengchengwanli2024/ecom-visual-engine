"""Output presets for the bundled MiniMax H3 workflow."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

VIDEO_RATIOS = {"16:9": (1024, 576), "9:16": (576, 1024)}
VIDEO_SECONDS = {"5s": 5, "8s": 8, "10s": 10}
H3_FPS = 24
EXTERNAL_VIDEO_DURATION_TOLERANCE = 0.15
_H3_FRAME_STEP = 17
_H3_MIN_FRAMES = 5


@dataclass(frozen=True)
class H3OutputSpec:
    width: int
    height: int
    frames: int

    def as_evidence(self) -> dict[str, int]:
        return {"width": self.width, "height": self.height, "frames": self.frames, "fps": H3_FPS}

    def format_errors(self, decoded: dict[str, Any]) -> list[str]:
        errors = []
        if (decoded["width"], decoded["height"]) != (self.width, self.height):
            errors.append(f"尺寸应为 {self.width}×{self.height}，实际 {decoded['width']}×{decoded['height']}")
        if decoded["frames"] != self.frames:
            errors.append(f"应为 {self.frames} 帧，实际 {decoded['frames']} 帧")
        expected_seconds = self.frames / H3_FPS
        if abs(decoded["duration_seconds"] - expected_seconds) > 2 / H3_FPS:
            errors.append(f"预计 {expected_seconds:.2f} 秒，实际 {decoded['duration_seconds']:.2f} 秒")
        return errors


def video_settings(payload: dict[str, Any], engine: dict[str, Any]) -> dict[str, str]:
    """Resolve task values first and provide stable defaults for older tasks."""
    ratio = str(payload.get("aspect_ratio") or "")
    duration = str(payload.get("video_duration") or "")
    if ratio not in VIDEO_RATIOS:
        ratio = str(engine.get("default_video_aspect") or "")
    if duration not in VIDEO_SECONDS:
        duration = str(engine.get("default_video_duration") or "")
    return {
        "aspect_ratio": ratio if ratio in VIDEO_RATIOS else "16:9",
        "video_duration": duration if duration in VIDEO_SECONDS else "5s",
    }


def public_render_workflow(inputs: dict | None) -> dict | None:
    if not inputs or not inputs.get("run_id") or not inputs.get("input_sha256"):
        return None
    return {key: inputs[key] for key in (
        "run_id", "root_run_id", "input_sha256", "execution_source", "workflow_version",
    ) if key in inputs}


def public_video_plan(inputs: dict | None) -> dict | None:
    workflow = public_render_workflow(inputs)
    if not workflow:
        return None
    return {**workflow, **video_settings(inputs["prompt_payload"], {})}


def h3_output_spec(payload: dict[str, Any], engine: dict[str, Any]) -> H3OutputSpec:
    values = video_settings(payload, engine)
    width, height = VIDEO_RATIOS[values["aspect_ratio"]]
    requested_frames = VIDEO_SECONDS[values["video_duration"]] * H3_FPS
    frames = requested_frames + (_H3_MIN_FRAMES - requested_frames) % _H3_FRAME_STEP
    return H3OutputSpec(width, height, frames)


def external_video_format_errors(expected: dict[str, str], decoded: dict[str, Any]) -> list[str]:
    ratio = expected["aspect_ratio"]
    x, y = (int(part) for part in ratio.split(":"))
    width, height = decoded["width"], decoded["height"]
    errors = []
    if abs(width * y - height * x) > max(x, y):
        errors.append(f"比例应为 {ratio}，实际尺寸 {width}×{height}")
    seconds = VIDEO_SECONDS[expected["video_duration"]]
    actual = decoded["duration_seconds"]
    if abs(actual - seconds) > EXTERNAL_VIDEO_DURATION_TOLERANCE:
        errors.append(f"时长应为 {seconds} 秒，实际 {actual:.2f} 秒")
    return errors
