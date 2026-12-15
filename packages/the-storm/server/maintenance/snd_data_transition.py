"""Stage legacy recordings and models for inspection, without activating them.

All writers, including the archive worker, must be stopped independently.
This command never copies to the active paths or changes archive receipts.
"""

import argparse
import re
from pathlib import Path

from maintenance import files
from maintenance.skylands_transfer import copy_checked, regular_path

PATHS = {
    "plugins/TheStorm/rwf-recordings": "plugins/TheStorm/snd-recordings",
    "plugins/TheStorm/rwfbots/learning": "plugins/TheStorm/sndbots/learning",
}


def stage(data: Path, request_id: str) -> Path:
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}", request_id):
        raise ValueError("Invalid transition request ID")
    root = data / files.WORKSPACE / "snd-data-transition" / request_id
    regular_path(root)
    with files.stopped(data):
        if root.exists():
            raise ValueError("Transition workspace already exists; inspect it before retrying")
        sources = {}
        for old, new in PATHS.items():
            source, target = data / old, data / new
            regular_path(source)
            regular_path(target)
            if target.exists():
                raise ValueError(f"Target already exists: {new}")
            if source.exists() and not source.is_dir():
                raise ValueError(f"Source is not a directory: {old}")
            if source.exists():
                # The shared copy helper intentionally excludes world lock files.
                if any(path.name == "session.lock" for path in source.rglob("*")):
                    raise ValueError("Unexpected session.lock in source data")
                sources[old] = files.files(source)
            else:
                sources[old] = None
        root.mkdir(parents=True, mode=0o700)
        journal = root / "stage.json"
        receipt = {"schemaVersion": 1, "status": "COPYING", "paths": PATHS, "sources": sources}
        files.save(journal, receipt)
        for old, new in PATHS.items():
            if sources[old] is not None:
                destination = root / "staged" / new
                destination.parent.mkdir(parents=True, exist_ok=True)
                copy_checked(data / old, destination)
                if files.files(destination) != sources[old]:
                    raise ValueError("Staged data differs from initial inventory")
        for old, inventory in sources.items():
            if inventory is None and (data / old).exists():
                raise ValueError("Source appeared during staging")
            if inventory is not None and files.files(data / old) != inventory:
                raise ValueError("Source changed during staging")
        receipt["status"] = "STAGED_ONLY"
        files.save(journal, receipt)
        return root


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--request", required=True)
    args = parser.parse_args()
    print(stage(args.data, args.request))
