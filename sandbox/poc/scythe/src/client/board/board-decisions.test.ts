import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BOARD_HEXES, getHexDef } from "#engine/data/board.ts";
import { TileContents } from "#client/board/cargo-tray.tsx";
import { inspectTerritory } from "#client/board/inspect-territory.ts";
import { neighborForKey } from "#client/board/hex-navigation.ts";
import { uiStore } from "#client/app/ui-store.ts";
import {
  handleBoardSelection,
  previewMoves,
  reachableForDraft,
  undoPendingMove,
  type BoardDecision,
} from "#client/board/board-decisions.ts";
import { projectGameState } from "#engine/core/projection.ts";
import { createInitialGameState } from "#engine/setup/create-game.ts";

function opening(): BoardDecision {
  const game = createInitialGameState({
    seed: 42,
    config: {
      playerCount: 2,
      hotseatMode: false,
      enableCoinAuction: false,
      banBrokenCombos: true,
      allowSimultaneousOverlap: true,
    },
    seats: [
      { displayName: "Sofia", faction: "saxony", playerMat: "industrial" },
      { displayName: "Alex", faction: "rusviet", playerMat: "patriotic" },
    ],
  });
  const state = projectGameState(
    { ...game, turn: { ...game.turn, selectedSectionIndex: 2 } },
    0,
  );
  return {
    state,
    activeSeat: 0,
    moving: true,
    picker: null,
    selectedUnitId: "u_0_char",
    pendingMoveSteps: [],
    pendingCarriedWorkerIds: [],
    pendingCarriedResourceIds: [],
  };
}

describe("board decisions", () => {
  it("separates terrain rules from grouped occupants and their detail links", () => {
    const { state } = opening();
    const hex = "hex_1_6";
    const units = Object.fromEntries(
      Object.values(state.units).map((u) => [
        u.id,
        u.kind === "worker" && u.ownerSeat === 0 && u.location
          ? { ...u, location: hex }
          : u,
      ]),
    );
    const board = {
      ...state,
      units,
      resources: {
        oil1: { id: "oil1", type: "oil", hexId: hex },
        oil2: { id: "oil2", type: "oil", hexId: hex },
      },
      structures: {
        ...state.structures,
        mine: { id: "mine", kind: "mine", ownerSeat: 0, location: hex },
      },
    } as const;
    const entry = inspectTerritory(board, hex, () => null);
    expect(entry.detail).toBe(
      "You control this territory.\nProduce yields 2 workers here.",
    );
    expect(entry.links?.map((term) => term.title)).toContain("Workers");
    expect(entry.items?.map((item) => item.title)).toEqual([
      "Saxony Empire · Worker ×2",
      "Oil ×2",
      "Mine",
      "Encounter token",
    ]);
    expect(entry.items?.[0]?.links?.[0]?.title).toBe("Saxony Empire");
    expect(entry.items?.[1]?.links?.map((term) => term.title)).toContain(
      "Resources",
    );
    expect(
      inspectTerritory(board, "hex_3_4", () => null).items,
    ).toBeUndefined();
  });

  it("groups movable units and individual cargo controls into separate lists", () => {
    const input = opening();
    const hex = getHexDef("hex_1_7");
    const state = {
      ...input.state,
      units: {
        ...input.state.units,
        mech: {
          id: "mech",
          kind: "mech",
          ownerSeat: 0,
          mechIndex: 0,
          location: hex.id,
        },
      },
      resources: { oil: { id: "oil", type: "oil", hexId: hex.id } },
    } as const;
    const html = renderToStaticMarkup(
      createElement(TileContents, {
        input: { ...input, state, selectedUnitId: "mech" },
        hex,
      }),
    );
    expect(html).toMatch(/<ul[^>]*aria-label="Available units"><li><button/);
    expect(html).toMatch(/<ul[^>]*aria-label="Cargo"><li>/);
    expect(html).toContain('aria-label="Load one worker"');
    expect(html).toContain('aria-label="Load one oil"');
    const empty = renderToStaticMarkup(
      createElement(TileContents, {
        input: { ...input, selectedUnitId: null },
        hex: getHexDef("hex_3_4"),
      }),
    );
    expect(empty).toBe("");
    expect(
      renderToStaticMarkup(
        createElement(TileContents, {
          input: { ...input, selectedUnitId: "u_0_w0" },
          hex: getHexDef("hex_0_6"),
        }),
      ),
    ).toBe("");
  });
  it("marks each printed tunnel on the map and explains the private Mine connection", () => {
    const { state } = opening();
    const tunnels = BOARD_HEXES.filter((hex) => {
      const entry = inspectTerritory(state, hex.id, () => null);
      const tunnel = entry.links?.find((link) => link.title === "Tunnel");
      expect(entry.detail?.includes("Tunnel entrance")).toBe(hex.isTunnel);
      if (hex.isTunnel) {
        expect(tunnel?.detail).toContain("in one step");
        expect(tunnel?.links?.[0]?.title).toBe("Mine");
      }
      return tunnel !== undefined;
    });
    expect(tunnels.map((hex) => hex.id)).toEqual(
      BOARD_HEXES.filter((hex) => hex.isTunnel).map((hex) => hex.id),
    );
    expect(tunnels).toHaveLength(6);
  });
  it("can reach every neighbor of every playable hex with the keyboard", () => {
    for (const hex of BOARD_HEXES) {
      const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
      const targets = keys
        .flatMap((key) => [
          neighborForKey(hex, key, false),
          neighborForKey(hex, key, true),
        ])
        .filter((v) => v !== undefined);
      expect([...new Set(targets)].sort()).toEqual(
        Object.values(hex.neighbors).sort(),
      );
    }
  });
  it("lets an active tile picker choose the same territory twice, including a hit on a piece", () => {
    const picked: string[] = [];
    const input = {
      ...opening(),
      picker: {
        eligibleHexIds: ["hex_0_6"],
        onPick: (id: string) => {
          picked.push(id);
        },
      },
    };
    handleBoardSelection(input, "hex_0_6", "u_0_char");
    handleBoardSelection(input, "hex_0_6");
    handleBoardSelection(input, "hex_3_4");
    expect(picked).toEqual(["hex_0_6", "hex_0_6"]);
  });
  it("activates destinations only after choosing Move and previews an editable draft", () => {
    const input = opening();
    expect(reachableForDraft({ ...input, moving: false }).size).toBe(0);
    expect(reachableForDraft(input).has("hex_0_6")).toBe(true);
    handleBoardSelection(input, "hex_0_6");
    const pendingMoveSteps = uiStore.getSnapshot().context.pendingMoveSteps;
    uiStore.trigger.clearMoveDraft();
    const projected = previewMoves({ ...input, pendingMoveSteps });
    expect(projected.invalidSteps).toEqual([]);
    expect(projected.board.units["u_0_char"]?.location).toBe("hex_0_6");
    expect(input.state.units["u_0_char"]?.location).toBe("hex_0_7");
  });
});

