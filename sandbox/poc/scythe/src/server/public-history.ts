import { applyCommand } from "#engine/core/apply.ts";
import { getHexDef } from "#engine/data/board.ts";
import { PLAYER_MATS } from "#engine/data/player-mats.ts";
import {
  createInitialGameState,
  type CreateGameInput,
} from "#engine/setup/create-game.ts";
import {
  ScytheCommandSchema,
  type MoveStepInput,
  type ScytheCommand,
} from "#engine/types/commands.ts";
import type { CanonicalGameState } from "#engine/types/state.ts";
import type { LedgerEventSummary } from "#shared/contract.ts";

type EventRow = {
  seq: number;
  commandJson: unknown;
  rolledBack: boolean;
  createdAt: Date | string;
};

function moveDescription(
  steps: readonly MoveStepInput[],
  state: CanonicalGameState,
  hexIds: string[],
): string {
  if (steps.length === 0) return "made no moves";
  return steps
    .map((step) => {
      const unit = state.units[step.unitId];
      if (unit === undefined || unit.location === null)
        throw new Error("Move history has no origin");
      hexIds.push(unit.location, step.toHexId);
      const cargo = [
        quantity(step.carriedWorkerIds.length, "worker"),
        quantity(step.carriedResourceIds.length, "resource"),
      ]
        .filter(Boolean)
        .join(" and ");
      return `moved a ${unit.kind} from ${getHexDef(unit.location).terrain} to ${getHexDef(step.toHexId).terrain}${cargo ? " with " + cargo : ""}`;
    })
    .join(", then ");
}

function quantity(n: number, label: string): string {
  return n === 0 ? "" : `${String(n)} ${label}${n === 1 ? "" : "s"}`;
}

function describeProduction(
  before: CanonicalGameState,
  after: CanonicalGameState,
): string {
  const counts = new Map<string, number>();
  for (const resource of Object.values(after.resources)) {
    if (!before.resources[resource.id])
      counts.set(resource.type, (counts.get(resource.type) ?? 0) + 1);
  }
  const workers = Object.values(after.units).filter(
    (u) =>
      u.kind === "worker" &&
      u.location !== null &&
      before.units[u.id]?.location === null,
  ).length;
  const items = [...counts].map(([type, count]) => `${String(count)} ${type}`);
  if (workers) items.push(quantity(workers, "worker"));
  return items.length > 0
    ? "produced " + items.join(" and ")
    : "completed production";
}

const PUBLIC_ACTIONS = {
  PLACE_AUCTION_BID: "placed an auction bid",
  TOP_FACTORY: "used the factory card",
  SKIP_TOP_ROW: "passed on the top action",
  SUBMIT_COMBAT_BID: "locked a combat bid",
  RESOLVE_ENCOUNTER: "resolved an encounter choice",
  FINISH_ENCOUNTER: "finished the encounter",
  CLAIM_FACTORY_CARD: "claimed a factory card",
  BOTTOM_UPGRADE: "upgraded the player mat",
  BOTTOM_ENLIST: "enlisted a recruit",
  BOTTOM_REWARDS_ONLY: "paid for the remaining bottom-row rewards",
  CLAIM_OBJECTIVE: "claimed an objective",
  HAND_OFF_OVERLAP: "passed play while finishing the bottom action",
  END_TURN: "ended the turn",
} as const;

type MatCommand = Extract<
  ScytheCommand,
  {
    type:
      | "CHOOSE_SECTION"
      | "TOP_MOVE"
      | "TOP_TRADE"
      | "TOP_PRODUCE"
      | "TOP_BOLSTER"
      | "BOTTOM_FACTORY_MOVE";
  }
>;
function describeMatCommand(
  cmd: MatCommand,
  before: CanonicalGameState,
  after: CanonicalGameState,
  hexIds: string[],
): string {
  const p = before.players[cmd.seatIndex];
  const next = after.players[cmd.seatIndex];
  if (!p || !next) throw new Error("Unknown actor in history");
  if (cmd.type === "CHOOSE_SECTION") {
    if (cmd.sectionIndex === "factory") return "chose the factory card";
    const section = PLAYER_MATS[p.playerMat].sections[cmd.sectionIndex];
    return `chose ${section.top.action.replace("move_gain", "Move / Gain")} and ${section.bottom.action}`;
  }
  if (cmd.type === "TOP_MOVE")
    return cmd.mode === "move"
      ? moveDescription(cmd.steps, before, hexIds)
      : "gained " + quantity(next.coins - p.coins, "coin");
  if (cmd.type === "BOTTOM_FACTORY_MOVE")
    return moveDescription([cmd], before, hexIds);
  if (cmd.type === "TOP_TRADE") {
    hexIds.push(...cmd.resourcePlacements.map((r) => r.hexId));
    return cmd.choice === "resources"
      ? "traded for " +
          cmd.resourcePlacements.map((r) => r.resourceType).join(" and ")
      : "traded for popularity";
  }
  if (cmd.type === "TOP_PRODUCE") {
    hexIds.push(...cmd.hexIds);
    return describeProduction(before, after);
  }
  return cmd.choice === "power" ? "bolstered power" : "drew combat cards";
}

