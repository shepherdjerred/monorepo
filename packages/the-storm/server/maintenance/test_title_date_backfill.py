import gzip
import json
import sqlite3
import struct
import tempfile
import unittest
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path

from maintenance.title_date_backfill import DATABASE, load_manifest, patch_database, repair_candidates
from maintenance.title_date_evidence import milliseconds, paper_logs

ALICE = "00000000-0000-0000-0000-000000000001"
BOB = "00000000-0000-0000-0000-000000000002"
JOINED_AT = milliseconds(datetime(2026, 12, 10, 10, tzinfo=UTC))
OBSERVED_AT = milliseconds(datetime(2026, 12, 11, 10, tzinfo=UTC))
SCHEMA = """
CREATE TABLE titles_unlocks(
    player_id TEXT NOT NULL, title_id TEXT NOT NULL,
    unlocked_at INTEGER NOT NULL, backfilled BOOLEAN NOT NULL,
    PRIMARY KEY(player_id, title_id)
);
CREATE TABLE core_account_epoch(player TEXT PRIMARY KEY, generation INTEGER NOT NULL);
"""


class TitleDateBackfillTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.database = self.root / DATABASE
        self.database.parent.mkdir(parents=True)
        with closing(sqlite3.connect(self.database)) as db, db:
            db.executescript(SCHEMA)
            db.executemany(
                "INSERT INTO titles_unlocks VALUES (?, ?, ?, ?)",
                [
                    (ALICE, "newcomer", OBSERVED_AT, 1),
                    (BOB, "newcomer", OBSERVED_AT, 1),
                    (ALICE, "traveler", OBSERVED_AT, 0),
                ],
            )
        self.save_player(ALICE, JOINED_AT)
        self.save_player(BOB, JOINED_AT)

    def save_player(self, player: str, first_played: int) -> None:
        root = self.root / "world/players/data"
        root.mkdir(parents=True, exist_ok=True)
        timestamp = struct.pack(">q", first_played)
        nbt = b"\x0a\x00\x00\x0a\x00\x06bukkit\x04\x00\x0bfirstPlayed" + timestamp + b"\x00\x00"
        (root / (player + ".dat")).write_bytes(gzip.compress(nbt))

    def states(self):
        with closing(sqlite3.connect(self.database)) as db:
            return db.execute("SELECT * FROM titles_unlocks ORDER BY player_id, title_id").fetchall()

    def test_apply_replay_and_rollback_preserve_known_rows(self):
        starting = self.states()
        manifest, summary = repair_candidates(self.root)
        repairs = load_manifest(manifest)
        self.assertEqual(summary["proposed"], {"newcomer": 2})
        self.assertEqual(patch_database(self.database, repairs), 2)
        self.assertEqual(
            self.states(),
            [
                (ALICE, "newcomer", JOINED_AT, 0),
                (ALICE, "traveler", OBSERVED_AT, 0),
                (BOB, "newcomer", JOINED_AT, 0),
            ],
        )
        self.assertEqual(patch_database(self.database, repairs), 0)
        self.assertEqual(patch_database(self.database, repairs, rollback=True), 2)
        self.assertEqual(self.states(), starting)
        self.assertEqual(patch_database(self.database, repairs, rollback=True), 0)

    def test_account_reset_aborts_even_an_earlier_matching_update(self):
        repairs = load_manifest(repair_candidates(self.root)[0])
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("INSERT INTO core_account_epoch VALUES (?, 1)", (BOB,))
        starting = self.states()
        with self.assertRaisesRegex(ValueError, "generation changed"):
            patch_database(self.database, repairs)
        self.assertEqual(self.states(), starting)
        self.assertEqual(
            repair_candidates(self.root)[1]["unresolved"],
            {
                "no current account generation evidence": 1,
            },
        )

    def test_advancement_threshold_requires_audited_history_and_correct_criteria(self):
        definitions = self.root / "definitions"
        resource = definitions / "data/minecraft/advancement/story"
        resource.mkdir(parents=True)
        saved = {}
        for index in range(10):
            (resource / f"a{index}.json").write_text(
                json.dumps(
                    {
                        "criteria": {"one": {}, "alternate": {}, "two": {}},
                        "requirements": [["one", "alternate"], ["two"]],
                    }
                ),
                encoding="utf-8",
            )
            saved[f"minecraft:story/a{index}"] = {
                "criteria": {
                    "one": "2026-12-10 11:00:00 +0000",
                    "two": f"2026-12-10 12:00:{index:02d} +0000",
                    "alternate": "2026-12-10 13:00:00 +0000",
                },
                "done": True,
            }
        # Recipes never contribute to the committed title threshold.
        saved["minecraft:recipes/crafting/test"] = {"done": True}
        advances = self.root / "world/players/advancements"
        advances.mkdir()
        (advances / (ALICE + ".json")).write_text(json.dumps(saved), encoding="utf-8")
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("INSERT INTO titles_unlocks VALUES (?, 'trailblazer', ?, 1)", (ALICE, OBSERVED_AT))
        manifest, _ = repair_candidates(self.root, definitions)
        self.assertNotIn("trailblazer", {repair.title_id for repair in load_manifest(manifest)})
        evidence = self.root / "reviewed.json"
        evidence.write_text(
            json.dumps(
                [
                    {
                        "kind": "advancement_history",
                        "player_id": ALICE,
                        "generation": 0,
                        "started_at": JOINED_AT,
                        "reference": "fixture: retained account history and matching definitions",
                    }
                ]
            ),
            encoding="utf-8",
        )
        manifest, _ = repair_candidates(self.root, definitions, evidence)
        repaired = next(row for row in load_manifest(manifest) if row.title_id == "trailblazer")
        self.assertEqual(repaired.earned_at, milliseconds(datetime(2026, 12, 10, 12, 0, 9, tzinfo=UTC)))
        self.assertIn("minecraft:story/a9", repaired.evidence[0].reference)

    def test_log_first_join_requires_own_recent_auth_and_unambiguous_identity(self):
        logs = self.root / "logs"
        logs.mkdir()
        first = logs / "2026-12-10-1.log"
        first.write_text(
            f"[10:00:00] [User Authenticator #1/INFO]: UUID of player Alice is {ALICE}\n"
            "[10:00:01] [Server thread/INFO]: Alice joined for the first time!\n"
            f"[10:00:01] [User Authenticator #1/INFO]: UUID of player Bob is {BOB}\n"
            "[10:00:01] [Server thread/INFO]: Bob joined the game\n",
            encoding="utf-8",
        )
        self.assertEqual(set(paper_logs(logs).first_joins), {ALICE})
        (logs / "2026-12-10-2.log").write_text(
            f"[12:00:00] [User Authenticator #1/INFO]: UUID of player Alice is {BOB}\n",
            encoding="utf-8",
        )
        self.assertEqual(paper_logs(logs).first_joins, {})

    def test_first_threshold_day_requires_the_saved_join_day(self):
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("INSERT INTO titles_unlocks VALUES (?, 'trailblazer', ?, 1)", (ALICE, OBSERVED_AT))
        evidence = self.root / "reviewed.json"
        claim = {
            "kind": "first_threshold_day",
            "player_id": ALICE,
            "title_id": "trailblazer",
            "generation": 0,
            "earned_at": JOINED_AT + 60_000,
            "reference": "fixture: ten distinct registered advancements completed on the first day",
        }
        evidence.write_text(json.dumps([claim]), encoding="utf-8")
        manifest, _ = repair_candidates(self.root, reviewed_evidence=evidence)
        self.assertIn("trailblazer", {repair.title_id for repair in load_manifest(manifest)})

        claim["earned_at"] = OBSERVED_AT
        evidence.write_text(json.dumps([claim]), encoding="utf-8")
        manifest, summary = repair_candidates(self.root, reviewed_evidence=evidence)
        self.assertNotIn("trailblazer", {repair.title_id for repair in load_manifest(manifest)})
        self.assertEqual(summary["unresolved"], {"threshold evidence does not match the first join day": 1})
