"""Check Skylands' generation identity before Paper starts, and retire the world it replaces.

An allowed change of identity moves the old dimension and its rendered map aside on their own
volumes, then records the new identity. Nothing is deleted. The plan is written down first and
every step can be repeated, so a start that was killed at any point finishes on the next one.
"""

import argparse
import json
import re
from pathlib import Path

from maintenance import files

MARKER = ".the-storm-skylands-generation.json"
INTENT = ".the-storm-skylands-replacement.json"
RETIRED = "skylands-retired"
# Each known format and its lowest reset number. Resets count the worlds made with that format, so
# layered-v1, which was never reset, has none to count. No plugin generates it any more; it is here
# because a volume may still hold it, to be replaced.
FORMATS = {"layered-v1": 0, "isles-v1": 1}
REPLACEABLE = "isles-v1"

Identity = dict[str, str | int]


def checked(value: object) -> Identity:
    """The identity in `value`. Markers written before resets existed have no reset number."""
    if isinstance(value, dict) and value.get("format") == "layered-v1" and "reset" not in value:
        value = value | {"reset": 0}
    if (
        not isinstance(value, dict)
        or set(value) != {"world", "seed", "format", "reset"}
        or not isinstance(value["world"], str)
        or not re.fullmatch(r"[a-z0-9_]+", value["world"])
        or type(value["seed"]) is not int
        or not -(2**63) <= value["seed"] < 2**63
        or not isinstance(value["format"], str)
        or value["format"] not in FORMATS
        or type(value["reset"]) is not int
        or value["reset"] < FORMATS[value["format"]]
        or (value["format"] == "layered-v1" and value["reset"] != 0)
    ):
        raise ValueError("Skylands requires an exact world, signed 64-bit seed, a known format and its reset number")
    return value


def identity(config: Path) -> Identity:
    return checked(json.loads(config.read_bytes()))


def generation(value: Identity) -> str:
    return f"{value['format']}-{value['reset']}"


def may_replace(old: Identity, new: Identity) -> bool:
    return new["world"] == old["world"] and new["format"] == REPLACEABLE and int(new["reset"]) > int(old["reset"])


def dimension_path(world: str) -> str:
    return f"world/dimensions/minecraft/{world}"


def retirements(old: Identity) -> list[tuple[str, str]]:
    """Every directory that shows the old world, and where it goes on the same volume.

    BlueMap would otherwise keep serving the old pictures wherever nobody has explored the new
    world. Its copy goes outside the web root, so the old map is no longer published.
    """
    world, name = str(old["world"]), generation(old)
    return [
        (dimension_path(world), f"{files.WORKSPACE}/{RETIRED}/{name}"),
        (f"livemap/web/maps/{world}", f"livemap/{RETIRED}/{name}"),
    ]


def require_directories(data: Path, relative: str) -> Path:
    """`relative` inside the volume, refusing links and files anywhere along the way."""
    path = data
    for part in Path(relative).parts:
        path = path / part
        if path.is_symlink() or (path.exists() and not path.is_dir()):
            raise ValueError(f"Skylands world paths must be regular directories: {path}")
    return path


def require_file(path: Path, name: str) -> None:
    if path.is_symlink() or (path.exists() and not path.is_file()):
        raise ValueError(f"Skylands {name} must be a regular file")


def record(marker: Path, value: Identity) -> None:
    files.save(marker, value)
    # The live exporter reads the marker as another user of the volume.
    marker.chmod(0o664)


def plan(data: Path, old: Identity, new: Identity) -> None:
    """Refuse anything that is not an allowed replacement, then write down what will move."""
    if not may_replace(old, new):
        raise ValueError(
            f"Skylands generation identity changed from {old} to {new}, which is not an allowed"
            " replacement; raise the isles-v1 reset number to replace the world"
        )
    moves = []
    for source, target in retirements(old):
        if require_directories(data, target).exists():
            raise ValueError(f"Cannot retire Skylands: {data / target} is already taken")
        if require_directories(data, source).exists():
            moves.append([source, target])
    files.save(data / INTENT, {"schemaVersion": 1, "from": old, "to": new, "moves": moves})


def planned(intent: Path) -> tuple[Identity, Identity, list[tuple[str, str]]]:
    value = json.loads(intent.read_bytes())
    if (
        not isinstance(value, dict)
        or set(value) != {"schemaVersion", "from", "to", "moves"}
        or value["schemaVersion"] != 1
        or not isinstance(value["moves"], list)
    ):
        raise ValueError("Unknown Skylands replacement plan")
    old, new = checked(value["from"]), checked(value["to"])
    moves = [tuple(move) for move in value["moves"]]
    if not may_replace(old, new) or not set(moves) <= set(retirements(old)):
        raise ValueError("Unknown Skylands replacement plan")
    return old, new, moves


def move_aside(data: Path, source: str, target: str) -> None:
    before, after = require_directories(data, source), require_directories(data, target)
    if before.exists() and after.exists():
        raise ValueError(f"Cannot retire Skylands: both {before} and {after} exist")
    if before.exists():
        after.parent.mkdir(parents=True, exist_ok=True)
        for directory in Path(target).parents:
            files.sync_directory(data / directory)
        # A rename is atomic and fails across volumes, so there is never a partial copy.
        before.rename(after)
        print(f"[skylands] moved {before} to {after}")
    elif not after.exists():
        raise ValueError(f"Cannot retire Skylands: {before} disappeared before it was moved")
    files.sync_directory(before.parent)
    files.sync_directory(after.parent)


def finish(data: Path) -> None:
    """Carry out the written plan from wherever it stopped."""
    intent, marker = data / INTENT, data / MARKER
    old, new, moves = planned(intent)
    if identity(marker) not in (old, new):
        raise ValueError("Skylands replacement plan does not match the recorded generation")
    for source, target in moves:
        move_aside(data, source, target)
    record(marker, new)
    intent.unlink()
    files.sync_directory(data)
    print(f"[skylands] replaced {generation(old)} with {generation(new)}")


def require_generation(data: Path, config: Path) -> None:
    expected = identity(config)
    world = str(expected["world"])
    if data.is_symlink() or not data.is_dir():
        raise ValueError("Skylands requires a regular data volume")
    dimension = require_directories(data, dimension_path(world))
    if require_directories(data, world).exists():
        raise ValueError("Legacy Skylands terrain requires an offline replacement before startup")
    marker, intent = data / MARKER, data / INTENT
    require_file(marker, "generation marker")
    require_file(intent, "replacement plan")
    if intent.exists():
        finish(data)
    if marker.exists():
        recorded = identity(marker)
        if recorded != expected:
            plan(data, recorded, expected)
            finish(data)
        return
    if dimension.exists():
        raise ValueError(
            "Existing Skylands has no recorded generation identity; finish offline replacement before startup"
        )
    # Keep this outside the dimension: pre-creating that directory makes Paper treat it as existing.
    record(marker, expected)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", required=True, type=Path)
    parser.add_argument("--config", required=True, type=Path)
    args = parser.parse_args()
    require_generation(args.data, args.config)
