#!/usr/bin/env python3
"""
Utility script to merge multiple video parts back into a single file without re-encoding.

Usage:
    python merge.py output.mp4 part_01.mp4 part_02.mp4 part_03.mp4

Requirements:
    - ffmpeg must be installed and available on PATH.

The script uses ffmpeg's concat demuxer with stream copy to preserve the
original video/audio characteristics (FPS, aspect ratio, codecs, etc.).
"""

from __future__ import annotations

import argparse
import os
import pathlib
import subprocess
import sys
import tempfile
from typing import Iterable, List


def ensure_files_exist(paths: Iterable[pathlib.Path]) -> List[pathlib.Path]:
  resolved = []
  for path in paths:
    if not path.is_file():
      raise FileNotFoundError(f"Missing part file: {path}")
    resolved.append(path.resolve())
  return resolved


def write_concat_file(parts: List[pathlib.Path]) -> str:
  """Create a temporary concat manifest file for ffmpeg."""
  tmp = tempfile.NamedTemporaryFile("w", delete=False, encoding="utf-8", suffix=".txt")
  try:
    for part in parts:
      # ffmpeg concat demuxer expects lines like: file '/path/to/file'
      tmp.write(f"file '{part.as_posix()}'\n")
    tmp.flush()
    return tmp.name
  finally:
    tmp.close()


def merge_parts(output_path: pathlib.Path, part_paths: List[pathlib.Path]) -> None:
  manifest_path = write_concat_file(part_paths)
  cmd = [
      "ffmpeg",
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      manifest_path,
      "-c",
      "copy",
      str(output_path),
  ]

  try:
    subprocess.run(cmd, check=True)
  except subprocess.CalledProcessError as exc:
    raise RuntimeError(f"ffmpeg merge failed: {exc.stderr}") from exc
  finally:
    try:
      os.remove(manifest_path)
    except OSError:
      pass


def parse_args() -> argparse.Namespace:
  parser = argparse.ArgumentParser(
      description="Merge multiple video parts into a single file."
  )
  parser.add_argument(
      "output", type=pathlib.Path, help="Path for the merged video (e.g., final.mp4)"
  )
  parser.add_argument(
      "parts",
      nargs="+",
      type=pathlib.Path,
      help="Video part files in the desired merge order",
  )
  return parser.parse_args()


def main() -> None:
  args = parse_args()
  try:
    part_paths = ensure_files_exist(args.parts)
    output_path = args.output.resolve()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    print(f"[merge] Merging {len(part_paths)} parts into {output_path}")
    merge_parts(output_path, part_paths)
    print("[merge] Completed successfully.")
  except Exception as exc:  # pylint: disable=broad-except
    sys.exit(f"[merge] Error: {exc}")


if __name__ == "__main__":
  main()

