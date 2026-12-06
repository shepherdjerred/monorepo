import { expect, test } from "vitest";
import { RawMatchSchema } from "@scout-for-lol/data";
import {
  ABORTED_GAME_REPLAY_REASON,
  parseObservedReplayProvenance,
  replayProvenanceFromMatch,
} from "./provenance.ts";
import {
  selectReplayEvidence,
  type ReplayEvidence,
} from "./evidence-selection.ts";

const match = RawMatchSchema.parse(
  await Bun.file("../../testdata/rift.json").json(),
);
const outcome = replayProvenanceFromMatch(match, match.metadata.participants);
if (outcome.kind !== "provenance")
  throw new Error("Replay fixture has no participants");
const provenance = outcome.provenance;
const client: ReplayEvidence = {
  platformId: "NA1",
  authority: "observed",
  provenance,
};

test("a bare replay game ID cannot choose between platforms", () => {
  const european = { ...client, platformId: "EUW1" };
  expect(selectReplayEvidence([client, european], null)).toBeNull();
  expect(selectReplayEvidence([client, european], "euw1")).toMatchObject({
    platformId: "EUW1",
  });
});

test("archives pin the fingerprint and equal-authority contradictions wait", () => {
  const contradictory = {
    ...client,
    provenance: {
      ...client.provenance,
      gameDurationSeconds: client.provenance.gameDurationSeconds + 30,
    },
  };
  expect(selectReplayEvidence([client, contradictory], null)).toBeNull();
  expect(
    selectReplayEvidence(
      [contradictory, { ...client, authority: "archived" }],
      null,
    ),
  ).toEqual({ ...client.provenance, platformId: "NA1" });
});

test("replayProvenanceFromMatch marks aborted games and preserves omitted endOfGameResult", () => {
  const abortedMatch = {
    ...match,
    info: { ...match.info, endOfGameResult: "Abort_TooFewPlayers" },
  };
  expect(
    replayProvenanceFromMatch(abortedMatch, match.metadata.participants),
  ).toEqual({
    kind: "aborted",
    reason: ABORTED_GAME_REPLAY_REASON,
  });

  const { endOfGameResult: _omitted, ...infoWithoutResult } = match.info;
  expect(
    replayProvenanceFromMatch(
      { ...match, info: infoWithoutResult },
      match.metadata.participants,
    ),
  ).toMatchObject({ kind: "provenance" });
});

test("parseObservedReplayProvenance detects Abort_TooFewPlayers from LCU fixtures", async () => {
  const abortedLcuGame: unknown = await Bun.file(
    "../../testdata/lcu/lcu-game-bot-custom.json",
  ).json();
  expect(
    parseObservedReplayProvenance({
      payload: { data: abortedLcuGame },
      localPuuid: "p".repeat(78),
      leaguePatch: "16.19.823.722",
      requestedGameId: "5653248720",
      requestedPlatformId: "NA1",
    }),
  ).toEqual({
    kind: "aborted",
    reason: ABORTED_GAME_REPLAY_REASON,
  });

  // Zero-duration aborted games with missing stats also classify as aborted.
  expect(
    parseObservedReplayProvenance({
      payload: {
        data: {
          gameId: 999,
          platformId: "NA1",
          gameDuration: 0,
          endOfGameResult: "Abort_TooFewPlayers",
          participantIdentities: [],
          participants: [],
        },
      },
      localPuuid: "p".repeat(78),
      leaguePatch: "16.19.823.722",
      requestedGameId: "999",
      requestedPlatformId: "NA1",
    }),
  ).toEqual({
    kind: "aborted",
    reason: ABORTED_GAME_REPLAY_REASON,
  });
});
