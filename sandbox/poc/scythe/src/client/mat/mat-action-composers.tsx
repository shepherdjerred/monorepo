import { useState, type ReactElement } from "react";
import { useBoardPicker } from "#client/app/board-interaction.ts";
import { getControlledResources } from "#engine/rules/control.ts";
import { toBoardStateForMovement } from "#client/board/board-state.ts";
import { CombatCardChoice } from "#client/modals/playing-card.tsx";
import {
  BOTTOM_RESOURCE_COST_TYPE,
  type PlayerMatSectionDef,
} from "#engine/data/player-mats.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type { ResourceType } from "#engine/types/effects.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import type { HexId } from "#engine/types/state.ts";
import {
  BOTTOM_LABELS,
  getSectionUpgrades,
  SteamIcon,
  type BottomFieldProps,
  type BottomBasePay,
} from "#client/mat/mat-action-options.tsx";
import { BottomFieldSwitch } from "#client/mat/bottom-action-fields.tsx";
function CrimeaCoercionRow({
  cards,
  requiredType,
  useCoercion,
  resolvedCard,
  onToggle,
  onSelectCard,
}: {
  readonly cards: readonly number[];
  readonly requiredType: ResourceType;
  readonly useCoercion: boolean;
  readonly resolvedCard: number | undefined;
  readonly onToggle: (checked: boolean) => void;
  readonly onSelectCard: (id: number) => void;
}): ReactElement {
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: "0.45rem",
        alignItems: "center",
      }}
    >
      <label className="checkbox-row">
        <input
          type="checkbox"
          checked={useCoercion}
          onChange={(e) => {
            onToggle(e.target.checked);
          }}
        />
        Crimea Coercion (-1 {requiredType})
      </label>
      {useCoercion ? (
        <div className="pill-list">
          {cards.map((cId) => (
            <CombatCardChoice
              key={cId}
              id={cId}
              selected={resolvedCard === cId}
              onChoose={() => {
                onSelectCard(cId);
              }}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function useMapPayment({
  state,
  seat,
  requiredType,
  neededRes,
  isMutating,
}: {
  state: ViewerGameState;
  seat: number;
  requiredType: ResourceType;
  neededRes: number;
  isMutating: boolean;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const [editing, setEditing] = useState(false);
  const matchingRes = getControlledResources(
    toBoardStateForMovement(state),
    seat,
  ).filter((r) => r.type === requiredType);
  const matchingIds = new Set(matchingRes.map((r) => r.id));
  const effectivePaidRes = picked
    .filter((id) => matchingIds.has(id))
    .slice(0, neededRes);
  const unpaid = neededRes - effectivePaidRes.length;
  const allocating = neededRes > 0 && (unpaid > 0 || editing);
  const badges: Record<string, string> = {};
  for (const res of matchingRes) {
    const count = matchingRes.filter(
      (r) => r.hexId === res.hexId && effectivePaidRes.includes(r.id),
    ).length;
    if (count > 0)
      badges[res.hexId] = String(count) + " " + requiredType + " reserved";
  }
  useBoardPicker(
    !allocating || isMutating
      ? null
      : {
          label: "Pay " + requiredType,
          eligibleHexIds: [...new Set(matchingRes.map((r) => r.hexId))],
          selectedHexIds: Object.keys(badges),
          badges,
          onPick: (hexId) => {
            const add = matchingRes
              .filter(
                (r) => r.hexId === hexId && !effectivePaidRes.includes(r.id),
              )
              .slice(0, unpaid)
              .map((r) => r.id);
            setPicked([...effectivePaidRes, ...add]);
          },
          onCancel: () => {
            setPicked(effectivePaidRes.slice(0, -1));
          },
          onDecrease: (hexId) => {
            const remove = matchingRes.find(
              (r) => r.hexId === hexId && effectivePaidRes.includes(r.id),
            );
            if (remove !== undefined)
              setPicked(effectivePaidRes.filter((id) => id !== remove.id));
          },
        },
  );

  return { matchingRes, effectivePaidRes, allocating, setEditing };
}

export function BottomActionComposer({
  state,
  player,
  section,
  workerHexIds,
  isMutating,
  onCommand,
}: {
  readonly state: ViewerGameState;
  readonly player: ViewerPlayerState;
  readonly section: PlayerMatSectionDef;
  readonly workerHexIds: readonly HexId[];
  readonly isMutating: boolean;
  readonly onCommand: (cmd: ScytheCommand) => void;
}): ReactElement {
  const [useCoercion, setUseCoercion] = useState(false);
  const [coercionCardId, setCoercionCardId] = useState<number | null>(null);
  const fullCost = Math.max(
    section.bottom.minCost,
    section.bottom.baseCost -
      getSectionUpgrades(player, section.sectionIndex, 1),
  );
  const requiredType = BOTTOM_RESOURCE_COST_TYPE[section.bottom.action];
  const cards = player.secretCombatCardIds ?? [];
  const showCoercion =
    player.faction === "crimea" &&
    !player.coercionUsedThisTurn &&
    cards.length > 0;
  const activeCoercion = showCoercion && useCoercion;
  const neededRes = activeCoercion ? Math.max(0, fullCost - 1) : fullCost;
  const { matchingRes, effectivePaidRes, allocating, setEditing } =
    useMapPayment({
      state,
      seat: player.seatIndex,
      requiredType,
      neededRes,
      isMutating,
    });
  const resolvedCard = coercionCardId ?? cards[0];
  const canPay =
    effectivePaidRes.length === neededRes &&
    (!activeCoercion || resolvedCard !== undefined);
  const basePay: BottomBasePay = {
    paidResourceIds: [...effectivePaidRes],
    useCoercion: activeCoercion,
    ...(activeCoercion && resolvedCard !== undefined
      ? { coercionCardId: resolvedCard }
      : {}),
  };
  const fieldProps: BottomFieldProps = {
    state,
    player,
    section,
    workerHexIds,
    basePay,
    canPay,
    isMutating,
    onCommand,
  };

  return (
    <div className="action-composer action-composer-red">
      <div className="mat-price">
        <strong>
          {BOTTOM_LABELS[section.bottom.action]} · Pay {String(neededRes)}{" "}
          <SteamIcon iconKey={requiredType} fallback="" /> {requiredType}
        </strong>
      </div>
      {showCoercion ? (
        <CrimeaCoercionRow
          cards={cards}
          requiredType={requiredType}
          useCoercion={useCoercion}
          resolvedCard={resolvedCard}
          onToggle={setUseCoercion}
          onSelectCard={setCoercionCardId}
        />
      ) : null}
      {allocating ? (
        <div className="turn-actions">
          <p>
            {matchingRes.length < neededRes
              ? "Insufficient controlled " + requiredType + "."
              : canPay
                ? "Payment selected."
                : "Select " +
                  String(neededRes - effectivePaidRes.length) +
                  " " +
                  requiredType +
                  " on the map."}
          </p>
          {canPay && (
            <button
              className="btn"
              type="button"
              onClick={() => {
                setEditing(false);
              }}
            >
              Continue
            </button>
          )}
        </div>
      ) : (
        <>
          {neededRes > 0 && (
            <button
              className="turn-link"
              type="button"
              onClick={() => {
                setEditing(true);
              }}
            >
              Change payment
            </button>
          )}
          <BottomFieldSwitch
            action={section.bottom.action}
            fieldProps={fieldProps}
          />
        </>
      )}
    </div>
  );
}
