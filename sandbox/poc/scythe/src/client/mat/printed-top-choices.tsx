import type { CSSProperties } from "react";
import { useInspection } from "#client/app/inspection.tsx";
import { ruleLinks } from "#client/modals/rule-links.ts";
import type { PlayerMatSectionDef } from "#engine/data/player-mats.ts";
import {
  topSocketOpen,
  type SourceSocket,
} from "#engine/rules/mat-upgrades.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import { COLUMN_EDGES, topCenter } from "./mat-layout.ts";

export type TopBranch = "move" | "goods" | null;
type Props = {
  section: PlayerMatSectionDef;
  state: ViewerGameState;
  player: ViewerPlayerState;
  canReceiveGoods: boolean;
  isMutating: boolean;
  branch: TopBranch;
  onBranch: (choice: TopBranch) => void;
  onCommand: (cmd: ScytheCommand) => void;
};

// Printed benefit groups are aligned to their upgrade cube on all five mats.
const printedTargets = {
  move: ["move", -59, 173],
  coin: ["coin", -33, 124],
  power: ["power", -60, 173],
  card: ["card", -33, 124],
  goods: ["trade", -176, 117],
  popularity: ["trade", -33, 123],
} as const;
const choiceHints = {
  move: "Choose a unit and its destination on the map. A mech may carry workers and resources.",
  coin: "Add the coins to your treasury immediately.",
  power: "Pay from your treasury and raise your power, up to 16.",
  card: "Draw the combat cards into your hand.",
  goods:
    "Choose both resources, then select a worker territory to receive them.",
  popularity: "Pay from your treasury and raise your popularity, up to 18.",
} as const;

export function PrintedTopChoices({
  section,
  state,
  player,
  canReceiveGoods,
  isMutating,
  branch,
  onBranch,
  onCommand,
}: Props) {
  const inspection = useInspection();
  if (branch !== null) return null;
  const { seatIndex, playerMat } = player;
  const upgraded = (key: SourceSocket) =>
    topSocketOpen(player, section, key, state.config);
  const choice = (
    target: keyof typeof printedTargets,
    description: { label: string; short: string },
    run: () => void,
    disabled = false,
  ) => {
    const [socket, offset, width] = printedTargets[target];
    const { label, short } = description;
    const detail = choiceHints[target];
    const entry = {
      title: label,
      detail,
      links: ruleLinks(label + " " + detail),
    };
    const [x, y] = topCenter(playerMat, socket);
    const style: CSSProperties = {
      left: String(((x + offset) / 1619) * 100) + "%",
      top: String((y / 638) * 100) + "%",
      width: String((width / 1619) * 100) + "%",
    };
    return (
      <button
        type="button"
        className="printed-top-choice"
        aria-label={label}
        disabled={isMutating || disabled}
        onClick={run}
        onPointerMove={(e) => {
          if (e.pointerType === "mouse")
            inspection.preview(entry, e.currentTarget);
        }}
        onPointerDown={(e) => {
          inspection.hold(e, (anchor) => {
            inspection.inspect(entry, anchor);
          });
        }}
        onFocus={(e) => {
          inspection.preview(entry, e.currentTarget, true);
        }}
        onBlur={(e) => {
          inspection.leave(e.currentTarget);
        }}
        onPointerLeave={(e) => {
          inspection.leave(e.currentTarget);
        }}
        style={style}
      >
        <span>{short}</span>
      </button>
    );
  };
  const choices = () => {
    switch (section.top.action) {
      case "move_gain":
        return (
          <>
            {choice(
              "move",
              {
                label:
                  "Move up to " + (upgraded("move") ? "3" : "2") + " units",
                short: "Move",
              },
              () => {
                onBranch("move");
              },
            )}
            {choice(
              "coin",
              {
                label: "Gain " + (upgraded("coin") ? "2 coins" : "1 coin"),
                short: upgraded("coin") ? "+2 coins" : "+1 coin",
              },
              () => {
                onCommand({
                  type: "TOP_MOVE",
                  seatIndex,
                  mode: "gain_coin",
                  steps: [],
                });
              },
            )}
          </>
        );
      case "bolster":
        return (
          <>
            {choice(
              "power",
              {
                label:
                  "Pay 1 coin for " +
                  (upgraded("power") ? "3" : "2") +
                  " power",
                short: "Power",
              },
              () => {
                onCommand({ type: "TOP_BOLSTER", seatIndex, choice: "power" });
              },
              player.coins < 1,
            )}
            {choice(
              "card",
              {
                label:
                  "Pay 1 coin for " +
                  (upgraded("card") ? "2 combat cards" : "1 combat card"),
                short: "Cards",
              },
              () => {
                onCommand({
                  type: "TOP_BOLSTER",
                  seatIndex,
                  choice: "combat_card",
                });
              },
              player.coins < 1,
            )}
          </>
        );
      case "trade":
        return (
          <>
            {choice(
              "goods",
              { label: "Pay 1 coin for 2 resources", short: "Goods" },
              () => {
                onBranch("goods");
              },
              player.coins < 1 || !canReceiveGoods,
            )}
            {choice(
              "popularity",
              {
                label:
                  "Pay 1 coin for " +
                  (upgraded("trade") ? "2" : "1") +
                  " popularity",
                short: "Popularity",
              },
              () => {
                onCommand({
                  type: "TOP_TRADE",
                  seatIndex,
                  choice: "popularity",
                  resourcePlacements: [],
                });
              },
              player.coins < 1,
            )}
          </>
        );
      case "produce":
        return null;
    }
  };
  const left = COLUMN_EDGES[section.sectionIndex],
    right = COLUMN_EDGES[section.sectionIndex + 1] ?? 1600;
  const middle = String(((left + right) / 2 / 1619) * 100) + "%";
  const needsCoin =
    player.coins < 1 &&
    (section.top.action === "trade" || section.top.action === "bolster");
  return (
    <>
      {choices()}
      {needsCoin && (
        <small className="printed-cost-note" style={{ left: middle }}>
          Need 1 coin
        </small>
      )}
      <button
        type="button"
        className="printed-skip"
        style={{ left: middle }}
        aria-label="Skip top action"
        disabled={isMutating}
        onClick={() => {
          onCommand({ type: "SKIP_TOP_ROW", seatIndex });
        }}
      >
        Skip
      </button>
    </>
  );
}
