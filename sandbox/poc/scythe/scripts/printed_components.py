"""Prepare private printed faces and matching English rules from original sources."""

import hashlib
import struct
from pathlib import Path

import UnityPy
from PIL import Image
from raster_source import save_source


def save_face(image: Image.Image, key: str, output: Path, manifest: dict) -> None:
    save_source(output, key, image)
    relative = key + ".webp"
    target = output / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    image.save(target, "WEBP", quality=97, method=5)
    manifest[key] = {
        "path": relative, "width": image.width, "height": image.height,
        "sha256": hashlib.sha256(target.read_bytes()).hexdigest(),
    }


def extract_card_faces(steam: Path, output: Path, manifest: dict) -> None:
    bundles = steam / "StreamingAssets/AssetBundles"
    for deck, group, count in (("encounter", "encounters", 28), ("objective", "objectives", 23), ("factory", "factory", 18)):
        wanted = {f"{deck}_{i:02}" for i in range(1, count + 1)}
        for obj in UnityPy.load(str(bundles / f"graphic_{group}")).objects:
            if obj.type.name != "Sprite":
                continue
            sprite = obj.read()
            if sprite.m_Name not in wanted:
                continue
            image = sprite.image
            if deck in ("objective", "encounter"):
                # Remove the solid side gutters surrounding the physical face. Retain
                # the frame, title emblem and full native-resolution painted surface.
                x0, x1 = (205, 1843) if deck == "encounter" else (226, 1824)
                if image.size != (2048, 1024):
                    raise ValueError(f"Unrecognized Steam card layout: {sprite.m_Name} {image.size}")
                image = image.crop((x0, 0, x1, image.height))
            save_face(image, f"{group}/{sprite.m_Name}", output, manifest)
            wanted.remove(sprite.m_Name)
        if wanted:
            raise ValueError(f"Missing base-game faces in {group}: {sorted(wanted)}")


def extract_english_cards(steam: Path) -> dict:
    # Unity's I2 table is a sequence of length-prefixed, four-byte-aligned UTF-8
    # strings. Terms carry two metadata integers followed by the translation count.
    for obj in UnityPy.load(str(steam / "resources.assets")).objects:
        if obj.type.name != "MonoBehaviour":
            continue
        raw = obj.get_raw_data()
        if b"I2Languages" in raw[:80] and b"Objectives/ObjectiveTitle1" in raw:
            break
    else:
        raise ValueError("English I2Languages card table missing")

    def english(key: str) -> str:
        encoded = key.encode()
        marker = struct.pack("<I", len(encoded)) + encoded
        position = raw.index(marker) + len(marker)
        offset = ((position + 3) & ~3) + 8
        langs, size = struct.unpack_from("<II", raw, offset)
        if not (0 < langs <= 128 and 0 < size <= 4096):
            raise ValueError(f"Invalid I2 English translation for {key}")
        return raw[offset + 8:offset + 8 + size].decode("utf-8").strip()

    return {
        "encounters": {str(i): [
            {"flavor": english(f"Encounters/EncounterDescription{i}-{j}"),
             "effect": english(f"Encounters/EncounterAction{i}-{j}")} for j in range(1, 4)
        ] for i in range(1, 29)},
        "objectives": {str(i): {
            "title": english(f"Objectives/ObjectiveTitle{i}"),
            "description": english(f"Objectives/ObjectiveDescription{i}"),
        } for i in range(1, 24)},
    }


def import_printed_components(steam: Path, card_art: Path, output: Path, manifest: dict) -> dict:
    extract_card_faces(steam, output, manifest)
    keys = {"stars": "triumph", "popularity4": "popularity", "power": "power"}
    for obj in UnityPy.load(str(steam / "sharedassets3.assets")).objects:
        if obj.type.name == "Sprite":
            sprite = obj.read()
            if sprite.m_Name in keys:
                save_face(sprite.image, "tracks/native_" + keys.pop(sprite.m_Name), output, manifest)
    if keys:
        raise ValueError(f"Missing Steam board tracks: {sorted(keys)}")
    sheet = card_art / "combat-faces.png"
    if sheet.is_file():
        with Image.open(sheet) as image:
            if image.size != (2784, 1600):
                raise ValueError(f"Expected a 2784×1600 combat face sheet at {sheet}")
            for value, (x, y) in enumerate(((72, 376), (756, 376), (1438, 376), (2113, 379)), start=2):
                save_face(image.crop((x, y, x + 601, y + 938)), f"combat/cards_{value}", output, manifest)
    return extract_english_cards(steam)
