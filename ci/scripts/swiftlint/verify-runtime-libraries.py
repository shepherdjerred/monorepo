"""Fail the builder stage when the SwiftLint runtime omits a Swift toolchain library it links."""

from __future__ import annotations

import os
import pathlib
import subprocess
import sys

ELF_MAGIC = b"\x7fELF"


def is_elf(path: pathlib.Path) -> bool:
    with path.open("rb") as handle:
        return handle.read(4) == ELF_MAGIC


def needed(path: pathlib.Path) -> list[str]:
    """DT_NEEDED sonames, read statically so the result never depends on the loader cache."""
    result = subprocess.run(
        [os.environ.get("READELF", "readelf"), "--dynamic", str(path)],
        check=True,
        capture_output=True,
        text=True,
    )
    return [
        line.split("[", 1)[1].split("]", 1)[0]
        for line in result.stdout.splitlines()
        if "(NEEDED)" in line
    ]


def toolchain_libraries(roots: list[pathlib.Path]) -> dict[str, pathlib.Path]:
    found: dict[str, pathlib.Path] = {}
    for root in roots:
        for path in sorted(root.rglob("*.so")):
            found.setdefault(path.name, path)
    return found


def missing_toolchain_libraries(
    output: pathlib.Path, toolchain_roots: list[pathlib.Path]
) -> dict[str, pathlib.Path]:
    """Transitive closure of toolchain libraries the shipped files need but do not ship."""
    toolchain = toolchain_libraries(toolchain_roots)
    shipped = {path.name for path in (output / "lib").iterdir()}
    queue = [
        path
        for directory in (output / "bin", output / "lib")
        for path in sorted(directory.iterdir())
        if path.is_file() and is_elf(path)
    ]
    missing: dict[str, pathlib.Path] = {}
    while queue:
        for soname in needed(queue.pop()):
            if soname in toolchain and soname not in shipped and soname not in missing:
                missing[soname] = toolchain[soname]
                queue.append(toolchain[soname].resolve())
    return missing


if __name__ == "__main__":
    if len(sys.argv) < 3:
        raise SystemExit("Usage: verify-runtime-libraries.py <runtime-root> <toolchain-library-root>...")
    absent = missing_toolchain_libraries(
        pathlib.Path(sys.argv[1]), [pathlib.Path(root) for root in sys.argv[2:]]
    )
    if absent:
        print(
            "SwiftLint links Swift toolchain libraries that runtime-libraries.txt does not ship."
            " Add these lines to ci/scripts/swiftlint/runtime-libraries.txt:",
            file=sys.stderr,
        )
        for path in sorted(absent.values()):
            print(path, file=sys.stderr)
        raise SystemExit(1)
    print("Every Swift toolchain library linked by SwiftLint is shipped in its runtime.")