it("undoes a whole route with intermediate cargo and preserves an independent move to the same destination", () => {
  uiStore.trigger.clearMoveDraft();
  const input = opening();
  const start = "hex_1_7",
    stop = "hex_0_6",
    end = "hex_1_6";
  const state = {
    ...input.state,
    players: input.state.players.map((p) => ({
      ...p,
      unlockedMechAbilities: ["speed"] as const,
    })),
    units: {
      ...input.state.units,
      mech: {
        id: "mech",
        kind: "mech",
        mechIndex: 3,
        ownerSeat: 0,
        location: start,
      },
      extra: {
        id: "extra",
        kind: "worker",
        mechIndex: null,
        ownerSeat: 0,
        location: stop,
      },
    },
    resources: { oil: { id: "oil", type: "oil", hexId: start } },
  } as const;
  const route = {
    unitId: "mech",
    via: [
      {
        toHexId: stop,
        carriedWorkerIds: ["u_0_w1"],
        carriedResourceIds: ["oil"],
      },
    ],
    toHexId: end,
    carriedWorkerIds: ["u_0_w1", "u_0_w0"],
    carriedResourceIds: [],
  };
  const other = {
    unitId: "extra",
    toHexId: end,
    carriedWorkerIds: [],
    carriedResourceIds: [],
  };
  uiStore.trigger.addMoveStep({ step: route });
  uiStore.trigger.addMoveStep({ step: other });
  const drafted = () =>
    previewMoves({
      state,
      activeSeat: 0,
      pendingMoveSteps: uiStore.getSnapshot().context.pendingMoveSteps,
    });
  expect(drafted().invalidSteps).toEqual([]);
  expect(drafted().board.resources["oil"]?.hexId).toBe(stop);
  expect(undoPendingMove(state, 0, "mech")).toBe(start);
  const restored = drafted().board;
  expect(uiStore.getSnapshot().context.pendingMoveSteps).toEqual([other]);
  expect(restored.units["u_0_w0"]?.location).toBe(stop);
  expect(restored.units["u_0_w1"]?.location).toBe(start);
  expect(restored.resources["oil"]?.hexId).toBe(start);
  expect(restored.units["extra"]?.location).toBe(end);
  uiStore.trigger.clearMoveDraft();
  // A worker delivered first by the mech cannot keep a later route from that pickup.
  uiStore.trigger.addMoveStep({
    step: {
      unitId: "mech",
      toHexId: stop,
      carriedWorkerIds: ["u_0_w1"],
      carriedResourceIds: [],
    },
  });
  uiStore.trigger.addMoveStep({ step: { ...other, unitId: "u_0_w1" } });
  expect(drafted().invalidSteps).toEqual([]);
  undoPendingMove(state, 0, "mech");
  expect(uiStore.getSnapshot().context.pendingMoveSteps).toEqual([]);
});
