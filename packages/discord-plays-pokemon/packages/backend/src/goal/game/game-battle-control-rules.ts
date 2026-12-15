import { itemBattleUse } from "#src/game/battle/generated/item-names.ts";
import {
  moveTarget,
  resolveMoveId,
} from "#src/game/battle/generated/move-names.ts";
import type { GameObservationV2 } from "./game-observation.ts";

type BattleMoveSelection = Readonly<{
  slot?: number;
  moveId?: number;
  targetBattler?: number;
}>;

type BattleState = NonNullable<GameObservationV2["battle"]>;
type BattleMove = BattleState["moves"][number];
type InventoryItem = NonNullable<
  GameObservationV2["game"]
>["inventory"][number];
type PartyMember = NonNullable<GameObservationV2["game"]>["party"][number];

export type BattleItemSelection = Readonly<{
  inventoryItem: InventoryItem;
  pocket: number;
}>;

export type BattleMoveDecision =
  | Readonly<{ kind: "selected-move"; move: BattleMove }>
  | Readonly<{ kind: "forced-struggle" }>;

type BattleItemPreflight = Readonly<{
  partySlot: number | undefined;
  canUseOnBattler: (itemId: number, battler: number) => boolean;
  canUseOnPartyMon: (itemId: number, partySlot: number) => boolean;
}>;

const BATTLE_TYPE_DOUBLE = 1;
const BATTLE_TYPE_LINK = 1 << 1;
const BATTLE_TYPE_TRAINER = 1 << 3;
const BATTLE_TYPE_BATTLE_TOWER = 1 << 8;
const BATTLE_TYPE_EREADER_TRAINER = 1 << 11;
const BATTLE_TYPE_DOME = 1 << 16;
const BATTLE_TYPE_PALACE = 1 << 17;
const BATTLE_TYPE_ARENA = 1 << 18;
const BATTLE_TYPE_FACTORY = 1 << 19;
const BATTLE_TYPE_PIKE = 1 << 20;
const BATTLE_TYPE_RECORDED_LINK = 1 << 25;
const BATTLE_TYPE_FRONTIER_NO_PYRAMID =
  BATTLE_TYPE_BATTLE_TOWER |
  BATTLE_TYPE_DOME |
  BATTLE_TYPE_PALACE |
  BATTLE_TYPE_ARENA |
  BATTLE_TYPE_FACTORY |
  BATTLE_TYPE_PIKE;
// Matches Emerald's B_ACTION_USE_ITEM gate in the pinned battle_main.c.
const BATTLE_TYPE_BAG_DISABLED =
  BATTLE_TYPE_LINK |
  BATTLE_TYPE_FRONTIER_NO_PYRAMID |
  BATTLE_TYPE_EREADER_TRAINER |
  BATTLE_TYPE_RECORDED_LINK;
const PARTY_ACTION_SEND_OUT = 1;
const MOVE_TARGET_SELECTED = 0;
const MOVE_TARGET_USER_OR_SELECTED = 1 << 1;
const FORCED_STRUGGLE_MOVE_ID = resolveMoveId("STRUGGLE");

if (FORCED_STRUGGLE_MOVE_ID === undefined) {
  throw new Error("generated move catalog does not contain Struggle");
}

const INVENTORY_POCKET_INDEX = new Map([
  ["items", 0],
  ["poke-balls", 1],
  ["tm-hm", 2],
  ["berries", 3],
  ["key-items", 4],
]);

