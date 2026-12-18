"""Stage the existing Search and Destroy dimensions without changing active world IDs.

The staged copy is evidence for a future migration, not an activation mechanism.
Player data, plugin references, and Multiverse's registry still require a proven
transition before either world can be loaded under a new key.
"""

import argparse
import gzip
import json
import os
import re
import struct
from pathlib import Path

from maintenance import files
from maintenance.skylands_transfer import copy_checked, regular_path
from maintenance.title_date_nbt import MAX_PLAYER_BYTES, Reader

DIMENSIONS = {"rwf": "snd", "rwf_lobby": "snd_lobby"}
PLAYER_DATA = Path("world/players/data")
LEGACY_IDS = {value.encode() for old in DIMENSIONS for value in (old, "minecraft:" + old)}
PLAYER_UUID = r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
PLAYER_NBT = re.compile(PLAYER_UUID + r"\.dat(?:_old)?")
PLAYER_BACKUP = re.compile(PLAYER_UUID + r"(?:\.dat(?:_old)?\.walkthrough-\d{8}T\d{4}Z|\.pre-starter-\d{8}\.dat\.bak)")


def player_references(path: Path, *, rewrite: bool = False) -> tuple[list[dict[str, object]], bytes]:
    """Inventory exact string values; paths encode raw NBT names as hex bytes."""
    try:
        with gzip.open(path, "rb") as source:
            data = source.read(MAX_PLAYER_BYTES + 1)
    except (OSError, EOFError) as error:
        raise ValueError("Invalid compressed player NBT") from error
    if len(data) > MAX_PLAYER_BYTES:
        raise ValueError("Player NBT exceeds size limit")
    reader = Reader(data)
    if reader.number("B") != 10:
        raise ValueError("Player NBT root is not a compound")
    reader.name()
    matches: list[dict[str, object]] = []
    replacements = []
    known = {(b"Dimension".hex(),), (b"SpawnDimension".hex(),), (b"LastDeathLocation".hex(), b"dimension".hex())}

    def visit(tag: int, location: list[object], depth: int) -> None:
        if depth > 64:
            raise ValueError("Player NBT nesting limit exceeded")
        if tag == 8:
            start = reader.stream.tell()
            value = reader.name()
            if value in LEGACY_IDS:
                matches.append({"path": location, "value": value.decode("ascii")})
                if rewrite:
                    if tuple(location) not in known:
                        raise ValueError("Legacy player world reference at unknown NBT path")
                    prefix = b"minecraft:" if value.startswith(b"minecraft:") else b""
                    old = value[len(prefix) :].decode("ascii")
                    new = prefix + DIMENSIONS[old].encode("ascii")
                    replacements.append((start, reader.stream.tell(), struct.pack(">H", len(new)) + new))
        elif tag == 9:
            child, count = reader.number("B"), reader.number("i")
            if child > 12 or count < 0 or count > MAX_PLAYER_BYTES or (child == 0 and count):
                raise ValueError("Invalid player NBT list")
            for index in range(count):
                visit(child, [*location, index], depth + 1)
        elif tag == 10:
            for child, name in reader.tags():
                visit(child, [*location, name.hex()], depth + 1)
        else:
            reader.skip(tag, depth)

    visit(10, [], 0)
    if reader.stream.read(1):
        raise ValueError("Player NBT has trailing bytes")
    candidate = bytearray(data)
    for start, end, replacement in reversed(replacements):
        candidate[start:end] = replacement
    return matches, bytes(candidate)


