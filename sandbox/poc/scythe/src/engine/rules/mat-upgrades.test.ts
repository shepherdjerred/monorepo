import { executeBottomRewards } from "#engine/actions/bottom-row.ts";
import { addResourceToHex } from "#engine/rules/helpers-board.ts";
import { quoteProduction } from "#engine/rules/production.ts";
import { BOARD_HEXES } from "#engine/data/board.ts";
import { describe, expect, it } from "vitest";
import { BASE_PLAYER_MAT_IDS, PLAYER_MATS } from "#engine/data/player-mats.ts";
import { applyUpgradeUnlock } from "#engine/rules/helpers-board.ts";
import { executeEffectExpr } from "#engine/rules/effects.ts";
import {
  availableUpgradeDestinations,
  availableUpgradeSources,
  bottomQuote,
  resolveUpgradePair,
  topSocketOpen,
} from "#engine/rules/mat-upgrades.ts";
import {
  createInitialGameState,
  type CreateGameInput,
} from "#engine/setup/create-game.ts";
import { replayCommands } from "#engine/core/replay.ts";
import { executeTopBolster } from "#engine/actions/top-row.ts";
import {
  CanonicalGameStateSchema,
  StoredGameConfigSchema,
  toEngineConfig,
} from "#server/repo-types.ts";

function setup(version: 1 | 2 = 2): CreateGameInput {
  return {
    seed: 34,
    config: {
      playerCount: 2,
      matRulesVersion: version,
      enableCoinAuction: false,
      hotseatMode: false,
      banBrokenCombos: false,
      allowSimultaneousOverlap: false,
    },
    seats: [
      { displayName: "R", faction: "rusviet", playerMat: "industrial" },
      { displayName: "P", faction: "polania", playerMat: "engineering" },
    ],
  };
}
describe("optional printed benefits", () => {
  it("pays a completed Upgrade for its coins and ongoing recruit without moving another cube", () => {
    let state = createInitialGameState(setup());
    const hex = state.units["u_0_w0"]?.location;
    if (!hex) throw new Error("missing worker");
    while ((state.players[0]?.upgradesDone.length ?? 6) < 6) {
      const p = state.players[0];
      if (!p) throw new Error("missing seat");
      const source = availableUpgradeSources(p, state.config)[0],
        destination = availableUpgradeDestinations(p)[0];
      if (!source || !destination) throw new Error("missing socket");
      state = applyUpgradeUnlock(state, 0, { ...source, ...destination }, []);
    }
    state = {
      ...state,
      players: state.players.map((p) => ({
        ...p,
        enlistedBonuses: ["upgrade"],
      })),
    };
    for (let i = 0; i < 2; i++)
      state = addResourceToHex(
        state,
        0,
        { resourceType: "oil", hexId: hex },
        [],
      );
    const command = {
      type: "BOTTOM_REWARDS_ONLY" as const,
      seatIndex: 0,
      paidResourceIds: Object.keys(state.resources),
      useCoercion: false,
    };
    const result = executeBottomRewards(state, command, 0, []);
    expect(result.resources).toEqual({});
    expect(result.players[0]?.upgradesDone).toEqual(
      state.players[0]?.upgradesDone,
    );
    expect(result.players[0]?.coins).toBe((state.players[0]?.coins ?? 0) + 3);
    for (const [i, p] of state.players.entries())
      expect(result.players[i]?.power).toBe(p.power + 1);
    expect(() =>
      executeBottomRewards(state, { ...command, paidResourceIds: [] }, 0, []),
    ).toThrow("Expected 2");
  });
  it("counts a controlled Mill and all its workers for an extra territory", () => {
    const base = createInitialGameState(setup());
    const hex = BOARD_HEXES.find((h) => h.terrain === "forest")?.id;
    if (!hex) throw new Error("missing forest");
    const board = {
      ...base,
      units: Object.fromEntries(
        Object.entries(base.units).map(([id, u]) => [
          id,
          {
            ...u,
            location:
              u.ownerSeat === 0 && u.kind === "worker" && u.location !== null
                ? hex
                : null,
          },
        ]),
      ),
      structures: Object.fromEntries(
        Object.entries(base.structures).map(([id, s]) => [
          id,
          {
            ...s,
            location: s.ownerSeat === 0 && s.kind === "mill" ? hex : null,
          },
        ]),
      ),
    };
    expect(quoteProduction(board, 0, []).output).toEqual([
      { hexId: hex, mill: true, amount: 3, kind: "wood" },
    ]);
    expect(quoteProduction(board, 0, [hex]).output).toHaveLength(1);
    expect(quoteProduction(board, 0, [], false).output).toEqual([]);
    const occupied = {
      ...board,
      units: Object.fromEntries(
        Object.entries(board.units).map(([id, u]) => [
          id,
          {
            ...u,
            location: u.ownerSeat === 1 && u.kind === "character" ? hex : null,
          },
        ]),
      ),
    };
    expect(quoteProduction(occupied, 0, []).output).toEqual([]);
  });
});

