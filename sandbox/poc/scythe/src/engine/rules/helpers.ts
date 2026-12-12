import { shuffleWithPrng } from "#engine/core/prng.ts";
import { checkAndGrantAutomaticStars } from "#engine/rules/stars.ts";
import type { LedgerDelta } from "#engine/types/ledger.ts";
import type { CanonicalGameState, PlayerState } from "#engine/types/state.ts";

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function getPlayer(
  state: CanonicalGameState,
  seatIndex: number,
): PlayerState {
  const player = state.players[seatIndex];
  if (player === undefined) {
    throw new Error(`Invalid seatIndex: ${String(seatIndex)}`);
  }
  return player;
}

export function replacePlayer(
  state: CanonicalGameState,
  updated: PlayerState,
): CanonicalGameState {
  return {
    ...state,
    players: state.players.map((p) =>
      p.seatIndex === updated.seatIndex ? updated : p,
    ),
  };
}

export function adjustPlayerStats(
  state: CanonicalGameState,
  seatIndex: number,
  change: {
    readonly coins?: number;
    readonly power?: number;
    readonly popularity?: number;
    readonly reason: string;
  },
  deltas: LedgerDelta[],
): CanonicalGameState {
  const p = getPlayer(state, seatIndex);
  const coinDelta = change.coins ?? 0;
  const powerDelta = change.power ?? 0;
  const popDelta = change.popularity ?? 0;
  const nextCoins = Math.max(0, p.coins + coinDelta);
  const nextPower = clamp(p.power + powerDelta, 0, 16);
  const nextPop = clamp(p.popularity + popDelta, 0, 18);

  if (coinDelta !== 0) {
    deltas.push({
      kind: "coin",
      seatIndex,
      description: `${p.displayName} ${coinDelta > 0 ? "+" : ""}${String(coinDelta)} Coin(s) (${change.reason})`,
      amount: coinDelta,
    });
  }
  if (powerDelta !== 0) {
    deltas.push({
      kind: "power",
      seatIndex,
      description: `${p.displayName} ${powerDelta > 0 ? "+" : ""}${String(powerDelta)} Power (${change.reason})`,
      amount: powerDelta,
    });
  }
  if (popDelta !== 0) {
    deltas.push({
      kind: "popularity",
      seatIndex,
      description: `${p.displayName} ${popDelta > 0 ? "+" : ""}${String(popDelta)} Popularity (${change.reason})`,
      amount: popDelta,
    });
  }

  const next = replacePlayer(state, {
    ...p,
    coins: nextCoins,
    power: nextPower,
    popularity: nextPop,
  });
  return replacePlayer(
    next,
    checkAndGrantAutomaticStars(next, seatIndex, deltas),
  );
}

export function drawCombatCards(
  state: CanonicalGameState,
  seatIndex: number,
  params: { readonly count: number; readonly reason: string },
  deltas: LedgerDelta[],
): CanonicalGameState {
  if (params.count <= 0) return state;
  let drawPile = [...state.combatDrawPile];
  let discardPile = [...state.combatDiscardPile];
  let prng = state.prng;
  const drawn: number[] = [];

  for (let i = 0; i < params.count; i++) {
    if (drawPile.length === 0) {
      if (discardPile.length === 0) break;
      const shuffled = shuffleWithPrng(discardPile, prng);
      drawPile = [...shuffled.items];
      discardPile = [];
      prng = shuffled.nextPrng;
    }
    const cardId = drawPile.shift();
    if (cardId !== undefined) {
      drawn.push(cardId);
    }
  }

  const p = getPlayer(state, seatIndex);
  deltas.push({
    kind: "combat_card",
    seatIndex,
    description: `${p.displayName} drew ${String(drawn.length)} Combat Card(s) (${params.reason})`,
    amount: drawn.length,
  });

  return replacePlayer(
    {
      ...state,
      prng,
      combatDrawPile: drawPile,
      combatDiscardPile: discardPile,
    },
    {
      ...p,
      combatCardIds: [...p.combatCardIds, ...drawn],
    },
  );
}

export function discardCombatCards(
  state: CanonicalGameState,
  seatIndex: number,
  params: { readonly cardIds: readonly number[]; readonly reason: string },
  deltas: LedgerDelta[],
): CanonicalGameState {
  if (params.cardIds.length === 0) return state;
  const p = getPlayer(state, seatIndex);
  const idSet = new Set(params.cardIds);
  if (
    idSet.size !== params.cardIds.length ||
    !params.cardIds.every((id) => p.combatCardIds.includes(id))
  ) {
    throw new Error("Player does not hold all specified combat cards");
  }
  deltas.push({
    kind: "combat_card",
    seatIndex,
    description: `${p.displayName} spent ${String(params.cardIds.length)} Combat Card(s) (${params.reason})`,
    amount: -params.cardIds.length,
  });
  return replacePlayer(
    {
      ...state,
      combatDiscardPile: [...state.combatDiscardPile, ...params.cardIds],
    },
    {
      ...p,
      combatCardIds: p.combatCardIds.filter((id) => !idSet.has(id)),
    },
  );
}
