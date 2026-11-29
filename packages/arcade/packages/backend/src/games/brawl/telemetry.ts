import { z } from "zod";
import { FightStateSchema, type FightState } from "@arcade/common/telemetry.ts";

const Word = z.number().int().min(0).max(0xff_ff_ff_ff);
const PlayerMemory = z.strictObject({
  initial: Word,
  controller: Word,
  identity: Word,
  rank: Word,
  kos: Word,
  falls: Word,
  selfDestructs: Word,
});

/** CPU-thread reads for the pinned RSBE01 revision 2 layout. */
export const BrawlMemorySchema = z.strictObject({
  scene: z.string().max(32),
  modeRule: Word,
  stage: Word,
  teams: Word,
  decision: Word,
  elapsedFrames: Word,
  remainingFrames: Word.nullable(),
  selfDestructScore: z.number().int().min(-128).max(127),
  players: z.array(PlayerMemory).length(4),
  owners: z
    .array(
      z.strictObject({
        playerNo: Word,
        stocks: Word,
        damage: z.number().nonnegative().nullable(),
        activeFighterKind: z
          .number()
          .int()
          .min(0)
          .max(0x37)
          .nullable()
          .optional(),
      }),
    )
    .max(7),
});
export type BrawlMemory = z.infer<typeof BrawlMemorySchema>;
type Match = Pick<FightState, "round" | "mode" | "teams" | "stageId"> & {
  selfDestructScore: number;
  players: {
    index: number;
    seat: number;
    human: boolean;
    characterId: number;
  }[];
};

// ftKind order differs from gmCharacterKind, notably for the three Pokémon.
const selectionByFighterKind: Readonly<Record<number, number>> = {
  0x00: 0,
  0x01: 1,
  0x02: 2,
  0x03: 3,
  0x04: 5,
  0x05: 6,
  0x06: 7,
  0x07: 8,
  0x08: 9,
  0x09: 10,
  0x0a: 11,
  0x0b: 12,
  0x0c: 13,
  0x0d: 14,
  0x0e: 15,
  0x0f: 16,
  0x10: 16,
  0x11: 19,
  0x12: 20,
  0x13: 21,
  0x14: 22,
  0x15: 23,
  0x16: 24,
  0x17: 25,
  0x18: 4,
  0x19: 26,
  0x1a: 27,
  0x1b: 28,
  0x1d: 29,
  0x1e: 31,
  0x1f: 33,
  0x20: 35,
  0x21: 36,
  0x22: 37,
  0x23: 38,
  0x25: 39,
  0x29: 40,
  0x2c: 41,
  0x2e: 42,
  0x2f: 43,
  0x30: 44,
  0x31: 45,
};

function readActiveCharacter(
  owners: BrawlMemory["owners"],
  playerNo: number,
): number | null {
  let active: number | null = null;
  for (const owner of owners) {
    if (owner.playerNo !== playerNo || owner.activeFighterKind == null)
      continue;
    const character = selectionByFighterKind[owner.activeFighterKind];
    if (character === undefined) continue;
    if (active !== null && active !== character) return null;
    active = character;
  }
  return active;
}

/** Menus contain plausible placeholder results; only a played round can finish. */
export class BrawlTelemetry {
  private round = 0;
  private match: Match | undefined;

  update(memory: BrawlMemory): FightState {
    if (memory.scene === "scVsResult" && this.match !== undefined)
      return this.result(memory, this.match);
    // Scene loading also occurs between a played round and its results. The
    // globals can briefly be unavailable while the next scene is installed.
    if (memory.scene === "scMemoryChange" || memory.scene === "")
      return this.empty("loading");
    if (memory.scene !== "scMelee" || memory.modeRule >>> 26 !== 0) {
      this.match = undefined;
      return this.empty("menu");
    }
    this.match ??= this.start(memory);
    if (this.match.players.length === 0) {
      this.match = undefined;
      return this.empty("loading");
    }
    const match = this.match;
    const suddenDeath =
      match.mode === "time" &&
      memory.owners.some(
        (owner) => owner.stocks !== 0xff_ff_ff_ff && owner.stocks <= 99,
      );
    return FightStateSchema.parse({
      family: "fighting",
      round: match.round,
      mode: match.mode,
      teams: match.teams,
      stageId: match.stageId,
      phase: suddenDeath ? "sudden-death" : "playing",
      remainingMs:
        memory.remainingFrames === null
          ? null
          : Math.round((memory.remainingFrames * 1000) / 60),
      fighters: match.players.map((player) =>
        this.liveFighter(memory, match, player),
      ),
    });
  }

