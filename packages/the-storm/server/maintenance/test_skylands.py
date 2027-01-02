import json
import os
import subprocess
import sys
import tempfile
import unittest
from collections.abc import Callable, Iterable, Mapping
from contextlib import AbstractContextManager, ExitStack
from pathlib import Path
from unittest import mock

from maintenance import files, skylands

SHIPPED = Path(__file__).resolve().parents[1] / "owned/plugins/TheStorm/skylands.json"
LAYERED = {"world": "skylands", "seed": 1731, "format": "layered-v1"}
ISLES = {"world": "skylands", "seed": 1731, "format": "isles-v1", "reset": 1}


class Killed(BaseException):
    """The container was killed. Not an Exception, so nothing may handle it."""


class SkylandsStartupTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.data = Path(directory.name)
        self.dimension = self.data / "world/dimensions/minecraft/skylands"
        self.marker = self.data / skylands.MARKER

    def test_fresh_world_records_identity_without_precreating_the_dimension(self):
        skylands.require_generation(self.data, SHIPPED)
        self.assertEqual(json.loads(self.marker.read_bytes()), skylands.identity(SHIPPED))
        self.assertFalse(self.dimension.exists())
        original = self.marker.read_bytes()
        self.dimension.mkdir(parents=True)
        skylands.require_generation(self.data, SHIPPED)
        self.assertEqual(self.marker.read_bytes(), original)

    def test_classic_world_is_refused_without_changing_existing_data(self):
        self.dimension.mkdir(parents=True)
        saved = self.dimension / "native-sentinel"
        saved.write_bytes(b"existing skylands")
        with self.assertRaisesRegex(ValueError, "finish offline replacement"):
            skylands.require_generation(self.data, SHIPPED)
        self.assertFalse(self.marker.exists())
        self.assertEqual(saved.read_bytes(), b"existing skylands")

    def test_corrupt_or_unknown_marker_is_refused(self):
        for value in (b"truncated", b"[]", b'{"world":"skylands","seed":1731.0,"format":"layered-v1"}'):
            with self.subTest(value=value):
                self.marker.write_bytes(value)
                with self.assertRaises(ValueError):
                    skylands.require_generation(self.data, SHIPPED)
                self.assertEqual(self.marker.read_bytes(), value)

    def test_legacy_world_or_linked_paths_are_refused(self):
        legacy = self.data / "skylands"
        legacy.mkdir()
        with self.assertRaisesRegex(ValueError, "Legacy Skylands"):
            skylands.require_generation(self.data, SHIPPED)
        legacy.rmdir()
        for path in (self.data / "world", self.marker):
            with self.subTest(path=path):
                path.symlink_to(self.data / "absent")
                with self.assertRaisesRegex(ValueError, "regular"):
                    skylands.require_generation(self.data, SHIPPED)
                path.unlink()

    def test_invalid_boot_identity_cannot_create_a_marker(self):
        config = self.data / "invalid.json"
        for change in (
            {"seed": True},
            {"seed": 2**63},
            {"world": "../skylands"},
            {"format": "classic"},
            {"format": ["isles-v1"]},
            {"extra": 1},
            {"reset": 0},
            {"reset": -1},
            {"reset": 1.0},
            {"reset": True},
            {"format": "layered-v1", "reset": 1},
        ):
            with self.subTest(change=change):
                config.write_text(json.dumps(ISLES | change))
                with self.assertRaisesRegex(ValueError, "Skylands requires"):
                    skylands.require_generation(self.data, config)
                self.assertFalse(self.marker.exists())


class SkylandsReplacementTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.data = Path(directory.name) / "data"
        self.data.mkdir()
        self.config = Path(directory.name) / "skylands.json"
        self.dimension = self.data / "world/dimensions/minecraft/skylands"
        self.map = self.data / "livemap/web/maps/skylands"
        self.marker = self.data / skylands.MARKER
        self.intent = self.data / skylands.INTENT
        self.live(LAYERED, b"old")

    def live(self, identity: Mapping[str, object], content: bytes):
        """What a running server leaves behind for `identity`."""
        for path in (self.dimension / "region/r.0.0.mca", self.map / "tiles/0/x0z0.prbm.gz"):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(content)
        self.marker.write_text(json.dumps(identity))

    def start(self, identity: Mapping[str, object]):
        self.config.write_text(json.dumps(identity))
        skylands.require_generation(self.data, self.config)

    def retired(self, name: str):
        world = self.data / ".storm-maintenance/skylands-retired" / name / "region/r.0.0.mca"
        pictures = self.data / "livemap/skylands-retired" / name / "tiles/0/x0z0.prbm.gz"
        return world.read_bytes(), pictures.read_bytes()

    def assert_replaced(self, identity: Mapping[str, object], name: str, content: bytes):
        self.assertEqual(json.loads(self.marker.read_bytes()), identity)
        self.assertFalse(self.intent.exists())
        self.assertFalse(self.dimension.exists())
        self.assertFalse(self.map.exists())
        self.assertEqual(self.retired(name), (content, content))

    def snapshot(self):
        return {str(path.relative_to(self.data)): path.is_file() and path.read_bytes() for path in self.data.rglob("*")}

    def test_the_new_format_moves_the_old_world_and_its_map_aside(self):
        self.start(ISLES)
        self.assert_replaced(ISLES, "layered-v1-0", b"old")

    def test_restarts_keep_both_worlds_and_a_reset_retires_the_next_one(self):
        self.start(ISLES)
        self.live(ISLES, b"first")
        before = self.snapshot()
        self.start(ISLES)
        self.start(ISLES)
        self.assertEqual(self.snapshot(), before)
        self.start(ISLES | {"reset": 2, "seed": 9})
        self.assert_replaced(ISLES | {"reset": 2, "seed": 9}, "isles-v1-1", b"first")
        self.assertEqual(self.retired("layered-v1-0"), (b"old", b"old"))

    def test_a_world_that_was_never_generated_or_drawn_has_nothing_to_move(self):
        self.start(ISLES)
        self.start(ISLES | {"reset": 2})
        self.assertEqual(json.loads(self.marker.read_bytes())["reset"], 2)
        self.assertEqual(self.retired("layered-v1-0"), (b"old", b"old"))
        self.assertFalse((self.data / ".storm-maintenance/skylands-retired/isles-v1-1").exists())

    def test_an_unchanged_layered_world_is_left_exactly_as_it_was(self):
        before = self.snapshot()
        self.start(LAYERED | {"reset": 0})
        self.assertEqual(self.snapshot(), before)

    def test_every_other_change_is_refused_without_touching_anything(self):
        newer = ISLES | {"reset": 2}
        for recorded, declared in (
            (LAYERED, LAYERED | {"seed": 5, "reset": 0}),
            (LAYERED, ISLES | {"world": "other"}),
            (newer, ISLES),
            (newer, newer | {"seed": 5}),
            (newer, LAYERED | {"reset": 0}),
        ):
            with self.subTest(recorded=recorded, declared=declared):
                self.marker.write_text(json.dumps(recorded))
                before = self.snapshot()
                with self.assertRaisesRegex(ValueError, "not an allowed"):
                    self.start(declared)
                self.assertEqual(self.snapshot(), before)

    def test_a_taken_target_is_refused_before_anything_moves(self):
        for target in (".storm-maintenance/skylands-retired", "livemap/skylands-retired"):
            with self.subTest(target=target):
                taken = self.data / target / "layered-v1-0"
                taken.mkdir(parents=True)
                before = self.snapshot()
                with self.assertRaisesRegex(ValueError, "already taken"):
                    self.start(ISLES)
                self.assertEqual(self.snapshot(), before)
                taken.rmdir()

    def test_links_are_refused(self):
        elsewhere = self.data.parent / "elsewhere"
        elsewhere.mkdir()
        for name in (".storm-maintenance", "livemap/skylands-retired", "livemap/web/maps/skylands"):
            with self.subTest(name=name):
                path = self.data / name
                kept = path.with_name("kept")
                if path.exists():
                    path.rename(kept)
                path.symlink_to(elsewhere)
                with self.assertRaisesRegex(ValueError, "regular"):
                    self.start(ISLES)
                path.unlink()
                if kept.exists():
                    kept.rename(path)
                self.assertTrue(self.dimension.exists())
                self.assertEqual(json.loads(self.marker.read_bytes()), LAYERED)

    def steps(self, kill_at: int):
        """Kills the process just before its `kill_at`th change to the disk, or just after it."""
        count = 0
        real: dict[str, Callable[..., object]] = {
            "save": files.save,
            "rename": Path.rename,
            "unlink": Path.unlink,
            "mkdir": Path.mkdir,
        }

        def counted(name: str):
            def step(*arguments: object, **options: object):
                nonlocal count
                count += 1
                if count == kill_at:
                    raise Killed
                real[name](*arguments, **options)
                count += 1
                if count == kill_at:
                    raise Killed

            return step

        patches = [mock.patch.object(files, "save", counted("save"))]
        patches += [mock.patch.object(Path, name, counted(name)) for name in ("rename", "unlink", "mkdir")]
        return patches

    def test_a_start_killed_at_any_step_finishes_on_the_next_one(self):
        kills = 0
        for kill_at in range(1, 100):
            with self.subTest(kill_at=kill_at):
                self.setUp()
                self.config.write_text(json.dumps(ISLES))
                killed = False
                with self.enter_all(self.steps(kill_at)):
                    try:
                        skylands.require_generation(self.data, self.config)
                    except Killed:
                        killed = True
                skylands.require_generation(self.data, self.config)
                self.assert_replaced(ISLES, "layered-v1-0", b"old")
                if not killed:
                    break
                kills += 1
        self.assertGreaterEqual(kills, 12)

    def enter_all(self, patches: Iterable[AbstractContextManager[object]]):
        stack = ExitStack()
        for patch in patches:
            stack.enter_context(patch)
        return stack

    def test_a_later_reset_first_finishes_the_interrupted_replacement(self):
        with self.enter_all(self.steps(4)), self.assertRaises(Killed):
            self.start(ISLES)
        self.assertTrue(self.intent.exists())
        self.start(ISLES | {"reset": 2})
        self.assert_replaced(ISLES | {"reset": 2}, "layered-v1-0", b"old")

    def test_a_plan_that_was_tampered_with_moves_nothing(self):
        skylands.plan(self.data, skylands.checked(LAYERED), ISLES)
        plan = json.loads(self.intent.read_bytes())
        for change in (
            {"moves": [["world", ".storm-maintenance/skylands-retired/layered-v1-0"]]},
            {"to": plan["from"]},
            {"schemaVersion": 2},
        ):
            with self.subTest(change=change):
                self.intent.write_text(json.dumps(plan | change))
                with self.assertRaisesRegex(ValueError, "Unknown Skylands replacement plan"):
                    self.start(ISLES)
                self.assertTrue(self.dimension.exists())

    def test_the_image_command_swaps_once_and_restarts_twice(self):
        """A rehearsal through the command the entrypoint runs, in the image's file layout."""
        image = self.data.parent / "image"
        (image / "maintenance").mkdir(parents=True)
        source = Path(skylands.__file__).parent
        for name, target in (
            ("skylands.py", "skylands-startup.py"),
            ("skylands.py", "maintenance/skylands.py"),
            ("files.py", "maintenance/files.py"),
        ):
            (image / target).write_bytes((source / name).read_bytes())
        self.config.write_text(json.dumps(ISLES))
        command = [sys.executable, str(image / "skylands-startup.py"), "--data", str(self.data)]

        def boot():
            return subprocess.run(
                [*command, "--config", str(self.config)],
                check=True,
                capture_output=True,
                text=True,
                env={"PATH": os.environ["PATH"]},
            ).stdout

        self.assertIn("replaced layered-v1-0 with isles-v1-1", boot())
        self.assert_replaced(ISLES, "layered-v1-0", b"old")
        self.live(ISLES, b"new")
        before = self.snapshot()
        self.assertEqual(boot(), "")
        self.assertEqual(boot(), "")
        self.assertEqual(self.snapshot(), before)


if __name__ == "__main__":
    unittest.main()
