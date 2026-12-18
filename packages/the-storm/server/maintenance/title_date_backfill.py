"""Prepare, apply, or roll back a reviewed historical title date repair."""

import argparse
import hashlib
import json
import os
import re
import sqlite3
from collections import Counter, defaultdict
from contextlib import closing
from dataclasses import asdict, dataclass
from datetime import date, datetime
from pathlib import Path
from typing import NotRequired, TypedDict
from zoneinfo import ZoneInfo

from maintenance.title_date_evidence import (
    ADVANCEMENT_THRESHOLDS,
    Evidence,
    advancement_completions,
    native_join,
    paper_logs,
    parse_uuid,
)

DATABASE = Path("plugins/TheStorm/the-storm.db")
TRACK = re.compile(r"(governor|mechanic|shopkeeper|spellcaster)_([135])")
TITLE_ID = re.compile(r"[a-z][a-z0-9_]*")
SCHEMA_VERSION = 1
DATE_ZONE = "America/Los_Angeles"
FIRST_THRESHOLD_DAY = "first_threshold_day"


@dataclass(frozen=True)
class Repair:
    player_id: str
    title_id: str
    generation: int
    observed_at: int
    earned_at: int
    evidence: list[Evidence]


@dataclass(frozen=True)
class AdvancementHistory:
    started_at: int
    reference: str


@dataclass
class Claims:
    exact: dict[tuple[str, str, int], list[Evidence]]
    advancement_history: dict[tuple[str, int], AdvancementHistory]


class RepairSummary(TypedDict):
    unknown_rows: int
    proposed: dict[str, int]
    unresolved: dict[str, int]
    manifest_sha256: NotRequired[str]


def connect(path: Path, mode: str) -> sqlite3.Connection:
    return sqlite3.connect(path.resolve().as_uri() + "?mode=" + mode, uri=True)


def read_json(path: Path) -> object:
    return json.loads(path.read_text(encoding="utf-8"))


def integer(value: object, field: str, minimum: int = 1) -> int:
    if type(value) is not int or value < minimum:
        raise ValueError(f"Invalid {field}")
    return value


def nonempty_text(value: object, field: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"Invalid {field}")
    return value


def title_id(value: object) -> str:
    value = nonempty_text(value, "title ID")
    if TITLE_ID.fullmatch(value) is None:
        raise ValueError("Invalid title ID")
    return value


def accepted_claims(path: Path | None, db: sqlite3.Connection) -> Claims:
    """Import reviewed explicit unlocks, first crossings, or audited track grants."""
    result = Claims(defaultdict(list), {})
    if path is None:
        return result
    claims = read_json(path)
    if not isinstance(claims, list):
        raise ValueError("Expected a list of reviewed evidence records")
    for claim in claims:
        if not isinstance(claim, dict):
            raise ValueError("Expected a reviewed evidence record")
        player = parse_uuid(claim.get("player_id"))
        generation = integer(claim.get("generation"), "generation", 0)
        reference = nonempty_text(claim.get("reference"), "evidence reference")
        kind = nonempty_text(claim.get("kind"), "evidence kind")
        if kind == "advancement_history":
            key = (player, generation)
            if key in result.advancement_history:
                raise ValueError("Duplicate advancement history attestation")
            start = integer(claim.get("started_at"), "history start timestamp")
            result.advancement_history[key] = AdvancementHistory(start, reference)
            continue
        title = title_id(claim.get("title_id"))
        at = integer(claim.get("earned_at"), "earn timestamp")
        track = TRACK.fullmatch(title)
        valid_exact_claim = (
            (kind == "first_join" and title == "newcomer")
            or (kind == FIRST_THRESHOLD_DAY and title in ADVANCEMENT_THRESHOLDS and generation == 0)
            or (kind in ("explicit_unlock", "first_threshold_crossing") and title != "newcomer" and track is None)
        )
        if kind == "track_grant" and track is not None:
            receipt = integer(claim.get("ledger_id"), "purchase ledger ID")
            prior_level = integer(claim.get("prior_level"), "prior level", 0)
            new_level = integer(claim.get("new_level"), "new level")
            if prior_level + 1 != new_level or new_level != int(track[2]):
                raise ValueError("Reviewed grant does not cross this title threshold")
            purchase = db.execute(
                "SELECT at FROM economy_ledger WHERE id = ? "
                "AND from_kind = 'player' AND from_id = ? AND to_kind = 'server' AND reason = ?",
                (receipt, player, f"track:{track[1]}:{track[2]}"),
            ).fetchone()
            if purchase is None or purchase[0] > at:
                raise ValueError("Reviewed track grant lacks its matching purchase")
            reference = f"{reference}; economy_ledger:{receipt}"
        elif not valid_exact_claim:
            raise ValueError("Unsupported reviewed evidence kind for title")
        result.exact[player, title, generation].append(Evidence(at, kind, reference))
    return result


