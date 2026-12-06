#!/usr/bin/env -S uv run --python 3.12 --script
# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = [
#   "UnityPy>=1.25.0",
#   "Pillow>=10.0.0",
#   "numpy>=1.26.0",
#   "trimesh>=4.0.0",
# ]
# ///
"""Extract, upscale, and package private Scythe Digital Edition art, 3D .glb models, and audio.

Outputs contain copyrighted game assets and MUST stay strictly outside the repository.
Default output directory: ~/.local/share/scythe-assets
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import shutil
import subprocess
import sys
import zipfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import UnityPy
from PIL import Image, ImageChops, ImageDraw, ImageFilter

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from board_ink import extract_board_ink  # noqa: E402
from extract_models import prepare_hd_models  # noqa: E402
from mat_miniatures import prepare_mat_miniatures  # noqa: E402
from publish_art import build_high_res_pack  # noqa: E402
from physical_mats import import_physical_mats  # noqa: E402
from printed_components import import_printed_components  # noqa: E402
from raster_source import save_source  # noqa: E402
from structure_bonus_tiles import import_structure_bonus_tiles  # noqa: E402

REPOSITORY = Path(__file__).resolve().parents[4]
DEFAULT_STEAM_DATA = (
    Path.home()
    / "Library/Application Support/Steam/steamapps/common/Scythe Digital Edition/Scythe.app/Contents/Resources/Data"
)
DEFAULT_OUTPUT = Path.home() / ".local/share/scythe-assets"
DEFAULT_TRACK_ART = Path.home() / ".local/share/scythe-track-art"

BASE_FACTIONS = ("Polania", "Saxony", "Crimea", "Rusviet", "Nordic")
BASE_PLAYER_MATS = (
    "Industrial",
    "Engineering",
    "Patriotic",
    "Mechanical",
    "Agricultural",
)


def assert_outside_repo(destination: Path) -> None:
    resolved = destination.resolve()
    if resolved == REPOSITORY or REPOSITORY in resolved.parents:
        raise ValueError(
            f"Private assets must stay outside the repository ({REPOSITORY}); got {resolved}"
        )


def save_webp(
    image: Image.Image,
    target: Path,
    max_dim: int | None = None,
    quality: int = 92,
) -> dict[str, object]:
    target.parent.mkdir(parents=True, exist_ok=True)
    img = image.convert("RGBA")
    if max_dim is not None and max(img.width, img.height) > max_dim:
        img.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
    img.save(target, format="WEBP", quality=quality, method=5)
    return read_webp_meta(target)


def read_webp_meta(target: Path) -> dict[str, object]:
    with Image.open(target) as im:
        width, height = im.size
    digest = hashlib.sha256(target.read_bytes()).hexdigest()
    return {
        "width": width,
        "height": height,
        "sha256": digest,
    }


def crop_mat_margins(image: Image.Image) -> Image.Image:
    """Trim transparent or flat white letterbox margins around player mat paintings."""
    rgba = image.convert("RGBA")
    rgb = rgba.convert("RGB")
    bg_white = Image.new("RGB", rgb.size, (255, 255, 255))
    diff = ImageChops.difference(rgb, bg_white).convert("L")
    alpha = rgba.getchannel("A")
    # Keep pixels where alpha is visible AND color differs noticeably from pure white
    mask_alpha = alpha.point(lambda a: 255 if a >= 24 else 0)
    mask_color = diff.point(lambda d: 255 if d >= 14 else 0)
    combined = ImageChops.lighter(mask_alpha, mask_color)
    # Require both visible alpha and non-white content where alpha exists
    active = ImageChops.darker(mask_alpha, mask_color)
    bbox = active.getbbox() or combined.getbbox()
    if bbox is None:
        return rgba
    x0, y0, x1, y1 = bbox
    # Shave 4px inward to remove anti-aliased white fringe along edges
    if x1 - x0 > 40 and y1 - y0 > 40:
        x0 = min(x1 - 1, x0 + 4)
        y0 = min(y1 - 1, y0 + 4)
        x1 = max(x0 + 1, x1 - 4)
        y1 = max(y0 + 1, y1 - 4)
    return rgba.crop((x0, y0, x1, y1))


def extract_bundle_sprites(
    bundle_path: Path,
    wanted_names: set[str],
    output_dir: Path,
    prefix: str,
    manifest: dict[str, dict[str, object]],
    max_dim: int | None = None,
    name_map: dict[str, str] | None = None,
) -> None:
    if not bundle_path.exists():
        return
    env = UnityPy.load(str(bundle_path))
    seen: set[str] = set()
    for obj_type in ("Sprite", "Texture2D"):
        for obj in env.objects:
            if obj.type.name != obj_type:
                continue
            data = obj.read()
            name = str(getattr(data, "m_Name", ""))
            if name not in wanted_names or name in seen:
                continue
            img = data.image
            if img is None:
                continue
            key_suffix = name_map[name] if name_map and name in name_map else name
            if prefix == "mats" and key_suffix.startswith("player_"):
                img = crop_mat_margins(img)
            asset_key = f"{prefix}/{key_suffix}"
            save_source(output_dir, asset_key, img)
            rel = f"{asset_key}.webp"
            target_path = output_dir / rel
            manifest[asset_key] = {"path": rel, **save_webp(img, target_path, max_dim=max_dim)}
            seen.add(name)


def extract_named_assets(
    asset_files: list[Path],
    wanted: dict[str, tuple[str, int | None]],
    output_dir: Path,
    manifest: dict[str, dict[str, object]],
) -> None:
    remaining = dict(wanted)
    for asset_file in asset_files:
        if not remaining or not asset_file.exists():
            continue
        env = UnityPy.load(str(asset_file))
        for obj_type in ("Sprite", "Texture2D"):
            for obj in env.objects:
                if obj.type.name != obj_type or not remaining:
                    continue
                data = obj.read()
                name = str(getattr(data, "m_Name", ""))
                if name not in remaining:
                    continue
                img = data.image
                if img is None:
                    continue
                asset_key, max_dim = remaining.pop(name)
                save_source(output_dir, asset_key, img)
                rel = f"{asset_key}.webp"
                target_path = output_dir / rel
                manifest[asset_key] = {"path": rel, **save_webp(img, target_path, max_dim=max_dim)}


def generate_encounter_token_assets(
    output_dir: Path,
    manifest: dict[str, dict[str, object]],
) -> None:
    """Render an authentic crimson-ringed emerald & gold compass Encounter Token."""
    size = 1024
    c = size / 2.0
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # Outer cardboard shadow lip + thick crimson ring + crisp cream hairline + deep forest center
    draw.ellipse((14, 14, size - 14, size - 14), fill=(52, 14, 12, 255))
    draw.ellipse((22, 22, size - 22, size - 22), fill=(192, 34, 27, 255))
    draw.arc((28, 28, size - 28, size - 28), start=200, end=20, fill=(228, 64, 52, 200), width=16)
    draw.ellipse((128, 128, size - 128, size - 128), fill=(244, 232, 200, 255))
    draw.ellipse((142, 142, size - 142, size - 142), fill=(28, 72, 38, 255))

    # Golden compass ring
    ring_outer = 232
    ring_inner = 192
    draw.ellipse((c - ring_outer, c - ring_outer, c + ring_outer, c + ring_outer), fill=(242, 202, 74, 255))
    draw.ellipse((c - ring_inner, c - ring_inner, c + ring_inner, c + ring_inner), fill=(28, 72, 38, 255))

    # Diagonal secondary rays (drawn behind cardinal rays)
    for deg in (45, 135, 225, 315):
        ang = math.radians(deg)
        p_ang = ang + math.pi / 2.0
        tip = (c + 240 * math.cos(ang), c + 240 * math.sin(ang))
        left = (c + 56 * math.cos(p_ang), c + 56 * math.sin(p_ang))
        right = (c - 56 * math.cos(p_ang), c - 56 * math.sin(p_ang))
        draw.polygon([tip, left, (c, c)], fill=(246, 212, 92, 255))
        draw.polygon([tip, (c, c), right], fill=(194, 136, 24, 255))

    # Cardinal primary rays
    for deg in (0, 90, 180, 270):
        ang = math.radians(deg)
        p_ang = ang + math.pi / 2.0
        tip = (c + 340 * math.cos(ang), c + 340 * math.sin(ang))
        left = (c + 64 * math.cos(p_ang), c + 64 * math.sin(p_ang))
        right = (c - 64 * math.cos(p_ang), c - 64 * math.sin(p_ang))
        draw.polygon([tip, left, (c, c)], fill=(252, 222, 108, 255))
        draw.polygon([tip, (c, c), right], fill=(204, 146, 28, 255))

    # Center compass hub
    draw.ellipse((c - 72, c - 72, c + 72, c + 72), fill=(244, 206, 78, 255))
    draw.ellipse((c - 44, c - 44, c + 44, c + 44), fill=(24, 64, 34, 255))

    for key in ("icons/encounter_token", "icons/encounter"):
        save_source(output_dir, key, img)
    token_512 = img.resize((512, 512), Image.Resampling.LANCZOS)
    manifest["icons/encounter_token"] = {
        "path": "icons/encounter_token.webp",
        **save_webp(token_512, output_dir / "icons/encounter_token.webp", quality=94),
    }
    manifest["icons/encounter"] = {
        "path": "icons/encounter.webp",
        **save_webp(token_512, output_dir / "icons/encounter.webp", max_dim=256, quality=92),
    }


def stitch_europa_board(
    env3: Any,
    output_dir: Path,
    manifest: dict[str, dict[str, object]],
) -> dict[str, object]:
    """Stitch Map_A1..D7 into high-res Europa textures + 4x2 GPU-native 14K quadrant tiles."""
    tiles: dict[str, Image.Image] = {}
    for obj in env3.objects:
        if obj.type.name != "Texture2D":
            continue
        d = obj.read()
        name = str(getattr(d, "m_Name", ""))
        if name.startswith("Map_") and len(name) == 6 and d.image is not None:
            tiles[name] = d.image.convert("RGB")

    # Stitch at native 2048px per tile (14336 x 8192) so Map_B3..B5 / C3..C5 keep every pixel!
    # Retain a smaller stitched version for standard-resolution extraction.
    tile_1k = 1024
    mosaic_7k = Image.new("RGB", (7 * tile_1k, 4 * tile_1k))
    tile_2k = 2048
    mosaic_14k = Image.new("RGB", (7 * tile_2k, 4 * tile_2k))

    for ri, row in enumerate(("A", "B", "C", "D")):
        for ci, col in enumerate(range(1, 8)):
            tile = tiles.get(f"Map_{row}{col}")
            if tile is None:
                continue
            mosaic_7k.paste(tile.resize((tile_1k, tile_1k), Image.Resampling.LANCZOS), (ci * tile_1k, ri * tile_1k))
            t2k = tile if tile.size == (tile_2k, tile_2k) else tile.resize((tile_2k, tile_2k), Image.Resampling.LANCZOS)
            mosaic_14k.paste(t2k, (ci * tile_2k, ri * tile_2k))

    # Build 4 columns x 2 rows tiles (3584 x 4096 each -> total 14336 x 8192 <= 4096 max GPU texture!).
    # Apply subtle crisp unsharp mask on central native 2048px tiles & upscale smaller outer regions cleanly.
    cols, rows = 4, 2
    qw_14k = mosaic_14k.width // cols
    qh_14k = mosaic_14k.height // rows
    for tr in range(rows):
        for tc in range(cols):
            key = f"board/map_tile_{tc}_{tr}"
            rel = f"{key}.webp"
            target_path = output_dir / rel
            crop_14k = mosaic_14k.crop((tc * qw_14k, tr * qh_14k, (tc + 1) * qw_14k, (tr + 1) * qh_14k))
            # Apply gentle print-crisp sharpening while keeping true detail intact
            sharp_14k = crop_14k.filter(ImageFilter.UnsharpMask(radius=1.1, percent=65, threshold=2))
            meta_tile = save_webp(sharp_14k, target_path, max_dim=4096, quality=92)
            manifest[key] = {"path": rel, **meta_tile}

    stitched_8k_path = output_dir / "board/map_stitched.webp"
    # Use the native center tiles for the large stitched fallback, without first
    # downsampling the original painting to the old 3,584-pixel AI input.
    native_stitched = mosaic_14k.resize((8192, 4681), Image.Resampling.LANCZOS)
    save_source(output_dir, "board/map_stitched", native_stitched)
    meta_8k = save_webp(mosaic_7k, stitched_8k_path, max_dim=8192, quality=92)
    manifest["board/map_stitched"] = {"path": "board/map_stitched.webp", **meta_8k}

    stitched_4k_path = output_dir / "board/map_stitched_4k.webp"
    meta_4k = save_webp(mosaic_7k, stitched_4k_path, max_dim=4096, quality=90)
    manifest["board/map_stitched_4k"] = {"path": "board/map_stitched_4k.webp", **meta_4k}

    return {
        "stitched": True,
        "upscaled": False,
        "width": mosaic_14k.width,
        "height": mosaic_14k.height,
    }


def extract_audio_assets(
    steam_data: Path,
    output_dir: Path,
) -> dict[str, dict[str, object]]:
    audio_manifest: dict[str, dict[str, object]] = {}

    music_wanted = {
        "Polania Starting": ("music_polania_starting", "music"),
        "Polania Battle": ("music_polania_battle", "music"),
        "Saxony Starting": ("music_saxony_starting", "music"),
        "Saxony Battle": ("music_saxony_battle", "music"),
        "Crimea Starting": ("music_crimea_starting", "music"),
        "Crimea Battle": ("music_crimea_battle", "music"),
        "Rusviet Starting": ("music_rusviet_starting", "music"),
        "Rusviet Battle": ("music_rusviet_battle", "music"),
        "Nordic Starting": ("music_nordic_starting", "music"),
        "Nordic Battle": ("music_nordic_battle", "music"),
        "Factory": ("music_factory", "music"),
    }
    sfx_wanted = {
        "ClickMech": ("sfx_click_mech", "sfx"),
        "ClickMainCharracter": ("sfx_click_character", "sfx"),
        "ClickWorker": ("sfx_click_worker", "sfx"),
        "ClickButton": ("sfx_click_button", "sfx"),
        "AttacSetPower": ("sfx_power_tick", "sfx"),
        "AttackFightButtonClick": ("sfx_combat_fight", "sfx"),
        "BigHit": ("sfx_combat_hit", "sfx"),
        "AttackResultInfo": ("sfx_combat_result", "sfx"),
        "EncounterShow": ("sfx_encounter_show", "sfx"),
        "EncounterChoose": ("sfx_encounter_choose", "sfx"),
        "FactoryCardsAppear": ("sfx_factory_appear", "sfx"),
        "EndOfTurnButtonClick": ("sfx_turn_end", "sfx"),
        "PlayersBoardEnlistConfrm": ("sfx_enlist", "sfx"),
        "CardIn": ("sfx_card_in", "sfx"),
        "Alert": ("sfx_alert", "sfx"),
        "MechDeploy": ("sfx_mech_deploy", "sfx"),
        "SetBuilding": ("sfx_build_structure", "sfx"),
    }

    all_targets = {**music_wanted, **sfx_wanted}
    remaining = dict(all_targets)

    for asset_name in ("sharedassets2.assets", "sharedassets3.assets"):
        asset_path = steam_data / asset_name
        if not asset_path.exists() or not remaining:
            continue
        env = UnityPy.load(str(asset_path))
        for obj in env.objects:
            if obj.type.name != "AudioClip" or not remaining:
                continue
            clip = obj.read()
            name = str(getattr(clip, "m_Name", ""))
            if name not in remaining:
                continue
            key, kind = remaining.pop(name)
            samples = getattr(clip, "samples", None)
            if not samples:
                continue
            wav_bytes = next(iter(samples.values()))
            subdir = "music" if kind == "music" else "sfx"
            rel = f"audio/{subdir}/{key}.mp3"
            out_path = output_dir / rel
            out_path.parent.mkdir(parents=True, exist_ok=True)
            if not out_path.exists():
                bitrate = "128k" if kind == "music" else "96k"
                subprocess.run(
                    [
                        "ffmpeg",
                        "-y",
                        "-loglevel",
                        "error",
                        "-i",
                        "pipe:0",
                        "-c:a",
                        "libmp3lame",
                        "-b:a",
                        bitrate,
                        str(out_path),
                    ],
                    input=wav_bytes,
                    check=True,
                )
            audio_manifest[key] = {
                "url": f"/api/assets/{rel}",
                "path": rel,
                "kind": kind,
            }

    return audio_manifest


def create_bundle_zip(output_dir: Path, bundle_zip_path: Path) -> None:
    bundle_path = bundle_zip_path.expanduser().resolve()
    assert_outside_repo(bundle_path)
    bundle_path.parent.mkdir(parents=True, exist_ok=True)
    part_path = bundle_path.with_name(bundle_path.name + ".part")
    exclude_top = {".raw_stage", ".upscaled_tex", ".upscale_jobs.json", "upscale_cache.json"}
    count = 0
    with zipfile.ZipFile(part_path, "w") as zf:
        for root, dirs, files in os.walk(output_dir):
            rel_root = Path(root).relative_to(output_dir)
            if rel_root == Path("."):
                dirs[:] = sorted(d for d in dirs if d not in exclude_top and not d.startswith("."))
            for fname in sorted(files):
                if rel_root == Path(".") and fname in exclude_top:
                    continue
                if fname == ".DS_Store":
                    continue
                full_path = Path(root) / fname
                arcname = fname if rel_root == Path(".") else str(rel_root / fname)
                comp = zipfile.ZIP_DEFLATED if fname.endswith(".json") else zipfile.ZIP_STORED
                zf.write(full_path, arcname, compress_type=comp)
                count += 1
    part_path.replace(bundle_path)
    print(f"Bundled {count} served assets into {bundle_path}")


def import_track_art(source: Path, output: Path, manifest: dict[str, dict[str, object]]) -> None:
    """Import optional photographs of the three physical tracks, kept outside Git."""
    if not source.is_dir():
        return
    for name in ("triumph", "popularity", "power"):
        path = source / f"{name}.png"
        relative = f"tracks/{name}.png"
        with Image.open(path) as image:
            width, height = image.size
        target = output / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(path, target)
        manifest[f"tracks/{name}"] = {
            "path": relative, "width": width, "height": height,
            "sha256": hashlib.sha256(target.read_bytes()).hexdigest(),
        }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--steam-dir", type=Path, default=DEFAULT_STEAM_DATA)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--bundle-zip", type=Path, default=None)
    parser.add_argument("--track-art", type=Path, default=DEFAULT_TRACK_ART,
                        help="Optional directory containing triumph.png, popularity.png and power.png")
    parser.add_argument("--mat-art", type=Path, default=Path.home() / ".local/share/scythe-mat-art")
    parser.add_argument("--card-art", type=Path, default=Path.home() / ".local/share/scythe-card-art")
    parser.add_argument("--upscale", action=argparse.BooleanOptionalAction, default=True)
    parser.add_argument("--models", action=argparse.BooleanOptionalAction, default=True)
    parser.add_argument("--audio", action=argparse.BooleanOptionalAction, default=True)
    args = parser.parse_args()

    assert_outside_repo(args.output)
    steam_data: Path = args.steam_dir.expanduser().resolve()
    if not steam_data.exists():
        raise FileNotFoundError(f"Steam Scythe Data directory not found: {steam_data}")

    if args.upscale:
        build_high_res_pack(args, Path(__file__).resolve())
        return
    output_dir: Path = args.output.expanduser().resolve()
    output_dir.mkdir(parents=True, exist_ok=True)

    manifest: dict[str, dict[str, object]] = {}

    bundles_dir = steam_data / "StreamingAssets/AssetBundles"
    bg_name_map = {
        **{f"Background_Mat_Faction_{f}": f"faction_{f.lower()}" for f in BASE_FACTIONS},
        **{f"Background_Mat_Player_{m}": f"player_{m.lower()}" for m in BASE_PLAYER_MATS},
        **{f"{f.lower()}_loading": f"loading_{f.lower()}" for f in BASE_FACTIONS},
    }
    extract_bundle_sprites(
        bundles_dir / "graphic_backgrounds",
        set(bg_name_map.keys()),
        output_dir,
        "mats",
        manifest,
        max_dim=1400,
        name_map=bg_name_map,
    )
    menu_map = {f"Background_Menu_0{i}": f"menu_0{i}" for i in range(5)}
    extract_bundle_sprites(
        bundles_dir / "graphic_backgrounds_menu",
        set(menu_map.keys()),
        output_dir,
        "bg",
        manifest,
        max_dim=1400,
        name_map=menu_map,
    )

    wanted_shared: dict[str, tuple[str, int | None]] = {
        "ScytheMap_M-3Fixed2": ("board/map_main", 2560),
        "ScytheMapCenterSquare": ("board/map_center", 2048),
        "FactionEmblem_Polania": ("factions/polania", 512),
        "FactionEmblem_Saxony": ("factions/saxony", 512),
        "FactionEmblem_Crimean": ("factions/crimea", 512),
        "FactionEmblem_Rusviet": ("factions/rusviet", 512),
        "FactionEmblem_Nordic": ("factions/nordic", 512),
        # Coaster discs beneath 3D pieces
        "CoasterTexPolaniaAlt": ("coasters/polania", 512),
        "CoasterTexSaxony": ("coasters/saxony", 512),
        "CoasterTexCrimeaAlt": ("coasters/crimea", 512),
        "CoasterTexRusviet": ("coasters/rusviet", 512),
        "CoasterTexNordAlt": ("coasters/nordic", 512),
        # Combat duel portraits
        "Battel_Polania_Character_cutbottom": ("combat/polania_char", 1024),
        "Battel_Polania_Mech": ("combat/polania_mech", 1024),
        "Battel_Saxony_Character": ("combat/saxony_char", 1024),
        "Battel_Saxony_Mech": ("combat/saxony_mech", 1024),
        "Battel_Crimea_Character": ("combat/crimea_char", 1024),
        "Battel_Crimea_Mech": ("combat/crimea_mech", 1024),
        "Battel_Rusviet_Character": ("combat/rusviet_char", 1024),
        "Battel_Rusviet_Mech": ("combat/rusviet_mech", 1024),
        "Battel_Rusviet_Worker": ("combat/rusviet_worker", 1024),
        "Battel_Nord_Character": ("combat/nordic_char", 1024),
        "Battel_Nord_Mech": ("combat/nordic_mech", 1024),
        # UI chrome, Mat frames & card backs
        "ScytheLogo_white2": ("ui/scythe_logo", 1200),
        "CombatPieChartBackground": ("ui/combat_wheel", 512),
        "encounter_BACK": ("ui/encounter_back", 900),
        "factory_cards_back": ("ui/factory_back", 900),
        "objective_back": ("ui/objective_back", 900),
        "ActionPanel_Normal_Slot_Green": ("ui/mat_slot_green", 512),
        "ActionPanel_Normal_Slot_Red": ("ui/mat_slot_red", 512),
        "ActionPanel_Active_Slot_Green": ("ui/mat_slot_active_green", 512),
        "ActionPanel_Active_Slot_Red": ("ui/mat_slot_active_red", 512),
        "ActionPanel_Normal_BG": ("ui/mat_panel_bg", 512),
        "PlayerMat_TitlePanel": ("ui/mat_title_panel", 1024),
        "PlayerMat_BonusPanel": ("ui/mat_bonus_panel", 512),
        # Faction hero and mech showcase panels
        "LeftPanel_Faction_Crimean": ("panels/faction_crimea", 512),
        "LeftPanel_Faction_Nordic": ("panels/faction_nordic", 512),
        "LeftPanel_Faction_Polania": ("panels/faction_polania", 512),
        "LeftPanel_Faction_Rusviet": ("panels/faction_rusviet", 512),
        "LeftPanel_Faction_Saxony": ("panels/faction_saxony", 512),
        "LeftPanel_MechCrimea3": ("panels/mech_crimea", 512),
        "LeftPanel_MechNordic3": ("panels/mech_nordic", 512),
        "LeftPanel_MechPolania": ("panels/mech_polania", 512),
        "LeftPanel_MechRusviet2": ("panels/mech_rusviet", 512),
        "LeftPanel_MechSaxony": ("panels/mech_saxony", 512),
        # Hex Terrain Art Tiles
        "HexCorn_Albedo": ("terrain/farm", 256),
        "HexWood_Albedo": ("terrain/forest", 256),
        "HexIron_Albedo": ("terrain/mountain", 256),
        "HexOil_Albedo": ("terrain/tundra", 256),
        "HexVillager_Albedo": ("terrain/village", 256),
        "HexLake_Albedo": ("terrain/lake", 256),
        "HexFactory_Albedo": ("terrain/factory", 256),
        # Mech Ability Icons
        "Polania - Riverwalk": ("abilities/polania_riverwalk", 256),
        "Polania - Submerge": ("abilities/polania_submerge", 256),
        "Polania - Camaraderie": ("abilities/polania_camaraderie", 256),
        "Saxony - Riverwalk": ("abilities/saxony_riverwalk", 256),
        "Saxony - Underpass": ("abilities/saxony_underpass", 256),
        "Saxony - Disarm": ("abilities/saxony_disarm", 256),
        "Crimea - Riverwalk": ("abilities/crimea_riverwalk", 256),
        "Crimea - Wayfare": ("abilities/crimea_wayfare", 256),
        "Crimea - Scout": ("abilities/crimea_scout", 256),
        "Rusviet - Riverwalk": ("abilities/rusviet_riverwalk", 256),
        "Rusviet - Township": ("abilities/rusviet_township", 256),
        "Rusviet - People's Army": ("abilities/rusviet_peoples_army", 256),
        "Nordic - Riverwalk": ("abilities/nordic_riverwalk", 256),
        "Nordic - Seaworthy": ("abilities/nordic_seawalk", 256),
        "Nordic - Artillery": ("abilities/nordic_artillery", 256),
        # Icons
        "ResFood": ("icons/food", 128),
        "ResWood": ("icons/wood", 128),
        "ResMetal": ("icons/metal", 128),
        "ResOil": ("icons/oil", 128),
        "Mill": ("icons/mill", 128),
        "Mine": ("icons/mine", 128),
        "Monument": ("icons/monument", 128),
        "Armory": ("icons/armory", 128),
        "Worker2": ("icons/worker", 128),
        "CharacterIcon": ("icons/character", 128),
        "MechIcon": ("icons/mech", 128),
        "MoveIcon2": ("icons/move", 128),
        "RecruitIcon": ("icons/recruit", 128),
        "OccupationTunnel": ("icons/tunnel", 160),
        "LakeIcon": ("icons/lake", 128),
        "StructureBonus": ("icons/structure_bonus", 192),
        "StarHD copy": ("icons/star", 256),
        "Coin": ("icons/coin", 128),
        "Objective": ("icons/objective", 128),
        "Popularity": ("icons/popularity", 128),
        "PowerBlack": ("icons/power", 128),
        "CombatCard2": ("icons/combat_card", 512),
        "FactoryIcon": ("icons/factory", 128),
        "UpgradeBig": ("icons/upgrade_gear", 128),
        "StructureIcon": ("icons/build_house", 128),
        "TradeAlt": ("icons/trade_wheel", 128),
    }

    extract_named_assets(
        [
            steam_data / "sharedassets3.assets",
            steam_data / "sharedassets2.assets",
            steam_data / "sharedassets5.assets",
            steam_data / "sharedassets0.assets",
            steam_data / "resources.assets",
        ],
        wanted_shared,
        output_dir,
        manifest,
    )

    extract_board_ink(steam_data, output_dir, manifest, save_webp)
    generate_encounter_token_assets(output_dir, manifest)
    board_meta = stitch_europa_board(
        UnityPy.load(str(steam_data / "sharedassets3.assets")),
        output_dir,
        manifest,
    )

    models_manifest = prepare_hd_models(steam_data, output_dir) if args.models else {}
    if models_manifest:
        manifest.update(prepare_mat_miniatures(output_dir))
    audio_manifest = extract_audio_assets(steam_data, output_dir) if args.audio else {}

    import_track_art(args.track_art.expanduser(), output_dir, manifest)
    import_physical_mats(args.mat_art.expanduser(), output_dir, manifest)
    card_text = import_printed_components(steam_data, args.card_art.expanduser(), output_dir, manifest)
    import_structure_bonus_tiles(args.card_art.expanduser(), output_dir, manifest)
    manifest_doc = {
        "version": 2,
        "generatedAt": datetime.now(UTC).isoformat(),
        "assetCount": len(manifest),
        "modelCount": len(models_manifest),
        "audioCount": len(audio_manifest),
        "boardMeta": board_meta,
        "assets": dict(sorted(manifest.items())),
        "cardText": card_text,
        "models": dict(sorted(models_manifest.items())),
        "audio": dict(sorted(audio_manifest.items())),
    }
    (output_dir / "manifest.json").write_text(
        json.dumps(manifest_doc, indent=2) + "\n", encoding="utf-8"
    )
    print(
        f"Prepared {len(manifest)} 2D assets, {len(models_manifest)} 3D GLB models, and {len(audio_manifest)} audio tracks in {output_dir}"
    )
    if args.bundle_zip is not None:
        create_bundle_zip(output_dir, args.bundle_zip)


if __name__ == "__main__":
    main()
