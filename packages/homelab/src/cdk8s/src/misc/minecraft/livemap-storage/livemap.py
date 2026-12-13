"""Copy the original dedicated render claim to LiveMap before Paper can start."""

import argparse
import hashlib
import json
import os
import re
import shutil
import stat
from collections.abc import Mapping
from pathlib import Path, PurePosixPath

RECEIPT = ".the-storm-livemap-storage.json"
WRITING = RECEIPT + ".writing"
SOURCE_CLAIM = "minecraft-tsmc-bluemap"
LEGACY_RECEIPT = ".the-storm-bluemap-storage.json"


def digest(path: Path) -> str:
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def raise_io_error(error: OSError) -> None:
    raise error


def inventory(root: Path) -> dict[str, str]:
    result = {}
    for directory, directories, names in os.walk(root, followlinks=False, onerror=raise_io_error):
        parent = Path(directory)
        for name in directories + names:
            path = parent / name
            mode = path.lstat().st_mode
            if not (stat.S_ISDIR(mode) or stat.S_ISREG(mode)) or (stat.S_ISDIR(mode) and path.is_mount()):
                raise ValueError("LiveMap migration refuses linked, special or mounted entries")
        for name in names:
            path = parent / name
            relative = path.relative_to(root).as_posix()
            if relative not in (RECEIPT, WRITING):
                result[relative] = digest(path)
    return result


