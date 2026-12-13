"""Build high-resolution textures from native private sources, retaining smaller originals."""

import hashlib
import json
import shutil
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from PIL import Image, ImageChops

RECIPE = "native-lanczos-v2"


def digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def relative_file(root: Path, relative: str) -> Path:
    path = (root / relative).resolve()
    if not path.is_relative_to(root.resolve()):
        raise ValueError(f"Asset escapes pack: {relative}")
    return path


def target_size(key: str, size: tuple[int, int]) -> tuple[int, int]:
    longest = max(size)
    if key.startswith(("board/map_tile_", "mat_pieces/")) or key == "board/map_stitched_4k":
        return size
    limit = 8192 if key == "board/map_stitched" else 4096
    multiple = 4 if longest <= 1024 else 2
    scale = min(multiple, limit / longest)
    return tuple(max(1, round(value * scale)) for value in size)


def write_image(image: Image.Image, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.suffix.lower() == ".webp":
        image.save(path, "WEBP", quality=95, method=4, exact=True)
    elif path.suffix.lower() == ".png":
        image.save(path, "PNG", compress_level=5)
    else:
        image.save(path)


def raster_entries(native: Path, installed: Path, release: Path, previous: dict, source_pack: dict):
    old_assets = previous.get("assets", {})
    definitions = {**old_assets, **source_pack["assets"]}
    cache_path = installed / ".hd-cache.json"
    cache = json.loads(cache_path.read_text()) if cache_path.exists() else {}
    legacy_cache = installed / "upscale_cache.json"
    legacy_outputs = (
        {item["dstSha256"] for item in json.loads(legacy_cache.read_text()).values()}
        if legacy_cache.exists()
        else set()
    )
    report = {}

    def prepare(pair):
        key, fresh = pair
        old = old_assets.get(key)
        source = relative_file(native / ".hd-sources", key + ".png")
        # Supplied mat faces and rulebook crops already use lossless encodings.
        # Original private additions survive even when their external file is absent.
        original = old and (old.get("standard") or old)
        if not source.is_file():
            source = (
                relative_file(native, fresh["path"])
                if key in source_pack["assets"]
                else relative_file(installed, original["path"])
            )
        has_input = key in source_pack["assets"]
        with Image.open(source) as native_image:
            size = native_image.size
            target = target_size(key, size)
            relative = fresh["path"]
            output = relative_file(release, relative)
            baseline = relative_file(native, relative) if has_input else source
            source_hash = digest(source)
            prior = cache.get(key)
            original_path = relative_file(installed, original["path"]) if original else None
            original_verified = bool(
                original_path and original_path.is_file() and digest(original_path) == original.get("sha256")
            )
            prior_source = relative_file(installed / ".raw_stage", key + ".png")
            enhanced = None
            # Some existing packs have a genuine prior neural restoration of this
            # exact native sprite. Keep it only after verifying both ends.
            if original_verified and original["sha256"] in legacy_outputs and prior_source.is_file():
                with Image.open(prior_source) as before:
                    if (
                        before.size == size
                        and ImageChops.difference(before.convert("RGBA"), native_image.convert("RGBA")).getbbox(
                            alpha_only=False
                        )
                        is None
                    ):
                        enhanced = original_path
            if enhanced or (prior and prior[1] == source_hash and original_verified and old.get("standard")):
                baseline = enhanced or original_path
            if not has_input:
                target = tuple(max(a, b) for a, b in zip(target, size, strict=True))
            if enhanced and original["width"] > target[0] and not key.startswith("board/"):
                target = (original["width"], original["height"])
            recipe = [RECIPE, source_hash, *target]
            previous_hd = relative_file(installed, old["path"]) if old else None
            cache_hit = bool(
                old and previous_hd.is_file() and cache.get(key) == recipe and digest(previous_hd) == old.get("sha256")
            )
            with Image.open(baseline) as base_image:
                base_width, base_height = base_image.size
                standard = None
                cap_board = key.startswith("board/map_") and max(base_image.size) > 2048
                if cap_board or base_width < target[0] or base_height < target[1]:
                    standard_rel = "standard/" + relative
                    standard_path = relative_file(release, standard_rel)
                    standard_path.parent.mkdir(parents=True, exist_ok=True)
                    if cap_board:
                        base_image.thumbnail((2048, 2048), Image.Resampling.LANCZOS)
                        base_width, base_height = base_image.size
                        write_image(base_image, standard_path)
                    else:
                        shutil.copy2(baseline, standard_path)
                    standard = dict(
                        path=standard_rel, width=base_width, height=base_height, sha256=digest(standard_path)
                    )
            output.parent.mkdir(parents=True, exist_ok=True)
            if cache_hit:
                shutil.copy2(previous_hd, output)
            elif target == size and source.suffix == output.suffix:
                shutil.copy2(source, output)
            else:
                # Pillow resizes RGBA in premultiplied alpha, preserving the outlines
                # of tiny glyphs and avoiding opaque fringes against the painted map.
                with Image.open(enhanced or source) as best:
                    image = best.convert("RGBA" if "A" in best.getbands() else "RGB")
                if target != image.size:
                    image = image.resize(target, Image.Resampling.LANCZOS)
                write_image(image, output)
            entry = dict(path=relative, width=target[0], height=target[1], sha256=digest(output))
            if standard:
                entry["standard"] = standard
            return (
                key,
                entry,
                recipe,
                {
                    "source": list(size),
                    "before": [old["width"], old["height"]] if old else None,
                    "after": list(target),
                    "reused": cache_hit,
                },
            )

    entries, next_cache = {}, {}
    with ThreadPoolExecutor(max_workers=4) as workers:
        for key, entry, recipe, evidence in workers.map(prepare, sorted(definitions.items())):
            entries[key], next_cache[key], report[key] = entry, recipe, evidence
    (release / ".hd-cache.json").write_text(json.dumps(next_cache, sort_keys=True))
    return entries, report