def repair_candidates(
    data: Path, definitions: Path | None = None, reviewed_evidence: Path | None = None
) -> tuple[dict[str, object], RepairSummary]:
    logs = paper_logs(data / "logs")
    rows: list[Repair] = []
    unresolved: Counter[str] = Counter()
    recovered: Counter[str] = Counter()
    zone = ZoneInfo(DATE_ZONE)
    join_cache: dict[str, Evidence | None] = {}
    advancement_cache: dict[str, list[tuple[int, str]]] = {}
    with closing(connect(data / DATABASE, "ro")) as db:
        db.execute("BEGIN")
        claims = accepted_claims(reviewed_evidence, db)
        unknown = db.execute(
            "SELECT u.player_id, u.title_id, u.unlocked_at, coalesce(e.generation, 0) "
            "FROM titles_unlocks u LEFT JOIN core_account_epoch e ON e.player = u.player_id "
            "WHERE u.backfilled = 1 ORDER BY u.player_id, u.title_id"
        ).fetchall()
    for player, title, observed_at, generation in unknown:
        key = (player, title, generation)
        evidence = list(claims.exact.get(key, []))
        reason = "no exact evidence"
        history = claims.advancement_history.get((player, generation))
        advancement_context = (
            (definitions, history)
            if title in ADVANCEMENT_THRESHOLDS and definitions is not None and history is not None
            else None
        )
        first_day = [item.at for item in evidence if item.source == FIRST_THRESHOLD_DAY]
        if generation == 0 and (title == "newcomer" or advancement_context is not None or first_day):
            if player not in join_cache:
                try:
                    join_cache[player] = native_join(data, parse_uuid(player))
                except (ValueError, OSError, EOFError):
                    join_cache[player] = None
            saved_join = join_cache[player]
            if first_day and (
                saved_join is None
                or any(
                    at + 999 < saved_join.at or local_day(at, zone) != local_day(saved_join.at, zone)
                    for at in first_day
                )
            ):
                unresolved["threshold evidence does not match the first join day"] += 1
                continue
            if title == "newcomer":
                if saved_join is not None:
                    evidence.append(saved_join)
                evidence.extend(logs.first_joins.get(player, []))
            elif advancement_context is not None:
                definition_root, audited_history = advancement_context
                reason = "advancement save did not establish the threshold"
                if player not in advancement_cache:
                    try:
                        if saved_join is None or saved_join.at != audited_history.started_at:
                            raise ValueError("Advancement history does not start with the saved account")
                        advancement_cache[player] = advancement_completions(
                            data, definition_root, player, saved_join.at
                        )
                    except (ValueError, TypeError, OSError):
                        advancement_cache[player] = []
                completed = advancement_cache[player]
                threshold = ADVANCEMENT_THRESHOLDS[title]
                if len(completed) >= threshold:
                    at, advancement = completed[threshold - 1]
                    reference = f"{advancement}; {audited_history.reference}"
                    evidence.append(Evidence(at, "saved_advancement_threshold", reference))
        elif generation:
            reason = "no current account generation evidence"
        elif title in ADVANCEMENT_THRESHOLDS:
            reason = "advancement history completeness or definitions unverified"
        if not evidence:
            unresolved[reason] += 1
            continue
        if any(not 0 < item.at <= observed_at for item in evidence):
            unresolved["evidence outside recorded bounds"] += 1
            continue
        days = {local_day(item.at, zone) for item in evidence}
        if len(days) != 1:
            unresolved["conflicting dates"] += 1
            continue
        earned_at = min(item.at for item in evidence)
        if any(item.source in ("saved_advancement_threshold", FIRST_THRESHOLD_DAY) for item in evidence):
            # Corroboration only. Announcement timestamps do not establish a complete history.
            same_second = [item for item in logs.advancements.get(player, []) if item.at == earned_at]
            if len(same_second) == 1:
                evidence.extend(same_second)
        rows.append(Repair(player, title, generation, observed_at, earned_at, evidence))
        recovered["newcomer" if title == "newcomer" else "progression"] += 1
    summary: RepairSummary = {
        "unknown_rows": len(unknown),
        "proposed": dict(sorted(recovered.items())),
        "unresolved": dict(sorted(unresolved.items())),
    }
    return {"schema_version": SCHEMA_VERSION, "repairs": [asdict(row) for row in rows]}, summary


def local_day(at: int, zone: ZoneInfo) -> date:
    return datetime.fromtimestamp(at / 1000, zone).date()


