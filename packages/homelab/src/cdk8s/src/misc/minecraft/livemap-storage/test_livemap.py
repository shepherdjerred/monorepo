"""Exercise the stopped-render migration with real bytes and fixture volumes."""

import json
import os
import stat
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from typing import BinaryIO
from unittest.mock import patch

import livemap as storage


class LiveMapStorageTest(unittest.TestCase):
    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        self.source = root / "old-render-claim"
        self.cache = root / "new-render-claim"
        self.world = root / "world-claim"
        self.cache.mkdir()
        (self.world / "bluemap").mkdir(parents=True)
        (self.world / "bluemap/stale.tile").write_bytes(b"old world-volume copy")
        (self.source / "web/maps/frontier").mkdir(parents=True)
        self.tile = self.source / "web/maps/frontier/tile.gz"
        self.tile.write_bytes(bytes(range(256)))
        self.tile.chmod(0o640)
        (self.source / "pluginState.json").write_text('{"maps":{}}', encoding="utf-8")
        (self.source / storage.LEGACY_RECEIPT).write_text(
            '{"schemaVersion":1,"phase":"SOURCE_REMOVED","files":{}}', encoding="utf-8"
        )
        self.mounts = patch.object(storage, "mounts")
        self.mounts.start()
        self.addCleanup(self.mounts.stop)

    def test_complete_copy_uses_the_old_claim_root_and_keeps_legacy_sources(self) -> None:
        expected = storage.inventory(self.source)
        result = storage.copy(self.source, self.cache)
        self.assertEqual(result["phase"], "VERIFIED")
        self.assertEqual(storage.inventory(self.cache), expected)
        self.assertEqual(storage.inventory(self.source), expected)
        self.assertEqual(result["manifestSha256"], storage.manifest_digest(expected))
        self.assertEqual(storage.read_receipt(self.cache)["sourceClaim"], storage.SOURCE_CLAIM)
        copied = self.cache / self.tile.relative_to(self.source)
        self.assertEqual(stat.S_IMODE(copied.stat().st_mode), 0o640)
        self.assertEqual((self.world / "bluemap/stale.tile").read_bytes(), b"old world-volume copy")

    def test_same_filesystem_is_refused_without_mount_mock(self) -> None:
        self.mounts.stop()
        with self.assertRaisesRegex(ValueError, "separate mounted filesystems"):
            storage.copy(self.source, self.cache)
        self.assertFalse((self.cache / storage.RECEIPT).exists())

    def test_read_write_source_is_rejected(self) -> None:
        self.mounts.stop()
        real_stat = Path.stat

        def distinct_device(path: Path, **options: bool) -> os.stat_result:
            result = real_stat(path, **options)
            if path == self.cache:
                fields = list(result)
                fields[2] += 1
                return os.stat_result(fields)
            return result

        with (
            patch.object(Path, "is_mount", return_value=True),
            patch.object(Path, "stat", distinct_device),
            patch.object(storage.os, "statvfs", return_value=SimpleNamespace(f_flag=0)),
            self.assertRaisesRegex(ValueError, "source must be read-only"),
        ):
            storage.mounts(self.source, self.cache)

    def test_subsequent_boot_preserves_updated_renders(self) -> None:
        storage.copy(self.source, self.cache)
        tile = self.cache / "web/maps/frontier/tile.gz"
        tile.write_bytes(b"new render after cutover")
        result = storage.copy(self.source, self.cache)
        self.assertTrue(result["reused"])
        self.assertEqual(tile.read_bytes(), b"new render after cutover")

    def test_interrupted_copy_resumes_and_replaces_partial_file(self) -> None:
        def interrupted(source: BinaryIO, destination: BinaryIO, **_arguments: object) -> None:
            destination.write(source.read(2))
            raise OSError("interrupted write")

        with (
            patch.object(storage.shutil, "copyfileobj", side_effect=interrupted),
            self.assertRaisesRegex(OSError, "interrupted write"),
        ):
            storage.copy(self.source, self.cache)
        self.assertEqual(storage.read_receipt(self.cache)["phase"], "COPYING")
        storage.copy(self.source, self.cache)
        self.assertEqual(storage.inventory(self.cache), storage.inventory(self.source))

    def test_changed_original_is_refused_on_resume(self) -> None:
        with (
            patch.object(storage.shutil, "copyfileobj", side_effect=OSError("interrupted")),
            self.assertRaises(OSError),
        ):
            storage.copy(self.source, self.cache)
        self.tile.write_bytes(b"unexpected writer")
        with self.assertRaisesRegex(ValueError, "changed during migration"):
            storage.copy(self.source, self.cache)

    def test_unowned_nonempty_destination_is_preserved(self) -> None:
        unexpected = self.cache / "unrelated"
        unexpected.write_bytes(b"keep")
        with self.assertRaisesRegex(ValueError, "no migration receipt"):
            storage.copy(self.source, self.cache)
        self.assertEqual(unexpected.read_bytes(), b"keep")

    def test_legacy_world_mount_does_not_initialize_an_empty_render_cache(self) -> None:
        with self.assertRaisesRegex(ValueError, "expected|Expected"):
            storage.copy(self.world, self.cache)
        self.assertFalse((self.cache / storage.RECEIPT).exists())

    def test_links_and_unsafe_manifests_are_refused(self) -> None:
        (self.source / "linked").symlink_to(self.world / "bluemap/stale.tile")
        with self.assertRaisesRegex(ValueError, "linked, special or mounted"):
            storage.copy(self.source, self.cache)
        for name in ("../world/level.dat", "/world/level.dat", "web/../level.dat", "./tile", ""):
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, "Unsafe LiveMap"):
                storage.checked_manifest({name: "a" * 64})

    def test_verified_receipt_rejects_tampered_manifest(self) -> None:
        storage.copy(self.source, self.cache)
        receipt = storage.read_receipt(self.cache)
        files = storage.checked_manifest(receipt["files"])
        files["pluginState.json"] = "a" * 64
        receipt["files"] = files
        (self.cache / storage.RECEIPT).write_text(json.dumps(receipt), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "manifest changed"):
            storage.copy(self.source, self.cache)


if __name__ == "__main__":
    unittest.main()
