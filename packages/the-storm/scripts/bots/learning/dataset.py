"""Validate RWF demonstrations and export continuous, match-isolated sequences.

Only the standard library is required. Actor inputs come exclusively from the
server's fair observation contract; roster/outcome data are evaluation metadata.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import math
import random
import re
import struct
from collections import Counter, defaultdict, deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import TextIO, TypedDict
from uuid import UUID

CONTRACT = Path(__file__).resolve().parents[3] / ("plugin/modules/sndbots/src/main/resources/rwf-combat-v1.tsv")
CONTRACT_ID = "rwf-combat-v1"
# Matches rwfbots.app.Loadouts: fuse 0, sword 1, apples/bow 2.
SWORD_SLOT = 1


class Action(TypedDict):
    move: int
    jump: int
    sneak: int
    sprint: int
    attack: int


class Sample(TypedDict):
    tick: int
    sequence: int
    observation_tick: int
    observation: tuple[float, ...]
    action: Action


class CombatSequence(TypedDict):
    match: str
    map_id: str
    map_sha256: str
    actor: str
    won: bool
    reason: str
    samples: list[Sample]


class MovementAction(TypedDict):
    move: int
    jump: int
    sneak: int
    sprint: int


class MovementSample(TypedDict):
    tick: int
    observation_tick: int
    observation: tuple[float, ...]
    action: MovementAction


class MovementSequence(TypedDict):
    match: str
    actor: str
    kit: str
    samples: list[MovementSample]


def features(path: Path = CONTRACT) -> tuple[str, ...]:
    fields = [line.split("\t") for line in path.read_text(encoding="utf-8").splitlines()]
    if not fields or any(len(row) != 2 for row in fields):
        raise ValueError("invalid observation contract")
    names = tuple(row[0] for row in fields)
    if len(set(names)) != len(names):
        raise ValueError("duplicate observation feature")
    if any(not math.isfinite(float(row[1])) or float(row[1]) <= 0 for row in fields):
        raise ValueError("invalid observation scale")
    return names


def boolean(text: str) -> bool:
    if text not in ("true", "false"):
        raise ValueError("invalid boolean")
    return text == "true"


def float32(value: float) -> float:
    if not math.isfinite(value) or not -1 <= value <= 1:
        raise ValueError("nonfinite or unnormalized observation")
    return struct.unpack("!f", struct.pack("!f", value))[0]


@dataclass(frozen=True)
class Controls:
    tick: int
    actor: str
    keys: int
    yaw: int
    pitch: int
    attack: bool
    use: bool
    slot: int
    sequence: int
    observation_tick: int
    source: str

    @classmethod
    def parse(cls, row: list[str]) -> Controls:
        if len(row) != 12:
            raise ValueError("schema 3 requires complete input rows")
        value = cls(
            int(row[1]),
            row[2],
            int(row[3]),
            int(row[4]),
            int(row[5]),
            boolean(row[6]),
            boolean(row[7]),
            int(row[8]),
            int(row[9]),
            int(row[10]),
            row[11],
        )
        if (
            value.tick < 0
            or not 0 <= value.keys <= 127
            or not 0 <= value.yaw < 36000
            or not -9000 <= value.pitch <= 9000
            or not 0 <= value.slot <= 8
            or value.sequence < -1
            or not -1 <= value.observation_tick <= value.tick
            or value.source not in ("HUMAN", "AUTOMATED", "MISSING")
            or (value.source == "MISSING") != (value.sequence == -1)
        ):
            raise ValueError("invalid input controls or provenance")
        return value


@dataclass
class Recording:
    match: str
    map_id: str
    map_sha256: str
    roster: dict[str, tuple[str, str, bool]] = field(default_factory=dict)
    inputs: list[Controls] = field(default_factory=list)
    observations: dict[tuple[str, int], tuple[float, ...]] = field(default_factory=dict)
    frames: dict[tuple[str, int], tuple[int, int]] = field(default_factory=dict)
    winner: str = "-"
    reason: str = ""
    end_tick: int = -1
    capabilities: set[str] = field(default_factory=set)
    server_input: dict[tuple[str, int], bool] = field(default_factory=dict)
    server_actions: Counter[str] = field(default_factory=Counter)


# Version 4 adds structured occurrence rows (ballot, kills, chat, world changes,
# projectiles, abilities, effects, killstreaks and pulses) beside the training
# rows; its frames, inputs and observations are those of version 3. Training
# reads neither, so each is only checked for its shape and tick.
READABLE_VERSIONS = ("3", "4")
OCCURRENCE_FIELDS = {"B": 7, "J": 10, "A": 5, "U": 6, "K": 5, "C": 6, "V": None, "D": None, "S": 5}


def occurrence(row: list[str]) -> None:
    expected = OCCURRENCE_FIELDS[row[0]]
    if expected is not None and len(row) != expected:
        raise ValueError(f"invalid {row[0]} occurrence size")
    if row[0] == "V" and (len(row) < 5 or len(row) % 2 == 0):
        raise ValueError("a ballot pairs each map with its votes")
    if row[0] == "D" and len(row) < 7:
        raise ValueError("invalid kill occurrence size")
    if int(row[1]) < 0:
        raise ValueError("negative occurrence tick")


def read(stream: TextIO) -> Recording:
    record: Recording | None = None
    version = ""
    ended = False
    paid: set[str] = set()
    count = len(features())
    for number, line in enumerate(stream, 1):
        row = line.rstrip("\n").split("\t")
        tag = row[0]
        try:
            if ended and tag != "P":
                raise ValueError("only settlement rows may follow the end row")
            if tag == "H":
                if record is not None or len(row) != 7 or row[1] not in READABLE_VERSIONS:
                    raise ValueError("training requires exactly one schema 3 or 4 header")
                version = row[1]
                if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", row[3]):
                    raise ValueError("invalid map identity")
                if not re.fullmatch(r"[a-f0-9]{64}", row[4]):
                    raise ValueError("invalid map terrain digest")
                int(row[5])
                if not row[6]:
                    raise ValueError("missing combat rules identity")
                record = Recording(str(UUID(row[2])), row[3], row[4])
            elif record is None:
                raise ValueError("row before header")
            elif tag == "R":
                if (
                    len(row) != 5
                    or row[1] in record.roster
                    or row[2] not in ("RED", "BLUE", "GREEN", "YELLOW", "PURPLE")
                ):
                    raise ValueError("invalid or duplicate roster row")
                record.roster[row[1]] = (row[2], row[3], boolean(row[4]))
            elif tag == "N":
                record.inputs.append(Controls.parse(row))
            elif tag == "O":
                if len(row) != count + 4 or row[3] != CONTRACT_ID:
                    raise ValueError("observation contract mismatch")
                key = (row[2], int(row[1]))
                if key in record.observations or key[1] < 0:
                    raise ValueError("duplicate or negative observation tick")
                record.observations[key] = tuple(float32(float(value)) for value in row[4:])
            elif tag == "F":
                if len(row) != 11:
                    raise ValueError("invalid frame size")
                key = (row[2], int(row[1]))
                yaw, health = int(row[6]), int(row[8])
                if key in record.frames or key[1] < 0 or not 0 <= yaw <= 255 or health < 0:
                    raise ValueError("invalid or duplicate frame")
                record.frames[key] = (yaw, health)
            elif tag == "X":
                if (
                    ended
                    or len(row) != 4
                    or row[2] not in ("RED", "BLUE", "GREEN", "YELLOW", "PURPLE", "-")
                    or int(row[1]) < 0
                    or row[3] not in ("LAST_TEAM_STANDING", "DRAW", "STOPPED")
                    or (row[2] != "-") != (row[3] == "LAST_TEAM_STANDING")
                ):
                    raise ValueError("invalid or duplicate end row")
                record.winner, record.reason = row[2], row[3]
                record.end_tick = int(row[1])
                ended = True
            elif tag == "P":
                if (
                    not ended
                    or len(row) != 3
                    or row[1] not in record.roster
                    or record.roster[row[1]][2]
                    or row[1] in paid
                    or not -(2**63) <= int(row[2]) < 2**63
                ):
                    raise ValueError("invalid or duplicate settlement row")
                paid.add(row[1])
            elif tag in OCCURRENCE_FIELDS:
                if version != "4":
                    raise ValueError(f"occurrence row {tag} requires schema 4")
                occurrence(row)
            elif tag == "E" and row[2:3] == ["capabilities"]:
                if len(row) != 5 or row[1:4] != ["0", "capabilities", "match"]:
                    raise ValueError("invalid recording capabilities")
                record.capabilities.update(row[4].split(","))
            elif tag == "E" and row[2:3] == ["server-input"]:
                if (
                    len(row) != 5
                    or row[3] not in record.roster
                    or record.roster[row[3]][2]
                    or row[4] not in ("present", "absent")
                ):
                    raise ValueError("invalid server input status")
                key = (row[3], int(row[1]))
                if key[1] < 0 or key in record.server_input:
                    raise ValueError("duplicate or negative server input status tick")
                record.server_input[key] = row[4] == "present"
            elif tag == "E" and len(row) == 5 and row[2] in ("player-swing", "player-interact"):
                if row[3] not in record.roster or record.roster[row[3]][2] or int(row[1]) < 0:
                    raise ValueError("invalid server player action")
                record.server_actions[row[2]] += 1
            elif tag not in ("E", "I"):
                raise ValueError(f"unknown row {tag}")
        except (ValueError, IndexError) as error:
            raise ValueError(f"line {number}: {error}") from error
    if record is None or not ended or not record.roster:
        raise ValueError("incomplete recording")
    if record.server_input and (
        "server-input-v1" not in record.capabilities or any(tick > record.end_tick for _, tick in record.server_input)
    ):
        raise ValueError("server input status outside its declared recording")
    for key in (*record.observations, *record.frames):
        if key[0] not in record.roster:
            raise ValueError("sample refers to an unknown actor")
        if key[1] > record.end_tick:
            raise ValueError("sample extends beyond the match end")
    if record.winner != "-" and not any(team == record.winner for team, _, _ in record.roster.values()):
        raise ValueError("winner is not a rostered team")
    last: dict[str, Controls] = {}
    last_sequence: dict[str, int] = {}
    for control in record.inputs:
        if control.tick > record.end_tick:
            raise ValueError("input extends beyond the match end")
        if control.actor not in record.roster or record.roster[control.actor][2]:
            raise ValueError("input actor must be a rostered human")
        previous = last.get(control.actor)
        if (previous and control.tick <= previous.tick) or (
            control.sequence >= 0 and control.sequence <= last_sequence.get(control.actor, -1)
        ):
            raise ValueError("duplicate or out-of-order human inputs")
        last[control.actor] = control
        if control.sequence >= 0:
            last_sequence[control.actor] = control.sequence
    return record


def action(control: Controls, observed_yaw: int) -> Action:
    # Human keys use the client's look direction. Convert to the acknowledged
    # observation's basis so a camera turn is not mislabeled as a movement turn.
    forward = int(bool(control.keys & 1)) - int(bool(control.keys & 2))
    side = int(bool(control.keys & 8)) - int(bool(control.keys & 4))
    delta = math.radians(control.yaw / 100 - observed_yaw * 360 / 256)
    # Positive Minecraft yaw rotates south (+Z) towards west (-X), which is
    # right relative to a south-facing observer. Keep that handedness here.
    f = forward * math.cos(delta) - side * math.sin(delta)
    s = forward * math.sin(delta) + side * math.cos(delta)
    if forward == side == 0:
        move = 4
    else:
        sector = math.floor(math.atan2(s, f) / (math.pi / 4) + 0.5)
        f, s = round(math.cos(sector * math.pi / 4)), round(math.sin(sector * math.pi / 4))
        move = (f + 1) * 3 + s + 1
    return {
        "move": move,
        "jump": int(bool(control.keys & 16)),
        "sneak": int(bool(control.keys & 32)),
        "sprint": int(bool(control.keys & 64)),
        "attack": int(control.attack),
    }


def sequences(record: Recording, *, combatants: int = 2) -> tuple[list[CombatSequence], Counter[str]]:
    chunks: list[CombatSequence] = []
    counts: Counter[str] = Counter()
    if record.reason not in ("LAST_TEAM_STANDING", "DRAW"):
        counts["incomplete_duel"] = len(record.inputs)
        return chunks, counts
    names = features()
    hp, known = names.index("HP"), names.index("TARGET_KNOWN")
    current: dict[str, list[Sample]] = {}
    previous: dict[str, Controls] = {}

    def finish(actor: str) -> None:
        samples = current.pop(actor, [])
        if len(samples) >= 2:
            chunks.append(
                {
                    "match": record.match,
                    "map_id": record.map_id,
                    "map_sha256": record.map_sha256,
                    "actor": actor,
                    "won": record.roster[actor][0] == record.winner,
                    "reason": record.reason,
                    "samples": samples,
                }
            )
            counts["accepted"] += len(samples)
        else:
            counts["isolated"] += len(samples)

    for control in record.inputs:
        actor = control.actor
        obs_key = (actor, control.observation_tick)
        obs = record.observations.get(obs_key)
        frame = record.frames.get(obs_key)
        reason = ""
        if len(record.roster) != combatants:
            reason = "wrong_match_size"
        elif record.roster[actor][1] != "trooper":
            reason = "other_kit"
        elif control.source != "HUMAN":
            reason = control.source.lower()
        elif not 0 <= control.tick - control.observation_tick <= 2:
            reason = "stale_or_unacknowledged"
        elif obs is None or frame is None:
            reason = "observation_gap"
        elif obs[hp] <= 0 or obs[known] != 1:
            reason = "outside_combat"
        elif (
            control.use
            or control.slot != SWORD_SLOT
            or obs[names.index("USING_ITEM")] > 0
            or obs[names.index("SLOT")] != SWORD_SLOT / 8
        ):
            reason = "authored_item_action"
        if reason:
            counts[reason] += 1
            finish(actor)
            previous.pop(actor, None)
            continue
        old = previous.get(actor)
        if old and (
            control.tick != old.tick + 1
            or control.sequence != old.sequence + 1
            or not 0 <= control.observation_tick - old.observation_tick <= 1
        ):
            counts["sequence_breaks"] += 1
            finish(actor)
        assert obs is not None and frame is not None
        current.setdefault(actor, []).append(
            {
                "tick": control.tick,
                "sequence": control.sequence,
                "observation_tick": control.observation_tick,
                "observation": obs,
                "action": action(control, frame[0]),
            }
        )
        previous[actor] = control
    for actor in list(current):
        finish(actor)
    return chunks, counts


def action_counts(chunks: list[CombatSequence]) -> dict[str, dict[str, int]]:
    counts = {
        head: {str(index): 0 for index in range(size)}
        for head, size in (("move", 9), ("jump", 2), ("sneak", 2), ("sprint", 2), ("attack", 2))
    }
    for chunk in chunks:
        for sample in chunk["samples"]:
            value = sample["action"]
            for head, index in (
                ("move", value["move"]),
                ("jump", value["jump"]),
                ("sneak", value["sneak"]),
                ("sprint", value["sprint"]),
                ("attack", value["attack"]),
            ):
                counts[head][str(index)] += 1
    return counts


def movement_sequences(
    record: Recording,
    *,
    verified: bool,
) -> tuple[list[MovementSequence], Counter[str]]:
    counts: Counter[str] = Counter()
    if not verified:
        counts["unverified_recording"] = len(record.inputs)
        return [], counts
    if "server-input-v1" not in record.capabilities:
        counts["unknown_movement_source"] = len(record.inputs)
        return [], counts
    if record.reason == "STOPPED" or any(control.source == "AUTOMATED" for control in record.inputs):
        counts["stopped_or_automated"] = len(record.inputs)
        return [], counts

    chunks: list[MovementSequence] = []
    pending: dict[str, list[MovementSample]] = {}
    observed: dict[str, bool] = {}
    changes: dict[str, deque[tuple[int, bool]]] = defaultdict(deque)
    for (actor, tick), status in sorted(record.server_input.items()):
        changes[actor].append((tick, status))
    hp = features().index("HP")

    def finish(actor: str) -> None:
        samples = pending.pop(actor, [])
        if len(samples) >= 2:
            chunks.append({"match": record.match, "actor": actor, "kit": record.roster[actor][1], "samples": samples})
            counts["accepted"] += len(samples)
        else:
            counts["isolated"] += len(samples)

    for control in record.inputs:
        actor = control.actor
        current = (actor, control.tick)
        while changes[actor] and changes[actor][0][0] <= control.tick:
            _, observed[actor] = changes[actor].popleft()
        previous = (actor, control.tick - 1)
        observation = record.observations.get(previous)
        frame = record.frames.get(previous)
        if control.source != "MISSING" or not observed.get(actor, False):
            counts["no_server_movement_label"] += 1
        elif observation is None or frame is None or current not in record.frames:
            counts["observation_gap"] += 1
        elif observation[hp] <= 0 or record.frames[current][1] <= 0:
            counts["outside_live_play"] += 1
        else:
            samples = pending.get(actor)
            if samples and samples[-1]["tick"] + 1 != control.tick:
                finish(actor)
            labels = action(control, frame[0])
            pending.setdefault(actor, []).append(
                {
                    "tick": control.tick,
                    "observation_tick": previous[1],
                    "observation": observation,
                    "action": {
                        "move": labels["move"],
                        "jump": labels["jump"],
                        "sneak": labels["sneak"],
                        "sprint": labels["sprint"],
                    },
                }
            )
            continue
        finish(actor)
    for actor in list(pending):
        finish(actor)
    return chunks, counts


def movement_dataset(paths: list[Path], args: argparse.Namespace) -> None:
    verified = {} if args.verified_manifest is None else json.loads(args.verified_manifest.read_text(encoding="utf-8"))
    if not isinstance(verified, dict) or any(
        not isinstance(digest, str) or re.fullmatch(r"[0-9a-f]{64}", digest) is None for digest in verified.values()
    ):
        raise ValueError("verified manifest must map match IDs to reviewed recording SHA-256 values")
    chunks: list[MovementSequence] = []
    counts: Counter[str] = Counter()
    coverage: Counter[str] = Counter()
    sources: dict[str, str] = {}
    maps: dict[str, dict[str, str]] = {}
    for path in paths:
        with gzip.open(path, "rt", encoding="utf-8") as stream:
            record = read(stream)
        if record.match in sources:
            raise ValueError("duplicate match recording")
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        approved = verified.get(record.match)
        if approved is not None and approved != digest:
            raise ValueError(f"verified recording checksum mismatch for {record.match}")
        sources[record.match] = digest
        maps[record.match] = {"id": record.map_id, "sha256": record.map_sha256}
        humans = {actor for actor, (_, _, bot) in record.roster.items() if not bot}
        coverage["human_roster_entries"] += len(humans)
        coverage["humans_with_inputs"] += len({control.actor for control in record.inputs})
        coverage["humans_with_observations"] += len(humans.intersection(actor for actor, _ in record.observations))
        coverage["humans_with_server_movement"] += len(
            {actor for (actor, _), present in record.server_input.items() if present}
        )
        coverage.update(f"inputs_{control.source.lower()}" for control in record.inputs)
        coverage.update(record.server_actions)
        sequences, rejected = movement_sequences(record, verified=approved == digest)
        chunks.extend(sequences)
        counts.update(rejected)
    usable = sorted({chunk["match"] for chunk in chunks})
    report = {
        "matches": len(sources),
        "usable_matches": len(usable),
        "segments": len(chunks),
        "counts": dict(counts),
        "usable_seconds": counts["accepted"] / 20,
        "coverage": dict(coverage),
    }
    if args.mode == "export":
        if args.output is None or args.verified_manifest is None:
            raise ValueError("server-movement export requires --output and --verified-manifest")
        if not any(sample["action"]["move"] != 4 for chunk in chunks for sample in chunk["samples"]):
            raise ValueError("server-movement export requires non-idle movement")
        split = split_matches(usable, args.seed)
        args.output.mkdir(parents=True, exist_ok=False)
        files: dict[str, str] = {}
        for name in ("train", "validation", "test"):
            path = args.output / f"{name}.jsonl"
            with path.open("w", encoding="utf-8") as stream:
                for chunk in chunks:
                    if split[chunk["match"]] == name:
                        stream.write(json.dumps(chunk, allow_nan=False) + "\n")
            files[path.name] = hashlib.sha256(path.read_bytes()).hexdigest()
        manifest = {
            "schema": 1,
            "provenance": "server-movement-v1",
            "contract": CONTRACT_ID,
            "contract_sha256": hashlib.sha256(CONTRACT.read_bytes()).hexdigest(),
            "features": features(),
            "tick_hz": 20,
            "observation_lag_ticks": 1,
            "action": {"move": 9, "jump": 2, "sneak": 2, "sprint": 2},
            "masked_actions": ["attack", "use"],
            "seed": args.seed,
            "split": split,
            "sources_sha256": {match: sources[match] for match in usable},
            "maps": {match: maps[match] for match in usable},
            "files_sha256": files,
            "report": report,
        }
        (args.output / "manifest.json").write_text(
            json.dumps(manifest, indent=2, allow_nan=False) + "\n", encoding="utf-8"
        )
    print(json.dumps(report, indent=2, allow_nan=False))


def split_matches(matches: list[str], seed: int) -> dict[str, str]:
    if len(matches) < 10 or len(set(matches)) != len(matches):
        raise ValueError("export requires at least 10 distinct usable matches")
    ordered = sorted(matches)
    random.Random(seed).shuffle(ordered)
    held_out = max(1, len(ordered) // 10)
    return {
        match: ("test" if index < held_out else "validation" if index < 2 * held_out else "train")
        for index, match in enumerate(ordered)
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("inspect", "export"))
    parser.add_argument("recordings", nargs="+", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--combatants", type=int, default=2)
    parser.add_argument("--seed", type=int, default=17)
    parser.add_argument("--source", choices=("exact-control", "server-movement"), default="exact-control")
    parser.add_argument("--verified-manifest", type=Path)
    args = parser.parse_args()
    if args.combatants < 2:
        parser.error("--combatants must be at least 2")
    paths = sorted(
        {path for item in args.recordings for path in (item.rglob("*.rwfrec.gz") if item.is_dir() else [item])}
    )
    if not paths:
        parser.error("no recordings found")
    if args.source == "server-movement":
        movement_dataset(paths, args)
        return
    if args.verified_manifest is not None:
        parser.error("--verified-manifest is for server-movement recordings")
    all_chunks: list[CombatSequence] = []
    totals: Counter[str] = Counter()
    matches: set[str] = set()
    sources: dict[str, str] = {}
    maps: dict[str, dict[str, str]] = {}
    for path in paths:
        with gzip.open(path, "rt", encoding="utf-8") as stream:
            record = read(stream)
        if record.match in matches:
            raise ValueError("duplicate match recording")
        matches.add(record.match)
        chunks, counts = sequences(record, combatants=args.combatants)
        all_chunks.extend(chunks)
        totals.update(counts)
        sources[record.match] = hashlib.sha256(path.read_bytes()).hexdigest()
        maps[record.match] = {"id": record.map_id, "sha256": record.map_sha256}
    usable = sorted({str(chunk["match"]) for chunk in all_chunks})
    report = {
        "matches": len(matches),
        "usable_matches": len(usable),
        "segments": len(all_chunks),
        "counts": dict(totals),
        "usable_seconds": totals["accepted"] / 20,
        "action_counts": action_counts(all_chunks),
    }
    if args.mode == "export":
        if args.output is None:
            parser.error("export requires --output")
        histograms = action_counts(all_chunks)
        if histograms["attack"]["1"] == 0 or histograms["move"]["4"] == totals["accepted"]:
            raise ValueError("demonstrations must include attacks and movement; idle captures are not training data")
        split = split_matches(usable, args.seed)
        args.output.mkdir(parents=True, exist_ok=False)
        for name in ("train", "validation", "test"):
            with (args.output / f"{name}.jsonl").open("w", encoding="utf-8") as stream:
                for chunk in all_chunks:
                    if split[str(chunk["match"])] == name:
                        stream.write(json.dumps(chunk, allow_nan=False) + "\n")
        manifest = {
            "schema": 3,
            "contract": CONTRACT_ID,
            "contract_sha256": hashlib.sha256(CONTRACT.read_bytes()).hexdigest(),
            "features": features(),
            "tick_hz": 20,
            "max_ack_age_ticks": 2,
            "action": {"move": 9, "jump": 2, "sneak": 2, "sprint": 2, "attack": 2},
            "kit": "trooper",
            "sword_slot": SWORD_SLOT,
            "combatants": args.combatants,
            "seed": args.seed,
            "split": split,
            "sources_sha256": sources,
            "maps": maps,
            "evaluation_scope": "new-matches-on-known-maps",
            "provenance": "human-control-schema-3",
            "files_sha256": {
                f"{name}.jsonl": hashlib.sha256((args.output / f"{name}.jsonl").read_bytes()).hexdigest()
                for name in ("train", "validation", "test")
            },
            "report": report,
        }
        (args.output / "manifest.json").write_text(
            json.dumps(manifest, indent=2, allow_nan=False) + "\n", encoding="utf-8"
        )
    print(json.dumps(report, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
