import { matchDetailFixture } from "./match-page.fixture.ts";
import type { MatchDetail } from "./match-model.ts";

/** Placement of each subteam, by subteam id: ids are not placements. */
const PLACEMENT_BY_SUBTEAM = [4, 6, 2, 8, 1, 5, 3, 7] as const;
/** The viewer's seat (0-based): the first of subteam 3, who placed second. */
const VIEWER_INDEX = 4;
const PARTNER_INDEX = 5;

/**
 * `consumerMatch.detail` for an Arena game: sixteen players in eight duos. Riot
 * gives two competing duos one team id, so `teams` merges them and only
 * `arenaSubteams`, sorted by placement, tells the duos apart.
 */
export function arenaDetailFixture(): MatchDetail {
  const base = matchDetailFixture();
  const roster = base.match.teams.flatMap((team) => team.participants);
  const viewer = roster.find((participant) => participant.selectedPlayer);
  const others = roster.filter((participant) => !participant.selectedPlayer);
  const partner = others.find(
    (participant) => participant.scoutAliases.length > 0,
  );
  if (viewer === undefined || partner === undefined) {
    throw new Error("Fixture has no viewer or tracked friend");
  }
  const participants = Array.from({ length: 16 }, (_, index) => {
    const subteamId = Math.floor(index / 2) + 1;
    const placement = PLACEMENT_BY_SUBTEAM[subteamId - 1] ?? null;
    const isViewer = index === VIEWER_INDEX;
    const template =
      index === VIEWER_INDEX
        ? viewer
        : index === PARTNER_INDEX
          ? partner
          : (others[index % others.length] ?? viewer);
    return {
      ...template,
      participantId: index + 1,
      teamId: 100 * Math.ceil(subteamId / 2),
      subteamId,
      placement,
      win: placement !== null && placement <= 4,
      selectedPlayer: isViewer,
      isViewer,
      position: "",
      riotId: { gameName: `Duo ${(index + 1).toString()}`, tagLine: "NA1" },
      // Only the viewer and the duo partner are tracked.
      scoutAliases:
        isViewer || index === PARTNER_INDEX ? template.scoutAliases : [],
      lpDelta: null,
    };
  });
  const arenaSubteams = PLACEMENT_BY_SUBTEAM.map((_, index) => ({
    subteamId: index + 1,
    participants: participants.filter(
      (participant) => participant.subteamId === index + 1,
    ),
  })).toSorted(
    (left, right) =>
      (left.participants[0]?.placement ?? Number.MAX_SAFE_INTEGER) -
      (right.participants[0]?.placement ?? Number.MAX_SAFE_INTEGER),
  );
  const teams = [100, 200, 300, 400].map((teamId) => {
    const members = participants.filter(
      (participant) => participant.teamId === teamId,
    );
    return {
      teamId,
      win: members[0]?.win ?? false,
      participants: members,
      objectives: { turrets: 0, inhibitors: 0, barons: 0, dragons: 0 },
    };
  });
  return {
    match: {
      ...base.match,
      queue: "arena",
      queueId: 1700,
      gameMode: "CHERRY",
      mapId: 30,
      arenaSubteams,
      teams,
      roleMatchups: null,
    },
    timeline: { ...base.timeline, coverage: null },
  };
}
