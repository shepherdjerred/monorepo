import { moveStepCommand } from "#engine/types/commands.ts";
import { useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { useMatTools } from "./mat-pieces.tsx";
import {
  useBoardPicker,
  useBoardMoveMode,
} from "#client/app/board-interaction.ts";
import {
  productionMill,
  quoteProduction,
  TERRAIN_OUTPUT,
} from "#engine/rules/production.ts";
import { uiStore, useUiSelector } from "#client/app/ui-store.ts";
import {
  topSocketOpen,
  type SourceSocket,
} from "#engine/rules/mat-upgrades.ts";
import { getHexDef } from "#engine/data/board.ts";
import { type PlayerMatSectionDef } from "#engine/data/player-mats.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type { TopBranch } from "./printed-top-choices.tsx";
import type { ResourceType } from "#engine/types/effects.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import type { HexId } from "#engine/types/state.ts";
import { RESOURCE_TYPES, SteamIcon } from "#client/mat/mat-action-options.tsx";
type TopInputs = {
  readonly state: ViewerGameState;
  readonly player: ViewerPlayerState;
  readonly workerHexIds: readonly HexId[];
  readonly upgraded: (socket: SourceSocket) => boolean;
  readonly isMutating: boolean;
  readonly onCommand: (command: ScytheCommand) => void;
};

const GOODS_LABEL: Record<ResourceType, string> = {
  food: "Grain",
  metal: "Metal",
  wood: "Wood",
  oil: "Oil",
};
function TopTradeInputs({
  player,
  workerHexIds,
  onBack,
  isMutating,
  onCommand,
}: Omit<TopInputs, "state" | "upgraded"> & {
  onBack: () => void;
}): ReactElement {
  const [goods, setGoods] = useState<
    readonly [ResourceType | null, ResourceType | null]
  >([null, null]);
  const [editing, setEditing] = useState<0 | 1 | null>(0);
  const { face } = useMatTools();
  const sending = useRef(false);
  useLayoutEffect(() => {
    if (!isMutating) sending.current = false;
  }, [isMutating]);
  const eligible = workerHexIds.filter(
    (id) => getHexDef(id).terrain !== "home",
  );
  const [first, second] = goods;
  const canBuy = face === "player" && player.coins >= 1 && !isMutating;
  useBoardPicker(
    canBuy && editing === null && first !== null && second !== null
      ? {
          label: "Place goods",
          eligibleHexIds: eligible,
          onPick: (hexId) => {
            if (sending.current) return;
            sending.current = true;
            onCommand({
              type: "TOP_TRADE",
              seatIndex: player.seatIndex,
              choice: "resources",
              resourcePlacements: [
                { resourceType: first, hexId },
                { resourceType: second, hexId },
              ],
            });
          },
          onCancel: () => {
            setEditing(1);
          },
        }
      : null,
  );
  return (
    <div className="mat-trade-draft">
      <header>
        <strong>Trade</strong>
        <span className="mat-price">
          <SteamIcon iconKey="coin" fallback="◉" /> 1 coin
        </span>
      </header>
      <div className="mat-goods-slots" aria-label="Trade goods">
        {([0, 1] as const).map((i) => {
          const good = goods[i];
          return (
            <button
              key={i}
              type="button"
              disabled={isMutating}
              aria-label={`Edit resource ${String(i + 1)}: ${good === null ? "empty" : GOODS_LABEL[good]}`}
              aria-pressed={editing === i}
              onClick={() => {
                setEditing(i);
              }}
            >
              {good === null ? (
                <span className="empty-good" aria-hidden="true">
                  +
                </span>
              ) : (
                <SteamIcon
                  iconKey={good}
                  fallback={GOODS_LABEL[good]}
                  size={23}
                />
              )}
            </button>
          );
        })}
      </div>
      {editing !== null && (
        <div className="mat-goods-choice" aria-label="Choose a resource">
          {RESOURCE_TYPES.map((r) => (
            <button
              type="button"
              key={r}
              aria-label={GOODS_LABEL[r]}
              disabled={!canBuy}
              onClick={() => {
                const next =
                  editing === 0
                    ? ([r, second] as const)
                    : ([first, r] as const);
                setGoods(next);
                setEditing(next[0] === null ? 0 : next[1] === null ? 1 : null);
              }}
            >
              <SteamIcon iconKey={r} fallback="" size={18} />
              <span>{GOODS_LABEL[r]}</span>
            </button>
          ))}
        </div>
      )}
      <div className="mat-draft-prompt">
        <small aria-live="polite">
          {editing === null
            ? "Place both on a highlighted worker territory."
            : editing === 0
              ? "Choose the first resource."
              : "Choose the second resource."}
        </small>
        <button type="button" className="turn-link" onClick={onBack}>
          Back
        </button>
      </div>
    </div>
  );
}
function TopProduceInputs({
  state,
  player,
  workerHexIds,
  upgraded,
  isMutating,
  onCommand,
}: TopInputs): ReactElement {
  const max = upgraded("produce") ? 3 : 2;
  const [picks, setPicks] = useState<string[]>([]);
  const mill =
    state.config.matRulesVersion === 1
      ? null
      : productionMill(state, player.seatIndex);
  const [useMill, setUseMill] = useState(true);
  const { face } = useMatTools();
  const eligible = workerHexIds.filter(
    (id) => id !== mill && TERRAIN_OUTPUT[getHexDef(id).terrain] !== undefined,
  );
  const selected = picks.filter((id) => eligible.includes(id)).slice(0, max);
  const quote = quoteProduction(state, player.seatIndex, selected, useMill);
  const costs = (["power", "popularity", "coins"] as const).filter(
    (key) => quote.cost[key] > 0,
  );
  const missing = costs.filter((key) => player[key] < quote.cost[key]);
  const badges: Record<string, string> = {};
  for (const site of quote.output) {
    const label =
      "+" +
      String(site.amount) +
      " " +
      site.kind +
      (site.mill ? " (mill)" : "");
    badges[site.hexId] = [badges[site.hexId], label]
      .filter(Boolean)
      .join(" · ");
  }
  useBoardPicker(
    isMutating || face !== "player" || missing.length > 0
      ? null
      : {
          label: "Choose production territories",
          eligibleHexIds: [
            ...(selected.length < max ? eligible : selected),
            ...(mill === null ? [] : [mill]),
          ],
          selectedHexIds: [
            ...selected,
            ...(mill !== null && useMill ? [mill] : []),
          ],
          badges,
          onCancel: () => {
            setPicks(selected.slice(0, -1));
          },
          onPick: (id) => {
            if (id === mill) {
              setUseMill(!useMill);
              return;
            }
            setPicks(
              selected.includes(id)
                ? selected.filter((h) => h !== id)
                : [...selected, id].slice(0, max),
            );
          },
        },
  );
  return (
    <div className="turn-actions">
      <strong className="turn-price">
        Production cost ·{" "}
        {costs.length === 0
          ? "Free"
          : costs
              .map((key) => "1 " + (key === "coins" ? "coin" : key))
              .join(" + ")}
      </strong>
      <p>
        {missing.length > 0
          ? "Insufficient " + missing.join(", ")
          : `Choose up to ${String(max)} highlighted territories · ${String(selected.length)} selected`}
      </p>
      {quote.output.length > 0 && (
        <small>
          {quote.output
            .map(
              (site) =>
                `+${String(site.amount)} ${site.kind}${site.mill ? " from mill" : ""}`,
            )
            .join(" · ")}
        </small>
      )}
      <button
        type="button"
        className="btn btn-primary"
        disabled={isMutating || missing.length > 0}
        onClick={() => {
          onCommand({
            type: "TOP_PRODUCE",
            seatIndex: player.seatIndex,
            hexIds: selected,
            ...(mill === null ? {} : { useMill }),
          });
        }}
      >
        Confirm production
      </button>
    </div>
  );
}

function MoveInputs({
  player,
  upgraded,
  isMutating,
  onCommand,
  onBack,
}: Omit<TopInputs, "state" | "workerHexIds"> & {
  onBack: () => void;
}): ReactElement {
  const steps = useUiSelector((s) => s.context.pendingMoveSteps);
  const { face } = useMatTools();
  useBoardMoveMode(!isMutating && face === "player");
  useLayoutEffect(
    () => () => {
      uiStore.trigger.clearMoveDraft();
    },
    [],
  );
  return (
    <div className="turn-actions">
      <p>
        {steps.length === 0
          ? "Choose a unit to move, then a highlighted destination."
          : String(steps.length) +
            " of " +
            (upgraded("move") ? "3" : "2") +
            " units ready."}
      </p>
      <button
        type="button"
        className="btn btn-primary"
        disabled={isMutating || steps.length === 0}
        onClick={() => {
          onCommand({
            type: "TOP_MOVE",
            mode: "move",
            seatIndex: player.seatIndex,
            steps: steps.map((step) => moveStepCommand(step)),
          });
        }}
      >
        Confirm movement
      </button>
      <button type="button" className="turn-link" onClick={onBack}>
        Back
      </button>
    </div>
  );
}

export function TopActionComposer({
  branch,
  state,
  player,
  section,
  workerHexIds,
  isMutating,
  onCommand,
  onBack,
}: {
  readonly branch: TopBranch;
  readonly state: ViewerGameState;
  readonly player: ViewerPlayerState;
  readonly section: PlayerMatSectionDef;
  readonly workerHexIds: readonly HexId[];
  readonly isMutating: boolean;
  readonly onCommand: (command: ScytheCommand) => void;
  readonly onBack: () => void;
}): ReactElement | null {
  const upgraded = (socket: SourceSocket) =>
    topSocketOpen(player, section, socket, state.config);
  const common = { player, isMutating, onCommand };
  if (branch === null && section.top.action !== "produce") return null;
  return (
    <div className="action-composer action-composer-green">
      {section.top.action === "move_gain" && (
        <MoveInputs {...common} upgraded={upgraded} onBack={onBack} />
      )}
      {section.top.action === "trade" && (
        <TopTradeInputs
          {...common}
          workerHexIds={workerHexIds}
          onBack={onBack}
        />
      )}
      {section.top.action === "produce" && (
        <TopProduceInputs
          {...common}
          state={state}
          upgraded={upgraded}
          workerHexIds={workerHexIds}
        />
      )}
    </div>
  );
}
