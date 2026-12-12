import hashlib
import sqlite3
import tempfile
import unittest
import uuid
import zipfile
from contextlib import closing
from pathlib import Path

from maintenance import economy_rebalance as rebalance
from maintenance.files import DATABASE


class EconomyRebalanceTest(unittest.TestCase):
    def setUp(self):
        scratch = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(scratch).resolve()
        self.data = self.root / "data"
        (self.data / "world").mkdir(parents=True)
        (self.data / "world/level.dat").touch()
        (self.data / "world/session.lock").touch()
        self.candidate = self.root / "TheStorm.jar"
        self.image = "the-storm-server@sha256:" + "a" * 64
        self.plan = self.root / "plan.json"
        self.database = self.data / DATABASE
        self.database.parent.mkdir(parents=True)
        migrations = Path(__file__).parents[2] / "plugin/modules/economy/src/main/resources/db/migration/economy"
        with zipfile.ZipFile(self.candidate, "w") as jar:
            jar.write(migrations / "V5__crystal_rebalance_receipt.sql", rebalance.RECEIPT_MIGRATION)
        with closing(sqlite3.connect(self.database)) as db:
            db.execute("PRAGMA journal_mode=WAL")
            for migration in sorted(migrations.glob("V[1-4]__*.sql")):
                db.executescript(migration.read_text())
            db.executescript("""
                INSERT INTO economy_account (kind,id,currency,balance) VALUES
                    ('player','a','crystals',113),('player','a','rwf_credits',7),('town','b','crystals',75);
                CREATE TABLE shops_shop (owner_kind TEXT, buy_price BIGINT, sell_price BIGINT);
                INSERT INTO shops_shop VALUES ('player',75,2),('town',NULL,7),('admin',75,2);
                CREATE TABLE quests_board (reward BIGINT);
                INSERT INTO quests_board VALUES (0),(75);
                CREATE TABLE seasonal_reward_claims (event_id TEXT, year INTEGER, player_id TEXT,
                    reward_key TEXT, rewards TEXT, delivered_at BIGINT);
                INSERT INTO seasonal_reward_claims VALUES
                    ('winter',2026,'a','finds','crystals:75;item:BREAD:2;crystals:15',NULL);
                CREATE TABLE essentials_teleport_attempts (cost BIGINT);
            """)
            key = uuid.UUID(bytes=hashlib.md5(b"seasonal:winter:2026:a:finds:0", usedforsecurity=False).digest(), version=3)
            with db:
                db.execute("""INSERT INTO economy_ledger
                    (from_kind,from_id,to_kind,to_id,currency,amount,reason,at,idempotency_key)
                    VALUES ('server','server','player','a','crystals',75,'seasonal winter finds',1,?)""",
                    (str(key),))

    def rows(self, sql):
        with closing(sqlite3.connect(self.database)) as db:
            return db.execute(sql).fetchall()

    def test_applies_once_and_keeps_already_paid_seasonal_amount_for_retry(self):
        with self.assertRaisesRegex(ValueError, "stopped-save crystal conversion"):
            rebalance.require_prepared_save(self.data)
        rebalance.run(self.data, self.candidate, self.image, self.plan, False)
        self.assertEqual(self.rows("SELECT balance FROM economy_account ORDER BY balance"), [(7,), (75,), (113,)])
        rebalance.run(self.data, self.candidate, self.image, self.plan, True)
        rebalance.run(self.data, self.candidate, self.image, self.plan, True)
        rebalance.require_prepared_save(self.data)
        self.assertEqual(self.rows("SELECT balance FROM economy_account ORDER BY balance"), [(7,), (30,), (45,)])
        self.assertEqual(self.rows("SELECT buy_price,sell_price FROM shops_shop"), [(30,1), (None,3), (75,2)])
        self.assertEqual(self.rows("SELECT reward FROM quests_board"), [(0,), (30,)])
        self.assertEqual(self.rows("SELECT rewards FROM seasonal_reward_claims"), [("crystals:75;item:BREAD:2;crystals:6",)])
        self.assertEqual(self.rows("SELECT amount FROM economy_ledger ORDER BY id"), [(75,), (68,), (45,)])
        with closing(sqlite3.connect(self.plan.with_suffix(".before.sqlite3"))) as before:
            balance = before.execute("SELECT balance FROM economy_account WHERE id='a' AND currency='crystals'").fetchone()
            self.assertEqual(balance, (113,))

    def test_refuses_changed_save_and_unsettled_charges(self):
        rebalance.run(self.data, self.candidate, self.image, self.plan, False)
        with closing(sqlite3.connect(self.database)) as db:
            with db:
                db.execute("INSERT INTO essentials_teleport_attempts VALUES (25)")
        with self.assertRaisesRegex(ValueError, "outstanding work"):
            rebalance.run(self.data, self.candidate, self.image, self.plan, True)
        with closing(sqlite3.connect(self.database)) as db:
            with db:
                db.execute("DELETE FROM essentials_teleport_attempts")
                db.execute("UPDATE quests_board SET reward=100 WHERE reward=75")
        with self.assertRaisesRegex(ValueError, "Stopped save or candidate"):
            rebalance.run(self.data, self.candidate, self.image, self.plan, True)
