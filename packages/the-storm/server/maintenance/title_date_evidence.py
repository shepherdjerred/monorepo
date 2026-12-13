"""Evidence readers for the offline title date repair."""

import gzip
import json
import re
from collections import defaultdict
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from uuid import UUID

from maintenance.title_date_nbt import first_played

ADVANCEMENT_THRESHOLDS = {"trailblazer": 10, "completionist": 50, "legend": 100}
PLAYER_DATA = Path("world/players/data")
ADVANCEMENTS = Path("world/players/advancements")
LOG_LINE = re.compile(
    r"^(?:\[(?P<wall>\d{2}:\d{2}:\d{2})\]|"
    r"(?P<iso>\d{4}-\d{2}-\d{2}T\S+)) "
    r"\[(?:Server thread|User Authenticator #[0-9]+)/INFO\]: (?P<message>.*)$"
)
IDENTITY = re.compile(r"^UUID of player ([A-Za-z0-9_]{1,16}) is ([a-fA-F0-9-]{36})$")
JOIN = re.compile(r"^([A-Za-z0-9_]{1,16}) joined for the first time!$")
ADVANCEMENT = re.compile(
    r"^([A-Za-z0-9_]{1,16}) has (?:made the advancement|reached the goal|"
    r"completed the challenge) \[(.+)\]$"
)
DATED_LOG = re.compile(r"^(\d{4}-\d{2}-\d{2})-\d+\.log(?:\.gz)?$")
ADVANCEMENT_ID = re.compile(r"([a-z0-9_.-]+):([a-z0-9_/-]+)")


@dataclass(frozen=True)
class Evidence:
    at: int
    source: str
    reference: str


def milliseconds(timestamp: datetime) -> int:
    if timestamp.utcoffset() is None:
        raise ValueError("Evidence timestamp requires an offset")
    return int(timestamp.timestamp() * 1000)


def parse_uuid(value: object) -> str:
    if not isinstance(value, str):
        raise ValueError("Evidence requires a player UUID")
    return str(UUID(value))


def native_join(data: Path, player: str) -> Evidence | None:
    path = PLAYER_DATA / (player + ".dat")
    if not (data / path).is_file():
        return None
    at = first_played(data / path)
    return Evidence(at, "paper_first_played", path.as_posix()) if at is not None else None


@dataclass(frozen=True)
class PaperLogs:
    first_joins: dict[str, list[Evidence]]
    advancements: dict[str, list[Evidence]]


def paper_logs(directory: Path) -> PaperLogs:
    """Resolve names only when the retained log archive agrees on their UUID."""
    identities = defaultdict(set)
    joins = defaultdict(list)
    advancements = defaultdict(list)
    for path in sorted(directory.glob("*.log*")):
        dated = DATED_LOG.fullmatch(path.name)
        if not dated and path.name != "latest.log":
            continue
        # Plain time-only lines in latest.log lack a durable calendar anchor.
        opener = gzip.open if path.suffix == ".gz" else open
        with opener(path, "rt", encoding="utf-8", errors="replace") as stream:
            previous_wall = ""
            crosses_midnight = False
            recent_auth: dict[str, int] = {}
            candidates: list[tuple[str, int, bool, int, str]] = []
            for line_number, line in enumerate(stream, 1):
                match = LOG_LINE.match(line.rstrip("\n"))
                if match is None:
                    continue
                wall, iso = match.group("wall", "iso")
                if wall:
                    crosses_midnight |= wall < previous_wall
                    previous_wall = wall
                message = match.group("message")
                identity = IDENTITY.fullmatch(message)
                event = JOIN.fullmatch(message) or ADVANCEMENT.fullmatch(message)
                if identity is None and event is None:
                    continue
                # Dated, non-wrapping archives use the server's UTC calendar.
                # Unanchored lines can identify a player but cannot date evidence.
                timestamp = iso
                if not timestamp and dated is not None and wall:
                    timestamp = f"{dated[1]}T{wall}+00:00"
                at = milliseconds(datetime.fromisoformat(timestamp)) if timestamp else None
                if identity is not None:
                    name, player = identity.groups()
                    identities[name.lower()].add(parse_uuid(player))
                    if at is not None:
                        recent_auth[name.lower()] = at
                if event is not None and at is not None:
                    kind = "paper_first_join_log" if event.re is JOIN else "paper_advancement_log"
                    name = event[1].lower()
                    auth = recent_auth.get(name)
                    if kind == "paper_first_join_log" and (auth is None or not 0 <= at - auth <= 30_000):
                        continue
                    candidates.append((name, at, bool(iso), line_number, kind))
            for name, at, explicit_date, line_number, kind in candidates:
                if explicit_date or not crosses_midnight:
                    target = joins if kind == "paper_first_join_log" else advancements
                    target[name].append(Evidence(at, kind, f"{path.name}:{line_number}"))
    return PaperLogs(resolve_names(joins, identities), resolve_names(advancements, identities))


def resolve_names(
    records: dict[str, list[Evidence]], identities: dict[str, set[str]]
) -> dict[str, list[Evidence]]:
    resolved = defaultdict(list)
    for name, evidence in records.items():
        if len(players := identities[name]) == 1:
            resolved[next(iter(players))].extend(evidence)
    return dict(resolved)


def completion_time(saved: Mapping[str, object], definition: Mapping[str, object]) -> int:
    """Minecraft requires at least one awarded criterion in every requirement group."""
    criteria = saved.get("criteria")
    declared = definition.get("criteria")
    if not isinstance(criteria, dict) or not isinstance(declared, dict):
        raise ValueError("Missing saved or declared advancement criteria")
    requirements = definition.get("requirements", [[key] for key in declared])
    if (
        not isinstance(requirements, list)
        or not requirements
        or any(not isinstance(group, list) or not group for group in requirements)
        or any(not isinstance(key, str) or key not in declared for group in requirements for key in group)
        or not set(criteria).issubset(declared)
    ):
        raise ValueError("Saved advancement criteria do not match its definition")
    times: dict[str, int] = {}
    for key, value in criteria.items():
        if not isinstance(key, str) or not isinstance(value, str):
            raise ValueError("Expected a dated award for each saved advancement criterion")
        times[key] = milliseconds(datetime.strptime(value, "%Y-%m-%d %H:%M:%S %z"))
    return max(min(times[key] for key in group if key in times) for group in requirements)


def advancement_completions(
    data: Path, definitions: Path, player: str, first_join: int | None
) -> list[tuple[int, str]]:
    path = data / ADVANCEMENTS / (player + ".json")
    saved = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(saved, dict) or first_join is None:
        raise ValueError("Advancement history needs a known start and a saved player record")
    completed = []
    for key, progress in saved.items():
        if key == "DataVersion":
            continue
        identity = ADVANCEMENT_ID.fullmatch(key)
        if identity is None or not isinstance(progress, dict):
            raise ValueError("Invalid saved advancement history")
        namespace, resource = identity.groups()
        if any(segment in ("", ".", "..") for segment in resource.split("/")):
            raise ValueError("Invalid advancement path")
        if resource.startswith("recipes/") or progress.get("done") is not True:
            continue
        definition_path = definitions / "data" / namespace / "advancement" / (resource + ".json")
        definition = json.loads(definition_path.read_text(encoding="utf-8"))
        if not isinstance(definition, dict):
            raise ValueError("Invalid advancement definition")
        at = completion_time(progress, definition)
        if at < first_join - 999:
            raise ValueError("Advancement history predates the account")
        completed.append((at, key))
    return sorted(completed)
