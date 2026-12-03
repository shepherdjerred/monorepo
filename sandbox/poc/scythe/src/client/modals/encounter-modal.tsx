import { useId, useState, type ReactElement } from "react";
import { useAssets } from "#client/app/asset-context.tsx";
import { BOARD_HEXES } from "#engine/data/board.ts";
import { getCombatCardPower } from "#engine/data/combat-cards.ts";
import { getEncounterCard } from "#engine/data/encounters.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import { PLAYER_MATS } from "#engine/data/player-mats.ts";
import type {
  EffectChoiceInput,
  ScytheCommand,
} from "#engine/types/commands.ts";
import type {
  CostExpr,
  EffectExpr,
  EncounterOptionDef,
  ResourceType,
} from "#engine/types/effects.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import type { HexId } from "#engine/types/state.ts";
import { formatHexLabel, formatHexShort } from "#shared/hex-labels.ts";

type EncounterModalProps = {
  readonly state: ViewerGameState;
  readonly actingSeat: number;
  readonly isMutating: boolean;
  readonly onResolve: (
    cmd: Extract<ScytheCommand, { readonly type: "RESOLVE_ENCOUNTER" }>,
  ) => void;
};

function getControlledHexSet(
  state: ViewerGameState,
  seatIndex: number,
): ReadonlySet<HexId> {
  const controlled = new Set<HexId>();
  for (const hex of BOARD_HEXES) {
    const units = Object.values(state.units).filter(
      (u) => u.location === hex.id,
    );
    if (units.length > 0) {
      if (units.every((u) => u.ownerSeat === seatIndex)) {
        controlled.add(hex.id);
      }
      continue;
    }
    if (
      Object.values(state.structures).find((s) => s.location === hex.id)
        ?.ownerSeat === seatIndex
    ) {
      controlled.add(hex.id);
    }
  }
  return controlled;
}

function canAffordViewerCost(
  state: ViewerGameState,
  player: ViewerPlayerState,
  cost: CostExpr,
): boolean {
  switch (cost.kind) {
    case "free":
      return true;
    case "coin":
      return player.coins >= cost.amount;
    case "power":
      return player.power >= cost.amount;
    case "popularity":
      return player.popularity >= cost.amount;
    case "combatCard":
      return player.combatCardCount >= cost.amount;
    case "resource": {
      const controlled = getControlledHexSet(state, player.seatIndex);
      return (
        Object.values(state.resources).filter(
          (r) =>
            controlled.has(r.hexId) &&
            (cost.resourceType === "any" || r.type === cost.resourceType),
        ).length >= cost.amount
      );
    }
    case "all":
      return cost.costs.every((c) => canAffordViewerCost(state, player, c));
  }
}

function flattenEffects(effect: EffectExpr): readonly EffectExpr[] {
  return effect.kind === "sequence"
    ? effect.effects.flatMap((sub) => flattenEffects(sub))
    : [effect];
}

function countCostRequirements(cost: CostExpr): {
  readonly combatCards: number;
  readonly resourceAmount: number;
  readonly resourceType: ResourceType | "any";
} {
  if (cost.kind === "combatCard") {
    return { combatCards: cost.amount, resourceAmount: 0, resourceType: "any" };
  }
  if (cost.kind === "resource") {
    return {
      combatCards: 0,
      resourceAmount: cost.amount,
      resourceType: cost.resourceType,
    };
  }
  if (cost.kind === "all") {
    let combatCards = 0;
    let resourceAmount = 0;
    let resourceType: ResourceType | "any" = "any";
    for (const c of cost.costs) {
      const sub = countCostRequirements(c);
      combatCards += sub.combatCards;
      resourceAmount += sub.resourceAmount;
      if (sub.resourceAmount > 0) {
        resourceType = sub.resourceType;
      }
    }
    return { combatCards, resourceAmount, resourceType };
  }
  return { combatCards: 0, resourceAmount: 0, resourceType: "any" };
}

