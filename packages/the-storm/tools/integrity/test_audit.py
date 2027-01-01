"""Run from this directory with uv run --with nbtlib python -m unittest test_audit."""

import sqlite3
import tempfile
import unittest
from contextlib import closing
from itertools import permutations
from pathlib import Path

import nbtlib as nbt
from audit import audit


class IntegrityTest(unittest.TestCase):
    def test_every_migration_order_preserves_conflicts_and_excludes_retired_bodies(self) -> None:
        modules = Path(__file__).resolve().parents[2] / "plugin/modules"
        migrations = sorted(modules.glob("*/src/main/resources/db/migration/*/*__survival_state.sql"))
        self.assertEqual(len(migrations), 3)
        for order in permutations(migrations):
            with self.subTest(order=order), closing(sqlite3.connect(":memory:")) as db:
                db.executescript("""
                    CREATE TABLE arena_snapshots(player, restored_at);
                    CREATE TABLE snd_snapshots(player, restored_at);
                    CREATE TABLE creative_bodies(player, role);
                    INSERT INTO arena_snapshots VALUES ('both', NULL), ('done', 123);
                    INSERT INTO snd_snapshots VALUES ('both', NULL), ('rwf', NULL);
                    INSERT INTO creative_bodies VALUES ('visit', 'survival'), ('done', 'creative');
                """)
                for path in order:
                    db.executescript(path.read_text())
                self.assertEqual(
                    dict(db.execute("SELECT player, mode FROM storm_snapshot_owner")),
                    {"both": "conflict", "rwf": "snd", "visit": "creative"},
                )
                with self.assertRaises(sqlite3.IntegrityError):
                    db.execute("INSERT INTO storm_snapshot_owner VALUES ('rwf', 'arena')")

    def test_missing_or_orphaned_owner_with_no_false_alarm_on_a_valid_reservation(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "backup.db"
            with closing(sqlite3.connect(path)) as db:
                db.executescript("""
                    CREATE TABLE snd_snapshots(player, taken_at, restored_at);
                    INSERT INTO snd_snapshots VALUES ('valid', 1, NULL), ('missing', 1, NULL);
                    CREATE TABLE storm_snapshot_owner(player, mode);
                    INSERT INTO storm_snapshot_owner VALUES ('valid', 'snd'), ('orphan', 'arena');
                """)
            findings = audit(path)["findings"]
            self.assertEqual([row["player"] for row in findings], ["missing", "orphan"])
            self.assertTrue(all(row["kind"] == "snapshot_owner_mismatch" for row in findings))

    def test_snapshot_conflict_paid_reward_and_held_receipt(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "the-storm.db"
            with closing(sqlite3.connect(path)) as db:
                db.executescript("""
                    CREATE TABLE arena_snapshots(player, taken_at, restored_at);
                    CREATE TABLE creative_bodies(player, taken_at, role);
                    INSERT INTO arena_snapshots VALUES ('alice', 1, NULL), ('bob', 2, 3);
                    INSERT INTO creative_bodies VALUES ('alice', 3, 'survival');
                    CREATE TABLE mail_batches(owner_id, token_id);
                    INSERT INTO mail_batches VALUES ('bob', 'batch');
                    CREATE TABLE economy_ledger(id, to_id, idempotency_key, amount, currency);
                    CREATE TABLE arena_crystal_rewards(id, player, paid, amount);
                    INSERT INTO arena_crystal_rewards VALUES ('prize', 'bob', 0, 50);
                    INSERT INTO economy_ledger VALUES (1, 'bob', 'prize', 50, 'crystals');
                    CREATE TABLE essentials_staff_audit(id, actor, targets);
                    INSERT INTO essentials_staff_audit VALUES (2, 'tester', 'bob');
                """)
            data = nbt.File(
                {
                    "BukkitValues": nbt.Compound({"thestorm:mail_delivery_receipt": nbt.String("batch")}),
                    "Inventory": nbt.List[nbt.Compound]([nbt.Compound({"thestorm:arena_item": nbt.Byte(1)})]),
                }
            )
            data.save(Path(folder) / "bob.dat", gzipped=True)
            original = {file: file.read_bytes() for file in Path(folder).iterdir()}
            report = audit(path, Path(folder))
            findings = {item["kind"]: item for item in report["findings"]}
            self.assertEqual(findings["conflicting_snapshots"]["player"], "alice")
            self.assertEqual(findings["temporary_state_without_snapshot"]["player"], "bob")
            self.assertEqual(
                findings["mail_batches"]["evidence"], {"token": "batch", "matched": True, "file_read": True}
            )
            self.assertEqual(findings["arena_payment_mismatch"].get("possible_staff_audit_ids"), [2])
            self.assertEqual(original, {file: file.read_bytes() for file in Path(folder).iterdir()})

    def test_refuses_outstanding_journal_and_missing_database(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "missing.db"
            with self.assertRaises(FileNotFoundError):
                audit(path)
            self.assertFalse(path.exists())
            path.touch()
            Path(str(path) + "-wal").write_bytes(b"uncheckpointed")
            with self.assertRaises(ValueError):
                audit(path)