export function requireBattleMoveSelection(
  battle: BattleState,
  selection: BattleMoveSelection,
): BattleMoveDecision {
  if (
    selection.slot === undefined &&
    selection.moveId === FORCED_STRUGGLE_MOVE_ID
  ) {
    if (battle.moves.some((move) => move.usable)) {
      throw new Error("forced Struggle requires every move to be unavailable");
    }
    if (selection.targetBattler !== undefined) {
      throw new Error("forced Struggle target is selected by the engine");
    }
    return { kind: "forced-struggle" };
  }

  const matchingMove =
    selection.slot === undefined
      ? battle.moves.find((move) => move.moveId === selection.moveId)
      : battle.moves.find((move) => move.slot === selection.slot);
  // Enumerate the live moveset in rejections so the agent can pick a valid
  // slot/moveId on its next call instead of guessing.
  const moveset = battle.moves
    .filter((move) => move.moveId !== 0)
    .map(
      (move) =>
        `slot ${String(move.slot)}: ${move.move} (moveId ${String(move.moveId)}, ` +
        `pp ${String(move.currentPp)}/${String(move.maxPp)}${move.usable ? "" : ", unusable"})`,
    )
    .join("; ");
  if (matchingMove === undefined || matchingMove.moveId === 0) {
    throw new Error(
      `requested move is not available to the input battler — moves: ${moveset}`,
    );
  }
  if (matchingMove.currentPp === 0) {
    throw new Error(
      `requested move ${matchingMove.move} has no remaining PP — moves: ${moveset}`,
    );
  }
  if (!matchingMove.usable) {
    throw new Error(
      `requested move ${matchingMove.move} is currently disabled by battle rules — moves: ${moveset}`,
    );
  }
  if (selection.targetBattler !== undefined) {
    requireSelectableMoveTarget(
      battle,
      matchingMove.moveId,
      selection.targetBattler,
    );
  }
  return { kind: "selected-move", move: matchingMove };
}

export function requireSwitchablePartySlot(
  observation: GameObservationV2,
  battle: BattleState,
  partySlot: number,
): void {
  requireReplacementPartySlot(observation, battle, partySlot);
  if (!battle.switchAllowed) {
    throw new Error("the input battler is currently prevented from switching");
  }
}

export function requireForcedReplacementPartySlot(
  observation: GameObservationV2,
  battle: BattleState,
  partySlot: number,
): void {
  if (!isForcedReplacementPartyDecision(battle)) {
    throw new Error(
      "forced replacement requires an input-ready Send Out party decision",
    );
  }
  requireReplacementPartySlot(observation, battle, partySlot);
}

export function isForcedReplacementPartyDecision(
  battle: GameObservationV2["battle"],
): boolean {
  return (
    battle?.menu === "party" &&
    battle.party?.inputReady === true &&
    battle.party.action === PARTY_ACTION_SEND_OUT
  );
}

export function requireBattleRun(
  battle: BattleState,
  canRun: (battler: number) => boolean,
): void {
  if ((battle.typeFlags & BATTLE_TYPE_TRAINER) !== 0) {
    throw new Error("cannot run from a trainer battle");
  }
  const inputBattler = requireInputBattler(battle);
  if (!canRun(inputBattler)) {
    throw new Error("the input battler is currently prevented from running");
  }
}

export function requirePendingMoveTarget(
  battle: BattleState,
  targetBattler: number,
): void {
  const pendingMove = battle.moves.find(
    (move) => move.slot === battle.moveCursor + 1,
  );
  if (pendingMove === undefined || pendingMove.moveId === 0) {
    throw new Error("target decision has no pending move");
  }
  requireSelectableMoveTarget(battle, pendingMove.moveId, targetBattler);
}

function requireReplacementPartySlot(
  observation: GameObservationV2,
  battle: BattleState,
  partySlot: number,
): void {
  requireUsablePartySlot(observation, partySlot);
  const activePartySlots = battle.battlers
    .filter((battler) => battler.side === "player" && battler.active)
    .map((battler) => battler.partyIndex);
  if (activePartySlots.includes(partySlot - 1)) {
    throw new Error("requested party slot is already active");
  }
}

export function requireBattleItemSelection(
  observation: GameObservationV2,
  battle: BattleState,
  itemId: number,
  preflight: BattleItemPreflight,
): BattleItemSelection {
  if ((battle.typeFlags & BATTLE_TYPE_BAG_DISABLED) !== 0) {
    throw new Error("Bag items cannot be used in this battle");
  }
  const inventoryItem = observation.game?.inventory.find(
    (item) => item.itemId === itemId && item.quantity > 0,
  );
  if (inventoryItem === undefined) {
    throw new Error("requested item is not present in the bag");
  }
  const pocket = INVENTORY_POCKET_INDEX.get(inventoryItem.pocket);
  if (pocket === undefined) {
    throw new RangeError(`unknown inventory pocket: ${inventoryItem.pocket}`);
  }
  requireItemInteraction(observation, battle, itemId, preflight);
  return { inventoryItem, pocket };
}

