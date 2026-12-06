"""Lossless private inputs for printed art and texture generation."""

from pathlib import Path

from PIL import Image


def save_source(output: Path, key: str, image: Image.Image) -> None:
    path = output / ".hd-sources" / (key + ".png")
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path, format="PNG", compress_level=1)
