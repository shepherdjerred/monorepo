"""Plan or apply the one-time Storm crystal conversion on a stopped save."""

import argparse
import hashlib
import json
import os
import re
import sqlite3
import tempfile
import time
import uuid
import zipfile
from contextlib import closing
from pathlib import Path
from typing import TypedDict

from maintenance import files
from maintenance.files import regular_path

REASON = "economy:crystal-rebalance"
RECEIPT = "economy_rebalance_receipt"
RECEIPT_MIGRATION = "db/migration/economy/V5__crystal_rebalance_receipt.sql"
VOLUME_MARKER = ".the-storm-retired-worlds.json"
UNPREPARED = "Existing economy requires the stopped-save crystal conversion before starting this image"
IN_FLIGHT = {
    "arena_crystal_rewards": "paid = 0",
    "essentials_teleport_attempts": "1",
    "qol_rtp_attempt": "1",
    "shops_refund_failure": "amount > 0",
    "towns_pending_payout": "1",
    "towns_lease_payments": "state = 'PENDING'",
    "towns_plot_recoveries": "state IN ('SNAPSHOT', 'PLACING', 'ROLLING_BACK')",
    "quests_pending_world": "action_kind = 'crystals'",
    "rwf_match_player": "currency = 'crystals' AND payout_status IN ('PENDING', 'PAYING')",
}


class ConversionPlan(TypedDict):
    source_sha256: str
    candidate_sha256: str
    candidate_image: str
    accounts: dict[str, int]
    balance_before: int
    balance_after: int
    shops: int
    board_slots: int


def scale(amount: int) -> int:
    return (2 * amount + 2) // 5


def database_fingerprint(database: Path) -> str:
    wal = database.with_name(database.name + "-wal")
    regular_path(database)
    regular_path(wal)
    if not database.is_file():
        raise ValueError("The stopped Storm database is missing")
    # SQLite can leave an empty WAL or a header without any frames after a read.
    wal_hash = files.digest(wal) if wal.exists() and wal.stat().st_size > 32 else ""
    state = [files.digest(database), wal_hash]
    return hashlib.sha256(":".join(state).encode()).hexdigest()


def table_exists(db: sqlite3.Connection, table: str) -> bool:
    return db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone() is not None


def receipt(db: sqlite3.Connection):
    if not table_exists(db, RECEIPT):
        return None
    return db.execute(f"SELECT source_sha256, candidate_sha256, candidate_image FROM {RECEIPT} WHERE id=1").fetchone()


def require_idle(db: sqlite3.Connection) -> None:
    for table, predicate in IN_FLIGHT.items():
        if table_exists(db, table) and db.execute(f"SELECT 1 FROM {table} WHERE {predicate} LIMIT 1").fetchone():
            raise ValueError(f"Reconcile outstanding work in {table} before conversion")
    if table_exists(db, "skills_milestone_claim"):
        claims = db.execute("SELECT player_id,milestone_key FROM skills_milestone_claim WHERE claimed_at IS NULL")
        for player, key in claims:
            if has_transfer(db, f"skills:milestone:{player}:{key}"):
                raise ValueError("Reconcile already-paid skill gifts before conversion")


def prepared_save(data: Path) -> bool:
    database = data / files.DATABASE
    regular_path(database)
    if not database.exists():
        return True
    with closing(sqlite3.connect(f"{database.resolve().as_uri()}?mode=ro", uri=True)) as db:
        if not table_exists(db, "economy_account") or receipt(db) is not None:
            return True
        # A fresh server that already booted this image has run migration V5.
        if not table_exists(db, RECEIPT):
            return False
        migration = db.execute("SELECT 1 FROM flyway_economy_history WHERE version='5' AND success=1").fetchone()
        return migration is not None


def require_prepared_save(data: Path) -> None:
    """Existing ledgers need a receipt before the image changes its rates."""
    if not prepared_save(data):
        raise ValueError(UNPREPARED)


def request_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    value = dict(pairs)
    if len(value) != len(pairs):
        raise ValueError("Duplicate startup hold request field")
    return value


