import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from maintenance import files


class StoppedFilesTest(unittest.TestCase):
    @unittest.skipIf(os.name == "nt", "POSIX fcntl file locking is unavailable on Windows")
    def test_native_dimension_lock_prevents_offline_writes(self):
        with tempfile.TemporaryDirectory() as directory:
            data = Path(directory)
            (data / "world/dimensions/minecraft/frontier").mkdir(parents=True)
            (data / "world/level.dat").write_bytes(b"native metadata")
            lock = data / "world/dimensions/minecraft/frontier/session.lock"
            lock.touch()
            script = (
                "import fcntl,sys; f=open(sys.argv[1],'r+b'); fcntl.lockf(f,fcntl.LOCK_EX);"
                "print('locked',flush=True); sys.stdin.read()"
            )
            process = subprocess.Popen([sys.executable, "-c", script, str(lock)],
                                       stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
            try:
                if process.stdout is None:
                    raise RuntimeError("Lock fixture did not start")
                self.assertEqual(process.stdout.readline().strip(), "locked")
                with self.assertRaisesRegex(ValueError, "world save lock"), files.stopped(data):
                    self.fail("A running dimension must prevent maintenance")
            finally:
                process.communicate(timeout=10)
            with files.stopped(data):
                self.assertEqual(files.files(data), {"world/level.dat": files.digest(data / "world/level.dat")})

    def test_linked_data_is_not_an_inventory_candidate(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "outside").write_bytes(b"untouched")
            (root / "link").symlink_to(root / "outside")
            with self.assertRaisesRegex(ValueError, "linked"):
                files.files(root)

    def test_render_mounts_are_outside_world_checks(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "world").mkdir()
            (root / "world/level.dat").write_bytes(b"native metadata")
            for name in ("bluemap", "livemap"):
                (root / name).mkdir()
                (root / name / "session.lock").symlink_to(root / "world/level.dat")
            mounted = {root / "bluemap", root / "livemap"}
            with (
                patch.object(Path, "is_mount", lambda path: path in mounted),
                files.stopped(root),
            ):
                self.assertEqual(set(files.files(root)), {"world/level.dat"})

    def test_save_writes_manifest_and_syncs(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "manifest.json"
            files.save(target, {"status": "ok"})
            self.assertEqual(json.loads(target.read_text(encoding="utf-8")), {"status": "ok"})
            self.assertFalse((Path(directory) / "manifest.json.writing").exists())


if __name__ == "__main__":
    unittest.main()
