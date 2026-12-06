import { buildPlayersAndPieces } from "#engine/setup/create-game.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type { LedgerDelta } from "#engine/types/ledger.ts";
import type { AuctionSlot, CanonicalGameState } from "#engine/types/state.ts";

export function applyAuctionBid(
  state: CanonicalGameState,
  command: Extract<ScytheCommand, { readonly type: "PLACE_AUCTION_BID" }>,
  deltas: LedgerDelta[],
): CanonicalGameState {
  const auction = state.auction;
  if (auction === null || state.phase !== "auction") {
    throw new Error("Game is not in auction phase");
  }
  if (command.seatIndex !== auction.currentBidderSeat) {
    throw new Error("Not this seat's turn to bid");
  }
  const slot = auction.slots[command.comboIndex];
  if (slot === undefined) {
    throw new Error(`Invalid comboIndex ${String(command.comboIndex)}`);
  }
  if (slot.holderSeat === command.seatIndex) {
    throw new Error("Seat already holds this combo");
  }
  const minBid = slot.currentBid === null ? 0 : slot.currentBid + 1;
  if (command.bidAmount < minBid) {
    throw new Error(`Bid must be at least ${String(minBid)}`);
  }

  const displacedSeat = slot.holderSeat;
  const nextSlots: AuctionSlot[] = auction.slots.map((s) =>
    s.comboIndex === command.comboIndex
      ? {
          ...s,
          currentBid: command.bidAmount,
          holderSeat: command.seatIndex,
        }
      : s,
  );

  deltas.push({
    kind: "turn",
    seatIndex: command.seatIndex,
    description: `Auction bid $${String(command.bidAmount)} on ${slot.faction} + ${slot.playerMat}`,
    amount: command.bidAmount,
  });

  // If all slots now have holders, finalize auction and rebuild starting board/order!
  const allFilled = nextSlots.every((s) => s.holderSeat !== null);
  if (allFilled) {
    return finalizeAuction(state, nextSlots, deltas);
  }

  // Next bidder: displaced player must bid immediately if someone was outbid;
  // otherwise find the next seat that does not currently hold any slot.
  const heldSeats = new Set(
    nextSlots.flatMap((s) => (s.holderSeat === null ? [] : [s.holderSeat])),
  );
  let nextBidder = displacedSeat;
  if (nextBidder === null) {
    for (let offset = 1; offset <= state.players.length; offset++) {
      const candidate = (command.seatIndex + offset) % state.players.length;
      if (!heldSeats.has(candidate)) {
        nextBidder = candidate;
        break;
      }
    }
  }
  return {
    ...state,
    auction: {
      ...auction,
      slots: nextSlots,
      currentBidderSeat: nextBidder ?? 0,
      lockedSeats: [...heldSeats],
    },
  };
}

function finalizeAuction(
  state: CanonicalGameState,
  slots: readonly AuctionSlot[],
  deltas: LedgerDelta[],
): CanonicalGameState {
  // Return placeholder combat & objective cards back to decks cleanly before rebuilding
  const returnedCombat = [
    ...state.combatDrawPile,
    ...state.players.flatMap((p) => p.combatCardIds),
  ];
  const returnedObjectives = [
    ...state.objectiveDrawPile,
    ...state.players.flatMap((p) => p.secretObjectiveIds),
  ];

  const assignments = slots.map((s) => {
    const holder = s.holderSeat;
    if (holder === null) throw new Error("Unassigned auction slot");
    return {
      seatIndex: holder,
      displayName:
        state.players[holder]?.displayName ?? `Player ${String(holder + 1)}`,
      aiDifficulty: state.players[holder]?.aiDifficulty ?? null,
      faction: s.faction,
      playerMat: s.playerMat,
      auctionBidCoins: s.currentBid ?? 0,
    };
  });

  const built = buildPlayersAndPieces(
    assignments,
    returnedCombat,
    returnedObjectives,
    state.config.matRulesVersion,
  );
  deltas.push({
    kind: "turn",
    seatIndex: null,
    description: "Coin auction finished; game setup complete",
  });

  return {
    ...state,
    phase: "playing",
    players: built.players,
    units: built.units,
    structures: built.structures,
    combatDrawPile: returnedCombat,
    objectiveDrawPile: returnedObjectives,
    auction: null,
    turn: {
      ...state.turn,
      activeSeat: 0,
      roundNumber: 1,
      lastTurnStartSeq: state.seq + 1,
      lastUndoBarrierSeq: state.seq + 1,
      lastUndoableActionLabel: null,
    },
  };
}