function buildEncounterChoices(params: {
  readonly state: ViewerGameState;
  readonly activePlayer: ViewerPlayerState;
  readonly effect: EffectExpr;
  readonly chosenResType: ResourceType;
  readonly targetHex: HexId;
  readonly uniqueWorkerHexes: readonly HexId[];
}): EffectChoiceInput {
  const {
    state,
    activePlayer,
    effect,
    chosenResType,
    targetHex,
    uniqueWorkerHexes,
  } = params;
  const hasAnyRes = flattenEffects(effect).some(
    (s) => s.kind === "gainResource" && s.resourceType === "any",
  );
  const firstMech = Object.values(state.units).find(
    (u) =>
      u.ownerSeat === activePlayer.seatIndex &&
      u.kind === "mech" &&
      u.location === null,
  );
  const firstStruct = Object.values(state.structures).find(
    (s) => s.ownerSeat === activePlayer.seatIndex && s.location === null,
  );
  const mat = PLAYER_MATS[activePlayer.playerMat];
  const openTop = mat.sections.find(
    (s) =>
      activePlayer.upgradesDone.filter(
        (u) => Number(u.split(":")[0]) === s.sectionIndex,
      ).length < (s.top.action === "trade" ? 1 : 2),
  );
  const openBot = mat.sections.find(
    (s) =>
      activePlayer.upgradesDone.filter(
        (u) => Number(u.split(":")[1]) === s.sectionIndex,
      ).length < s.bottom.maxUpgrades,
  );
  const openEnlist = (["upgrade", "deploy", "build", "enlist"] as const).find(
    (b) => !activePlayer.enlistedBonuses.includes(b),
  );
  const openRecruit = (
    ["power", "coin", "popularity", "combat_card"] as const
  ).find((r) => !activePlayer.recruitClaimedTypes.includes(r));

  return {
    chosenResourceTypes: hasAnyRes
      ? [chosenResType, chosenResType, chosenResType]
      : [],
    chosenHexIds: [targetHex],
    ...(firstMech === undefined || firstMech.mechIndex === null
      ? {}
      : { chosenMechIndex: firstMech.mechIndex }),
    ...(firstStruct === undefined ? {} : { chosenStructure: firstStruct.kind }),
    ...(openTop === undefined || openBot === undefined
      ? {}
      : {
          chosenUpgradeTrack: {
            topSectionIndex: openTop.sectionIndex,
            bottomSectionIndex: openBot.sectionIndex,
          },
        }),
    ...(openEnlist === undefined ? {} : { chosenEnlistBottom: openEnlist }),
    ...(openRecruit === undefined ? {} : { chosenRecruitBonus: openRecruit }),
    produceHexIds: uniqueWorkerHexes.slice(0, 2),
  };
}