def require_startup_request(data: Path, request: Path) -> None:
    marker = data / VOLUME_MARKER
    try:
        regular_path(request)
        regular_path(marker)
        if not request.is_file():
            raise ValueError("Missing crystal startup hold request")
        value = json.loads(request.read_bytes(), object_pairs_hook=request_object)
        if (
            not isinstance(value, dict)
            or set(value) != {"operation", "volumeDigest"}
            or value["operation"] != "await-receipt"
            or not isinstance(value["volumeDigest"], str)
            or not re.fullmatch(r"[0-9a-f]{64}", value["volumeDigest"])
        ):
            raise ValueError("Invalid crystal startup hold request")
        if not marker.is_file() or files.digest(marker) != value["volumeDigest"]:
            raise ValueError("Crystal startup hold request does not match the volume marker")
    except (OSError, ValueError) as error:
        raise ValueError(f"{UNPREPARED}; {error}") from error


def await_prepared_save(data: Path, request: Path) -> None:
    """Hold Paper startup on the requested save until the operator commits conversion."""
    if prepared_save(data):
        return
    require_startup_request(data, request)
    print("[economy-rebalance] Waiting for the operator to commit the stopped-save conversion", flush=True)
    database = data / files.DATABASE
    while True:
        regular_path(database)
        with closing(sqlite3.connect(f"{database.resolve().as_uri()}?mode=ro", uri=True)) as db:
            if receipt(db) is not None:
                return
        time.sleep(1)


def crystal_accounts(db: sqlite3.Connection) -> list[tuple[str, str, int]]:
    return db.execute(
        "SELECT kind,id,balance FROM economy_account WHERE currency='crystals' ORDER BY kind,id"
    ).fetchall()


def summary(db: sqlite3.Connection, source: str, candidate: str, image: str) -> ConversionPlan:
    require_idle(db)
    accounts = crystal_accounts(db)
    return {
        "source_sha256": source,
        "candidate_sha256": candidate,
        "candidate_image": image,
        "accounts": {kind: sum(k == kind for k, _, _ in accounts) for kind in ("player", "town")},
        "balance_before": sum(balance for _, _, balance in accounts),
        "balance_after": sum(scale(balance) for _, _, balance in accounts),
        "shops": db.execute("SELECT count(*) FROM shops_shop WHERE owner_kind IN ('player','town')").fetchone()[0],
        "board_slots": db.execute("SELECT count(*) FROM quests_board").fetchone()[0],
    }


def settle_wallets(db: sqlite3.Connection, applied_at: int) -> None:
    for kind, identity, balance in crystal_accounts(db):
        converted = scale(balance)
        if balance == converted:
            continue
        db.execute(
            """INSERT INTO economy_ledger
              (from_kind,from_id,to_kind,to_id,currency,amount,reason,at)
              VALUES (?,?,'server','server','crystals',?,?,?)""",
            (kind, identity, balance - converted, REASON, applied_at),
        )
        db.execute(
            "UPDATE economy_account SET balance=? WHERE kind=? AND id=? AND currency='crystals'",
            (converted, kind, identity),
        )


def has_transfer(db: sqlite3.Connection, name: str) -> bool:
    operation = uuid.UUID(bytes=hashlib.md5(name.encode(), usedforsecurity=False).digest(), version=3)
    return db.execute("SELECT 1 FROM economy_ledger WHERE idempotency_key=?", (str(operation),)).fetchone() is not None


def convert_seasonal(db: sqlite3.Connection) -> None:
    claims = db.execute("""SELECT event_id,year,player_id,reward_key,rewards
                           FROM seasonal_reward_claims WHERE delivered_at IS NULL""").fetchall()
    for event, year, player, key, contents in claims:
        rewards = contents.split(";")
        for index, reward in enumerate(rewards):
            if not reward.startswith("crystals:"):
                continue
            name = f"seasonal:{event}:{year}:{player}:{key}:{index}"
            if has_transfer(db, name):
                continue  # This payout took effect earlier and was converted in the wallet.
            rewards[index] = f"crystals:{max(1, scale(int(reward.split(':')[1])))}"
        db.execute(
            """UPDATE seasonal_reward_claims SET rewards=?
                      WHERE event_id=? AND year=? AND player_id=? AND reward_key=?""",
            (";".join(rewards), event, year, player, key),
        )


def convert(db: sqlite3.Connection, plan: ConversionPlan, applied_at: int, receipt_ddl: str) -> None:
    db.execute(receipt_ddl)
    settle_wallets(db, applied_at)
    db.execute("""UPDATE shops_shop SET buy_price=max(1,(buy_price*2+2)/5),
                                        sell_price=max(1,(sell_price*2+2)/5)
                  WHERE owner_kind IN ('player','town')""")
    db.execute("UPDATE quests_board SET reward=(reward/5)*2+((reward%5)*2+2)/5")
    convert_seasonal(db)
    if sum(balance for _, _, balance in crystal_accounts(db)) != plan["balance_after"]:
        raise ValueError("Converted account balances differ from the approved total")
    db.execute(
        f"INSERT INTO {RECEIPT} VALUES (1,?,?,?,?)",
        (applied_at, plan["source_sha256"], plan["candidate_sha256"], plan["candidate_image"]),
    )


