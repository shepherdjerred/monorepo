import gzip
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from maintenance import files, snd_world_transition


class SndWorldTransitionTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.data = Path(self.temporary.name).resolve()
        world = self.data / "world"
        world.mkdir()
        (world / "level.dat").write_bytes(b"parent metadata")
        registry = self.data / "plugins/Multiverse-Core/worlds.yml"
        registry.parent.mkdir(parents=True)
        registry.write_text("minecraft:rwf:\n  auto-load: true\n", encoding="utf-8")
        self.dimensions = world / "dimensions/minecraft"
        for name in ("rwf", "rwf_lobby"):
            dimension = self.dimensions / name
            (dimension / "data/minecraft").mkdir(parents=True)
            (dimension / "data/minecraft/world_gen_settings.dat").write_bytes(b"native settings")
            (dimension / "region").mkdir()
            (dimension / "region/r.0.0.mca").write_bytes(name.encode())
            (dimension / "session.lock").touch()

    def test_stage_preserves_originals_and_records_verified_copies(self):
        before = files.files(self.data / "world")
        registry = (self.data / "plugins/Multiverse-Core/worlds.yml").read_bytes()
        root = snd_world_transition.stage(self.data, "trial-1")
        receipt = json.loads((root / "stage.json").read_text(encoding="utf-8"))
        self.assertEqual(receipt["status"], "STAGED_ONLY")
        self.assertFalse(receipt["playerDataPresent"])
        self.assertFalse(receipt["playerNbtInventoryComplete"])
        self.assertEqual(receipt["worlds"], {"rwf": "snd", "rwf_lobby": "snd_lobby"})
        self.assertEqual(receipt["files"], files.files(root / "evidence"))
        self.assertEqual(files.files(self.data / "world"), before)
        self.assertEqual((self.data / "plugins/Multiverse-Core/worlds.yml").read_bytes(), registry)
        self.assertFalse((self.dimensions / "snd").exists())
        self.assertFalse((self.dimensions / "snd_lobby").exists())
        for old, new in snd_world_transition.DIMENSIONS.items():
            self.assertEqual(files.files(self.dimensions / old), files.files(root / "evidence" / new))
        with self.assertRaisesRegex(ValueError, "workspace already exists"):
            snd_world_transition.stage(self.data, "trial-1")

    def test_refuses_target_collision_before_copy(self):
        (self.dimensions / "snd").mkdir()
        with self.assertRaisesRegex(ValueError, "Target world snd already exists"):
            snd_world_transition.stage(self.data, "collision")
        self.assertFalse((self.data / files.WORKSPACE).exists())

    def test_refuses_missing_native_metadata_and_registry(self):
        settings = self.dimensions / "rwf_lobby/data/minecraft/world_gen_settings.dat"
        settings.unlink()
        with self.assertRaisesRegex(ValueError, "lacks native world-gen settings"):
            snd_world_transition.stage(self.data, "missing-settings")
        (self.data / "plugins/Multiverse-Core/worlds.yml").unlink()
        with self.assertRaisesRegex(ValueError, "Missing Multiverse"):
            snd_world_transition.stage(self.data, "missing-registry")

    def test_refuses_symlinks_and_invalid_request(self):
        (self.dimensions / "snd").symlink_to(self.dimensions / "rwf")
        with self.assertRaisesRegex(ValueError, "links"):
            snd_world_transition.stage(self.data, "linked")
        with self.assertRaisesRegex(ValueError, "Invalid transition request"):
            snd_world_transition.stage(self.data, "../escape")

    def test_failure_leaves_originals_intact_and_prevents_overwrite(self):
        before = files.files(self.data / "world")
        with (
            patch.object(snd_world_transition, "copy_checked", side_effect=OSError("copy failed")),
            self.assertRaisesRegex(OSError, "copy failed"),
        ):
            snd_world_transition.stage(self.data, "failed-copy")
        self.assertEqual(files.files(self.data / "world"), before)
        self.assertTrue((self.data / files.WORKSPACE / "snd-world-transition/failed-copy").is_dir())
        with self.assertRaisesRegex(ValueError, "workspace already exists"):
            snd_world_transition.stage(self.data, "failed-copy")

    @unittest.skipIf(os.name == "nt", "POSIX fcntl file locking is unavailable on Windows")
    def test_refuses_world_with_held_lock(self):
        lock = self.dimensions / "rwf/session.lock"
        script = (
            "import fcntl,sys; f=open(sys.argv[1],'r+b'); fcntl.lockf(f,fcntl.LOCK_EX);"
            "print('locked',flush=True); sys.stdin.read()"
        )
        process = subprocess.Popen(
            [sys.executable, "-c", script, str(lock)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
        )
        try:
            if process.stdout is None:
                raise RuntimeError("Lock fixture did not start")
            self.assertEqual(process.stdout.readline().strip(), "locked")
            with self.assertRaisesRegex(ValueError, "Paper still holds"):
                snd_world_transition.stage(self.data, "locked")
        finally:
            process.communicate(timeout=10)
        self.assertFalse((self.data / files.WORKSPACE).exists())

    def test_inventories_player_nbt_without_changing_originals(self):
        players = self.data / "world/players/data"
        players.mkdir(parents=True)
        name = "12345678-1234-1234-1234-123456789abc.dat"
        # Root compound, string Dimension, nested list of two string values.
        payload = (
            b"\x0a\x00\x00\x08\x00\x09Dimension\x00\x0dminecraft:rwf"
            b"\x09\x00\x04more\x08\x00\x00\x00\x02\x00\x09rwf_lobby"
            b"\x00\x05other\x00"
        )
        (players / name).write_bytes(gzip.compress(payload))
        other = "87654321-4321-4321-4321-cba987654321.dat_old"
        (players / other).write_bytes(gzip.compress(b"\x0a\x00\x00\x00"))
        before = files.files(self.data / "world")
        root = snd_world_transition.stage(self.data, "players")
        receipt = json.loads((root / "stage.json").read_text(encoding="utf-8"))
        self.assertTrue(receipt["playerDataPresent"])
        self.assertEqual(receipt["playerNbtExactStringReferences"][other], [])
        self.assertEqual(
            receipt["playerNbtExactStringReferences"][name],
            [
                {"path": ["44696d656e73696f6e"], "value": "minecraft:rwf"},
                {"path": ["6d6f7265", 0], "value": "rwf_lobby"},
            ],
        )
        self.assertEqual(files.files(players), files.files(root / "evidence/player-data"))
        self.assertEqual(before, files.files(self.data / "world"))

    def test_inventory_absence_and_fail_closed(self):
        root = snd_world_transition.stage(self.data, "no-players")
        receipt = json.loads((root / "stage.json").read_text(encoding="utf-8"))
        self.assertFalse(receipt["playerDataPresent"])
        self.assertEqual(receipt["playerNbtExactStringReferences"], {})
        players = self.data / "world/players/data"
        players.mkdir(parents=True)
        player = players / "12345678-1234-1234-1234-123456789abc.dat"
        player.write_bytes(gzip.compress(b"\x0a\x00\x00\x08"))
        with self.assertRaisesRegex(ValueError, "truncated"):
            snd_world_transition.stage(self.data, "malformed-player")
        player.unlink()
        player.symlink_to(self.data / "world/level.dat")
        with self.assertRaisesRegex(ValueError, "links"):
            snd_world_transition.stage(self.data, "linked-player")
        player.unlink()
        (players / "unexpected").write_bytes(b"x")
        with self.assertRaisesRegex(ValueError, "Unrecognized player"):
            snd_world_transition.stage(self.data, "unknown-player")

    def test_known_unverified_backups_are_preserved_and_mark_inventory_incomplete(self):
        players = self.data / "world/players/data"
        players.mkdir(parents=True)
        player = "12345678-1234-1234-1234-123456789abc"
        names = [
            player + ".dat_old.walkthrough-20261018T0415Z",
            player + ".dat.walkthrough-20261018T0415Z",
            player + ".pre-starter-20261210.dat.bak",
        ]
        for name in names:
            (players / name).write_bytes(b"unverified format " + name.encode())
        before = files.files(players)
        root = snd_world_transition.stage(self.data, "backups")
        receipt = json.loads((root / "stage.json").read_text(encoding="utf-8"))
        self.assertFalse(receipt["playerNbtInventoryComplete"])
        self.assertEqual(receipt["unparsedPlayerDataFiles"], sorted(names))
        self.assertEqual(receipt["playerNbtExactStringReferences"], {})
        self.assertEqual(files.files(players), before)
        self.assertEqual(files.files(root / "evidence/player-data"), before)

    def test_candidates_rewrite_only_known_fields_and_preserve_original(self):
        players = self.data / "world/players/data"
        players.mkdir(parents=True)
        name = "12345678-1234-1234-1234-123456789abc.dat"
        payload = (
            b"\x0a\x00\x00\x08\x00\x09Dimension\x00\x0dminecraft:rwf"
            b"\x0a\x00\x11LastDeathLocation\x08\x00\x09dimension\x00\x09rwf_lobby\x00"
            b"\x08\x00\x05other\x00\x04keep\x00"
        )
        original = gzip.compress(payload)
        (players / name).write_bytes(original)
        root = snd_world_transition.stage(self.data, "candidate")
        candidate_dir = snd_world_transition.generate_candidates(self.data, "candidate")
        transformed = gzip.decompress((candidate_dir / name).read_bytes())
        expected = payload.replace(b"\x00\x0dminecraft:rwf", b"\x00\x0dminecraft:snd")
        expected = expected.replace(b"\x00\x09rwf_lobby", b"\x00\x09snd_lobby")
        self.assertEqual(transformed, expected)
        self.assertEqual((players / name).read_bytes(), original)
        self.assertEqual((root / "evidence/player-data" / name).read_bytes(), original)
        self.assertEqual(json.loads((root / "candidates.json").read_text())["status"], "REVIEW_ONLY")

    def test_candidates_fail_closed_on_unknown_reference_and_changed_source(self):
        players = self.data / "world/players/data"
        players.mkdir(parents=True)
        name = "12345678-1234-1234-1234-123456789abc.dat"
        path = players / name
        original = gzip.compress(b"\x0a\x00\x00\x08\x00\x05other\x00\x03rwf\x00")
        path.write_bytes(original)
        root = snd_world_transition.stage(self.data, "unknown-ref")
        with self.assertRaisesRegex(ValueError, "unknown NBT path"):
            snd_world_transition.generate_candidates(self.data, "unknown-ref")
        self.assertEqual(path.read_bytes(), original)
        self.assertFalse((root / "candidates.json").exists())
        snd_world_transition.stage(self.data, "changed")
        path.write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "changed since staging"):
            snd_world_transition.generate_candidates(self.data, "changed")


if __name__ == "__main__":
    unittest.main()
