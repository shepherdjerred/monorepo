import {
  type NonStandardLoadingScreenParticipant,
  type QueueType,
  type RawCurrentGameInfo,
  type StandardLoadingScreenParticipant,
  inferStandardLanesWithCurrentPriors,
  mayHavePartialRoster,
} from "@scout-for-lol/data/index.ts";
import {
  RecoverableLoadingScreenDataError,
  buildIncompleteLobbyMessage,
  buildLopsidedTeamMessage,
} from "./loading-screen-errors.ts";

function laneInferenceKey(index: number): string {
  return `participant:${index.toString()}`;
}

function buildStandardParticipant(
  participant: NonStandardLoadingScreenParticipant,
  lane: StandardLoadingScreenParticipant["lane"],
): StandardLoadingScreenParticipant {
  if (participant.team !== "blue" && participant.team !== "red") {
    throw new Error(
      "Standard loading-screen participant has non-standard team",
    );
  }
  return {
    ...participant,
    team: participant.team,
    lane,
  };
}

function assignTeamStandardLanes(input: {
  team: "blue" | "red";
  participants: readonly NonStandardLoadingScreenParticipant[];
  bots: readonly StandardLoadingScreenParticipant[];
  isCustomLobby: boolean;
  gameInfo: RawCurrentGameInfo;
  result: Map<number, StandardLoadingScreenParticipant>;
}): void {
  const { team, participants, bots, isCustomLobby, gameInfo, result } = input;
  const indexedTeam = participants
    .map((participant, index) => ({ participant, index }))
    .filter((entry) => entry.participant.team === team);
  const sideBots = bots.filter((bot) => bot.team === team).length;
  const sideSize = indexedTeam.length + sideBots;
  // Nobody on a side is broken in every mode, custom included.
  if (sideSize === 0 || (!isCustomLobby && sideSize !== 5)) {
    throw new RecoverableLoadingScreenDataError(
      buildLopsidedTeamMessage(team, sideSize, gameInfo),
    );
  }

  const inferable = indexedTeam.flatMap((entry) =>
    entry.participant.spell1Id === undefined ||
    entry.participant.spell2Id === undefined
      ? []
      : [
          {
            participantKey: laneInferenceKey(entry.index),
            championId: entry.participant.championId,
            spell1Id: entry.participant.spell1Id,
            spell2Id: entry.participant.spell2Id,
          },
        ],
  );

  if (
    indexedTeam.length !== 5 ||
    sideBots > 0 ||
    inferable.length !== indexedTeam.length
  ) {
    for (const entry of indexedTeam) {
      result.set(
        entry.index,
        buildStandardParticipant(entry.participant, undefined),
      );
    }
    return;
  }

  const inference = inferStandardLanesWithCurrentPriors(inferable);
  for (const assignment of inference.assignments) {
    const parsedIndex = Number(
      assignment.participantKey.replace("participant:", ""),
    );
    const participant = participants[parsedIndex];
    if (participant === undefined) {
      throw new Error(`Missing participant for ${assignment.participantKey}`);
    }
    result.set(
      parsedIndex,
      buildStandardParticipant(participant, assignment.lane),
    );
  }
}

/**
 * Assign lanes to a standard roster, keeping its shape honest.
 *
 * `bots` are already final — they carry the lane the client assigned — so they
 * are never handed to the inference. They still count as occupying their side:
 * in a game against bots, Riot's roster can leave a whole side empty, and that
 * side is not empty at all.
 */
export function inferStandardParticipants(
  participants: readonly NonStandardLoadingScreenParticipant[],
  bots: readonly StandardLoadingScreenParticipant[],
  gameInfo: RawCurrentGameInfo,
  queueType: QueueType | undefined,
): StandardLoadingScreenParticipant[] {
  const isCustomLobby = mayHavePartialRoster(queueType);
  const rosterSize = participants.length + bots.length;

  if (!isCustomLobby && rosterSize !== 10) {
    throw new RecoverableLoadingScreenDataError(
      buildIncompleteLobbyMessage(rosterSize, gameInfo),
    );
  }

  const result = new Map<number, StandardLoadingScreenParticipant>();
  for (const team of ["blue", "red"] as const) {
    assignTeamStandardLanes({
      team,
      participants,
      bots,
      isCustomLobby,
      gameInfo,
      result,
    });
  }

  const inferred = participants.map((_, index) => {
    const participant = result.get(index);
    if (participant === undefined) {
      throw new Error(
        `Lane inference did not produce participant at index ${index.toString()}`,
      );
    }
    return participant;
  });

  return [...inferred, ...bots];
}
