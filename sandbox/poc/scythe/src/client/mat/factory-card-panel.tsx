import { useId, useState, type ReactElement } from "react";
import { useAssets } from "#client/app/asset-context.tsx";
import { BOARD_HEXES } from "#engine/data/board.ts";
import { getCombatCardPower } from "#engine/data/combat-cards.ts";
import { getFactoryCard } from "#engine/data/factory-cards.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import { PLAYER_MATS } from "#engine/data/player-mats.ts";
import type {
  EffectChoiceInput,
  ScytheCommand,
} from "#engine/types/commands.ts";
import type {
  CostExpr,
  EffectExpr,
  ResourceType,
} from "#engine/types/effects.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import type {
  BottomActionId,
  HexId,
  RecruitBonusKind,
  StructureKind,
} from "#engine/types/state.ts";
import { formatHexLabel, formatHexShort } from "#shared/hex-labels.ts";

type FactoryCardPanelProps = {
  readonly state: ViewerGameState;
  readonly player: ViewerPlayerState;
  readonly isActingTurn: boolean;
  readonly isMutating: boolean;
  readonly onSelectFactorySection: () => void;
  readonly onExecuteFactoryTop: (
    cmd: Extract<ScytheCommand, { readonly type: "TOP_FACTORY" }>,
  ) => void;
  readonly onExecuteFactoryBottom: (
    cmd: Extract<ScytheCommand, { readonly type: "BOTTOM_FACTORY_MOVE" }>,
  ) => void;
};

type CostRequirement = {
  readonly coins: number;
  readonly power: number;
  readonly popularity: number;
  readonly combatCards: number;
  readonly resourceType: ResourceType | "any" | null;
  readonly resourceAmount: number;
};

function flattenCost(cost: CostExpr): CostRequirement {
  let coins = 0;
  let power = 0;
  let popularity = 0;
  let combatCards = 0;
  let resourceType: ResourceType | "any" | null = null;
  let resourceAmount = 0;

  const visit = (node: CostExpr): void => {
    switch (node.kind) {
      case "free":
        return;
      case "coin":
        coins += node.amount;
        return;
      case "power":
        power += node.amount;
        return;
      case "popularity":
        popularity += node.amount;
        return;
      case "combatCard":
        combatCards += node.amount;
        return;
      case "resource":
        resourceType = node.resourceType;
        resourceAmount += node.amount;
        return;
      case "all":
        for (const sub of node.costs) {
          visit(sub);
        }
    }
  };
  visit(cost);
  return {
    coins,
    power,
    popularity,
    combatCards,
    resourceType,
    resourceAmount,
  };
}

function flattenEffects(effect: EffectExpr): readonly EffectExpr[] {
  return effect.kind === "sequence"
    ? effect.effects.flatMap((sub) => flattenEffects(sub))
    : [effect];
}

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

function getWorkerHexIds(
  state: ViewerGameState,
  seatIndex: number,
): readonly HexId[] {
  return [
    ...new Set(
      Object.values(state.units).flatMap((u) =>
        u.ownerSeat === seatIndex && u.kind === "worker" && u.location !== null
          ? [u.location]
          : [],
      ),
    ),
  ];
}

function toggleLimited<T>(
  list: readonly T[],
  item: T,
  maxCount: number,
): readonly T[] {
  if (list.includes(item)) {
    return list.filter((x) => x !== item);
  }
  return list.length >= maxCount ? [...list.slice(1), item] : [...list, item];
}

