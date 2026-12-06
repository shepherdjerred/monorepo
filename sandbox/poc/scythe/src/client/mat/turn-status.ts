import { FACTIONS } from "#engine/data/factions.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";

function opponentTurn(
  player: ViewerPlayerState,
  viewedSeat: number,
  aiLabel: string,
) {
  const actor = player.displayName + "’s turn" + aiLabel;
  return player.seatIndex === viewedSeat
    ? actor
    : actor + " · " + FACTIONS[player.faction].name;
}

export function describeDecision(state: ViewerGameState, seat: number): string {
  const { turn, players } = state;
  const viewer = state.config.hotseatMode ? seat : state.viewerSeat;
  if (state.phase === "game_over") return "Game complete";
  const owner =
    state.phase === "auction"
      ? state.auction?.currentBidderSeat
      : turn.activeSeat;
  const player = owner == null ? undefined : players[owner];
  if (!player) return "Waiting for players";
  const aiLabel = player.aiDifficulty === null ? "" : " (AI)";
  const name = player.displayName + aiLabel;
  if (state.phase === "auction")
    return owner === viewer ? "Your bid" : name + " is bidding";
  const combat = combatDecision(state, viewer);
  if (combat !== null) return combat.detail;
  if (
    viewer !== null &&
    turn.overlapPriorSeat === viewer &&
    !turn.overlapPriorBottomDone
  )
    return "Finish your bottom action · " + name + " has started";
  if (owner !== viewer) return opponentTurn(player, seat, aiLabel);
  return turn.overlapPriorSeat !== null && turn.bottomRowCompleted
    ? "Waiting for previous player to finish"
    : "Your turn";
}

/** On a shared screen, finish the prior player's bottom action before passing. */
export function hotseatDecisionOwner(state: ViewerGameState): number | null {
  if (!state.config.hotseatMode || state.phase === "game_over") return null;
  const human = (seat: number | undefined | null): boolean =>
    seat != null && state.players[seat]?.aiDifficulty === null;
  if (state.phase === "auction") {
    const bidder = state.auction?.currentBidderSeat;
    return bidder !== undefined && human(bidder) ? bidder : null;
  }
  const combat = state.turn.activeCombat;
  if (combat !== null) {
    const participants = [combat.attackerSeat, combat.defenderSeat].filter(
      (seat) => human(seat),
    );
    if (combat.stage === "pre_combat")
      return (
        participants.find((seat) => {
          const p = state.players[seat];
          return (
            p !== undefined &&
            p.power >= 1 &&
            p.unlockedMechAbilities.includes("artillery")
          );
        }) ?? null
      );
    return (
      participants.find(
        (seat) =>
          (seat === combat.attackerSeat
            ? combat.attackerBidStatus
            : combat.defenderBidStatus) === "pending",
      ) ?? null
    );
  }
  const prior = state.turn.overlapPriorSeat;
  if (human(prior) && !state.turn.overlapPriorBottomDone) return prior;
  return human(state.turn.activeSeat) ? state.turn.activeSeat : null;
}

export function combatDecision(
  state: ViewerGameState,
  viewer: number | null,
): {
  readonly label: string;
  readonly detail: string;
  readonly waiting: boolean;
} | null {
  const { turn, players } = state;
  const combat = turn.activeCombat;
  if (
    combat !== null &&
    viewer !== null &&
    (combat.attackerSeat === viewer || combat.defenderSeat === viewer)
  ) {
    if (combat.stage === "pre_combat") {
      const player = players[viewer];
      if (player === undefined) throw new Error("Missing combat participant");
      const canFire =
        player.unlockedMechAbilities.includes("artillery") && player.power > 0;
      return canFire
        ? {
            label: "Choose artillery",
            detail: "Your decision · Use artillery?",
            waiting: false,
          }
        : {
            label: "Awaiting artillery",
            detail: "Waiting for artillery decision",
            waiting: true,
          };
    }
    const status =
      combat.attackerSeat === viewer
        ? combat.attackerBidStatus
        : combat.defenderBidStatus;
    return status === "locked"
      ? {
          label: "Awaiting bid",
          detail: "Bid locked · Waiting for opponent",
          waiting: true,
        }
      : {
          label: "Set combat bid",
          detail: "Your decision · Set your combat bid",
          waiting: false,
        };
  }
  return null;
}
