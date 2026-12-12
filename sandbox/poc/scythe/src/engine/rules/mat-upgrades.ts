import {
  BOTTOM_RESOURCE_COST_TYPE,
  PLAYER_MATS,
  type PlayerMatSectionDef,
} from "#engine/data/player-mats.ts";
import type { EffectChoiceInput } from "#engine/types/commands.ts";
import type {
  BottomActionId,
  CanonicalGameState,
  GameConfig,
  PlayerState,
  TopActionId,
} from "#engine/types/state.ts";

type MatPlayer = Pick<PlayerState, "playerMat" | "upgradesDone">;
export type UpgradePair = NonNullable<EffectChoiceInput["chosenUpgradeTrack"]>;
export type SourceSocket = NonNullable<UpgradePair["sourceSocket"]>;
export type UpgradeSource = {
  topSectionIndex: number;
  sourceSocket: SourceSocket;
};
export type UpgradeDestination = {
  bottomSectionIndex: number;
  destinationSocket: number;
};
export const TOP_SOCKETS: Readonly<
  Record<TopActionId, readonly SourceSocket[]>
> = {
  move_gain: ["coin", "move"],
  bolster: ["power", "card"],
  trade: ["trade"],
  produce: ["produce"],
};
export const SOCKET_EFFECT: Readonly<Record<SourceSocket, string>> = {
  move: "Move up to 3 units",
  coin: "Gain 2 coins",
  power: "Bolster for 3 power",
  card: "Draw 2 combat cards",
  trade: "Trade for 2 popularity",
  produce: "Produce on 3 territories",
};

export function upgradesInColumn(
  player: MatPlayer,
  sectionIndex: number,
  part: 0 | 1,
): number {
  return player.upgradesDone.filter(
    (key) => Number(key.split(":")[part]) === sectionIndex,
  ).length;
}

export function topSocketOpen(
  player: MatPlayer,
  section: PlayerMatSectionDef,
  socket: SourceSocket,
  config: GameConfig,
): boolean {
  const rows = player.upgradesDone
    .map((key) => key.split(":"))
    .filter((row) => Number(row[0]) === section.sectionIndex);
  if (config.matRulesVersion === 1) {
    const level =
      socket === "produce"
        ? 2
        : TOP_SOCKETS[section.top.action].indexOf(socket) + 1;
    return rows.length >= level;
  }
  return rows.some((row) => row[2] === socket);
}

export function availableUpgradeSources(
  player: MatPlayer,
  config: GameConfig,
): UpgradeSource[] {
  return PLAYER_MATS[player.playerMat].sections.flatMap((section) => {
    const sockets = TOP_SOCKETS[section.top.action];
    if (config.matRulesVersion === 1) {
      const done = upgradesInColumn(player, section.sectionIndex, 0);
      const max = section.top.action === "trade" ? 1 : 2;
      const sourceSocket = sockets[done] ?? sockets[0];
      return sourceSocket !== undefined && done < max
        ? [{ topSectionIndex: section.sectionIndex, sourceSocket }]
        : [];
    }
    return sockets
      .filter((socket) => !topSocketOpen(player, section, socket, config))
      .map((sourceSocket) => ({
        topSectionIndex: section.sectionIndex,
        sourceSocket,
      }));
  });
}

export function availableUpgradeDestinations(
  player: MatPlayer,
  config?: GameConfig,
): UpgradeDestination[] {
  return PLAYER_MATS[player.playerMat].sections.flatMap((section) => {
    const used = player.upgradesDone
      .map((key) => key.split(":"))
      .filter((row) => Number(row[1]) === section.sectionIndex);
    const occupied = new Set(used.map((row, index) => Number(row[3] ?? index)));
    const vacant = Array.from(
      { length: section.bottom.maxUpgrades },
      (_, destinationSocket) => ({
        bottomSectionIndex: section.sectionIndex,
        destinationSocket,
      }),
    ).filter((destination) => !occupied.has(destination.destinationSocket));
    return config?.matRulesVersion === 1 ? vacant.slice(0, 1) : vacant;
  });
}

export function resolveUpgradePair(
  player: MatPlayer,
  config: GameConfig,
  pair: UpgradePair,
): UpgradeSource & UpgradeDestination {
  const source = availableUpgradeSources(player, config).find(
    (s) =>
      s.topSectionIndex === pair.topSectionIndex &&
      (s.sourceSocket === pair.sourceSocket ||
        (config.matRulesVersion === 1 && pair.sourceSocket === undefined)),
  );
  const destination = availableUpgradeDestinations(player, config).find(
    (d) =>
      d.bottomSectionIndex === pair.bottomSectionIndex &&
      (d.destinationSocket === pair.destinationSocket ||
        (config.matRulesVersion === 1 && pair.destinationSocket === undefined)),
  );
  if (!source || !destination || player.upgradesDone.length >= 6)
    throw new Error(
      "Choose an occupied green upgrade socket and a vacant bracketed red socket",
    );
  return { ...source, ...destination };
}

export function bottomQuote(
  player: MatPlayer,
  section: PlayerMatSectionDef,
  config: GameConfig,
) {
  const { action, baseCost, minCost, coinReward } = section.bottom;
  const cost = Math.max(
    minCost,
    baseCost - upgradesInColumn(player, section.sectionIndex, 1),
  );
  // The agricultural mat's printed Build and Enlist coin rewards were transposed in v1.
  const reward =
    config.matRulesVersion !== 1 &&
    player.playerMat === "agricultural" &&
    (action === "build" || action === "enlist")
      ? action === "build"
        ? 2
        : 3
      : coinReward;
  return { action, cost, coinReward: reward };
}

export function upgradeEffect(
  player: MatPlayer,
  source: UpgradeSource,
  destination: UpgradeDestination,
  config: GameConfig,
) {
  const section =
    PLAYER_MATS[player.playerMat].sections[destination.bottomSectionIndex];
  if (!section) throw new Error("Invalid bottom upgrade socket");
  const { action, cost } = bottomQuote(player, section, config);
  const benefit =
    config.matRulesVersion === 1 &&
    source.sourceSocket === "produce" &&
    upgradesInColumn(player, source.topSectionIndex, 0) === 0
      ? "Improve Produce (first of two legacy cubes)"
      : SOCKET_EFFECT[source.sourceSocket];
  return (
    benefit +
    " · " +
    action.charAt(0).toUpperCase() +
    action.slice(1) +
    " costs " +
    String(cost - 1) +
    " " +
    BOTTOM_RESOURCE_COST_TYPE[action]
  );
}
export function allPiecesPlaced(
  board: Pick<CanonicalGameState, "units" | "structures">,
  player: Pick<PlayerState, "seatIndex" | "upgradesDone" | "enlistedBonuses">,
  action: BottomActionId,
): boolean {
  switch (action) {
    case "upgrade":
      return player.upgradesDone.length === 6;
    case "enlist":
      return player.enlistedBonuses.length === 4;
    case "build":
      return !Object.values(board.structures).some(
        (s) => s.ownerSeat === player.seatIndex && s.location === null,
      );
    case "deploy":
      return !Object.values(board.units).some(
        (u) =>
          u.kind === "mech" &&
          u.ownerSeat === player.seatIndex &&
          u.location === null,
      );
  }
}
