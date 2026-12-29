import json
import random
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import bundle_history as history


class BundleHistoryTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.source = self.root / "mirror.git"
        self.work = self.root / "work"
        self.work.mkdir()
        self.store = self.root / "store"
        history.init_repository(self.source, "sha1")
        self.git("symbolic-ref", "HEAD", "refs/heads/main")
        self.git("config", "user.email", "fixture@example.invalid")
        self.git("config", "user.name", "Fixture")
        (self.work / "base.bytes").write_bytes(random.Random(123).randbytes(2 * 1024 * 1024))
        self.commit_synthetic("initial")

    def git(self, *arguments: str | Path) -> str:
        return history.git(self.source, *arguments).stdout.strip()

    def commit_synthetic(self, text: str) -> str:
        (self.work / "change.txt").write_text(text + "\n", encoding="utf-8")
        self.git(f"--work-tree={self.work}", "add", self.work)
        self.git(f"--work-tree={self.work}", "commit", "-qm", text)
        return self.git("rev-parse", "HEAD")

    def capture(self, parent: str | None = None) -> str:
        return history.capture(self.source, self.store, parent)

    def read_manifest(self, generation: str) -> history.Manifest:
        return json.loads((self.store / generation / "manifest.json").read_text(encoding="utf-8"))

    def assert_latest_restores(self, generation: str, name: str) -> Path:
        destination = self.root / name
        history.restore(self.store, generation, destination)
        self.assertEqual(history.snapshot_state(destination), history.snapshot_state(self.source))
        return destination

    def test_exact_ref_set_across_full_delta_and_deletion_only_generations(self) -> None:
        base_oid = self.git("rev-parse", "HEAD")
        self.git("branch", "removed")
        self.git("tag", "-a", "release", "-m", "Original tag")
        base = self.capture()
        new_oid = self.commit_synthetic("new commit")
        self.git("branch", "new")
        self.git("tag", "-fa", "release", "-m", "Updated tag")
        self.git("symbolic-ref", "refs/remotes/mirror/HEAD", "refs/heads/new")
        self.git("update-ref", "-d", "refs/heads/removed")
        delta = self.capture(base)
        self.assertEqual(self.read_manifest(delta)["parent"], base)
        self.assertIsNotNone(self.read_manifest(delta)["bundleSha256"])
        destination = self.assert_latest_restores(delta, "delta.git")
        self.assertEqual(history.git(destination, "show", "main:change.txt").stdout.strip(), "new commit")
        self.assertNotEqual(new_oid, base_oid)

        self.git("symbolic-ref", "--delete", "refs/remotes/mirror/HEAD")
        self.git("update-ref", "-d", "refs/heads/new")
        self.git("update-ref", "-d", "refs/tags/release")
        deletion = self.capture(delta)
        self.assertIsNone(self.read_manifest(deletion)["bundleSha256"])
        self.assert_latest_restores(deletion, "deletion.git")

        self.git("update-ref", "--no-deref", "HEAD", base_oid)
        detached = self.capture(deletion)
        self.assert_latest_restores(detached, "detached.git")
        older = self.root / "older.git"
        history.restore(self.store, base, older)
        self.assertEqual(history.git(older, "rev-parse", "refs/heads/removed").stdout.strip(), base_oid)

    def test_missing_parent_and_corrupted_bundle_cannot_publish_restore(self) -> None:
        base = self.capture()
        self.commit_synthetic("increment")
        delta = self.capture(base)
        destination = self.root / "recovered.git"
        parent = self.store / base
        disconnected = self.root / "parent-held-aside"
        parent.rename(disconnected)
        with self.assertRaisesRegex(ValueError, "Missing generation"):
            history.restore(self.store, delta, destination)
        self.assertFalse(destination.exists())

        disconnected.rename(parent)

        path = self.store / delta / "objects.bundle"
        with path.open("ab") as stream:
            stream.write(b"fixture corruption")
        with self.assertRaisesRegex(ValueError, "Missing or damaged Git bundle"):
            history.restore(self.store, delta, destination)
        self.assertFalse(destination.exists())

    def test_preserves_immediate_targets_of_chained_symbolic_refs(self) -> None:
        self.git("symbolic-ref", "refs/aliases/first", "refs/heads/main")
        self.git("symbolic-ref", "refs/aliases/second", "refs/aliases/first")
        generation = self.capture()
        destination = self.assert_latest_restores(generation, "aliases.git")
        immediate = history.git(destination, "symbolic-ref", "--no-recurse", "refs/aliases/second")
        self.assertEqual(immediate.stdout.strip(), "refs/aliases/first")

    def test_git_rejects_incremental_bundle_without_its_prerequisite(self) -> None:
        base = self.capture()
        self.commit_synthetic("depends on old commit")
        delta = self.capture(base)
        empty = self.root / "empty.git"
        history.init_repository(empty, "sha1")
        result = history.git(empty, "bundle", "verify", self.store / delta / "objects.bundle", check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("prerequisite", result.stderr)

    @unittest.skipUnless(shutil.which("zstd"), "Install zstd for the size comparison.")
    def test_seven_day_compressed_size_comparison(self) -> None:
        cascade_bytes = 0
        daily_full_bytes = 0
        parent: str | None = None

        def compressed_generation_bytes(generation: str) -> int:
            location = self.store / generation
            packed = subprocess.check_output(["zstd", "--quiet", "-3", "--stdout", location / "objects.bundle"])
            return len(packed) + (location / "manifest.json").stat().st_size

        for index in range(7):
            if index:
                self.commit_synthetic(f"day {index} changes only a small file")
            full = self.capture()
            delta = self.capture(parent) if parent else full
            parent = delta
            daily_full_bytes += compressed_generation_bytes(full)
            cascade_bytes += compressed_generation_bytes(delta)

        assert parent is not None
        self.assert_latest_restores(parent, "final.git")
        self.assertLess(cascade_bytes, daily_full_bytes)
        percent = 100 * (1 - cascade_bytes / daily_full_bytes)
        print(
            f"7 recovery points, including manifests: {daily_full_bytes:,} B daily full; "
            f"{cascade_bytes:,} B full plus deltas; {percent:.1f}% fewer stored bytes."
        )


if __name__ == "__main__":
    unittest.main()