def manifest_digest(files: dict[str, str]) -> str:
    return hashlib.sha256(json.dumps(files, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def checked_manifest(value: object) -> dict[str, str]:
    if not isinstance(value, dict) or not value:
        raise ValueError("LiveMap receipt lacks its file manifest")
    for name, checksum in value.items():
        if not isinstance(name, str) or not isinstance(checksum, str):
            raise ValueError("Invalid LiveMap manifest entry")
        path = PurePosixPath(name)
        if (
            path.is_absolute()
            or not path.parts
            or ".." in path.parts
            or str(path) != name
            or name in (RECEIPT, WRITING)
            or not re.fullmatch(r"[a-f0-9]{64}", checksum)
        ):
            raise ValueError("Unsafe LiveMap manifest entry")
    if LEGACY_RECEIPT not in value or not any(name.startswith("web/maps/") for name in value):
        raise ValueError("Expected the original dedicated render claim and its map files")
    return value


def sync_directory(path: Path) -> None:
    descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def write_receipt(destination: Path, receipt: Mapping[str, object]) -> None:
    temporary = destination / WRITING
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o644)
    with os.fdopen(descriptor, "w", encoding="utf-8") as output:
        json.dump(receipt, output, sort_keys=True)
        output.write("\n")
        output.flush()
        os.fsync(output.fileno())
    temporary.replace(destination / RECEIPT)
    sync_directory(destination)


def mounts(source: Path, destination: Path) -> None:
    if source.is_symlink() or destination.is_symlink() or not source.is_dir() or not destination.is_dir():
        raise ValueError("Migration requires two existing regular volume roots")
    if not source.is_mount() or not destination.is_mount() or source.stat().st_dev == destination.stat().st_dev:
        raise ValueError("LiveMap source and destination must be separate mounted filesystems")
    if source.resolve() in destination.resolve().parents or destination.resolve() in source.resolve().parents:
        raise ValueError("Migration volumes must not contain one another")
    if not os.statvfs(source).f_flag & os.ST_RDONLY or os.statvfs(destination).f_flag & os.ST_RDONLY:
        raise ValueError("LiveMap source must be read-only and destination writable")


def read_receipt(destination: Path) -> dict[str, object]:
    path = destination / RECEIPT
    if path.is_symlink() or not path.is_file():
        raise ValueError("Expected the regular LiveMap migration receipt")
    value = json.loads(path.read_text(encoding="utf-8"))
    if (
        not isinstance(value, dict)
        or value.get("schemaVersion") != 1
        or value.get("sourceClaim") != SOURCE_CLAIM
        or value.get("phase") not in ("COPYING", "VERIFIED")
    ):
        raise ValueError("Unknown LiveMap migration receipt")
    if manifest_digest(checked_manifest(value.get("files"))) != value.get("manifestSha256"):
        raise ValueError("LiveMap migration receipt manifest changed")
    return value


def preserve_access(source: Path, target: Path) -> None:
    original = source.stat()
    current = target.stat()
    if (original.st_uid, original.st_gid) != (current.st_uid, current.st_gid):
        os.chown(target, original.st_uid, original.st_gid, follow_symlinks=False)
    shutil.copystat(source, target, follow_symlinks=False)
    copied = target.stat()
    if (copied.st_uid, copied.st_gid, stat.S_IMODE(copied.st_mode)) != (
        original.st_uid,
        original.st_gid,
        stat.S_IMODE(original.st_mode),
    ):
        raise ValueError("LiveMap migration could not retain the original file access")


def check_source_receipt(source: Path) -> None:
    original = json.loads((source / LEGACY_RECEIPT).read_text(encoding="utf-8"))
    if (
        not isinstance(original, dict)
        or original.get("schemaVersion") != 1
        or original.get("phase") not in ("VERIFIED", "SOURCE_REMOVED", "NEW_CACHE")
    ):
        raise ValueError("Original render claim lacks a completed storage receipt")


def copy(source: Path, destination: Path) -> dict[str, object]:
    """Retry a partial copy and leave completed migrations available to future renders."""
    mounts(source, destination)
    receipt_path = destination / RECEIPT
    if receipt_path.exists() or receipt_path.is_symlink():
        receipt = read_receipt(destination)
        expected = checked_manifest(receipt.get("files"))
        if receipt["phase"] == "VERIFIED":
            return {
                "phase": "VERIFIED",
                "reused": True,
                "files": len(expected),
                "manifestSha256": receipt["manifestSha256"],
            }
    else:
        if any(item.name != WRITING for item in destination.iterdir()):
            raise ValueError("Nonempty LiveMap volume has no migration receipt")
        for reserved in (RECEIPT, WRITING):
            if (source / reserved).exists() or (source / reserved).is_symlink():
                raise ValueError("Unexpected LiveMap receipt on the old render claim")
        expected = checked_manifest(inventory(source))
        check_source_receipt(source)
        receipt = {
            "schemaVersion": 1,
            "sourceClaim": SOURCE_CLAIM,
            "phase": "COPYING",
            "files": expected,
            "manifestSha256": manifest_digest(expected),
        }
        write_receipt(destination, receipt)

    if inventory(source) != expected:
        raise ValueError("Original render claim changed during migration")
    current = inventory(destination)
    if set(current) - set(expected):
        raise ValueError("Unexpected files appeared in the LiveMap destination")
    for relative, checksum in expected.items():
        original = source / relative
        target = destination / relative
        if current.get(relative) == checksum:
            preserve_access(original, target)
            with target.open("rb") as copied:
                os.fsync(copied.fileno())
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            # Interrupted target files are rehashed and replaced on resume.
            with target.open("wb") as output, original.open("rb") as incoming:
                shutil.copyfileobj(incoming, output, length=1024 * 1024)
                output.flush()
                preserve_access(original, target)
                os.fsync(output.fileno())
            if digest(target) != checksum:
                raise ValueError("Copied LiveMap file differs from the original")

    if inventory(source) != expected or inventory(destination) != expected:
        raise ValueError("LiveMap migration failed complete checksum verification")
    for directory, _, _ in os.walk(source, topdown=False, onerror=raise_io_error):
        relative = Path(directory).relative_to(source)
        target = destination / relative
        target.mkdir(parents=True, exist_ok=True)
        if relative.parts:
            preserve_access(Path(directory), target)
        sync_directory(target)

    receipt["phase"] = "VERIFIED"
    write_receipt(destination, receipt)
    return {"phase": "VERIFIED", "files": len(expected), "manifestSha256": receipt["manifestSha256"]}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--destination", type=Path, required=True)
    arguments = parser.parse_args()
    print(json.dumps(copy(arguments.source, arguments.destination)))


if __name__ == "__main__":
    main()