describe("printed mat upgrade sockets", () => {
  it.each(BASE_PLAYER_MAT_IDS)(
    "maps six benefits to six bracketed costs on %s",
    (mat) => {
      const state = createInitialGameState(setup());
      const initial = state.players[0];
      if (!initial) throw new Error("missing seat");
      let p = { ...initial, playerMat: mat };
      for (let remaining = 6; remaining > 0; remaining--) {
        const sources = availableUpgradeSources(p, state.config),
          targets = availableUpgradeDestinations(p);
        expect(sources).toHaveLength(remaining);
        expect(targets).toHaveLength(remaining);
        const source = sources.at(-1),
          dest = targets[0];
        if (!source || !dest) throw new Error("socket missing");
        const pair = { ...source, ...dest };
        const updated = applyUpgradeUnlock(
          { ...state, players: [p, ...state.players.slice(1)] },
          0,
          pair,
          [],
        ).players[0];
        if (!updated) throw new Error("missing update");
        expect(() => resolveUpgradePair(updated, state.config, pair)).toThrow(
          "socket",
        );
        p = updated;
      }
      expect(p.stars).toContain("upgrades");
    },
  );
  it("uncovers the selected benefit independently, including card grants, and rejects reusing either recess", () => {
    const state = createInitialGameState(setup());
    const pair = {
      topSectionIndex: 0,
      bottomSectionIndex: 1,
      sourceSocket: "card",
      destinationSocket: 1,
    } as const;
    const next = executeEffectExpr(
      state,
      0,
      {
        reason: "Encounter",
        effect: { kind: "upgrade" },
        choices: {
          chosenUpgradeTrack: pair,
          chosenHexIds: [],
          chosenResourceTypes: [],
          produceHexIds: [],
        },
      },
      [],
    );
    const p = next.players[0];
    if (!p) throw new Error("missing seat");
    const sec = PLAYER_MATS.industrial.sections[0];
    expect(topSocketOpen(p, sec, "power", next.config)).toBe(false);
    expect(topSocketOpen(p, sec, "card", next.config)).toBe(true);
    expect(
      executeTopBolster(
        next,
        0,
        {
          sectionIndex: 0,
          command: { type: "TOP_BOLSTER", seatIndex: 0, choice: "combat_card" },
        },
        [],
      ).players[0]?.combatCardIds,
    ).toHaveLength(p.combatCardIds.length + 2);
    expect(() =>
      applyUpgradeUnlock(next, 0, { ...pair, destinationSocket: 0 }, []),
    ).toThrow("socket");
    expect(() =>
      applyUpgradeUnlock(next, 0, { ...pair, sourceSocket: "power" }, []),
    ).toThrow("socket");
    expect(() =>
      applyUpgradeUnlock(
        next,
        0,
        { ...pair, sourceSocket: "produce", destinationSocket: 0 },
        [],
      ),
    ).toThrow("socket");
    expect(() =>
      applyUpgradeUnlock(
        next,
        0,
        { topSectionIndex: 1, bottomSectionIndex: 1 },
        [],
      ),
    ).toThrow("socket");
    const third = applyUpgradeUnlock(
      next,
      0,
      {
        topSectionIndex: 1,
        sourceSocket: "produce",
        bottomSectionIndex: 1,
        destinationSocket: 0,
      },
      [],
    ).players[0];
    if (!third) throw new Error("missing seat");
    expect(
      topSocketOpen(
        third,
        PLAYER_MATS.industrial.sections[1],
        "produce",
        next.config,
      ),
    ).toBe(true);
    expect(
      bottomQuote(third, PLAYER_MATS.industrial.sections[1], next.config).cost,
    ).toBe(1);
  });
  it("preserves old split trades and section-only upgrades in legacy snapshots and replay", () => {
    const input = setup(1),
      state = createInitialGameState(input);
    const { matRulesVersion, ...originalConfig } = state.config;
    expect(matRulesVersion).toBe(1);
    expect(
      toEngineConfig(StoredGameConfigSchema.parse(originalConfig))
        .matRulesVersion,
    ).toBe(1);
    expect(
      CanonicalGameStateSchema.parse({ ...state, config: originalConfig })
        .config.matRulesVersion,
    ).toBe(1);
    const a = state.units["u_0_w0"]?.location,
      b = state.units["u_0_w1"]?.location;
    if (!a || !b || a === b) throw new Error("missing worker sites");
    const records = [
      {
        seq: 1,
        undoBarrier: null,
        command: {
          type: "CHOOSE_SECTION" as const,
          seatIndex: 0,
          sectionIndex: 3 as const,
        },
      },
      {
        seq: 2,
        undoBarrier: null,
        command: {
          type: "TOP_TRADE" as const,
          seatIndex: 0,
          choice: "resources" as const,
          resourcePlacements: [
            { resourceType: "wood" as const, hexId: a },
            { resourceType: "oil" as const, hexId: b },
          ],
        },
      },
    ];
    const archived = replayCommands(input, records);
    expect(Object.values(archived.resources).map((r) => r.hexId)).toEqual([
      a,
      b,
    ]);
    expect(() => replayCommands(setup(), records)).toThrow(
      "one worker territory",
    );
    const oldPair = { topSectionIndex: 2, bottomSectionIndex: 1 };
    const upgraded = applyUpgradeUnlock(archived, 0, oldPair, []).players[0];
    if (!upgraded) throw new Error("missing seat");
    expect(upgraded.upgradesDone).toEqual(["2:1"]);
    expect(
      topSocketOpen(
        upgraded,
        PLAYER_MATS.industrial.sections[2],
        "coin",
        state.config,
      ),
    ).toBe(true);
    expect(
      topSocketOpen(
        upgraded,
        PLAYER_MATS.industrial.sections[2],
        "move",
        state.config,
      ),
    ).toBe(false);
  });
});
