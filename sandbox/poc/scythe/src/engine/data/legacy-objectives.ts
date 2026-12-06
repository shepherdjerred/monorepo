import { FACTORY_HEX_ID, getHexDef } from "./board.ts";
import type { ObjectiveCardDef } from "./objectives-a.ts";
import {
  getControlledHexIds,
  getResourcesOnHex,
} from "#engine/rules/control.ts";

// Keep commands in older ledgers valid under the rules that dealt these cards.
export const legacyObjectives: Readonly<
  Record<number, Pick<ObjectiveCardDef, "description" | "evaluate">>
> = {
  5: {
    description: "Control the Factory and hold more power than every rival.",
    evaluate(state, seat) {
      const player = state.players[seat];
      if (!player) throw new Error("Unknown objective owner");
      const factory = getControlledHexIds(state, seat).includes(FACTORY_HEX_ID);
      const target =
        Math.max(
          ...state.players
            .filter((p) => p.seatIndex !== seat)
            .map((p) => p.power),
        ) + 1;
      return {
        satisfied: factory && player.power >= target,
        current: player.power,
        target,
        summary: `${factory ? "Factory controlled" : "Factory needed"} · Power ${String(player.power)} of ${String(target)}`,
      };
    },
  },
  6: {
    description: "Win a combat and reach 7 power.",
    evaluate(state, seat) {
      const player = state.players[seat];
      if (!player) throw new Error("Unknown objective owner");
      const victory = player.stars.includes("combat");
      return {
        satisfied: victory && player.power >= 7,
        current: player.power,
        target: 7,
        summary: `${victory ? "Combat won" : "Combat victory needed"} · Power ${String(player.power)} of 7`,
      };
    },
  },
  9: {
    description: "Control 9 land territories with a resource token on each.",
    evaluate(state, seat) {
      const current = getControlledHexIds(state, seat).filter(
        (id) =>
          !["lake", "home"].includes(getHexDef(id).terrain) &&
          getResourcesOnHex(state, id).length > 0,
      ).length;
      return {
        satisfied: current >= 9,
        current,
        target: 9,
        summary: `${String(current)} of 9 territories with resources`,
      };
    },
  },
  13: {
    description: "Control 6 territories that still contain encounter tokens.",
    evaluate(state, seat) {
      const current = getControlledHexIds(state, seat).filter((id) =>
        state.encounterTokens.includes(id),
      ).length;
      return {
        satisfied: current >= 6,
        current,
        target: 6,
        summary: `${String(current)} of 6 territories with encounters`,
      };
    },
  },
};
