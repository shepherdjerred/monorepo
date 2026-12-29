#!/usr/bin/env python3
"""Capture and restore explicit Git bundle generations in a local directory."""

import argparse
import hashlib
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path
from typing import TypedDict

GIT_ENV = {
    **{key: value for key, value in os.environ.items() if not key.startswith("GIT_")},
    "GIT_CONFIG_NOSYSTEM": "1",
    "GIT_CONFIG_GLOBAL": os.devnull,
    "GIT_NO_LAZY_FETCH": "1",
    "GIT_NO_REPLACE_OBJECTS": "1",
    "LC_ALL": "C",
}


class Manifest(TypedDict):
    schemaVersion: int
    objectFormat: str
    refs: dict[str, str]
    symbolicRefs: dict[str, str]
    head: dict[str, str]
    parent: str | None
    bundleSha256: str | None


type Generation = tuple[Path, Manifest]


def git(
    repository: Path, *args: str | Path, input_text: str | None = None, check: bool = True
) -> subprocess.CompletedProcess[str]:
    result = subprocess.run(
        ["git", "-C", str(repository), *map(str, args)],
        input=input_text,
        capture_output=True,
        encoding="utf-8",
        errors="surrogateescape",
        env=GIT_ENV,
        check=False,
    )
    if check and result.returncode:
        raise ValueError(f"git {args[0]} failed: {result.stderr.strip()}")
    return result


