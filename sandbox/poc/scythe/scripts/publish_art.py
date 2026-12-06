"""Assemble and verify the private pack before atomically publishing either location."""

import ctypes
import fcntl
import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile
from datetime import UTC, datetime
from pathlib import Path

from extract_models import prepare_hd_models
from mat_miniatures import prepare_mat_miniatures
from high_res_art import digest, raster_entries, relative_file
from PIL import Image

HIDDEN_FILES = {"upscale_cache.json", ".DS_Store"}


def served_files(root: Path):
    for path in root.rglob("*"):
        name = path.relative_to(root)
        if path.is_file() and not any(p.startswith(".") for p in name.parts) and name.parts[0] not in HIDDEN_FILES:
            yield name.as_posix(), path


def verify_pack(root: Path, data: dict):
    for record in data["assets"].values():
        for entry in (record, record.get("standard")):
            if entry is None:
                continue
            path = relative_file(root, entry["path"])
            with Image.open(path) as image:
                if image.size != (entry["width"], entry["height"]):
                    raise ValueError(f"Incorrect raster dimensions: {path}")
                image.verify()
            if digest(path) != entry["sha256"]:
                raise ValueError(f"Incorrect texture hash: {path}")
    for entry in data["models"].values():
        path = relative_file(root, entry["path"])
        if path.stat().st_size != entry["sizeBytes"] or digest(path) != entry["sha256"]:
            raise ValueError(f"Incorrect model bytes: {path}")
    for entry in data["audio"].values():
        if not relative_file(root, entry["path"]).is_file():
            raise ValueError(f"Missing audio: {entry['path']}")


def verified_zip(root: Path, target: Path) -> None:
    files = dict(served_files(root))
    with zipfile.ZipFile(target, "w", allowZip64=True) as archive:
        for name, path in sorted(files.items()):
            compression = zipfile.ZIP_DEFLATED if name.endswith(".json") else zipfile.ZIP_STORED
            archive.write(path, name, compress_type=compression)
    import hashlib

    with zipfile.ZipFile(target) as archive:
        if set(archive.namelist()) != files.keys():
            raise ValueError("Bundle file inventory differs from the staged release")
        for name, path in files.items():
            with archive.open(name) as packed:
                if hashlib.file_digest(packed, "sha256").hexdigest() != digest(path):
                    raise ValueError(f"Bundle member differs: {name}")


def exchange_directories(a: Path, b: Path) -> None:
    # Linux renameat2 and macOS renamex_np swap two nonempty directories in a
    # single system call. Concurrent readers always see a complete pack.
    libc = ctypes.CDLL(None, use_errno=True)
    if sys.platform == "darwin":
        code = libc.renamex_np(os.fsencode(a), os.fsencode(b), 2)
    elif sys.platform.startswith("linux"):
        code = libc.renameat2(-100, os.fsencode(a), -100, os.fsencode(b), 2)
    else:
        raise OSError("Atomic directory replacement requires macOS or Linux")
    if code:
        err = ctypes.get_errno()
        raise OSError(err, os.strerror(err))


def publish(release: Path, output: Path, archive_path: Path | None, manifest: dict):
    (release / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    verify_pack(release, manifest)
    bundle = None
    existed = output.exists()
    if archive_path:
        archive_path.parent.mkdir(parents=True, exist_ok=True)
        fd, name = tempfile.mkstemp(prefix=f".{archive_path.name}-", dir=archive_path.parent)
        os.close(fd)
        bundle = Path(name)
    try:
        if bundle:
            verified_zip(release, bundle)
        if existed:
            exchange_directories(release, output)
        else:
            release.rename(output)
        try:
            if bundle:
                os.replace(bundle, archive_path)
        except BaseException:
            if existed:
                exchange_directories(release, output)
            else:
                output.rename(release)
            raise
    finally:
        if bundle:
            bundle.unlink(missing_ok=True)


def manifest_for(native: dict, previous: dict, assets: dict, models: dict) -> dict:
    stitched = assets["board/map_stitched"]
    audio = {**previous.get("audio", {}), **native.get("audio", {})}
    return {
        **native,
        "version": 3,
        "generatedAt": datetime.now(UTC).isoformat(),
        "boardMeta": {
            **previous.get("boardMeta", {}),
            **native["boardMeta"],
            "upscaled": True,
            "width": stitched["width"],
            "height": stitched["height"],
        },
        "assetCount": len(assets),
        "assets": assets,
        "modelCount": len(models),
        "models": models,
        "audioCount": len(audio),
        "audio": audio,
    }


def build_high_res_pack(args, script: Path):
    output = args.output.expanduser().resolve()
    archive = args.bundle_zip.expanduser().resolve() if args.bundle_zip else None
    repo = script.parents[4]
    if output == Path.home() or repo.is_relative_to(output) or output.is_relative_to(repo):
        raise ValueError("Choose a dedicated private output directory outside the repository")
    if archive and (archive.is_relative_to(repo) or archive.is_relative_to(output)):
        raise ValueError("Bundle destination must be outside the repository and output directory")
    output.parent.mkdir(parents=True, exist_ok=True)
    with (
        (output.parent / f".{output.name}.lock").open("a") as lock,
        tempfile.TemporaryDirectory(prefix=f".{output.name}-build-", dir=output.parent) as tmp,
    ):
        fcntl.flock(lock, fcntl.LOCK_EX)
        manifest_file = output / "manifest.json"
        previous = json.loads(manifest_file.read_text()) if manifest_file.exists() else {}
        if output.exists() and any(output.iterdir()) and not isinstance(previous.get("assets"), dict):
            raise ValueError(f"Expected an existing Scythe pack at {output}")
        native, release = Path(tmp) / "native", Path(tmp) / "release"
        command = [
            sys.executable,
            str(script),
            "--no-upscale",
            "--no-models",
            "--audio" if args.audio and not previous.get("audio") else "--no-audio",
            "--output",
            str(native),
            "--steam-dir",
            str(args.steam_dir),
            "--card-art",
            str(args.card_art),
            "--mat-art",
            str(args.mat_art),
            "--track-art",
            str(args.track_art),
        ]
        subprocess.run(command, check=True)
        if output.is_dir():
            shutil.copytree(output, release)
        else:
            release.mkdir()
        native_manifest = json.loads((native / "manifest.json").read_text())
        for entry in native_manifest.get("audio", {}).values():
            dest = relative_file(release, entry["path"])
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(relative_file(native, entry["path"]), dest)
        assets, report = raster_entries(native, output, release, previous, native_manifest)
        models = dict(previous.get("models", {}))
        if args.models:
            models.update(prepare_hd_models(args.steam_dir.expanduser(), release, source_dir=output))
            assets.update(prepare_mat_miniatures(release))
        for m in models.values():
            m.setdefault("sha256", digest(relative_file(release, m["path"])))
        manifest = manifest_for(native_manifest, previous, assets, models)
        publish(release, output, archive, manifest)
        print(
            f"Published {len(assets)} verified rasters and {len(models)} models. "
            f"Reused {sum(item['reused'] for item in report.values())} high-resolution rasters."
        )