function requireUsablePartySlot(
  observation: GameObservationV2,
  partySlot: number,
): void {
  const partyMember = requirePartyMember(observation, partySlot);
  if (partyMember.hp === 0) {
    throw new Error("requested party slot is not a usable Pokémon");
  }
}

function requirePartyMember(
  observation: GameObservationV2,
  partySlot: number,
): PartyMember {
  if (!Number.isInteger(partySlot) || partySlot < 1 || partySlot > 6) {
    throw new RangeError("party slot must be an integer from 1 through 6");
  }
  const partyMember = observation.game?.party.at(partySlot - 1);
  if (partyMember === undefined || partyMember.isEgg) {
    throw new Error("requested party slot is not a Pokémon");
  }
  return partyMember;
}

function requireSelectableMoveTarget(
  battle: BattleState,
  moveId: number,
  targetBattler: number,
): void {
  const inputBattler = requireInputBattler(battle);
  if (
    !battle.battlers.some(
      (battler) => battler.battler === targetBattler && battler.active,
    )
  ) {
    throw new Error("requested target battler is not active");
  }
  const targetMode = moveTarget(moveId);
  const isDoubleBattle = (battle.typeFlags & BATTLE_TYPE_DOUBLE) !== 0;
  const aliveExceptInput = battle.battlers.filter(
    (battler) =>
      battler.active && battler.hp > 0 && battler.battler !== inputBattler,
  ).length;
  const targetMenuAvailable = isDoubleBattle
    ? (targetMode === MOVE_TARGET_SELECTED ||
        targetMode === MOVE_TARGET_USER_OR_SELECTED) &&
      (targetMode === MOVE_TARGET_USER_OR_SELECTED || aliveExceptInput > 1)
    : targetMode === MOVE_TARGET_USER_OR_SELECTED;
  if (!targetMenuAvailable) {
    throw new Error(
      "requested move does not expose a selectable target in this battle",
    );
  }
  if (targetMode === MOVE_TARGET_SELECTED && targetBattler === inputBattler) {
    throw new Error("requested move cannot target its input battler");
  }
}

function requireInputBattler(battle: BattleState): number {
  if (battle.inputBattler === null) {
    throw new Error("battle decision has no input battler");
  }
  return battle.inputBattler;
}

function requireNoPartySlot(partySlot: number | undefined): void {
  if (partySlot !== undefined) {
    throw new Error("requested item does not accept a party slot");
  }
}

function requireWildBattle(battle: BattleState, message: string): void {
  if ((battle.typeFlags & BATTLE_TYPE_TRAINER) !== 0) {
    throw new Error(message);
  }
}

function requirePartyItemInteraction(
  observation: GameObservationV2,
  itemId: number,
  preflight: BattleItemPreflight,
): void {
  if (preflight.partySlot === undefined) {
    throw new Error("requested item requires a party slot");
  }
  requirePartyMember(observation, preflight.partySlot);
  if (!preflight.canUseOnPartyMon(itemId, preflight.partySlot)) {
    throw new Error("requested item has no effect on the requested party slot");
  }
}

function requireItemInteraction(
  observation: GameObservationV2,
  battle: BattleState,
  itemId: number,
  preflight: BattleItemPreflight,
): void {
  const use = itemBattleUse(itemId);
  switch (use) {
    case "unavailable":
      throw new Error("requested item is not usable in battle");
    case "move":
      throw new Error(
        "requested item requires a move choice that this action does not accept",
      );
    case "party":
      requirePartyItemInteraction(observation, itemId, preflight);
      return;
    case "poke-ball":
      requireWildBattle(battle, "Poké Balls cannot be used in trainer battles");
      requireNoPartySlot(preflight.partySlot);
      return;
    case "escape":
      requireWildBattle(
        battle,
        "escape items cannot be used in trainer battles",
      );
      requireNoPartySlot(preflight.partySlot);
      return;
    case "direct":
      requireNoPartySlot(preflight.partySlot);
      if (!preflight.canUseOnBattler(itemId, requireInputBattler(battle))) {
        throw new Error("requested item has no effect on the input battler");
      }
      return;
  }
}
