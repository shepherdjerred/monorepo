import { describe, expect, it } from "vitest";
import {
  getScoreInputs,
  projectScore,
  rankScoreInputs,
  computeFinalScores,
  type ScoreInputs,
} from "#engine/rules/scoring.ts";
import { createInitialGameState } from "#engine/setup/create-game.ts";
import { FACTORY_HEX_ID } from "#engine/data/board.ts";

const board = createInitialGameState({
  seed: 42,
  seats: [
    { displayName: "Anna", faction: "polania", playerMat: "industrial" },
    { displayName: "Gunter", faction: "saxony", playerMat: "engineering" },
  ],
  config: {
    playerCount: 2,
    hotseatMode: true,
    allowSimultaneousOverlap: false,
    enableCoinAuction: false,
    banBrokenCombos: false,
  },
});
const rules = { ...board, structureBonusId: "on_tunnels" as const };
const example: ScoreInputs = {
  coins: 10,
  popularity: 0,
  stars: 3,
  otherTerritories: 2,
  controlsFactory: true,
  resources: 5,
  bonusMatches: 2,
  auctionDeduction: 3,
};
describe("end-game score projection", () => {
  it("uses hypothetical popularity and unpaired resources to break a tie before sharing rank", () => {
    const positions = board.players.map((player) => ({
      player: { ...player, power: 4 },
      inputs: { ...example, popularity: 5, resources: 4 },
    }));
    const ranked = (popularity: number, resources: number) =>
      rankScoreInputs(
        board,
        positions.map((p, i) =>
          i === 0
            ? p
            : { ...p, inputs: { ...p.inputs, popularity, resources } },
        ),
      ).map((p) => [p.seatIndex, p.rank]);
    expect(ranked(6, 4)).toEqual([
      [1, 1],
      [0, 2],
    ]);
    expect(ranked(5, 5)).toEqual([
      [1, 1],
      [0, 2],
    ]);
    expect(ranked(5, 4)).toEqual([
      [0, 1],
      [1, 1],
    ]);
  });
  it.each([
    [0, 32],
    [6, 32],
    [7, 42],
    [12, 42],
    [13, 52],
    [18, 52],
  ])("uses the printed rates at popularity %i", (popularity, totalScore) => {
    const result = projectScore(rules, { ...example, popularity });
    expect(result).toMatchObject({
      totalScore,
      territoriesCount: 5,
      resourcePairs: 2,
      structureBonusScore: 4,
      auctionDeduction: 3,
    });
  });
  it("keeps unpaired goods, the Factory and legacy structure payouts distinct", () => {
    const current = {
      ...example,
      controlsFactory: false,
      resources: 1,
      bonusMatches: 4,
    };
    expect(projectScore(rules, current)).toMatchObject({
      territoriesCount: 2,
      resourcePairs: 0,
      structureBonusScore: 6,
      totalScore: 26,
    });
    expect(
      projectScore(
        {
          ...rules,
          config: { ...rules.config, printedStructureBonuses: false },
        },
        current,
      ),
    ).toMatchObject({ structureBonusScore: 9, totalScore: 29 });
  });
  it("reproduces the final breakdown from board control without modifying the actual position", () => {
    const player = board.players[0];
    if (!player) throw new Error("Missing test player");
    const worker = Object.values(board.units).find(
      (u) => u.ownerSeat === 0 && u.kind === "worker" && u.location !== null,
    );
    if (!worker) throw new Error("Missing starting worker");
    const factory = {
      ...rules,
      units: {
        ...board.units,
        [worker.id]: { ...worker, location: FACTORY_HEX_ID },
      },
    };
    const actual = getScoreInputs(factory, player);
    expect(actual).toMatchObject({
      controlsFactory: true,
      otherTerritories: 1,
    });
    const official = computeFinalScores(factory).scores.find(
      (r) => r.seatIndex === 0,
    );
    expect(official).toMatchObject(projectScore(factory, actual));
    expect(
      projectScore(factory, { ...actual, controlsFactory: false }).totalScore,
    ).toBe((official?.totalScore ?? 0) - 6);
    expect(getScoreInputs(factory, player)).toEqual(actual);
  });
});
