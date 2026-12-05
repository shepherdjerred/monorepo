#!/usr/bin/env python3
"""Verify equivalent Forum init layers without extracting native image files."""

import gzip
import hashlib
import json
import resource
import subprocess
import sys
import tarfile
import tempfile
from collections.abc import Mapping
from pathlib import PurePosixPath
from typing import TypedDict

COPY_DEPENDENCIES = "COPY /app/packages /app/packages # buildkit"
COPY_FORUM = "COPY packages/storm-forum /opt/storm-forum"
IGNORED_CONTENT = {
    COPY_DEPENDENCIES: frozenset({"app/packages/llm-observability/package.json", "app/packages/tracker/package.json"}),
    COPY_FORUM: frozenset(
        {
            "opt/storm-forum/README.md",
            "opt/storm-forum/config/forum.json",
            "opt/storm-forum/config/seed-content.json",
            "opt/storm-forum/config/welcome-announcement.json",
            "opt/storm-forum/test/minecraft.php",
        }
    ),
}
# The byte exceptions apply only to the reviewed init implementation. Its
# persistent writes are the exact licensed archive's data and assets/history.
REVIEWED_ASSEMBLY = {
    "opt/storm-forum/src/cli.ts": "6a86947b5c0a506e627447b45e18c2a09539732d46bc03991c6fdf69831b9a5f",
    "opt/storm-forum/src/release.ts": "0c509e2ac997a9bb9ba83f1adb199f75f4995ee95becd5baee4f97c7b5e02d73",
    "opt/storm-forum/runtime/assemble.php": "eebcddab05251a71369843e35f5de8e1900adbdb71b74235809729e04f797cce",
}
MAX_COMPRESSED = 64 * 1024 * 1024
MAX_EXPANDED = 128 * 1024 * 1024
EntryMetadata = tuple[bytes, int, int, int, str, str, str, int | float, Mapping[str, str]]
LayerEntries = dict[str, tuple[EntryMetadata, str | None]]


class LayerDescriptor(TypedDict):
    size: int
    digest: str
    mediaType: str


class ImageReference(TypedDict):
    uri: str
    digest: str


class ImageLayers(TypedDict):
    diffIds: list[str]


class CandidateLayers(ImageLayers):
    commands: list[str]


class ProofInput(TypedDict):
    images: list[ImageReference]
    candidate: CandidateLayers
    prior: ImageLayers


class ImageManifest(TypedDict):
    layers: list[LayerDescriptor]


def entries(archive: tarfile.TarFile, ignored: frozenset[str]) -> LayerEntries:
    result: LayerEntries = {}
    for member in archive:
        name = member.name
        path = PurePosixPath(name)
        if (
            path.is_absolute()
            or name != str(path)
            or ".." in path.parts
            or any(part.startswith(".wh.") for part in path.parts)
            or name in result
            or len(result) >= 4096
            or member.type not in (tarfile.REGTYPE, tarfile.DIRTYPE, tarfile.SYMTYPE)
            or member.issparse()
        ):
            raise ValueError("Forum assembly layer has unexpected tar entries")
        body = None
        if member.isfile() and name not in ignored:
            source = archive.extractfile(member)
            if source is None:
                raise ValueError("Forum assembly layer omitted regular file contents")
            digest = hashlib.sha256()
            with source:
                while chunk := source.read(1024 * 1024):
                    digest.update(chunk)
            body = digest.hexdigest()
        metadata = (
            member.type,
            member.mode,
            member.uid,
            member.gid,
            member.uname,
            member.gname,
            member.linkname,
            member.mtime,
            member.pax_headers,
        )
        result[name] = (metadata, body)
    return result


def layer_entries(uri: str, descriptor: LayerDescriptor, diff_id: str, ignored: frozenset[str]) -> LayerEntries:
    size = descriptor["size"]
    if (
        type(size) is not int
        or not 0 < size <= MAX_COMPRESSED
        or descriptor["mediaType"]
        not in (
            "application/vnd.oci.image.layer.v1.tar+gzip",
            "application/vnd.docker.image.rootfs.diff.tar.gzip",
        )
    ):
        raise ValueError("Forum assembly layer is not a bounded gzip layer")
    with tempfile.TemporaryFile() as compressed, tempfile.TemporaryFile() as expanded:
        subprocess.run(
            ["crane", "blob", f"{uri}@{descriptor['digest']}"],
            check=True,
            stdout=compressed,
            timeout=90,
        )
        if compressed.tell() != size:
            raise ValueError("Forum assembly layer does not match its OCI size")
        compressed.seek(0)
        digest = hashlib.file_digest(compressed, "sha256").hexdigest()
        if f"sha256:{digest}" != descriptor["digest"]:
            raise ValueError("Forum assembly layer does not match its OCI digest")
        compressed.seek(0)
        digest = hashlib.sha256()
        with gzip.GzipFile(fileobj=compressed, mode="rb") as source:
            while chunk := source.read(1024 * 1024):
                if expanded.tell() + len(chunk) > MAX_EXPANDED:
                    raise ValueError("Forum assembly layer exceeds the inspection bound")
                digest.update(chunk)
                expanded.write(chunk)
        if f"sha256:{digest.hexdigest()}" != diff_id:
            raise ValueError("Forum assembly layer does not match its reviewed image config")
        expanded.seek(0)
        with tarfile.open(fileobj=expanded, mode="r:") as archive:
            return entries(archive, ignored)


def prove(architecture: str, images: list[ImageReference], candidate: CandidateLayers, prior: ImageLayers) -> None:
    resource.setrlimit(resource.RLIMIT_FSIZE, (MAX_EXPANDED, MAX_EXPANDED))
    selections = (candidate, prior)
    descriptors: list[list[LayerDescriptor]] = []
    for image, selection in zip(images, selections, strict=True):
        reference = f"{image['uri']}@{image['digest']}"
        manifest: ImageManifest = json.loads(
            subprocess.check_output(
                ["crane", "manifest", "--platform", f"linux/{architecture}", reference],
                timeout=30,
            )
        )
        layers = manifest["layers"]
        if len(layers) != len(selection["diffIds"]):
            raise ValueError("Forum manifest does not match the image configuration")
        descriptors.append(layers)
    for index, (candidate_digest, prior_digest) in enumerate(zip(candidate["diffIds"], prior["diffIds"], strict=True)):
        if candidate_digest == prior_digest:
            continue
        command = candidate["commands"][index]
        if command.removesuffix(" # buildkit") == COPY_FORUM:
            command = COPY_FORUM
        ignored = IGNORED_CONTENT.get(command)
        if ignored is None:
            raise ValueError("Forum assembly changed an unreviewed image layer")
        left, right = (
            layer_entries(image["uri"], layers[index], selection["diffIds"][index], ignored)
            for image, layers, selection in zip(images, descriptors, selections, strict=True)
        )
        if left != right or list(left) != list(right):
            raise ValueError("Forum assembly layer changed outside reviewed file contents")
        if command == COPY_FORUM and any(
            left.get(path, (None, None))[1] != digest for path, digest in REVIEWED_ASSEMBLY.items()
        ):
            raise ValueError("Forum image does not contain the reviewed assembly implementation")


if __name__ == "__main__":
    try:
        proof: ProofInput = json.loads(sys.argv[2])
        prove(sys.argv[1], **proof)
    except (ValueError, OSError, KeyError, tarfile.TarError, subprocess.SubprocessError) as error:
        raise SystemExit(f"Forum assembly layer proof refused: {error}") from error
    print("Forum assembly layers verified")
