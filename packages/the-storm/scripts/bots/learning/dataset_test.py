"""Meaningful data gates: leakage, provenance, alignment and recurrent resets."""

import gzip
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from io import StringIO
from pathlib import Path

from dataset import Controls, action, action_counts, features, movement_sequences, read, sequences, split_matches


def fixture(inputs: list[str]) -> str:
    values = [0.0] * len(features())
    values[features().index("HP")] = 1
    values[features().index("TARGET_KNOWN")] = 1
    values[features().index("SLOT")] = 1 / 8
    obs = "\t".join(str(value) for value in values)
    rows = [
        "H\t3\t00000000-0000-0000-0000-000000000001\tyard\t" + "a" * 64 + "\t42\trules",
        "R\tp1\tRED\ttrooper\tfalse",
        "R\tp2\tBLUE\ttrooper\ttrue",
    ]
    for tick in range(12):
        rows.append(f"O\t{tick}\tp1\trwf-combat-v1\t{obs}")
        rows.append(f"F\t{tick}\tp1\t0\t0\t0\t0\t0\t80\t1\t0")
    return "\n".join(rows + inputs + ["X\t12\tRED\tLAST_TEAM_STANDING"]) + "\n"


def human(tick: int, sequence: int | None = None, ack: int | None = None) -> str:
    return (
        f"N\t{tick}\tp1\t65\t0\t0\ttrue\tfalse\t1\t"
        f"{tick if sequence is None else sequence}\t{tick if ack is None else ack}\tHUMAN"
    )


