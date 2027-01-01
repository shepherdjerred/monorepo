#!/usr/bin/env -S uv run --locked --script
"""Private report over consistent offline backups. Never infer cheating or auto-repair."""

# /// script
# requires-python = ">=3.12"
# dependencies = ["nbtlib>=2.0.4,<3", "numpy>=2.2,<3"]
# ///

import argparse
import json
import sqlite3
from collections import defaultdict
from collections.abc import Iterator
from contextlib import closing
from pathlib import Path
from typing import NotRequired, TypedDict

import nbtlib

PENDING = {
    "arena_pending_rewards": "SELECT player, id FROM arena_pending_rewards",
    "essentials_kit_deliveries": "SELECT player, kit FROM essentials_kit_deliveries",
    "quests_pending_world": "SELECT player_id, id FROM quests_pending_world WHERE status='IN_DOUBT'",
    "seasonal_reward_claims": """SELECT player_id, event_id || '/' || year || '/' || reward_key
        FROM seasonal_reward_claims WHERE delivered_at IS NULL""",
    "shops_refund_failure": "SELECT payer_id, id FROM shops_refund_failure",
    "essentials_teleport_attempts": "SELECT payer, id FROM essentials_teleport_attempts",
}
CLAIMS = {
    "mail_batches": ("SELECT owner_id, token_id FROM mail_batches", "mail_delivery_receipt"),
    "qol_grave_claims": ("SELECT DISTINCT taker, token FROM qol_grave_claims", "grave_claim_receipt"),
}
OWNERS = {
    "creative_bodies": "role='survival'",
    "arena_snapshots": "restored_at IS NULL",
    "snd_snapshots": "restored_at IS NULL",
    "rwf_snapshots": "restored_at IS NULL",
}
CHECK_LEDGER = "Compare ledger, entitlement and delivery evidence before proposing compensation."
MODES = {"arena_snapshots": "arena", "creative_bodies": "creative", "snd_snapshots": "snd", "rwf_snapshots": "snd"}


class Snapshot(TypedDict):
    table: str
    taken_at: int


class Finding(TypedDict):
    player: str
    kind: str
    evidence: object
    review: str
    confidence: str
    possible_staff_audit_ids: NotRequired[list[int]]


class AuditReport(TypedDict):
    missing_tables: list[str]
    player_files: int
    snapshots: dict[str, list[Snapshot]]
    findings: list[Finding]


def temporary_keys(node: object) -> Iterator[str]:
    """Inspect nested serialized components as well as ordinary item and attribute lists."""
    if isinstance(node, dict):
        for key, value in node.items():
            if key in {
                "thestorm:arena_item",
                "thestorm:arena_gear",
                "thestorm:rwf_item",
                "thestorm:survival_run",
                "thestorm:creative_exit",
            }:
                yield key
            if (
                key == "id"
                and isinstance(value, str)
                and (
                    value in {"thestorm:rwf_attack_speed", "thestorm:rwf_kit_health"}
                    or value.startswith("thestorm:care_package_")
                )
            ):
                yield str(value)
            yield from temporary_keys(value)
    elif isinstance(node, list):
        for child in node:
            yield from temporary_keys(child)