def sha256_file(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def is_digest(value: object, length: int = 64) -> bool:
    return isinstance(value, str) and re.fullmatch(f"[0-9a-f]{{{length}}}", value) is not None


def snapshot_state(repository: Path) -> tuple[dict[str, str], dict[str, str], dict[str, str]]:
    refs: dict[str, str] = {}
    symbolic: dict[str, str] = {}
    for line in git(repository, "for-each-ref", "--format=%(objectname)%00%(refname)%00%(symref)").stdout.split("\n"):
        if line:
            oid, name, target = line.split("\0")
            refs[name] = oid
            if target:
                symbolic[name] = git(repository, "symbolic-ref", "--no-recurse", name).stdout.rstrip("\n")
    head = git(repository, "symbolic-ref", "-q", "--no-recurse", "HEAD", check=False)
    if head.returncode == 0:
        return refs, symbolic, {"ref": head.stdout.rstrip("\n")}
    if head.returncode != 1:
        raise ValueError("Cannot read Git HEAD.")
    return refs, symbolic, {"oid": git(repository, "rev-parse", "--verify", "HEAD").stdout.strip()}


def checked_ref(name: object) -> str:
    if not isinstance(name, str) or not name.startswith("refs/") or "\0" in name:
        raise ValueError("Invalid Git ref name in the recovery manifest.")
    return name


def install_snapshot(repository: Path, manifest: Manifest) -> None:
    # NUL framing keeps ref names and object IDs out of command syntax.
    commands = "".join(f"create {checked_ref(name)}\0{oid}\0" for name, oid in manifest["refs"].items())
    git(repository, "update-ref", "--stdin", "-z", input_text=commands)
    for name, target in manifest["symbolicRefs"].items():
        git(repository, "symbolic-ref", checked_ref(name), checked_ref(target))
    head = manifest["head"]
    if "ref" in head:
        git(repository, "symbolic-ref", "HEAD", checked_ref(head["ref"]))
    else:
        git(repository, "update-ref", "--no-deref", "HEAD", head["oid"])
    if snapshot_state(repository) != (manifest["refs"], manifest["symbolicRefs"], head):
        raise ValueError("Recovered refs do not match the generation.")


def init_repository(repository: Path, object_format: str) -> None:
    git(repository.parent, "init", "--bare", f"--object-format={object_format}", repository)


def read_chain(store: Path, target: str | None) -> list[Generation]:
    chain: list[Generation] = []
    seen: set[str] = set()
    while target is not None:
        if not is_digest(target) or target in seen:
            raise ValueError("Invalid generation ancestry.")
        seen.add(target)
        location = store / target
        try:
            contents = (location / "manifest.json").read_bytes()
        except FileNotFoundError:
            raise ValueError(f"Missing generation {target}.") from None
        if hashlib.sha256(contents).hexdigest() != target:
            raise ValueError(f"Manifest digest mismatch for generation {target}.")
        manifest: Manifest = json.loads(contents)
        object_format = manifest["objectFormat"]
        if manifest["schemaVersion"] != 1 or object_format not in {"sha1", "sha256"}:
            raise ValueError("Unsupported generation format.")
        if chain and object_format != chain[0][1]["objectFormat"]:
            raise ValueError("Git object format changes within one chain.")
        oid_length = 40 if object_format == "sha1" else 64
        head = manifest["head"]
        oids = [*manifest["refs"].values(), *([head["oid"]] if "oid" in head else [])]
        if not all(is_digest(oid, oid_length) for oid in oids):
            raise ValueError("Invalid object ID in the recovery manifest.")
        bundle_digest = manifest["bundleSha256"]
        if bundle_digest is not None and not is_digest(bundle_digest):
            raise ValueError("Invalid bundle digest.")
        chain.append((location, manifest))
        target = manifest["parent"]
    return list(reversed(chain))


def import_bundles(repository: Path, chain: list[Generation]) -> None:
    for location, manifest in chain:
        expected = manifest["bundleSha256"]
        if expected is not None:
            path = location / "objects.bundle"
            if not path.is_file() or sha256_file(path) != expected:
                raise ValueError(f"Missing or damaged Git bundle in {location.name}.")
            git(repository, "bundle", "verify", path)
            git(repository, "bundle", "unbundle", path)


def parent_commits(repository: Path, parent_manifest: Manifest | None) -> set[str]:
    if parent_manifest is None:
        return set()
    heads = set(parent_manifest["refs"].values())
    if "oid" in parent_manifest["head"]:
        heads.add(parent_manifest["head"]["oid"])
    queries = "".join(f"{oid}^{{commit}}\n" for oid in sorted(heads))
    checked = git(repository, "cat-file", "--batch-check=%(objectname) %(objecttype)", input_text=queries)
    return {line.split()[0] for line in checked.stdout.splitlines() if line.endswith(" commit")}


def create_bundle(source: Path, temporary: Path, manifest: Manifest, parent_manifest: Manifest | None) -> str | None:
    indexed = temporary / "indexed.git"
    init_repository(indexed, manifest["objectFormat"])
    objects = git(source, "rev-parse", "--path-format=absolute", "--git-path", "objects").stdout.rstrip("\n")
    (indexed / "objects" / "info" / "alternates").write_text(objects + "\n", encoding="utf-8")
    install_snapshot(indexed, manifest)
    revisions = "".join(f"^{oid}\n" for oid in sorted(parent_commits(indexed, parent_manifest)))
    bundle = temporary / "generation" / "objects.bundle"
    result = git(indexed, "bundle", "create", bundle, "--all", "--stdin", input_text=revisions, check=False)
    if result.returncode:
        if result.stderr.strip() == "fatal: Refusing to create empty bundle.":
            return None
        raise ValueError(f"git bundle create failed: {result.stderr.strip()}")
    return sha256_file(bundle)


def capture(source: Path, store: Path, parent: str | None) -> str:
    if store.is_relative_to(source):
        raise ValueError("The generation store must be outside the source mirror.")
    if git(source, "rev-parse", "--is-bare-repository").stdout.strip() != "true":
        raise ValueError("Capture requires a complete bare Git mirror.")
    if git(source, "rev-parse", "--is-shallow-repository").stdout.strip() != "false":
        raise ValueError("Capture requires a complete history.")
    refs, symbolic, head = snapshot_state(source)
    parents = read_chain(store, parent) if parent is not None else []
    parent_manifest = parents[-1][1] if parents else None
    object_format = git(source, "rev-parse", "--show-object-format").stdout.strip()
    if parent_manifest is not None and parent_manifest["objectFormat"] != object_format:
        raise ValueError("Start a new full generation after changing Git object format.")
    manifest: Manifest = {
        "schemaVersion": 1,
        "objectFormat": object_format,
        "refs": refs,
        "symbolicRefs": symbolic,
        "head": head,
        "parent": parent,
        "bundleSha256": None,
    }
    store.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=store, prefix=".capture-") as scratch:
        temporary = Path(scratch)
        generation = temporary / "generation"
        generation.mkdir()
        manifest["bundleSha256"] = create_bundle(source, temporary, manifest, parent_manifest)
        contents = (json.dumps(manifest, sort_keys=True, separators=(",", ":")) + "\n").encode()
        identifier = hashlib.sha256(contents).hexdigest()
        (generation / "manifest.json").write_bytes(contents)
        # Qualify the generation without the source mirror or its alternates.
        verified = temporary / "verified.git"
        init_repository(verified, object_format)
        import_bundles(verified, [*parents, (generation, manifest)])
        install_snapshot(verified, manifest)
        git(verified, "fsck", "--full", "--no-dangling")
        output = store / identifier
        if output.exists():
            existing = read_chain(store, identifier)[-1][1]["bundleSha256"]
            if existing is not None and sha256_file(output / "objects.bundle") != existing:
                raise ValueError("The existing generation is damaged.")
        else:
            generation.rename(output)
    return identifier


def restore(store: Path, target: str, destination: Path) -> None:
    if destination.exists() or destination.is_symlink():
        raise ValueError("Restore destination must be new.")
    chain = read_chain(store, target)
    manifest = chain[-1][1]
    with tempfile.TemporaryDirectory(dir=destination.parent, prefix=".restore-") as scratch:
        recovered = Path(scratch) / "restored.git"
        init_repository(recovered, manifest["objectFormat"])
        import_bundles(recovered, chain)
        install_snapshot(recovered, manifest)
        git(recovered, "fsck", "--full", "--no-dangling")
        recovered.rename(destination)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="action", required=True)
    create = subcommands.add_parser("capture")
    create.add_argument("source", type=Path)
    create.add_argument("store", type=Path)
    create.add_argument("--parent")
    recover = subcommands.add_parser("restore")
    recover.add_argument("store", type=Path)
    recover.add_argument("target")
    recover.add_argument("destination", type=Path)
    args = parser.parse_args()
    try:
        if args.action == "capture":
            print(capture(args.source.resolve(), args.store.resolve(), args.parent))
        else:
            restore(args.store.resolve(), args.target, args.destination.absolute())
    except (ValueError, OSError, KeyError, TypeError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