  private start(memory: BrawlMemory): Match {
    const rule = (memory.modeRule >>> 21) & 7;
    return {
      round: ++this.round,
      mode: rule === 0 ? "time" : rule === 1 ? "stock" : "other",
      teams: (memory.teams & 0xff) !== 0,
      stageId: memory.stage & 0xff_ff,
      selfDestructScore: memory.selfDestructScore,
      players: memory.players.flatMap((player, index) => {
        const characterId = player.initial >>> 24;
        const state = (player.initial >>> 16) & 0xff;
        if (characterId === 62 || characterId === 255 || state > 1) return [];
        if (characterId > 61 && ![72, 73, 74].includes(characterId))
          throw new Error("Brawl returned an unsupported character selection");
        const human = state === 0;
        const seat = human ? (player.controller & 0xff) - 1 : index;
        if (seat < 0 || seat > 3)
          throw new Error("Brawl returned an unsupported controller port");
        return [{ index, seat, human, characterId }];
      }),
    };
  }

  private liveFighter(
    memory: BrawlMemory,
    match: Match,
    player: Match["players"][number],
  ): FightState["fighters"][number] {
    const result = memory.players[player.index];
    if (result === undefined) throw new Error("Brawl player result is missing");
    const playerNo = result.initial & 0xff;
    const owner = memory.owners.find((entry) => entry.playerNo === playerNo);
    const kos = result.kos;
    const falls = result.falls;
    const selfDestructs = result.selfDestructs >>> 16;
    return {
      seat: player.seat,
      human: player.human,
      characterId: player.characterId,
      activeCharacterId: readActiveCharacter(memory.owners, playerNo),
      damage: owner?.damage ?? null,
      stocks:
        owner === undefined || owner.stocks === 0xff_ff_ff_ff
          ? null
          : owner.stocks,
      // The game's death count includes self-destructs. Apply the configured
      // signed penalty instead of assuming every death costs one point.
      score:
        match.mode === "time"
          ? kos -
            (falls - selfDestructs) +
            selfDestructs * match.selfDestructScore
          : null,
      kos,
      falls,
      selfDestructs,
      placement: null,
      winner: null,
    };
  }

  private result(memory: BrawlMemory, match: Match): FightState {
    const decision = memory.decision >>> 24;
    // A paused quit also enters results. It must never award a win.
    if (decision !== 1 && decision !== 2) {
      this.match = undefined;
      return this.empty("menu");
    }
    const fighters = match.players.map((player) => {
      const result = memory.players[player.index];
      if (result === undefined)
        throw new Error("Brawl player result is missing");
      const placement = ((result.rank >>> 8) & 0xff) + 1;
      return {
        ...this.liveFighter(memory, match, player),
        activeCharacterId: null,
        damage: null,
        stocks: null,
        placement,
        winner: placement === 1,
      };
    });
    return FightStateSchema.parse({
      family: "fighting",
      round: match.round,
      mode: match.mode,
      teams: match.teams,
      stageId: match.stageId,
      phase: "results",
      remainingMs: 0,
      fighters,
    });
  }

  private empty(phase: "menu" | "loading"): FightState {
    return {
      family: "fighting",
      phase,
      round: this.round,
      mode: "other",
      teams: false,
      stageId: null,
      remainingMs: null,
      fighters: [],
    };
  }
}
