"""Extract the English-free printed board glyphs from the local Steam install."""

from collections.abc import Callable
from pathlib import Path

import UnityPy
from PIL import Image
from raster_source import save_source


def extract_board_ink(
    steam_data: Path,
    output_dir: Path,
    manifest: dict[str, dict[str, object]],
    save_webp: Callable[..., dict[str, object]],
) -> None:
    sprites = {
        "corn_icon_hex": "farm",
        "wood_icon_hex": "forest",
        "iron_icon_hex": "mountain",
        "oil_icon_hex": "tundra",
        "villager_icon_hex": "village",
        "lake_icon_hex": "lake",
        "factory_icon_hex": "factory",
        "EncounterIcon": "encounter",
    }

    def save(name: str, image: Image.Image) -> None:
        save_source(output_dir, f"board_print/{name}", image)
        rel = f"board_print/{name}.webp"
        manifest[f"board_print/{name}"] = {"path": rel, **save_webp(image, output_dir / rel, max_dim=256, quality=95)}

    for obj in UnityPy.load(str(steam_data / "sharedassets3.assets")).objects:
        if obj.type.name != "Texture2D":
            continue
        name = obj.peek_name()
        if name in sprites:
            image = obj.read().image.convert("RGBA")
            save(sprites[name], image.crop(image.getchannel("A").getbbox()))

    # The portal in the tunnel connection legend is surrounded by a white hex.
    # Isolate this glyph so the neighboring house and legend never appear on a hex.
    for obj in UnityPy.load(str(steam_data / "sharedassets2.assets")).objects:
        if obj.type.name != "Texture2D" or obj.peek_name() != "TunnelNeighbours":
            continue
        portal = obj.read().image.convert("RGBA").crop((34, 63, 77, 105))
        for y in range(portal.height):
            for x in range(portal.width):
                r, g, b, _ = portal.getpixel((x, y))
                if min(r, g, b) > 120:
                    portal.putpixel((x, y), (r, g, b, 0))
        save("tunnel", portal.crop(portal.getchannel("A").getbbox()))
        break

    missing = sorted(key for key in [*sprites.values(), "tunnel"] if f"board_print/{key}" not in manifest)
    if missing:
        raise ValueError("Steam install is missing board glyphs: " + ", ".join(missing))