def inspect(db: sqlite3.Connection, players: Path | None) -> AuditReport:
    db.execute("PRAGMA query_only=ON")
    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    expected = (
        set(PENDING) | set(CLAIMS) | set(OWNERS) | {"economy_ledger", "arena_crystal_rewards", "essentials_staff_audit"}
    )
    if not tables.intersection(expected):
        raise ValueError("No Storm tables found")
    if "snd_snapshots" in tables:
        expected.remove("rwf_snapshots")
    findings: list[Finding] = []
    snapshots: defaultdict[str, list[Snapshot]] = defaultdict(list)
    receipts: dict[str, dict[str, object]] = {}

    def flag(player: str, kind: str, evidence: object, review: str, confidence: str = "indeterminate") -> None:
        findings.append(
            {"player": player, "kind": kind, "evidence": evidence, "review": review, "confidence": confidence}
        )

    for table, clause in OWNERS.items():
        if table in tables:
            for owner, instant in db.execute(f"SELECT player, taken_at FROM {table} WHERE {clause}"):
                snapshots[owner].append({"table": table, "taken_at": instant})
    for owner, rows in snapshots.items():
        if len(rows) > 1:
            flag(
                owner,
                "conflicting_snapshots",
                rows,
                "Compare last known survival save and restore markers. Never replay both.",
                "confirmed",
            )

    if "storm_snapshot_owner" in tables:
        ownership = dict(db.execute("SELECT player, mode FROM storm_snapshot_owner"))
        for owner in sorted(ownership.keys() | snapshots.keys()):
            modes = [MODES[row["table"]] for row in snapshots.get(owner, [])]
            if modes != [ownership.get(owner)]:
                flag(
                    owner,
                    "snapshot_owner_mismatch",
                    {"reservation": ownership.get(owner), "bodies": modes},
                    "Preserve all rows. Compare survival backups and saved receipts before changing ownership.",
                    "confirmed",
                )

    if players is not None:
        if not players.is_dir():
            raise ValueError("Expected the saved players/data or playerdata directory")
        for path in sorted(players.glob("*.dat")):
            player = path.stem
            root = nbtlib.load(path)
            receipts[player] = root.get("BukkitValues", {})
            if player not in snapshots:
                keys = sorted(set(temporary_keys(root)))
                if keys:
                    flag(
                        player,
                        "temporary_state_without_snapshot",
                        keys,
                        "Verify staff actions and current ownership before removing any item or modifier.",
                        "probable",
                    )

    for table, (query, marker) in CLAIMS.items():
        if table in tables:
            for owner, token in db.execute(query):
                found = receipts.get(owner, {}).get("thestorm:" + marker)
                matched = found == token
                flag(
                    owner,
                    table,
                    {"token": token, "matched": matched, "file_read": owner in receipts},
                    "Verify acknowledgement only. Do not grant again."
                    if matched
                    else "Compare claim with player file and previous backups before replay.",
                )

    for table, query in PENDING.items():
        if table in tables:
            for owner, key in db.execute(query):
                flag(owner, table, key, CHECK_LEDGER)

    if "economy_ledger" in tables:
        for owner, key, count in db.execute("""SELECT to_id, idempotency_key, count(*) FROM economy_ledger
                WHERE idempotency_key IS NOT NULL GROUP BY to_id, idempotency_key HAVING count(*) > 1"""):
            flag(owner, "duplicate_ledger_key", {"key": key, "count": count}, CHECK_LEDGER, "confirmed")
        if "arena_crystal_rewards" in tables:
            for owner, key, paid, tx in db.execute("""SELECT a.player, a.id, a.paid, e.id FROM arena_crystal_rewards a
                LEFT JOIN economy_ledger e ON e.idempotency_key=a.id
                WHERE (a.paid=1 AND e.id IS NULL) OR (a.paid=0 AND e.id IS NOT NULL)
                OR a.amount<>e.amount OR a.player<>e.to_id OR e.currency<>'crystals'"""):
                flag(owner, "arena_payment_mismatch", {"key": key, "paid": paid, "transaction": tx}, CHECK_LEDGER)

    if "essentials_staff_audit" in tables:
        for finding in findings:
            finding["possible_staff_audit_ids"] = [
                row[0]
                for row in db.execute(
                    "SELECT id FROM essentials_staff_audit WHERE actor=? OR instr(targets, ?)>0",
                    (finding["player"], finding["player"]),
                )
            ]
    return {
        "missing_tables": sorted(expected - tables),
        "player_files": len(receipts),
        "snapshots": dict(snapshots),
        "findings": findings,
    }


def audit(database: Path, players: Path | None = None) -> AuditReport:
    path = database.resolve(strict=True)
    for suffix in ("-wal", "-journal"):
        sidecar = Path(str(path) + suffix)
        if sidecar.exists() and sidecar.stat().st_size:
            raise ValueError("Use a consistent SQLite backup with no outstanding WAL or journal")
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        return inspect(db, players)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("backup", type=Path)
    parser.add_argument("--players", type=Path)
    args = parser.parse_args()
    print(json.dumps(audit(args.backup, args.players), indent=2, sort_keys=True))