function EncounterOptionRow({
  opt,
  state,
  activePlayer,
  actingSeat,
  chosenOptions,
  controlledResources,
  paidResourceIds,
  paidCombatCardIds,
  chosenResType,
  targetHex,
  uniqueWorkerHexes,
  canTakeSecondChoice,
  isMutating,
  onResolve,
}: {
  readonly opt: EncounterOptionDef;
  readonly state: ViewerGameState;
  readonly activePlayer: ViewerPlayerState | undefined;
  readonly actingSeat: number;
  readonly chosenOptions: readonly number[];
  readonly controlledResources: readonly {
    readonly id: string;
    readonly type: ResourceType;
  }[];
  readonly paidResourceIds: readonly string[];
  readonly paidCombatCardIds: readonly number[];
  readonly chosenResType: ResourceType;
  readonly targetHex: HexId;
  readonly uniqueWorkerHexes: readonly HexId[];
  readonly canTakeSecondChoice: boolean;
  readonly isMutating: boolean;
  readonly onResolve: (
    cmd: Extract<ScytheCommand, { readonly type: "RESOLVE_ENCOUNTER" }>,
  ) => void;
}): ReactElement {
  const alreadyChosen = chosenOptions.includes(opt.optionIndex);
  const isMyEncounter =
    actingSeat === state.turn.activeSeat && activePlayer !== undefined;
  const affordable =
    activePlayer !== undefined &&
    canAffordViewerCost(state, activePlayer, opt.cost);
  const req = countCostRequirements(opt.cost);
  const matchingRes = controlledResources
    .filter((r) => req.resourceType === "any" || r.type === req.resourceType)
    .map((r) => r.id);
  const effectiveRes =
    paidResourceIds.length === req.resourceAmount
      ? paidResourceIds
      : matchingRes.slice(0, req.resourceAmount);
  const effectiveCards =
    paidCombatCardIds.length === req.combatCards
      ? paidCombatCardIds
      : (activePlayer?.secretCombatCardIds ?? []).slice(0, req.combatCards);
  const ready =
    effectiveRes.length === req.resourceAmount &&
    effectiveCards.length === req.combatCards;

  const submitOption = (finishPolaniaEncounter: boolean): void => {
    if (activePlayer === undefined) {
      return;
    }
    onResolve({
      type: "RESOLVE_ENCOUNTER",
      seatIndex: actingSeat,
      optionIndex: opt.optionIndex,
      paidResourceIds: [...effectiveRes],
      paidCombatCardIds: [...effectiveCards],
      choices: buildEncounterChoices({
        state,
        activePlayer,
        effect: opt.effect,
        chosenResType,
        targetHex,
        uniqueWorkerHexes,
      }),
      finishPolaniaEncounter,
    });
  };

  return (
    <div className="seat-config-card">
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          gap: "0.5rem",
          alignItems: "center",
        }}
      >
        <strong>
          Option {String(opt.optionIndex + 1)}: {opt.label}
        </strong>
        {alreadyChosen ? (
          <span className="badge badge-success">Chosen</span>
        ) : null}
      </div>
      {isMyEncounter && !alreadyChosen ? (
        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem" }}>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={isMutating || !affordable || !ready}
            onClick={() => {
              submitOption(true);
            }}
          >
            {affordable ? "Choose & Finish" : "Cannot Afford"}
          </button>
          {canTakeSecondChoice ? (
            <button
              type="button"
              className="btn btn-sm"
              disabled={isMutating || !affordable || !ready}
              onClick={() => {
                submitOption(false);
              }}
            >
              Choose &amp; Pick 2nd ({FACTIONS.polania.factionAbilityName})
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function EncounterPaymentControls({
  baseId,
  isMyEncounter,
  activePlayer,
  chosenResType,
  onChangeResType,
  uniqueWorkerHexes,
  targetHex,
  onChangeHex,
  controlledResources,
  paidResourceIds,
  onToggleRes,
  paidCombatCardIds,
  onToggleCard,
}: {
  readonly baseId: string;
  readonly isMyEncounter: boolean;
  readonly activePlayer: ViewerPlayerState | undefined;
  readonly chosenResType: ResourceType;
  readonly onChangeResType: (v: ResourceType) => void;
  readonly uniqueWorkerHexes: readonly HexId[];
  readonly targetHex: HexId;
  readonly onChangeHex: (h: HexId) => void;
  readonly controlledResources: readonly {
    readonly id: string;
    readonly type: ResourceType;
    readonly hexId: HexId;
  }[];
  readonly paidResourceIds: readonly string[];
  readonly onToggleRes: (id: string) => void;
  readonly paidCombatCardIds: readonly number[];
  readonly onToggleCard: (id: number) => void;
}): ReactElement | null {
  if (!isMyEncounter || activePlayer === undefined) {
    return null;
  }
  const combatCards = activePlayer.secretCombatCardIds ?? [];
  return (
    <>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.65rem" }}>
        <div className="field" style={{ flex: "1 1 160px" }}>
          <label htmlFor={`${baseId}-res`}>Resource Reward Choice</label>
          <select
            id={`${baseId}-res`}
            className="select"
            value={chosenResType}
            onChange={(e) => {
              const v = e.target.value;
              if (
                v === "food" ||
                v === "wood" ||
                v === "metal" ||
                v === "oil"
              ) {
                onChangeResType(v);
              }
            }}
          >
            <option value="food">Food</option>
            <option value="wood">Wood</option>
            <option value="metal">Metal</option>
            <option value="oil">Oil</option>
          </select>
        </div>
        {uniqueWorkerHexes.length > 0 ? (
          <div className="field" style={{ flex: "1 1 180px" }}>
            <label htmlFor={`${baseId}-hex`}>Placement Worker Hex</label>
            <select
              id={`${baseId}-hex`}
              className="select"
              value={targetHex}
              onChange={(e) => {
                onChangeHex(e.target.value);
              }}
            >
              {uniqueWorkerHexes.map((h) => (
                <option key={h} value={h}>
                  {formatHexLabel(h)}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </div>
      {controlledResources.length > 0 ? (
        <div className="pill-list">
          {controlledResources.map((r) => (
            <button
              key={r.id}
              type="button"
              className={`pill-toggle ${paidResourceIds.includes(r.id) ? "is-checked" : ""}`}
              onClick={() => {
                onToggleRes(r.id);
              }}
            >
              Pay {r.type} @ {formatHexShort(r.hexId)}
            </button>
          ))}
        </div>
      ) : null}
      {combatCards.length > 0 ? (
        <div className="pill-list">
          {combatCards.map((cId) => (
            <button
              key={cId}
              type="button"
              className={`pill-toggle ${paidCombatCardIds.includes(cId) ? "is-checked" : ""}`}
              onClick={() => {
                onToggleCard(cId);
              }}
            >
              Pay Card #{String(cId)} (+{String(getCombatCardPower(cId))})
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}

export function EncounterModal({
  state,
  actingSeat,
  isMutating,
  onResolve,
}: EncounterModalProps): ReactElement | null {
  const baseId = useId();
  const { mode, getAssetUrl } = useAssets();
  const pending = state.turn.pendingEncounter;
  const [chosenResType, setChosenResType] = useState<ResourceType>("food");
  const [chosenHexId, setChosenHexId] = useState("");
  const [paidResourceIds, setPaidResourceIds] = useState<readonly string[]>([]);
  const [paidCombatCardIds, setPaidCombatCardIds] = useState<readonly number[]>(
    [],
  );

  if (pending === null) {
    return null;
  }
  const card = getEncounterCard(pending.cardId);
  const activePlayer = state.players[state.turn.activeSeat];
  const isMyEncounter =
    actingSeat === state.turn.activeSeat && activePlayer !== undefined;
  const cardKey = `encounters/encounter_${String(card.id).padStart(2, "0")}`;
  const artUrl =
    mode === "steam"
      ? (getAssetUrl(cardKey) ?? getAssetUrl("ui/encounter_back"))
      : null;
  const backUrl = mode === "steam" ? getAssetUrl("ui/encounter_back") : null;
  const canTakeSecondChoice =
    activePlayer?.faction === "polania" && pending.chosenOptions.length === 0;
  const uniqueWorkerHexes = [
    ...new Set(
      Object.values(state.units).flatMap((u) =>
        u.ownerSeat === state.turn.activeSeat &&
        u.kind === "worker" &&
        u.location !== null
          ? [u.location]
          : [],
      ),
    ),
  ];
  const controlledHexes = getControlledHexSet(state, state.turn.activeSeat);
  const controlledResources = Object.values(state.resources).filter((r) =>
    controlledHexes.has(r.hexId),
  );
  const targetHex = uniqueWorkerHexes.includes(chosenHexId)
    ? chosenHexId
    : (uniqueWorkerHexes[0] ?? pending.hexId);

  return (
    <dialog
      className="cinema-dialog"
      aria-labelledby={`${baseId}-title`}
      onCancel={(e) => {
        e.preventDefault();
      }}
      ref={(el) => {
        if (el !== null && !el.open) {
          el.showModal();
        }
      }}
    >
      <div className="dialog-header">
        <div style={{ display: "flex", alignItems: "center", gap: "0.55rem" }}>
          {backUrl === null ? null : (
            <img
              src={backUrl}
              alt=""
              width={32}
              height={22}
              style={{
                borderRadius: "4px",
                objectFit: "cover",
                border: "1px solid var(--border-brass-soft)",
              }}
            />
          )}
          <h1 id={`${baseId}-title`}>
            Encounter #{String(card.id)}: {card.title}
          </h1>
        </div>
        <span className="badge badge-active">
          {formatHexLabel(pending.hexId)}
        </span>
      </div>
      <div className="dialog-body">
        <div className="encounter-cinema-grid">
          <div className="encounter-art-stage">
            {artUrl === null ? (
              <div className="art-placeholder-card">
                Encounter #{String(card.id)}
              </div>
            ) : (
              <img
                src={artUrl}
                alt={`Encounter ${card.title}`}
                className="encounter-cinema-img"
              />
            )}
            <div className="encounter-art-caption">
              <strong>
                #{String(card.id)} · {card.title}
              </strong>
              <span>{formatHexLabel(pending.hexId)}</span>
            </div>
          </div>

          <div className="encounter-options-col">
            <EncounterPaymentControls
              baseId={baseId}
              isMyEncounter={isMyEncounter}
              activePlayer={activePlayer}
              chosenResType={chosenResType}
              onChangeResType={setChosenResType}
              uniqueWorkerHexes={uniqueWorkerHexes}
              targetHex={targetHex}
              onChangeHex={setChosenHexId}
              controlledResources={controlledResources}
              paidResourceIds={paidResourceIds}
              onToggleRes={(id) => {
                setPaidResourceIds((p) =>
                  p.includes(id) ? p.filter((x) => x !== id) : [...p, id],
                );
              }}
              paidCombatCardIds={paidCombatCardIds}
              onToggleCard={(cId) => {
                setPaidCombatCardIds((p) =>
                  p.includes(cId) ? p.filter((x) => x !== cId) : [...p, cId],
                );
              }}
            />
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "0.6rem",
              }}
            >
              {card.options.map((opt) => (
                <EncounterOptionRow
                  key={opt.optionIndex}
                  opt={opt}
                  state={state}
                  activePlayer={activePlayer}
                  actingSeat={actingSeat}
                  chosenOptions={pending.chosenOptions}
                  controlledResources={controlledResources}
                  paidResourceIds={paidResourceIds}
                  paidCombatCardIds={paidCombatCardIds}
                  chosenResType={chosenResType}
                  targetHex={targetHex}
                  uniqueWorkerHexes={uniqueWorkerHexes}
                  canTakeSecondChoice={canTakeSecondChoice}
                  isMutating={isMutating}
                  onResolve={onResolve}
                />
              ))}
            </div>
            {isMyEncounter ? null : (
              <p style={{ margin: 0, color: "var(--text-secondary)" }}>
                Waiting for {activePlayer?.displayName ?? "active player"} to
                resolve the Encounter...
              </p>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}