def stage(data: Path, request_id: str) -> Path:
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}", request_id):
        raise ValueError("Invalid transition request ID")
    root = data / files.WORKSPACE / "snd-world-transition" / request_id
    dimensions = data / "world/dimensions/minecraft"
    registry = data / "plugins/Multiverse-Core/worlds.yml"
    regular_path(root)
    with files.stopped(data):
        if root.exists():
            raise ValueError("Transition workspace already exists; inspect it before retrying")
        regular_path(dimensions)
        regular_path(registry)
        player_data = data / PLAYER_DATA
        regular_path(player_data)
        if player_data.exists() and not player_data.is_dir():
            raise ValueError("Player data is not a directory")
        if not registry.is_file():
            raise ValueError("Missing Multiverse world registry")
        for old, new in DIMENSIONS.items():
            source = dimensions / old
            destination = dimensions / new
            regular_path(source)
            regular_path(destination)
            if destination.exists():
                raise ValueError(f"Target world {new} already exists")
            if not source.is_dir():
                raise ValueError(f"Legacy world {old} does not exist")
            if not (source / "data/minecraft/world_gen_settings.dat").is_file():
                raise ValueError(f"Legacy world {old} lacks native world-gen settings")

        root.mkdir(parents=True, mode=0o700)
        evidence = root / "evidence"
        evidence.mkdir(mode=0o700)
        copy_checked(data / "world/level.dat", evidence / "level.dat")
        copy_checked(registry, evidence / "multiverse-worlds.yml")
        player_inventory = {}
        unparsed_players = []
        if player_data.exists():
            for player_file in player_data.iterdir():
                regular_path(player_file)
                if not player_file.is_file() or not (
                    PLAYER_NBT.fullmatch(player_file.name) or PLAYER_BACKUP.fullmatch(player_file.name)
                ):
                    raise ValueError("Unrecognized player data entry")
            copy_checked(player_data, evidence / "player-data")
            for player_file in sorted((evidence / "player-data").iterdir()):
                if PLAYER_NBT.fullmatch(player_file.name):
                    player_inventory[player_file.name] = player_references(player_file)[0]
                else:
                    unparsed_players.append(player_file.name)
        for old, new in DIMENSIONS.items():
            copy_checked(dimensions / old, evidence / new)
        manifest = files.files(evidence)
        files.save(
            root / "stage.json",
            {
                "schemaVersion": 1,
                "status": "STAGED_ONLY",
                "worlds": DIMENSIONS,
                "files": manifest,
                "playerDataPresent": player_data.exists(),
                "playerNbtExactStringReferences": player_inventory,
                "playerNbtInventoryComplete": player_data.exists() and not unparsed_players,
                "unparsedPlayerDataFiles": unparsed_players,
                "unresolved": [
                    "player and plugin world references",
                    "Multiverse registry transition",
                    "Paper world identity and restart verification",
                ],
            },
        )
        return root


def generate_candidates(data: Path, request_id: str) -> Path:
    """Generate review-only player candidates; never modify original player data."""
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}", request_id):
        raise ValueError("Invalid transition request ID")
    root = data / files.WORKSPACE / "snd-world-transition" / request_id
    regular_path(root)
    with files.stopped(data):
        receipt = root / "stage.json"
        regular_path(receipt)
        state = json.loads(receipt.read_text(encoding="utf-8"))
        evidence = root / "evidence"
        if state.get("status") != "STAGED_ONLY" or state.get("files") != files.files(evidence):
            raise ValueError("Staged evidence changed")
        players = data / PLAYER_DATA
        regular_path(players)
        staged = evidence / "player-data"
        if not state.get("playerDataPresent") or files.files(players) != files.files(staged):
            raise ValueError("Player data missing or changed since staging")
        candidate_root = root / "player-candidates"
        regular_path(candidate_root)
        if candidate_root.exists():
            raise ValueError("Candidate workspace already exists; inspect before retrying")
        candidate_root.mkdir(mode=0o700)
        for player_file in sorted(staged.iterdir()):
            if not PLAYER_NBT.fullmatch(player_file.name):
                continue
            matches, candidate = player_references(player_file, rewrite=True)
            destination = candidate_root / player_file.name
            if matches:
                with destination.open("xb") as output:
                    output.write(gzip.compress(candidate, mtime=0))
                    output.flush()
                    os.fsync(output.fileno())
                if player_references(destination)[1] != candidate:
                    raise ValueError("Candidate verification failed")
            else:
                copy_checked(player_file, destination)
        if files.files(players) != files.files(staged):
            raise ValueError("Player data changed during candidate generation")
        files.sync_directory(candidate_root)
        files.save(
            root / "candidates.json",
            {
                "schemaVersion": 1,
                "status": "REVIEW_ONLY",
                "files": files.files(candidate_root),
                "unparsedPlayerDataFiles": state["unparsedPlayerDataFiles"],
                "inventoryComplete": state["playerNbtInventoryComplete"],
            },
        )
        return candidate_root


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--request", required=True)
    parser.add_argument("--generate-candidates", action="store_true")
    args = parser.parse_args()
    print((generate_candidates if args.generate_candidates else stage)(args.data, args.request))
