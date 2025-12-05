#!/usr/bin/env python3
"""
Utility script to split a video into N parts without re-encoding.

Usage:
    python split.py input.mp4 3 --output-dir ./parts

Requirements:
    - ffmpeg and ffprobe must be installed and available on PATH.
"""

from __future__ import annotations

import argparse
import math
import os
import pathlib
import subprocess
import sys
from typing import List


def run_ffprobe_duration(input_path: str) -> float:
  """Return the duration of the media file in seconds."""
  cmd = [
      "ffprobe",
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      input_path,
  ]
  try:
    result = subprocess.run(
        cmd, capture_output=True, text=True, check=True, encoding="utf-8"
    )
  except subprocess.CalledProcessError as exc:
    raise RuntimeError(f"ffprobe failed: {exc.stderr.strip()}") from exc

  try:
    return float(result.stdout.strip())
  except ValueError as exc:
    raise RuntimeError(
        f"Unable to parse duration from ffprobe output: {result.stdout!r}"
    ) from exc


def build_output_paths(
    input_path: pathlib.Path, parts: int, output_dir: pathlib.Path
) -> List[pathlib.Path]:
  base_name = input_path.stem
  return [
      output_dir / f"{base_name}_part_{idx + 1:02d}{input_path.suffix}"
      for idx in range(parts)
  ]


def split_video(input_path: pathlib.Path, parts: int, output_dir: pathlib.Path) -> None:
  if parts < 1:
    raise ValueError("Number of parts must be at least 1")

  duration = run_ffprobe_duration(str(input_path))
  if duration <= 0:
    raise RuntimeError("Input file appears to have zero duration")

  output_dir.mkdir(parents=True, exist_ok=True)
  output_paths = build_output_paths(input_path, parts, output_dir)

  segment_length = duration / parts
  print(f"[split] Input duration: {duration:.2f}s — splitting into {parts} parts")

  for index, output_file in enumerate(output_paths):
    start = segment_length * index
    # Ensure the last segment always reaches the end of the video
    end = duration if index == parts - 1 else segment_length * (index + 1)
    segment_duration = max(0.1, end - start)

    print(
        f"[split] Part {index + 1}/{parts}: start={start:.3f}s, "
        f"duration={segment_duration:.3f}s -> {output_file}"
    )

    cmd = [
        "ffmpeg",
        "-y",
        "-ss",
        f"{start:.3f}",
        "-i",
        str(input_path),
        "-t",
        f"{segment_duration:.3f}",
        "-c",
        "copy",
        "-map",
        "0",
        "-avoid_negative_ts",
        "1",
        str(output_file),
    ]

    try:
      subprocess.run(cmd, check=True)
    except subprocess.CalledProcessError as exc:
      raise RuntimeError(
          f"ffmpeg failed while creating {output_file.name}: {exc.stderr}"
      ) from exc

  print(f"[split] Completed. Parts saved in {output_dir}")


def parse_args() -> argparse.Namespace:
  parser = argparse.ArgumentParser(description="Split a video into equal parts.")
  parser.add_argument("input", type=pathlib.Path, help="Path to the input video file")
  parser.add_argument(
      "parts", type=int, help="Number of parts (e.g., number of idle GPUs)"
  )
  parser.add_argument(
      "--output-dir",
      type=pathlib.Path,
      default=None,
      help="Directory to write the parts (default: <input>_parts next to the file)",
  )
  return parser.parse_args()


def main() -> None:
  args = parse_args()
  input_path: pathlib.Path = args.input
  if not input_path.is_file():
    sys.exit(f"Input file not found: {input_path}")

  output_dir = args.output_dir or input_path.with_name(f"{input_path.stem}_parts")
  try:
    split_video(input_path.resolve(), args.parts, output_dir.resolve())
  except Exception as exc:  # pylint: disable=broad-except
    sys.exit(f"[split] Error: {exc}")


if __name__ == "__main__":
  main()