export function describeHistoryAction(
  cmd: ScytheCommand,
  before: CanonicalGameState,
  after: CanonicalGameState,
  hexIds: string[],
): string {
  if (
    cmd.type === "CHOOSE_SECTION" ||
    cmd.type === "TOP_MOVE" ||
    cmd.type === "TOP_TRADE" ||
    cmd.type === "TOP_PRODUCE" ||
    cmd.type === "TOP_BOLSTER" ||
    cmd.type === "BOTTOM_FACTORY_MOVE"
  )
    return describeMatCommand(cmd, before, after, hexIds);
  if (cmd.type === "SELECT_COMBAT_HEX") {
    hexIds.push(cmd.hexId);
    return "opened combat";
  }
  if (cmd.type === "DECIDE_ARTILLERY")
    return cmd.useArtillery ? "fired artillery" : "held artillery fire";
  if (cmd.type === "BOTTOM_DEPLOY") {
    hexIds.push(cmd.targetHexId);
    return "deployed a mech";
  }
  if (cmd.type === "BOTTOM_BUILD") {
    hexIds.push(cmd.targetHexId);
    return "built a " + cmd.structureKind;
  }
  return PUBLIC_ACTIONS[cmd.type];
}

const RECAP_OMISSIONS = new Set<ScytheCommand["type"]>([
  "CHOOSE_SECTION",
  "PLACE_AUCTION_BID",
  "END_TURN",
  "HAND_OFF_OVERLAP",
  "FINISH_ENCOUNTER",
  "SUBMIT_COMBAT_BID",
  "SELECT_COMBAT_HEX",
  "SKIP_TOP_ROW",
]);

function recapAction(
  cmd: ScytheCommand,
  before: CanonicalGameState,
  summary: string,
): string | null {
  if (RECAP_OMISSIONS.has(cmd.type)) return null;
  if (
    cmd.type !== "BOTTOM_FACTORY_MOVE" &&
    !(cmd.type === "TOP_MOVE" && cmd.mode === "move")
  )
    return summary;
  const ids = new Set(
    cmd.type === "TOP_MOVE"
      ? cmd.steps.map((step) => step.unitId)
      : [cmd.unitId],
  );
  const [first] = ids;
  if (first === undefined) return null;
  if (ids.size > 1) return "moved " + quantity(ids.size, "unit");
  const unit = before.units[first];
  if (!unit) throw new Error("Missing unit in movement recap");
  return "moved a " + unit.kind;
}

// Read historical commands on the server. Only the fields constructed here are public.
export function publicHistory(
  input: CreateGameInput,
  rows: readonly EventRow[],
): LedgerEventSummary[] {
  if (rows.length === 0) return [];
  let state = createInitialGameState(input);
  let priorTurn: { start: number; round: number } | undefined;
  return rows.map((row) => {
    const command = ScytheCommandSchema.parse(row.commandJson);
    const next = applyCommand(state, command).nextState;
    const isPrior = state.turn.overlapPriorSeat === command.seatIndex;
    const owner =
      state.players[isPrior ? command.seatIndex : state.turn.activeSeat];
    const actor = state.players[command.seatIndex];
    if (!owner || !actor) throw new Error("Missing history actor");
    const turn =
      isPrior && priorTurn
        ? priorTurn
        : { start: state.turn.lastTurnStartSeq, round: state.turn.roundNumber };
    const hexIds: string[] = [];
    const summary = describeHistoryAction(command, state, next, hexIds);
    const endsTurn =
      state.phase === "playing" &&
      (command.type === "END_TURN" ||
        (isPrior && next.turn.overlapPriorSeat === null) ||
        next.phase === "game_over");
    const recap =
      command.seatIndex === owner.seatIndex
        ? recapAction(command, state, summary)
        : null;
    if (command.type === "HAND_OFF_OVERLAP") priorTurn = turn;
    state = next;
    return {
      seq: row.seq,
      actor: actor.displayName,
      turnOwner: owner.displayName,
      turnFaction: owner.faction,
      turnNumber: (turn.round - 1) * state.players.length + owner.seatIndex + 1,
      endsTurn,
      recap,
      turnStart: turn.start,
      round: turn.round,
      summary,
      hexIds: [...new Set(hexIds)],
      rolledBack: row.rolledBack,
      createdAt:
        typeof row.createdAt === "string"
          ? row.createdAt
          : row.createdAt.toISOString(),
    };
  });
}
