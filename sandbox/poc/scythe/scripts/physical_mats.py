"""Import privately supplied, unobstructed English Scythe mat faces."""

from hashlib import sha256
from pathlib import Path

from PIL import Image


def import_physical_mats(source: Path, output: Path, manifest: dict) -> None:
    if not source.is_dir():
        return
    groups = {
        "player": ("agricultural", "engineering", "industrial", "mechanical", "patriotic"),
        "faction": ("crimea", "nordic", "polania", "rusviet", "saxony"),
    }
    for group, names in groups.items():
        for name in names:
            key = f"physical_mats/{group}_{name}"
            relative = key + ".webp"
            path = output / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            with Image.open(source / f"{group}_{name}.png") as image:
                width, height = image.size
                image.save(path, "WEBP", lossless=True, method=4)
            manifest[key] = {
                "path": relative, "width": width, "height": height,
                "sha256": sha256(path.read_bytes()).hexdigest(),
            }
