import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from maintenance import snd_data_transition as transition


class StageTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.data = Path(self.temporary.name).resolve()
        (self.data / "world").mkdir()
        (self.data / "world/level.dat").write_bytes(b"world")
        for old in transition.PATHS:
            (self.data / old).mkdir(parents=True)
            (self.data / old / "data").write_bytes(old.encode())
        (self.data / "plugins/TheStorm/rwf-recordings/data.archived").write_bytes(b"receipt")

    def test_copies_and_preserves_sources_and_receipts(self):
        root = transition.stage(self.data, "example")
        receipt = json.loads((root / "stage.json").read_text())
        self.assertEqual(receipt["status"], "STAGED_ONLY")
        for old, new in transition.PATHS.items():
            self.assertEqual((self.data / old / "data").read_bytes(), (root / "staged" / new / "data").read_bytes())
            self.assertFalse((self.data / new).exists())
        self.assertEqual((root / "staged/plugins/TheStorm/snd-recordings/data.archived").read_bytes(), b"receipt")
        with self.assertRaises(ValueError):
            transition.stage(self.data, "example")

    def test_collision_and_links_fail(self):
        (self.data / "plugins/TheStorm/snd-recordings").mkdir()
        with self.assertRaisesRegex(ValueError, "Target already exists"):
            transition.stage(self.data, "collision")
        (self.data / "plugins/TheStorm/snd-recordings").rmdir()
        (self.data / "plugins/TheStorm/rwf-recordings/link").symlink_to("data")
        with self.assertRaises(ValueError):
            transition.stage(self.data, "link")

    def test_failed_copy_leaves_incomplete_journal(self):
        with (
            patch.object(transition, "copy_checked", side_effect=OSError("failed")),
            self.assertRaises(OSError),
        ):
            transition.stage(self.data, "failed")
        root = self.data / ".storm-maintenance/snd-data-transition/failed"
        self.assertEqual(json.loads((root / "stage.json").read_text())["status"], "COPYING")
        with self.assertRaises(ValueError):
            transition.stage(self.data, "failed")

    def test_missing_source_is_recorded_and_bad_request_rejected(self):
        source = self.data / "plugins/TheStorm/rwfbots/learning"
        (source / "data").unlink()
        source.rmdir()
        root = transition.stage(self.data, "missing")
        self.assertIsNone(json.loads((root / "stage.json").read_text())["sources"]["plugins/TheStorm/rwfbots/learning"])
        with self.assertRaises(ValueError):
            transition.stage(self.data, "../escape")
