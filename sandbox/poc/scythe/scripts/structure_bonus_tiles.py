"""Extract the six original tile faces embedded on page 19 of the English rulebook."""

from hashlib import sha256
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from PIL import Image


def import_structure_bonus_tiles(card_art: Path, output: Path, manifest: dict) -> None:
    rulebook = card_art / "Scythe-Eng.pdf"
    if not rulebook.is_file():
        return
    if sha256(rulebook.read_bytes()).hexdigest() != "0fb3360f20712985e4755d6bc0c3814f36061826fe9cd08855b8fd3a6c01ddd0":
        raise ValueError(f"Expected the Steam English Scythe rulebook (September 2016) at {rulebook}")
    # Poppler's extraction includes the original CMYK-to-RGB conversion. Page
    # 19 embeds each face separately, interleaved with its grayscale shadow.
    tiles = {
        12: "adjacent_tunnels", 14: "adjacent_lakes", 16: "adjacent_encounters",
        18: "on_tunnels", 20: "inline_structures", 22: "on_farms_tundras",
    }
    with TemporaryDirectory() as tmp:
        prefix = Path(tmp) / "page19"
        subprocess.run(["pdfimages", "-f", "19", "-l", "19", "-png", rulebook, prefix], check=True)
        for index, name in tiles.items():
            key = f"structure_bonuses/{name}"
            relative = key + ".webp"
            target = output / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            with Image.open(f"{prefix}-{index:03}.png") as image:
                if image.size != (253, 162):
                    raise ValueError(f"Unexpected structure tile dimensions for {name}: {image.size}")
                image.save(target, "WEBP", lossless=True, method=5)
                manifest[key] = {
                    "path": relative, "width": image.width, "height": image.height,
                    "sha256": sha256(target.read_bytes()).hexdigest(),
                }
