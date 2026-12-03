import type { DetailMatch, DetailParticipant } from "./match-model.ts";

/** One block of the scoreboard: a team, or in Arena a duo. */
export type Side = {
  key: string;
  title: string;
  won: boolean;
  participants: readonly DetailParticipant[];
};

/** 1 becomes "1st", 12 "12th", 22 "22nd". */
export function ordinal(value: number): string {
  const tens = value % 100;
  if (tens >= 11 && tens <= 13) return `${value.toString()}th`;
  const suffix = new Map([
    [1, "st"],
    [2, "nd"],
    [3, "rd"],
  ]).get(value % 10);
  return `${value.toString()}${suffix ?? "th"}`;
}

function arenaSides(
  subteams: readonly { subteamId: number; participants: DetailParticipant[] }[],
  showResult: boolean,
): Side[] {
  return subteams.map((subteam) => {
    const first = subteam.participants[0];
    if (first === undefined) {
      throw new Error("Arena subteam has no participants");
    }
    return {
      key: `subteam-${subteam.subteamId.toString()}`,
      title:
        first.placement === null
          ? "Placement unavailable"
          : `${ordinal(first.placement)} place`,
      won: showResult && first.win,
      participants: subteam.participants,
    };
  });
}

function teamSides(
  match: DetailMatch,
  viewer: DetailParticipant,
  showResult: boolean,
): Side[] {
  const teams = match.teams.toSorted(
    (left, right) =>
      Number(right.teamId === viewer.teamId) -
      Number(left.teamId === viewer.teamId),
  );
  return teams.map((team, index) => ({
    key: `team-${team.teamId.toString()}`,
    title:
      teams.length === 2
        ? team.teamId === viewer.teamId
          ? "Your team"
          : "Their team"
        : `Team ${(index + 1).toString()}`,
    won: showResult && team.win,
    participants: team.participants,
  }));
}

/**
 * The scoreboard's blocks. An Arena game reads from its subteams, already in
 * placement order: its team ids pair competing duos, so grouping by team would
 * merge them. Any other game lists the viewer's team first.
 */
export function sidesOf(match: DetailMatch, viewer: DetailParticipant): Side[] {
  const showResult = !match.remake;
  return match.arenaSubteams === null
    ? teamSides(match, viewer, showResult)
    : arenaSides(match.arenaSubteams, showResult);
}