def run(data: Path, candidate: Path, image: str, plan_path: Path, apply: bool, *, preserve: bool = False) -> None:
    regular_path(data)
    regular_path(candidate)
    regular_path(plan_path)
    if not re.fullmatch(r"[^\s@]+@sha256:[0-9a-f]{64}", image):
        raise ValueError("Use the published candidate image with its exact digest")
    if plan_path.resolve().is_relative_to(data.resolve()):
        raise ValueError("Keep the plan and its database preimage outside the mounted save")
    database = data / files.DATABASE
    candidate_hash = files.digest(candidate)
    with zipfile.ZipFile(candidate) as plugin:
        receipt_ddl = plugin.read(RECEIPT_MIGRATION).decode()
    with files.stopped(data):
        source = database_fingerprint(database)
        mode = "rw" if apply or preserve else "ro"
        with closing(sqlite3.connect(f"{database.resolve().as_uri()}?mode={mode}", uri=True)) as db:
            old_receipt = receipt(db)
            if not apply and not preserve:
                if old_receipt is not None:
                    raise ValueError("Conversion is already recorded")
                files.save(plan_path, summary(db, source, candidate_hash, image))
                return
            plan = json.loads(plan_path.read_bytes())
            if old_receipt is not None:
                if preserve:
                    raise ValueError("Conversion is already recorded")
                if old_receipt == (plan["source_sha256"], candidate_hash, image) and (
                    candidate_hash == plan["candidate_sha256"] and image == plan["candidate_image"]
                ):
                    return
                raise ValueError("Conversion receipt belongs to another plan or candidate")
            with db:
                db.execute("BEGIN IMMEDIATE")
                expected = summary(db, source, candidate_hash, image)
                if plan != expected or source != database_fingerprint(database):
                    raise ValueError("Stopped save or candidate changed after approval")
                write_preimage(database, plan_path.with_suffix(".before.sqlite3"))
                if apply:
                    convert(db, expected, time.time_ns() // 1_000_000, receipt_ddl)


def write_preimage(database: Path, preimage: Path) -> None:
    regular_path(preimage)
    with tempfile.NamedTemporaryFile(dir=preimage.parent, prefix=f".{preimage.name}.", delete=False) as handle:
        temporary = Path(handle.name)
    try:
        with (
            closing(sqlite3.connect(f"{database.resolve().as_uri()}?mode=ro", uri=True)) as source,
            closing(sqlite3.connect(temporary)) as target,
        ):
            source.backup(target)
        if os.name != "nt":
            with temporary.open("rb") as stream:
                os.fsync(stream.fileno())
        if preimage.exists():
            if files.digest(preimage) != files.digest(temporary):
                raise ValueError("Existing database preimage does not match the stopped save")
        else:
            os.link(temporary, preimage)
    finally:
        temporary.unlink(missing_ok=True)
    files.sync_directory(preimage.parent)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--candidate", type=Path)
    parser.add_argument("--image")
    parser.add_argument("--plan", type=Path)
    parser.add_argument("--request", type=Path)
    operation = parser.add_mutually_exclusive_group()
    operation.add_argument("--apply", action="store_true")
    operation.add_argument("--preserve", action="store_true")
    operation.add_argument("--check-startup", action="store_true")
    operation.add_argument("--await-startup", action="store_true")
    args = parser.parse_args()
    if args.check_startup:
        if args.candidate or args.image or args.plan or args.request:
            parser.error("--check-startup only takes --data")
        require_prepared_save(args.data)
    elif args.await_startup:
        if args.candidate or args.image or args.plan or args.request is None:
            parser.error("--await-startup only takes --data and --request")
        await_prepared_save(args.data, args.request)
    else:
        if args.request is not None:
            parser.error("--request requires --await-startup")
        if args.candidate is None or args.plan is None or args.image is None:
            parser.error("--candidate, --image, and --plan are required for conversion")
        run(args.data, args.candidate, args.image, args.plan, args.apply, preserve=args.preserve)