def load_manifest(document: object) -> list[Repair]:
    if not isinstance(document, dict) or document.get("schema_version") != SCHEMA_VERSION:
        raise ValueError("Unrecognized manifest schema version")
    repairs = document.get("repairs")
    if not isinstance(repairs, list):
        raise ValueError("Expected manifest repairs")
    result = []
    seen = set()
    for row in repairs:
        if not isinstance(row, dict):
            raise ValueError("Invalid manifest row")
        player = parse_uuid(row.get("player_id"))
        title = title_id(row.get("title_id"))
        if (player, title) in seen:
            raise ValueError("Duplicate manifest row")
        seen.add((player, title))
        generation = integer(row.get("generation"), "generation", 0)
        observed_at = integer(row.get("observed_at"), "observation timestamp")
        earned_at = integer(row.get("earned_at"), "earn timestamp")
        if earned_at > observed_at:
            raise ValueError("Earn timestamp is later than observation")
        evidence = row.get("evidence")
        if not isinstance(evidence, list) or not evidence:
            raise ValueError("Missing manifest evidence")
        sources = []
        for item in evidence:
            if not isinstance(item, dict):
                raise ValueError("Invalid evidence row")
            at = integer(item.get("at"), "evidence timestamp")
            if at > observed_at:
                raise ValueError("Evidence timestamp is later than observation")
            sources.append(
                Evidence(
                    at, nonempty_text(item.get("source"), "source"), nonempty_text(item.get("reference"), "reference")
                )
            )
        if min(item.at for item in sources) != earned_at:
            raise ValueError("Earn timestamp does not match the supplied evidence")
        result.append(Repair(player, title, generation, observed_at, earned_at, sources))
    return result


def patch_database(path: Path, repairs: list[Repair], *, rollback: bool = False) -> int:
    with closing(connect(path, "rw")) as db, db:
        db.execute("BEGIN IMMEDIATE")
        changed = 0
        for repair in repairs:
            key = (repair.player_id, repair.title_id)
            current = db.execute(
                "SELECT u.unlocked_at, u.backfilled, coalesce(e.generation, 0) "
                "FROM titles_unlocks u LEFT JOIN core_account_epoch e ON e.player = u.player_id "
                "WHERE u.player_id = ? AND u.title_id = ?",
                key,
            ).fetchone()
            before = (repair.observed_at, 1, repair.generation)
            after = (repair.earned_at, 0, repair.generation)
            if rollback:
                before, after = after, before
            if current == after:
                continue
            if current != before:
                raise ValueError("Manifest is stale or target account generation changed; transaction aborted")
            db.execute(
                "UPDATE titles_unlocks SET unlocked_at = ?, backfilled = ? WHERE player_id = ? AND title_id = ?",
                (*after[:2], *key),
            )
            changed += 1
        return changed


def write_private(path: Path, contents: bytes) -> str:
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as output:
        output.write(contents)
        output.flush()
        os.fsync(output.fileno())
    return hashlib.sha256(contents).hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    plan = commands.add_parser("plan", help="Read a consistent copy and print aggregate results")
    plan.add_argument("--data", required=True, type=Path)
    plan.add_argument("--output", type=Path, help="Private manifest output outside the world mount")
    plan.add_argument("--definitions", type=Path, help="Reviewed matching advancement resource root")
    plan.add_argument("--evidence", type=Path, help="Reviewed exact-event evidence JSON")
    for action in ("apply", "rollback"):
        command = commands.add_parser(action, help=f"{action.capitalize()} a reviewed manifest offline")
        command.add_argument("--data", required=True, type=Path)
        command.add_argument("--manifest", required=True, type=Path)
        command.add_argument("--sha256", required=True)
    args = parser.parse_args()
    try:
        if args.action == "plan":
            manifest, summary = repair_candidates(args.data, args.definitions, args.evidence)
            if args.output:
                if args.output.resolve().is_relative_to(args.data.resolve()):
                    raise ValueError("Write the private manifest outside the world data")
                contents = (json.dumps(manifest, indent=2, sort_keys=True) + "\n").encode("utf-8")
                summary["manifest_sha256"] = write_private(args.output, contents)
            print(json.dumps(summary, sort_keys=True))
        else:
            from maintenance import files

            contents = args.manifest.read_bytes()
            if hashlib.sha256(contents).hexdigest() != args.sha256:
                raise ValueError("Manifest differs from the reviewed SHA256 digest")
            repairs = load_manifest(json.loads(contents))
            if not (args.data / "world/session.lock").is_file():
                raise ValueError("Expected the native Paper world save lock")
            with files.stopped(args.data):
                changed = patch_database(args.data / DATABASE, repairs, rollback=args.action == "rollback")
            print(json.dumps({"changed": changed}))
    except (ValueError, OSError, sqlite3.Error) as failure:
        parser.exit(2, f"Title date {args.action} refused: {failure}\n")


if __name__ == "__main__":
    main()
