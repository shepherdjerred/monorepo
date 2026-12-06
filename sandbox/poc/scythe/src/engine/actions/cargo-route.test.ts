import { describe, expect, it } from "vitest";
import { executeMoveSteps } from "#engine/actions/move.ts";
import { createInitialGameState } from "#engine/setup/create-game.ts";
import { moveStepCommand } from "#engine/types/commands.ts";

const start = "hex_1_7",
  stop = "hex_0_6",
  end = "hex_1_6";
const mech = "test-mech",
  worker = "test-worker";
function fixture() {
  const g = createInitialGameState({
    seed: 12,
    config: {
      playerCount: 2,
      hotseatMode: false,
      enableCoinAuction: false,
      banBrokenCombos: true,
      allowSimultaneousOverlap: true,
    },
    seats: [
      { displayName: "A", faction: "saxony", playerMat: "industrial" },
      { displayName: "B", faction: "rusviet", playerMat: "patriotic" },
    ],
  });
  return {
    ...g,
    units: {
      ...g.units,
      [mech]: {
        id: mech,
        kind: "mech" as const,
        ownerSeat: 0,
        mechIndex: 0,
        location: start,
      },
      [worker]: {
        id: worker,
        kind: "worker" as const,
        ownerSeat: 0,
        mechIndex: null,
        location: start,
      },
    },
    resources: {
      first: { id: "first", type: "oil" as const, hexId: start },
      second: { id: "second", type: "food" as const, hexId: stop },
    },
  };
}
const step = {
  unitId: mech,
  toHexId: end,
  carriedResourceIds: ["second"],
  carriedWorkerIds: [],
  via: [
    {
      toHexId: stop,
      carriedResourceIds: ["first"],
      carriedWorkerIds: [worker],
    },
  ],
};
const options = { steps: [step], maxUnits: 1, isFactoryMove: true };
describe("cargo at intermediate territories", () => {
  it("leaves the incoming cargo, picks up the local supply and consumes one unit move", () => {
    const g = fixture();
    const out = executeMoveSteps(g, 0, options, []);
    expect(moveStepCommand(step).via).toEqual(step.via);
    expect(out.nextState.resources["first"]?.hexId).toBe(stop);
    expect(out.nextState.units[worker]?.location).toBe(stop);
    expect(out.nextState.resources["second"]?.hexId).toBe(end);
    expect(out.nextState.units[mech]?.location).toBe(end);
    expect(out.remainingSteps.get(mech)).toBe(0);
    expect(g.resources.first.hexId).toBe(start);
  });
  it("rejects exceeding the movement allowance and picking up non-local cargo", () => {
    const g = fixture();
    expect(() =>
      executeMoveSteps(g, 0, { ...options, isFactoryMove: false }, []),
    ).toThrow("Illegal move");
    expect(() =>
      executeMoveSteps(
        g,
        0,
        {
          ...options,
          steps: [
            {
              ...step,
              via: [{ ...step.via[0]!, carriedResourceIds: ["second"] }],
            },
          ],
        },
        [],
      ),
    ).toThrow("Invalid carried resource");
  });
  it("cannot continue after entering a territory with enemy units", () => {
    const g = fixture();
    const enemy = {
      ...g.units[worker],
      id: "enemy",
      location: stop,
      ownerSeat: 1,
    };
    expect(() =>
      executeMoveSteps({ ...g, units: { ...g.units, enemy } }, 0, options, []),
    ).toThrow("Illegal move");
  });
  it("preserves single-destination moves from old games", () => {
    const g = fixture();
    const direct = {
      unitId: mech,
      toHexId: stop,
      carriedWorkerIds: [worker],
      carriedResourceIds: ["first"],
    };
    const out = executeMoveSteps(g, 0, { ...options, steps: [direct] }, []);
    expect(moveStepCommand(direct)).toEqual(direct);
    expect(out.remainingSteps.get(mech)).toBe(1);
  });
});