class DatasetTest(unittest.TestCase):
    def test_movement_export_can_train_without_attack_labels(self) -> None:
        storm = Path(__file__).resolve().parents[3]
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            recordings = root / "recordings"
            recordings.mkdir()
            verified = {}
            for index in range(10):
                match = f"00000000-0000-0000-0000-{index + 100:012d}"
                rows = [f"N\t{tick}\tp1\t65\t0\t0\tfalse\tfalse\t1\t-1\t-1\tMISSING" for tick in range(1, 5)]
                original = fixture(rows).replace("00000000-0000-0000-0000-000000000001", match)
                marked = original.replace(
                    "X\t12\t", "E\t0\tcapabilities\tmatch\tserver-input-v1\nE\t1\tserver-input\tp1\tpresent\nX\t12\t"
                )
                path = recordings / f"{match}.rwfrec.gz"
                path.write_bytes(gzip.compress(marked.encode(), mtime=0))
                verified[match] = hashlib.sha256(path.read_bytes()).hexdigest()
            reviewed = root / "verified.json"
            reviewed.write_text(json.dumps(verified), encoding="utf-8")
            output = root / "movement"
            subprocess.run(
                [
                    sys.executable,
                    str(storm / "scripts/bots/learning/dataset.py"),
                    "export",
                    str(recordings),
                    "--source",
                    "server-movement",
                    "--verified-manifest",
                    str(reviewed),
                    "--output",
                    str(output),
                ],
                check=True,
                capture_output=True,
                text=True,
            )
            result = subprocess.run(
                [sys.executable, str(storm / "tools/learning/movement/baseline.py"), str(output), "--epochs", "1"],
                check=True,
                capture_output=True,
                text=True,
            )
            report = json.loads(result.stdout)
            self.assertEqual(report["train_samples"], 32)
            self.assertEqual(report["test"]["samples"], 4)
            self.assertEqual(set(report["test"]["accuracy"]), {"move", "jump", "sneak", "sprint"})

    def test_server_movement_uses_preceding_observation_and_masks_buttons(self) -> None:
        inputs = [f"N\t{tick}\tp1\t65\t0\t0\tfalse\tfalse\t1\t-1\t-1\tMISSING" for tick in (0, 1, 2, 3, 5, 6, 8, 9)]
        original = fixture(inputs)
        marked = original.replace(
            "X\t12\t",
            "E\t0\tcapabilities\tmatch\tserver-input-v1\n"
            "E\t2\tserver-input\tp1\tpresent\n"
            "E\t7\tserver-input\tp1\tabsent\nX\t12\t",
        )
        record = read(StringIO(marked))
        chunks, counts = movement_sequences(record, verified=True)
        self.assertEqual([[sample["tick"] for sample in chunk["samples"]] for chunk in chunks], [[2, 3], [5, 6]])
        sample = chunks[0]["samples"][0]
        self.assertEqual(sample["observation_tick"], 1)
        self.assertEqual(sample["action"], {"move": 7, "jump": 0, "sneak": 0, "sprint": 1})
        self.assertEqual(counts["no_server_movement_label"], 4)
        self.assertEqual(sequences(record)[0], [])
        self.assertEqual(movement_sequences(record, verified=False)[0], [])
        self.assertEqual(movement_sequences(read(StringIO(original)), verified=True)[0], [])

        automated = marked.replace("X\t12\t", human(10).replace("HUMAN", "AUTOMATED") + "\nX\t12\t")
        self.assertEqual(movement_sequences(read(StringIO(automated)), verified=True)[0], [])
        stopped = marked.replace("RED\tLAST_TEAM_STANDING", "-\tSTOPPED")
        self.assertEqual(movement_sequences(read(StringIO(stopped)), verified=True)[0], [])

    def test_original_map_identity_and_four_team_outcomes_are_preserved(self) -> None:
        text = fixture([human(0), human(1)]).replace("\tyard\t", "\tcors-path\t")
        text = text.replace("\tRED\t", "\tPURPLE\t").replace("\tBLUE\t", "\tGREEN\t")
        record = read(StringIO(text))
        chunks, _ = sequences(record)
        self.assertEqual(record.map_id, "cors-path")
        self.assertEqual(chunks[0]["map_id"], "cors-path")
        self.assertEqual(chunks[0]["map_sha256"], "a" * 64)
        self.assertTrue(chunks[0]["won"])
        for malformed in (text.replace("\tcors-path\t", "\t../cors-path\t"), text.replace("a" * 64, "unknown")):
            with self.assertRaises(ValueError):
                read(StringIO(malformed))

    def test_action_coverage_counts_only_accepted_human_samples(self) -> None:
        text = fixture(
            [
                human(0),
                human(1),
                human(2).replace("\tHUMAN", "\tAUTOMATED"),
                human(3).replace("\t65\t", "\t0\t").replace("\ttrue\tfalse", "\tfalse\tfalse"),
                human(4).replace("\t65\t", "\t0\t").replace("\ttrue\tfalse", "\tfalse\tfalse"),
            ]
        )
        chunks, _ = sequences(read(StringIO(text)))
        counts = action_counts(chunks)
        self.assertEqual(counts["attack"], {"0": 2, "1": 2})
        self.assertEqual(counts["move"]["4"], 2)
        self.assertEqual(counts["move"]["7"], 2)
        self.assertEqual(sum(counts["move"].values()), 4)

    def test_gaps_automation_and_stale_observations_reset_sequences(self) -> None:
        record = read(
            StringIO(
                fixture(
                    [
                        human(0),
                        human(1),
                        "N\t2\tp1\t65\t0\t0\ttrue\tfalse\t0\t2\t2\tAUTOMATED",
                        human(3),
                        human(4),
                        "N\t5\tp1\t0\t0\t0\tfalse\tfalse\t0\t-1\t-1\tMISSING",
                        human(6),
                        human(7),
                        human(8, ack=4),
                        human(9),
                        human(10),
                    ]
                )
            )
        )
        chunks, counts = sequences(record)
        self.assertEqual(
            [[sample["tick"] for sample in chunk["samples"]] for chunk in chunks], [[0, 1], [3, 4], [6, 7], [9, 10]]
        )
        self.assertEqual(counts["accepted"], 8)
        self.assertEqual(counts["automated"], 1)
        self.assertEqual(counts["missing"], 1)
        self.assertEqual(counts["stale_or_unacknowledged"], 1)

    def test_packet_sequence_loss_is_not_interpolated(self) -> None:
        record = read(StringIO(fixture([human(0), human(1), human(2, 4), human(3, 5)])))
        chunks, counts = sequences(record)
        self.assertEqual([len(chunk["samples"]) for chunk in chunks], [2, 2])
        self.assertEqual(counts["sequence_breaks"], 1)

    def test_missing_samples_cannot_hide_a_replayed_packet_sequence(self) -> None:
        text = fixture([human(0), "N\t1\tp1\t0\t0\t0\tfalse\tfalse\t1\t-1\t-1\tMISSING", human(2, 0)])
        with self.assertRaises(ValueError):
            read(StringIO(text))

    def test_alignment_uses_acknowledged_observation_and_client_yaw(self) -> None:
        row = human(2, ack=0).replace("\t65\t0\t0\t", "\t65\t9000\t0\t")
        control = Controls.parse(row.split("\t"))
        self.assertEqual(action(control, 0), {"move": 5, "jump": 0, "sneak": 0, "sprint": 1, "attack": 1})
        self.assertEqual(action(control, 64)["move"], 7)

    def test_camera_turns_preserve_world_movement_in_minecraft_coordinates(self) -> None:
        # At yaw 0 forward is +Z and right is -X. At yaw 90 forward is -X
        # and right is -Z; the same vectors must survive the observation basis.
        for keys, yaw, observed_yaw, move in (
            (1, 9000, 0, 5),
            (8, 9000, 0, 1),
            (1, 27000, 0, 3),
            (8, 27000, 0, 7),
            (1, 0, 128, 1),
            (8, 0, 128, 3),
        ):
            with self.subTest(keys=keys, yaw=yaw, observed_yaw=observed_yaw):
                control = Controls(0, "p1", keys, yaw, 0, False, False, 1, 0, 0, "HUMAN")
                self.assertEqual(action(control, observed_yaw)["move"], move)

    def test_corrupt_contract_and_old_recordings_fail_loudly(self) -> None:
        text = fixture([human(0), human(1)])
        for corrupt in (
            text.replace("rwf-combat-v1", "rwf-other"),
            text.replace("H\t3\t", "H\t2\t"),
            text.replace("rwf-combat-v1\t1\t", "rwf-combat-v1\tnan\t"),
            text + human(1) + "\n",
            text.replace("\tHUMAN", "\tALIEN"),
        ):
            with self.subTest(corrupt=corrupt[:50]), self.assertRaises(ValueError):
                read(StringIO(corrupt))

    def test_schema_four_reads_like_three_and_its_occurrences_are_checked(self) -> None:
        contract = (
            Path(__file__).resolve().parents[3] / "plugin/modules/snd/src/test/resources" / "schema-4-occurrences.json"
        )
        occurrences = json.loads(contract.read_text())
        three = fixture([human(0), human(1)])
        four = three.replace("H\t3\t", "H\t4\t").replace("X\t12\t", "\n".join(occurrences) + "\nX\t12\t")
        self.assertEqual(read(StringIO(four)), read(StringIO(three)))
        for corrupt in (
            three.replace("X\t12\t", occurrences[0] + "\nX\t12\t"),
            four.replace("V\t0\tyard\tyard\t2\tother\t1", "V\t0\tyard\tyard\t2\tother"),
            four.replace("K\t4\tp1\tcompass\t2", "K\t-4\tp1\tcompass\t2"),
            four.replace("U\t3\tp1\tspeed\t1\t200", "U\t3\tp1\tspeed\t1"),
            four.replace("H\t4\t", "H\t5\t"),
        ):
            with self.subTest(corrupt=corrupt[-120:]), self.assertRaises(ValueError):
                read(StringIO(corrupt))

    def test_match_settings_metadata_never_becomes_a_training_feature_or_label(self) -> None:
        original = fixture([human(0), human(1)])
        annotated = original.replace(
            "X\t12\t", 'E\t0\tsettings\tmatch\t{"version":1,"difficulty":"hard","seed":42}\nX\t12\t'
        )
        self.assertEqual(read(StringIO(annotated)), read(StringIO(original)))
        self.assertEqual(sequences(read(StringIO(annotated))), sequences(read(StringIO(original))))

    def test_split_is_deterministic_and_keeps_whole_matches_together(self) -> None:
        matches = [str(index) for index in range(20)]
        split = split_matches(matches, 17)
        self.assertEqual(split, split_matches(list(reversed(matches)), 17))
        self.assertEqual(list(split.values()).count("train"), 16)
        self.assertEqual(list(split.values()).count("validation"), 2)
        self.assertEqual(list(split.values()).count("test"), 2)
        with self.assertRaises(ValueError):
            split_matches(matches[:9], 17)
        with self.assertRaises(ValueError):
            split_matches([*matches, matches[0]], 17)

    def test_only_naturally_completed_duels_supply_human_segments(self) -> None:
        text = fixture([human(0), human(1)])
        stopped = read(StringIO(text.replace("RED\tLAST_TEAM_STANDING", "-\tSTOPPED")))
        chunks, counts = sequences(stopped)
        self.assertEqual(chunks, [])
        self.assertEqual(counts, {"incomplete_duel": 2})
        draw = read(StringIO(text.replace("RED\tLAST_TEAM_STANDING", "-\tDRAW")))
        chunks, counts = sequences(draw)
        self.assertEqual(counts["accepted"], 2)
        self.assertFalse(chunks[0]["won"])
        self.assertEqual(chunks[0]["reason"], "DRAW")

    def test_invalid_outcomes_and_samples_after_end_fail_loudly(self) -> None:
        text = fixture([human(0), human(1)])
        endings = ("-\tLAST_TEAM_STANDING", "RED\tDRAW", "RED\tSTOPPED", "RED\tunknown", "GREEN\tLAST_TEAM_STANDING")
        for ending in endings:
            with self.subTest(ending=ending), self.assertRaisesRegex(ValueError, "end row|winner"):
                read(StringIO(text.replace("RED\tLAST_TEAM_STANDING", ending)))
        for row in (human(2), "E\t12\tsettings\tmatch\tignored", "R\tp3\tGREEN\ttrooper\tfalse"):
            with self.subTest(row=row), self.assertRaisesRegex(ValueError, "follow the end row"):
                read(StringIO(text + row + "\n"))
        with self.assertRaisesRegex(ValueError, "beyond the match end"):
            read(StringIO(text.replace("X\t12\t", "X\t1\t")))
        with self.assertRaisesRegex(ValueError, "input extends"):
            read(StringIO(fixture([human(13, ack=11)])))

    def test_only_valid_human_settlements_may_follow_the_footer(self) -> None:
        text = fixture([human(0), human(1)])
        self.assertEqual(read(StringIO(text + "P\tp1\t50\n")), read(StringIO(text)))
        self.assertEqual(read(StringIO(text + "P\tp1\t-2\n")), read(StringIO(text)))
        for rows in (f"P\tp1\t{2**63}\n", "P\tp2\t50\n", "P\tunknown\t50\n", "P\tp1\t50\nP\tp1\t50\n", "P\tp1\n"):
            with self.subTest(rows=rows), self.assertRaisesRegex(ValueError, "settlement"):
                read(StringIO(text + rows))
        with self.assertRaisesRegex(ValueError, "settlement"):
            read(StringIO(text.replace("X\t12\t", "P\tp1\t50\nX\t12\t")))

    def test_healing_and_non_duel_recordings_are_not_pilot_labels(self) -> None:
        text = fixture([human(0), human(1)]).replace("\ttrue\tfalse\t1\t", "\ttrue\ttrue\t2\t")
        chunks, counts = sequences(read(StringIO(text)))
        self.assertEqual(chunks, [])
        self.assertEqual(counts["authored_item_action"], 2)
        chunks, counts = sequences(read(StringIO(fixture([human(0), human(1)]))), combatants=8)
        self.assertEqual(chunks, [])
        self.assertEqual(counts["wrong_match_size"], 2)


if __name__ == "__main__":
    unittest.main()