function FactoryCostPickers({
  req,
  player,
  matchingResources,
  paidCombatCardIds,
  paidResourceIds,
  onToggleCard,
  onToggleResource,
}: {
  readonly req: CostRequirement;
  readonly player: ViewerPlayerState;
  readonly matchingResources: readonly {
    readonly id: string;
    readonly type: ResourceType;
    readonly hexId: HexId;
  }[];
  readonly paidCombatCardIds: readonly number[];
  readonly paidResourceIds: readonly string[];
  readonly onToggleCard: (id: number) => void;
  readonly onToggleResource: (id: string) => void;
}): ReactElement {
  return (
    <>
      {req.combatCards > 0 ? (
        <div className="pill-list">
          {(player.secretCombatCardIds ?? []).map((cId) => (
            <button
              key={cId}
              type="button"
              className={`pill-toggle ${paidCombatCardIds.includes(cId) ? "is-checked" : ""}`}
              onClick={() => {
                onToggleCard(cId);
              }}
            >
              Card #{String(cId)} (+{String(getCombatCardPower(cId))})
            </button>
          ))}
        </div>
      ) : null}
      {req.resourceAmount > 0 ? (
        <div className="pill-list">
          {matchingResources.map((res) => (
            <button
              key={res.id}
              type="button"
              className={`pill-toggle ${paidResourceIds.includes(res.id) ? "is-checked" : ""}`}
              onClick={() => {
                onToggleResource(res.id);
              }}
            >
              {res.type} @ {formatHexShort(res.hexId)}
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}

function FactoryEffectPickers({
  baseId,
  state,
  player,
  effects,
  workerHexes,
  chosenResourceType,
  onChangeResType,
  resolvedHex,
  onChangeHex,
  resolvedMech,
  onChangeMech,
  resolvedStruct,
  onChangeStruct,
  resolvedTop,
  onChangeTop,
  resolvedBot,
  onChangeBot,
  enlistBottom,
  onChangeEnlistBottom,
  recruitBonus,
  onChangeRecruitBonus,
  produceHexIds,
  onToggleProduceHex,
}: {
  readonly baseId: string;
  readonly state: ViewerGameState;
  readonly player: ViewerPlayerState;
  readonly effects: readonly EffectExpr[];
  readonly workerHexes: readonly HexId[];
  readonly chosenResourceType: ResourceType;
  readonly onChangeResType: (v: ResourceType) => void;
  readonly resolvedHex: string;
  readonly onChangeHex: (h: string) => void;
  readonly resolvedMech: number;
  readonly onChangeMech: (idx: number) => void;
  readonly resolvedStruct: StructureKind;
  readonly onChangeStruct: (s: StructureKind) => void;
  readonly resolvedTop: number;
  readonly onChangeTop: (idx: number) => void;
  readonly resolvedBot: number;
  readonly onChangeBot: (idx: number) => void;
  readonly enlistBottom: BottomActionId;
  readonly onChangeEnlistBottom: (b: BottomActionId) => void;
  readonly recruitBonus: RecruitBonusKind;
  readonly onChangeRecruitBonus: (r: RecruitBonusKind) => void;
  readonly produceHexIds: readonly string[];
  readonly onToggleProduceHex: (h: string, maxHexes: number) => void;
}): ReactElement {
  const unplacedMechs = Object.values(state.units).filter(
    (u) =>
      u.ownerSeat === player.seatIndex &&
      u.kind === "mech" &&
      u.location === null,
  );
  const unbuiltStructs = Object.values(state.structures).filter(
    (s) => s.ownerSeat === player.seatIndex && s.location === null,
  );
  const openTop = PLAYER_MATS[player.playerMat].sections.filter(
    (sec) =>
      player.upgradesDone.filter(
        (u) => Number(u.split(":")[0]) === sec.sectionIndex,
      ).length < (sec.top.action === "trade" ? 1 : 2),
  );
  const openBot = PLAYER_MATS[player.playerMat].sections.filter(
    (sec) =>
      player.upgradesDone.filter(
        (u) => Number(u.split(":")[1]) === sec.sectionIndex,
      ).length < sec.bottom.maxUpgrades,
  );
  const produceEffect = effects.find((e) => e.kind === "produceHexes");
  const needsHex = effects.some(
    (e) =>
      e.kind === "gainResource" ||
      e.kind === "gainWorker" ||
      e.kind === "deployMech" ||
      e.kind === "buildStructure",
  );

  return (
    <>
      {effects.some(
        (e) => e.kind === "gainResource" && e.resourceType === "any",
      ) ? (
        <select
          aria-label="Gained Resource Type"
          id={`${baseId}-res-type`}
          className="select"
          value={chosenResourceType}
          onChange={(e) => {
            const v = e.target.value;
            if (v === "food" || v === "wood" || v === "metal" || v === "oil") {
              onChangeResType(v);
            }
          }}
        >
          <option value="food">Food</option>
          <option value="wood">Wood</option>
          <option value="metal">Metal</option>
          <option value="oil">Oil</option>
        </select>
      ) : null}
      {needsHex && workerHexes.length > 0 ? (
        <select
          aria-label="Target Worker Hex"
          className="select"
          value={resolvedHex}
          onChange={(e) => {
            onChangeHex(e.target.value);
          }}
        >
          {workerHexes.map((hId) => (
            <option key={hId} value={hId}>
              {formatHexLabel(hId)}
            </option>
          ))}
        </select>
      ) : null}
      {unplacedMechs.length > 0 &&
      effects.some((e) => e.kind === "deployMech") ? (
        <select
          aria-label="Deploy Mech"
          className="select"
          value={resolvedMech}
          onChange={(e) => {
            onChangeMech(Number(e.target.value));
          }}
        >
          {unplacedMechs.map((m) => {
            const idx = m.mechIndex ?? 0;
            return (
              <option key={m.id} value={idx}>
                Mech #{String(idx + 1)} (
                {FACTIONS[player.faction].mechAbilities[idx] ?? ""})
              </option>
            );
          })}
        </select>
      ) : null}
      {unbuiltStructs.length > 0 &&
      effects.some((e) => e.kind === "buildStructure") ? (
        <select
          aria-label="Build Structure"
          className="select"
          value={resolvedStruct}
          onChange={(e) => {
            const v = e.target.value;
            if (
              v === "mill" ||
              v === "monument" ||
              v === "armory" ||
              v === "mine"
            ) {
              onChangeStruct(v);
            }
          }}
        >
          {unbuiltStructs.map((s) => (
            <option key={s.id} value={s.kind}>
              {s.kind}
            </option>
          ))}
        </select>
      ) : null}
      {effects.some((e) => e.kind === "upgrade") ? (
        <div style={{ display: "flex", gap: "0.5rem" }}>
          <select
            aria-label="Factory Upgrade Top Track"
            className="select"
            value={resolvedTop}
            onChange={(e) => {
              onChangeTop(Number(e.target.value));
            }}
          >
            {openTop.map((s) => (
              <option key={s.sectionIndex} value={s.sectionIndex}>
                Top #{String(s.sectionIndex + 1)} ({s.top.action})
              </option>
            ))}
          </select>
          <select
            aria-label="Factory Upgrade Bottom Track"
            className="select"
            value={resolvedBot}
            onChange={(e) => {
              onChangeBot(Number(e.target.value));
            }}
          >
            {openBot.map((s) => (
              <option key={s.sectionIndex} value={s.sectionIndex}>
                Bot #{String(s.sectionIndex + 1)} ({s.bottom.action})
              </option>
            ))}
          </select>
        </div>
      ) : null}
      {effects.some((e) => e.kind === "enlistRecruit") ? (
        <div style={{ display: "flex", gap: "0.5rem" }}>
          <select
            aria-label="Factory Enlist Slot"
            className="select"
            value={enlistBottom}
            onChange={(e) => {
              const v = e.target.value;
              if (
                v === "upgrade" ||
                v === "deploy" ||
                v === "build" ||
                v === "enlist"
              ) {
                onChangeEnlistBottom(v);
              }
            }}
          >
            {(["upgrade", "deploy", "build", "enlist"] as const)
              .filter((b) => !player.enlistedBonuses.includes(b))
              .map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
          </select>
          <select
            aria-label="Factory Recruit Bonus"
            className="select"
            value={recruitBonus}
            onChange={(e) => {
              const v = e.target.value;
              if (
                v === "power" ||
                v === "coin" ||
                v === "popularity" ||
                v === "combat_card"
              ) {
                onChangeRecruitBonus(v);
              }
            }}
          >
            {(["power", "coin", "popularity", "combat_card"] as const)
              .filter((r) => !player.recruitClaimedTypes.includes(r))
              .map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
          </select>
        </div>
      ) : null}
      {produceEffect?.kind === "produceHexes" ? (
        <div className="pill-list">
          {workerHexes.map((hId) => (
            <button
              key={hId}
              type="button"
              className={`pill-toggle ${produceHexIds.includes(hId) ? "is-checked" : ""}`}
              onClick={() => {
                onToggleProduceHex(hId, produceEffect.maxHexes);
              }}
            >
              Produce {formatHexShort(hId)}
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}

function FactoryTopComposer({
  baseId,
  state,
  player,
  cardId,
  isMutating,
  onExecuteFactoryTop,
}: {
  readonly baseId: string;
  readonly state: ViewerGameState;
  readonly player: ViewerPlayerState;
  readonly cardId: number;
  readonly isMutating: boolean;
  readonly onExecuteFactoryTop: (
    cmd: Extract<ScytheCommand, { readonly type: "TOP_FACTORY" }>,
  ) => void;
}): ReactElement {
  const card = getFactoryCard(cardId);
  const req = flattenCost(card.cost);
  const effects = flattenEffects(card.effect);

  const [paidResourceIds, setPaidResourceIds] = useState<readonly string[]>([]);
  const [paidCombatCardIds, setPaidCombatCardIds] = useState<readonly number[]>(
    [],
  );
  const [chosenResourceType, setChosenResourceType] =
    useState<ResourceType>("food");
  const [chosenHexId, setChosenHexId] = useState("");
  const [chosenMechIndex, setChosenMechIndex] = useState(0);
  const [chosenStructure, setChosenStructure] = useState<StructureKind>("mill");
  const [topTrack, setTopTrack] = useState(0);
  const [bottomTrack, setBottomTrack] = useState(0);
  const [enlistBottom, setEnlistBottom] = useState<BottomActionId>("upgrade");
  const [recruitBonus, setRecruitBonus] = useState<RecruitBonusKind>("power");
  const [produceHexIds, setProduceHexIds] = useState<readonly string[]>([]);

  const controlledHexes = getControlledHexSet(state, player.seatIndex);
  const workerHexes = getWorkerHexIds(state, player.seatIndex);
  const matchingResources = Object.values(state.resources).filter(
    (r) =>
      controlledHexes.has(r.hexId) &&
      (req.resourceType === "any" || r.type === req.resourceType),
  );
  const resolvedHex = workerHexes.includes(chosenHexId)
    ? chosenHexId
    : (workerHexes[0] ?? "");
  const canPayStats =
    player.coins >= req.coins &&
    player.power >= req.power &&
    player.popularity >= req.popularity &&
    paidCombatCardIds.length === req.combatCards &&
    paidResourceIds.length === req.resourceAmount;

  const choices: EffectChoiceInput = {
    chosenResourceTypes: effects.some(
      (e) => e.kind === "gainResource" && e.resourceType === "any",
    )
      ? [chosenResourceType, chosenResourceType, chosenResourceType]
      : [],
    chosenHexIds: resolvedHex === "" ? [] : [resolvedHex],
    ...(effects.some((e) => e.kind === "deployMech")
      ? { chosenMechIndex }
      : {}),
    ...(effects.some((e) => e.kind === "buildStructure")
      ? { chosenStructure }
      : {}),
    ...(effects.some((e) => e.kind === "upgrade")
      ? {
          chosenUpgradeTrack: {
            topSectionIndex: topTrack,
            bottomSectionIndex: bottomTrack,
          },
        }
      : {}),
    ...(effects.some((e) => e.kind === "enlistRecruit")
      ? { chosenEnlistBottom: enlistBottom, chosenRecruitBonus: recruitBonus }
      : {}),
    produceHexIds: effects.some((e) => e.kind === "produceHexes")
      ? [...produceHexIds]
      : [],
  };

  return (
    <div className="action-composer">
      <strong style={{ fontSize: "0.82rem" }}>Factory Top-Row Action</strong>
      <FactoryCostPickers
        req={req}
        player={player}
        matchingResources={matchingResources}
        paidCombatCardIds={paidCombatCardIds}
        paidResourceIds={paidResourceIds}
        onToggleCard={(cId) => {
          setPaidCombatCardIds((p) => toggleLimited(p, cId, req.combatCards));
        }}
        onToggleResource={(rId) => {
          setPaidResourceIds((p) => toggleLimited(p, rId, req.resourceAmount));
        }}
      />
      <FactoryEffectPickers
        baseId={baseId}
        state={state}
        player={player}
        effects={effects}
        workerHexes={workerHexes}
        chosenResourceType={chosenResourceType}
        onChangeResType={setChosenResourceType}
        resolvedHex={resolvedHex}
        onChangeHex={setChosenHexId}
        resolvedMech={chosenMechIndex}
        onChangeMech={setChosenMechIndex}
        resolvedStruct={chosenStructure}
        onChangeStruct={setChosenStructure}
        resolvedTop={topTrack}
        onChangeTop={setTopTrack}
        resolvedBot={bottomTrack}
        onChangeBot={setBottomTrack}
        enlistBottom={enlistBottom}
        onChangeEnlistBottom={setEnlistBottom}
        recruitBonus={recruitBonus}
        onChangeRecruitBonus={setRecruitBonus}
        produceHexIds={produceHexIds}
        onToggleProduceHex={(hId, maxHexes) => {
          setProduceHexIds((p) => toggleLimited(p, hId, maxHexes));
        }}
      />
      <button
        type="button"
        className="btn btn-primary btn-sm"
        disabled={isMutating || !canPayStats}
        onClick={() => {
          onExecuteFactoryTop({
            type: "TOP_FACTORY",
            seatIndex: player.seatIndex,
            paidResourceIds: [...paidResourceIds],
            paidCombatCardIds: [...paidCombatCardIds],
            choices,
          });
        }}
      >
        Execute Factory Action
      </button>
    </div>
  );
}

function FactoryBottomMoveComposer({
  baseId,
  state,
  player,
  isMutating,
  onExecuteFactoryBottom,
}: {
  readonly baseId: string;
  readonly state: ViewerGameState;
  readonly player: ViewerPlayerState;
  readonly isMutating: boolean;
  readonly onExecuteFactoryBottom: (
    cmd: Extract<ScytheCommand, { readonly type: "BOTTOM_FACTORY_MOVE" }>,
  ) => void;
}): ReactElement {
  const deployedUnits = Object.values(state.units).filter(
    (u) => u.ownerSeat === player.seatIndex && u.location !== null,
  );
  const [moveUnitId, setMoveUnitId] = useState("");
  const [moveToHexId, setMoveToHexId] = useState("");
  const unitId = moveUnitId === "" ? (deployedUnits[0]?.id ?? "") : moveUnitId;
  const toHexId = moveToHexId === "" ? (BOARD_HEXES[0]?.id ?? "") : moveToHexId;

  return (
    <div className="action-composer">
      <strong style={{ fontSize: "0.82rem" }}>
        Factory Bottom Move (1 Unit up to 2 Hexes, or click map)
      </strong>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "0.45rem",
          alignItems: "flex-end",
        }}
      >
        <div className="field">
          <label htmlFor={`${baseId}-mv-unit`}>Unit</label>
          <select
            id={`${baseId}-mv-unit`}
            className="select"
            value={unitId}
            onChange={(e) => {
              setMoveUnitId(e.target.value);
            }}
          >
            {deployedUnits.map((u) => (
              <option key={u.id} value={u.id}>
                {u.kind} @{" "}
                {u.location === null ? "" : formatHexShort(u.location)}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${baseId}-mv-hex`}>Destination</label>
          <select
            id={`${baseId}-mv-hex`}
            className="select"
            value={toHexId}
            onChange={(e) => {
              setMoveToHexId(e.target.value);
            }}
          >
            {BOARD_HEXES.filter((h) => h.terrain !== "home").map((h) => (
              <option key={h.id} value={h.id}>
                {formatHexLabel(h.id)}
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={isMutating || unitId === ""}
          onClick={() => {
            onExecuteFactoryBottom({
              type: "BOTTOM_FACTORY_MOVE",
              seatIndex: player.seatIndex,
              unitId,
              toHexId,
              carriedWorkerIds: [],
              carriedResourceIds: [],
            });
          }}
        >
          Move Unit
        </button>
      </div>
    </div>
  );
}

export function FactoryCardPanel({
  state,
  player,
  isActingTurn,
  isMutating,
  onSelectFactorySection,
  onExecuteFactoryTop,
  onExecuteFactoryBottom,
}: FactoryCardPanelProps): ReactElement {
  const baseId = useId();
  const { mode, getAssetUrl } = useAssets();

  if (player.factoryCardId === null) {
    return (
      <section
        className="mat-dock-shell factory-card-panel"
        aria-labelledby={`${baseId}-heading`}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "0.5rem",
          }}
        >
          <span
            id={`${baseId}-heading`}
            style={{
              fontSize: "0.78rem",
              fontWeight: 700,
              color: "var(--text-secondary)",
            }}
          >
            Factory Card: None claimed (Reach Factory hex to draft)
          </span>
          <span className="badge">Pool: {String(state.factoryPoolCount)}</span>
        </div>
      </section>
    );
  }

  const card = getFactoryCard(player.factoryCardId);
  const artKey = `factory/factory_${String(card.id).padStart(2, "0")}`;
  const artUrl =
    mode === "steam"
      ? (getAssetUrl(artKey) ?? getAssetUrl("ui/factory_back"))
      : null;
  const isFactorySelected = state.turn.selectedSectionIndex === "factory";
  const canChooseSection =
    isActingTurn &&
    state.turn.selectedSectionIndex === null &&
    (player.faction === "rusviet" || player.lastSectionIndex !== -1);

  return (
    <section
      className="mat-dock-shell factory-card-panel"
      aria-labelledby={`${baseId}-heading`}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: "0.5rem",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "0.55rem" }}>
          {artUrl === null ? null : (
            <img
              src={artUrl}
              alt={`Factory card ${String(card.id)}`}
              style={{
                width: "68px",
                height: "45px",
                objectFit: "cover",
                borderRadius: "5px",
                border: "1px solid var(--border-brass)",
              }}
            />
          )}
          <div>
            <h3
              id={`${baseId}-heading`}
              style={{
                margin: 0,
                fontSize: "0.9rem",
                color: "var(--accent-brass)",
              }}
            >
              Factory Card #{String(card.id)}
            </h3>
            <p
              style={{
                margin: 0,
                fontSize: "0.78rem",
                color: "var(--text-secondary)",
              }}
            >
              {card.label}
            </p>
          </div>
        </div>
        {canChooseSection ? (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={isMutating}
            onClick={onSelectFactorySection}
          >
            Select Factory
          </button>
        ) : isFactorySelected ? (
          <span className="action-pawn-marker">Pawn Here</span>
        ) : null}
      </div>
      {isActingTurn && isFactorySelected && !state.turn.topRowCompleted ? (
        <FactoryTopComposer
          baseId={baseId}
          state={state}
          player={player}
          cardId={card.id}
          isMutating={isMutating}
          onExecuteFactoryTop={onExecuteFactoryTop}
        />
      ) : null}
      {isActingTurn && isFactorySelected && state.turn.topRowCompleted ? (
        <FactoryBottomMoveComposer
          baseId={baseId}
          state={state}
          player={player}
          isMutating={isMutating}
          onExecuteFactoryBottom={onExecuteFactoryBottom}
        />
      ) : null}
    </section>
  );
}
