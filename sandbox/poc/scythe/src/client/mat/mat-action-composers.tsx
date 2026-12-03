import { useState, type ReactElement } from "react";
import { useAssets } from "#client/app/asset-context.tsx";
import { useTriggerSfx } from "#client/app/audio-engine.ts";
import { uiStore, useUiSelector } from "#client/app/ui-store.ts";
import type { UpgradePreviewTarget } from "#client/mat/mat-physical-columns.tsx";
import { getHexDef } from "#engine/data/board.ts";
import { getCombatCardPower } from "#engine/data/combat-cards.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import {
  BOTTOM_RESOURCE_COST_TYPE,
  PLAYER_MATS,
  type PlayerMatSectionDef,
} from "#engine/data/player-mats.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type { ResourceType } from "#engine/types/effects.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import type {
  BottomActionId,
  HexId,
  MechAbilityId,
  RecruitBonusKind,
  StructureKind,
  TopActionId,
} from "#engine/types/state.ts";
import {
  formatHexLabel,
  formatHexShort,
  getTerrainYieldLabel,
} from "#shared/hex-labels.ts";

type BottomBasePay = {
  readonly paidResourceIds: string[];
  readonly useCoercion: boolean;
  readonly coercionCardId?: number;
};
type BottomFieldProps = {
  readonly state: ViewerGameState;
  readonly player: ViewerPlayerState;
  readonly section: PlayerMatSectionDef;
  readonly workerHexIds: readonly HexId[];
  readonly basePay: BottomBasePay;
  readonly canPay: boolean;
  readonly isMutating: boolean;
  readonly onCommand: (cmd: ScytheCommand) => void;
  readonly onPreviewUpgrade?:
    ((preview: UpgradePreviewTarget) => void) | undefined;
};

const TOP_LABELS: Readonly<Record<TopActionId, string>> = {
  move_gain: "Move / Gain",
  bolster: "Bolster",
  trade: "Trade",
  produce: "Produce",
};
const BOTTOM_LABELS: Readonly<Record<BottomActionId, string>> = {
  upgrade: "Upgrade",
  deploy: "Deploy",
  build: "Build",
  enlist: "Enlist",
};
const RESOURCE_TYPES: readonly ResourceType[] = [
  "food",
  "wood",
  "metal",
  "oil",
];
const BOTTOM_ACTIONS: readonly BottomActionId[] = [
  "upgrade",
  "deploy",
  "build",
  "enlist",
];
const RECRUIT_BONUSES: readonly {
  readonly kind: RecruitBonusKind;
  readonly label: string;
  readonly icon: string;
}[] = [
  { kind: "power", label: "+2 Power", icon: "power" },
  { kind: "coin", label: "+$2 Coins", icon: "coin" },
  { kind: "popularity", label: "+2 Pop", icon: "popularity" },
  { kind: "combat_card", label: "+2 Cards", icon: "combat_card" },
];
const STRUCTURE_HINTS: Readonly<
  Record<StructureKind, { readonly label: string; readonly hint: string }>
> = {
  mill: { label: "Mill", hint: "Produces as an extra worker hex" },
  monument: { label: "Monument", hint: "+1 Pop when taking Bolster" },
  armory: { label: "Armory", hint: "+1 Power when taking Trade" },
  mine: { label: "Mine", hint: "Acts as a tunnel for movement" },
};
const ABILITY_HINTS: Readonly<Record<MechAbilityId, string>> = {
  riverwalk: "Cross rivers onto faction terrains",
  submerge: "Move to/from Lakes as tunnels",
  camaraderie: "No Popularity loss when winning combat",
  underpass: "Move between Mountains & Tunnels",
  disarm: "Opponent loses 2 Power before combat",
  wayfare: "Move from Tunnels to any Tunnel/Home",
  scout: "Steal 1 Combat Card before combat",
  township: "Villages count as Tunnels for movement",
  peoples_army: "Workers add +1 Combat Card slot",
  seawalk: "Cross rivers onto Lakes & Forests",
  artillery: "Spend 1 Power -> opponent -2 Power",
  speed: "+1 hex movement range for Character & Mechs",
};

function getSectionUpgrades(
  player: ViewerPlayerState,
  idx: number,
  slot: 0 | 1,
): number {
  return player.upgradesDone.filter((u) => Number(u.split(":")[slot]) === idx)
    .length;
}

function isHexControlledBySeat(
  state: ViewerGameState,
  hexId: HexId,
  seatIndex: number,
): boolean {
  const units = Object.values(state.units).filter((u) => u.location === hexId);
  const first = units[0];
  if (first !== undefined) {
    if (units.every((u) => u.ownerSeat === first.ownerSeat)) {
      return first.ownerSeat === seatIndex;
    }
    return state.turn.activeCombat?.hexId === hexId
      ? state.turn.activeCombat.defenderSeat === seatIndex
      : first.ownerSeat === seatIndex;
  }
  return (
    Object.values(state.structures).find((s) => s.location === hexId)
      ?.ownerSeat === seatIndex
  );
}

function getControlledHexIds(
  state: ViewerGameState,
  seatIndex: number,
): ReadonlySet<HexId> {
  const candidates = new Set<HexId>();
  for (const u of Object.values(state.units)) {
    if (u.ownerSeat === seatIndex && u.location !== null) {
      candidates.add(u.location);
    }
  }
  for (const s of Object.values(state.structures)) {
    if (s.ownerSeat === seatIndex && s.location !== null) {
      candidates.add(s.location);
    }
  }
  const result = new Set<HexId>();
  for (const hexId of candidates) {
    if (isHexControlledBySeat(state, hexId, seatIndex)) {
      result.add(hexId);
    }
  }
  return result;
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

function SteamIcon({
  iconKey,
  fallback,
  size = 14,
}: {
  readonly iconKey: string;
  readonly fallback: string;
  readonly size?: number;
}): ReactElement {
  const { mode, getAssetUrl } = useAssets();
  const url = mode === "steam" ? getAssetUrl(`icons/${iconKey}`) : null;
  return url === null ? (
    <span>{fallback}</span>
  ) : (
    <img
      src={url}
      alt=""
      width={size}
      height={size}
      style={{ objectFit: "contain" }}
    />
  );
}

function TopTradeInputs({
  player,
  workerHexIds,
  upgrades,
  isMutating,
  onCommand,
}: {
  readonly player: ViewerPlayerState;
  readonly workerHexIds: readonly HexId[];
  readonly upgrades: number;
  readonly isMutating: boolean;
  readonly onCommand: (cmd: ScytheCommand) => void;
}): ReactElement {
  const picked = useUiSelector((s) => s.context.boardPickedHexIds);
  const [res1, setRes1] = useState<ResourceType>("food");
  const [hex1, setHex1] = useState("");
  const [res2, setRes2] = useState<ResourceType>("wood");
  const [hex2, setHex2] = useState("");

  const pick1 =
    picked[0] !== undefined && workerHexIds.includes(picked[0])
      ? picked[0]
      : null;
  const pick2 =
    picked[1] !== undefined && workerHexIds.includes(picked[1])
      ? picked[1]
      : pick1;
  const h1 =
    pick1 ?? (workerHexIds.includes(hex1) ? hex1 : (workerHexIds[0] ?? ""));
  const h2 =
    pick2 ?? (workerHexIds.includes(hex2) ? hex2 : (workerHexIds[0] ?? ""));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.45rem" }}>
      <button
        type="button"
        className="btn btn-primary btn-sm"
        disabled={isMutating || player.coins < 1}
        onClick={() => {
          uiStore.trigger.clearBoardPick();
          onCommand({
            type: "TOP_TRADE",
            seatIndex: player.seatIndex,
            choice: "popularity",
            resourcePlacements: [],
          });
        }}
      >
        <SteamIcon iconKey="coin" fallback="$1" /> → +
        {upgrades >= 1 ? "2" : "1"}{" "}
        <SteamIcon iconKey="popularity" fallback="Pop" />
      </button>
      {workerHexIds.length > 0 ? (
        <div className="trade-slots-grid">
          <div className="trade-slot-box">
            <span className="trade-slot-label">
              Resource #1 → {formatHexShort(h1)}
            </span>
            <div className="pill-list">
              {RESOURCE_TYPES.map((r) => (
                <button
                  key={r}
                  type="button"
                  className={`pill-toggle ${res1 === r ? "is-checked" : ""}`}
                  onClick={() => {
                    setRes1(r);
                  }}
                >
                  <SteamIcon iconKey={r} fallback={r} /> {r}
                </button>
              ))}
            </div>
            <div className="pill-list">
              {workerHexIds.map((h) => (
                <button
                  key={h}
                  type="button"
                  className={`pill-toggle ${h1 === h ? "is-checked" : ""}`}
                  onClick={() => {
                    setHex1(h);
                  }}
                >
                  {formatHexShort(h)}
                </button>
              ))}
            </div>
          </div>
          <div className="trade-slot-box">
            <span className="trade-slot-label">
              Resource #2 → {formatHexShort(h2)}
            </span>
            <div className="pill-list">
              {RESOURCE_TYPES.map((r) => (
                <button
                  key={r}
                  type="button"
                  className={`pill-toggle ${res2 === r ? "is-checked" : ""}`}
                  onClick={() => {
                    setRes2(r);
                  }}
                >
                  <SteamIcon iconKey={r} fallback={r} /> {r}
                </button>
              ))}
            </div>
            <div className="pill-list">
              {workerHexIds.map((h) => (
                <button
                  key={h}
                  type="button"
                  className={`pill-toggle ${h2 === h ? "is-checked" : ""}`}
                  onClick={() => {
                    setHex2(h);
                  }}
                >
                  {formatHexShort(h)}
                </button>
              ))}
            </div>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            style={{ gridColumn: "1 / -1" }}
            disabled={isMutating || player.coins < 1}
            onClick={() => {
              uiStore.trigger.clearBoardPick();
              onCommand({
                type: "TOP_TRADE",
                seatIndex: player.seatIndex,
                choice: "resources",
                resourcePlacements: [
                  { resourceType: res1, hexId: h1 },
                  { resourceType: res2, hexId: h2 },
                ],
              });
            }}
          >
            Pay <SteamIcon iconKey="coin" fallback="$1" /> → Gain {res1} &amp;{" "}
            {res2}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function TopProduceInputs({
  state,
  player,
  workerHexIds,
  upgrades,
  isMutating,
  onCommand,
}: {
  readonly state: ViewerGameState;
  readonly player: ViewerPlayerState;
  readonly workerHexIds: readonly HexId[];
  readonly upgrades: number;
  readonly isMutating: boolean;
  readonly onCommand: (cmd: ScytheCommand) => void;
}): ReactElement {
  const { mode, getAssetUrl } = useAssets();
  const maxProduce = upgrades >= 2 ? 3 : 2;
  const pickedHexes = useUiSelector((s) => s.context.boardPickedHexIds);
  const validProduceHexes = pickedHexes
    .filter((h) => workerHexIds.includes(h))
    .slice(0, maxProduce);
  const workers = Object.values(state.units).filter(
    (u) =>
      u.ownerSeat === player.seatIndex &&
      u.kind === "worker" &&
      u.location !== null,
  ).length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.42rem" }}>
      <span style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>
        Pick up to {String(maxProduce)} hexes on map or below · Upkeep (
        {String(workers)}w): {workers < 4 ? "Free" : "-1 Pow"}
        {workers >= 6 ? ", -1 Pop" : ""}
        {workers >= 8 ? ", -1 $" : ""}
      </span>
      <div className="produce-hex-grid">
        {workerHexIds.map((hexId) => {
          const def = getHexDef(hexId);
          const terrainUrl =
            mode === "steam" ? getAssetUrl(`terrain/${def.terrain}`) : null;
          const active = validProduceHexes.includes(hexId);
          return (
            <button
              key={hexId}
              type="button"
              className={`produce-hex-card ${active ? "is-checked" : ""}`}
              onClick={() => {
                uiStore.trigger.toggleBoardPickedHex({
                  hexId,
                  maxCount: maxProduce,
                });
              }}
            >
              {terrainUrl === null ? null : (
                <img src={terrainUrl} alt="" className="produce-hex-thumb" />
              )}
              <div style={{ textAlign: "start", minInlineSize: 0 }}>
                <strong style={{ display: "block", fontSize: "0.75rem" }}>
                  {formatHexLabel(hexId)}
                </strong>
                <span
                  style={{ fontSize: "0.68rem", color: "var(--accent-brass)" }}
                >
                  {getTerrainYieldLabel(def.terrain)}
                </span>
              </div>
            </button>
          );
        })}
      </div>
      <button
        type="button"
        className="btn btn-primary btn-sm"
        disabled={isMutating}
        onClick={() => {
          uiStore.trigger.clearBoardPick();
          onCommand({
            type: "TOP_PRODUCE",
            seatIndex: player.seatIndex,
            hexIds: [...validProduceHexes],
          });
        }}
      >
        Produce ({String(validProduceHexes.length)}/{String(maxProduce)} hexes)
      </button>
    </div>
  );
}

export function TopActionComposer({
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
  readonly onCommand: (command: ScytheCommand) => void;
}): ReactElement {
  const upgrades = getSectionUpgrades(player, section.sectionIndex, 0);
  return (
    <div className="action-composer action-composer-green">
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <strong style={{ fontSize: "0.84rem", color: "#9ee5aa" }}>
          Top-Row: {TOP_LABELS[section.top.action]}
        </strong>
        <button
          type="button"
          className="btn btn-sm"
          disabled={isMutating}
          onClick={() => {
            uiStore.trigger.clearBoardPick();
            onCommand({ type: "SKIP_TOP_ROW", seatIndex: player.seatIndex });
          }}
        >
          Skip Top-Row
        </button>
      </div>
      {section.top.action === "bolster" ? (
        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.45rem" }}>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={isMutating || player.coins < 1}
            onClick={() => {
              onCommand({
                type: "TOP_BOLSTER",
                seatIndex: player.seatIndex,
                choice: "power",
              });
            }}
          >
            Pay <SteamIcon iconKey="coin" fallback="$1" /> → +
            {upgrades >= 1 ? "3" : "2"}{" "}
            <SteamIcon iconKey="power" fallback="Pow" />
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={isMutating || player.coins < 1}
            onClick={() => {
              onCommand({
                type: "TOP_BOLSTER",
                seatIndex: player.seatIndex,
                choice: "combat_card",
              });
            }}
          >
            Pay <SteamIcon iconKey="coin" fallback="$1" /> → Draw{" "}
            {upgrades >= 2 ? "2" : "1"}{" "}
            <SteamIcon iconKey="combat_card" fallback="CC" />
          </button>
        </div>
      ) : null}
      {section.top.action === "trade" ? (
        <TopTradeInputs
          player={player}
          workerHexIds={workerHexIds}
          upgrades={upgrades}
          isMutating={isMutating}
          onCommand={onCommand}
        />
      ) : null}
      {section.top.action === "produce" ? (
        <TopProduceInputs
          state={state}
          player={player}
          workerHexIds={workerHexIds}
          upgrades={upgrades}
          isMutating={isMutating}
          onCommand={onCommand}
        />
      ) : null}
    </div>
  );
}

function BottomUpgradeFields({
  player,
  section,
  basePay,
  canPay,
  isMutating,
  onCommand,
  onPreviewUpgrade,
}: BottomFieldProps): ReactElement {
  const [topIdx, setTopIdx] = useState(0);
  const [botIdx, setBotIdx] = useState(0);
  const mat = PLAYER_MATS[player.playerMat];
  const openTop = mat.sections.filter(
    (s) =>
      getSectionUpgrades(player, s.sectionIndex, 0) <
      (s.top.action === "trade" ? 1 : 2),
  );
  const openBot = mat.sections.filter(
    (s) => getSectionUpgrades(player, s.sectionIndex, 1) < s.bottom.maxUpgrades,
  );
  const topChoice =
    openTop.find((s) => s.sectionIndex === topIdx)?.sectionIndex ??
    openTop[0]?.sectionIndex ??
    0;
  const botChoice =
    openBot.find((s) => s.sectionIndex === botIdx)?.sectionIndex ??
    openBot[0]?.sectionIndex ??
    0;

  return (
    <div
      style={{ display: "flex", flexDirection: "column", gap: "0.45rem" }}
      onMouseLeave={() => {
        onPreviewUpgrade?.(null);
      }}
    >
      <div className="pill-list">
        {openTop.map((s) => {
          const ups = getSectionUpgrades(player, s.sectionIndex, 0);
          return (
            <button
              key={s.sectionIndex}
              type="button"
              className={`pill-toggle ${topChoice === s.sectionIndex ? "is-checked" : ""}`}
              onMouseEnter={() => {
                onPreviewUpgrade?.({
                  topSectionIndex: s.sectionIndex,
                  bottomSectionIndex: botChoice,
                });
              }}
              onClick={() => {
                setTopIdx(s.sectionIndex);
                onPreviewUpgrade?.({
                  topSectionIndex: s.sectionIndex,
                  bottomSectionIndex: botChoice,
                });
              }}
            >
              Top: {TOP_LABELS[s.top.action]} ({String(ups)}→{String(ups + 1)})
            </button>
          );
        })}
      </div>
      <div className="pill-list">
        {openBot.map((s) => {
          const ups = getSectionUpgrades(player, s.sectionIndex, 1);
          const cur = Math.max(s.bottom.minCost, s.bottom.baseCost - ups);
          return (
            <button
              key={s.sectionIndex}
              type="button"
              className={`pill-toggle ${botChoice === s.sectionIndex ? "is-checked" : ""}`}
              onMouseEnter={() => {
                onPreviewUpgrade?.({
                  topSectionIndex: topChoice,
                  bottomSectionIndex: s.sectionIndex,
                });
              }}
              onClick={() => {
                setBotIdx(s.sectionIndex);
                onPreviewUpgrade?.({
                  topSectionIndex: topChoice,
                  bottomSectionIndex: s.sectionIndex,
                });
              }}
            >
              {BOTTOM_LABELS[s.bottom.action]} ({String(cur)}→{String(cur - 1)}{" "}
              {BOTTOM_RESOURCE_COST_TYPE[s.bottom.action]})
            </button>
          );
        })}
      </div>
      <button
        type="button"
        className="btn btn-primary btn-sm"
        disabled={
          isMutating || !canPay || openTop.length === 0 || openBot.length === 0
        }
        onClick={() => {
          onPreviewUpgrade?.(null);
          onCommand({
            type: "BOTTOM_UPGRADE",
            seatIndex: player.seatIndex,
            ...basePay,
            topSectionIndex: topChoice,
            bottomSectionIndex: botChoice,
          });
        }}
      >
        Upgrade (+${String(section.bottom.coinReward)})
      </button>
    </div>
  );
}

function BottomDeployFields({
  state,
  player,
  section,
  workerHexIds,
  basePay,
  canPay,
  isMutating,
  onCommand,
}: BottomFieldProps): ReactElement {
  const { mode, getAssetUrl } = useAssets();
  const triggerSfx = useTriggerSfx();
  const pickedHex = useUiSelector((s) => s.context.boardPickedHexIds[0]);
  const [mechIdx, setMechIdx] = useState(0);
  const [deployHex, setDeployHex] = useState("");
  const mechs = Object.values(state.units).filter(
    (u) =>
      u.ownerSeat === player.seatIndex &&
      u.kind === "mech" &&
      u.location === null,
  );
  const mechChoice =
    mechs.find((m) => m.mechIndex === mechIdx)?.mechIndex ??
    mechs[0]?.mechIndex ??
    0;
  const boardPick =
    pickedHex !== undefined && workerHexIds.includes(pickedHex)
      ? pickedHex
      : null;
  const depHex =
    boardPick ??
    (workerHexIds.includes(deployHex) ? deployHex : (workerHexIds[0] ?? ""));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.42rem" }}>
      <div className="pill-list">
        {mechs.map((m) => {
          const idx = m.mechIndex ?? 0;
          const ab = FACTIONS[player.faction].mechAbilities[idx] ?? "speed";
          const abUrl =
            mode === "steam"
              ? getAssetUrl(`abilities/${player.faction}_${ab}`)
              : null;
          return (
            <button
              key={m.id}
              type="button"
              className={`pill-toggle ${mechChoice === idx ? "is-checked" : ""}`}
              title={ABILITY_HINTS[ab]}
              onClick={() => {
                setMechIdx(idx);
              }}
            >
              {abUrl === null ? null : (
                <img
                  src={abUrl}
                  alt=""
                  width={15}
                  height={15}
                  style={{ borderRadius: "2px" }}
                />
              )}
              <span>{ab.replace("_", " ")}</span>
            </button>
          );
        })}
      </div>
      <div className="pill-list">
        {workerHexIds.map((h) => (
          <button
            key={h}
            type="button"
            className={`pill-toggle ${depHex === h ? "is-checked" : ""}`}
            onClick={() => {
              setDeployHex(h);
            }}
          >
            Deploy @ {formatHexShort(h)}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="btn btn-primary btn-sm"
        disabled={isMutating || !canPay || mechs.length === 0 || depHex === ""}
        onClick={() => {
          triggerSfx("sfx_mech_deploy");
          uiStore.trigger.clearBoardPick();
          onCommand({
            type: "BOTTOM_DEPLOY",
            seatIndex: player.seatIndex,
            ...basePay,
            mechIndex: mechChoice,
            targetHexId: depHex,
          });
        }}
      >
        Deploy Mech (+${String(section.bottom.coinReward)})
      </button>
    </div>
  );
}

function BottomBuildFields({
  state,
  player,
  section,
  workerHexIds,
  basePay,
  canPay,
  isMutating,
  onCommand,
}: BottomFieldProps): ReactElement {
  const triggerSfx = useTriggerSfx();
  const pickedHex = useUiSelector((s) => s.context.boardPickedHexIds[0]);
  const [buildStruct, setBuildStruct] = useState<StructureKind>("mill");
  const [buildHex, setBuildHex] = useState("");
  const structs = Object.values(state.structures).filter(
    (s) => s.ownerSeat === player.seatIndex && s.location === null,
  );
  const buildableHexes = workerHexIds.filter((h) => {
    const t = getHexDef(h).terrain;
    return (
      t !== "home" &&
      t !== "lake" &&
      t !== "factory" &&
      !Object.values(state.structures).some((s) => s.location === h)
    );
  });
  const structChoice =
    structs.find((s) => s.kind === buildStruct)?.kind ??
    structs[0]?.kind ??
    "mill";
  const boardPick =
    pickedHex !== undefined && buildableHexes.includes(pickedHex)
      ? pickedHex
      : null;
  const bldHex =
    boardPick ??
    (buildableHexes.includes(buildHex) ? buildHex : (buildableHexes[0] ?? ""));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.42rem" }}>
      <div className="pill-list">
        {structs.map((s) => (
          <button
            key={s.id}
            type="button"
            className={`pill-toggle ${structChoice === s.kind ? "is-checked" : ""}`}
            title={STRUCTURE_HINTS[s.kind].hint}
            onClick={() => {
              setBuildStruct(s.kind);
            }}
          >
            <SteamIcon iconKey={s.kind} fallback="" />{" "}
            {STRUCTURE_HINTS[s.kind].label} ({STRUCTURE_HINTS[s.kind].hint})
          </button>
        ))}
      </div>
      <div className="pill-list">
        {buildableHexes.length === 0 ? (
          <span style={{ fontSize: "0.76rem", color: "var(--text-muted)" }}>
            No buildable worker hexes.
          </span>
        ) : (
          buildableHexes.map((h) => (
            <button
              key={h}
              type="button"
              className={`pill-toggle ${bldHex === h ? "is-checked" : ""}`}
              onClick={() => {
                setBuildHex(h);
              }}
            >
              Build @ {formatHexShort(h)}
            </button>
          ))
        )}
      </div>
      <button
        type="button"
        className="btn btn-primary btn-sm"
        disabled={
          isMutating || !canPay || structs.length === 0 || bldHex === ""
        }
        onClick={() => {
          triggerSfx("sfx_build_structure");
          uiStore.trigger.clearBoardPick();
          onCommand({
            type: "BOTTOM_BUILD",
            seatIndex: player.seatIndex,
            ...basePay,
            structureKind: structChoice,
            targetHexId: bldHex,
          });
        }}
      >
        Build {STRUCTURE_HINTS[structChoice].label} (+$
        {String(section.bottom.coinReward)})
      </button>
    </div>
  );
}

function BottomEnlistFields({
  player,
  section,
  basePay,
  canPay,
  isMutating,
  onCommand,
}: BottomFieldProps): ReactElement {
  const triggerSfx = useTriggerSfx();
  const [enlistBottom, setEnlistBottom] = useState<BottomActionId>("upgrade");
  const [recruitBonus, setRecruitBonus] = useState<RecruitBonusKind>("power");
  const openBottoms = BOTTOM_ACTIONS.filter(
    (b) => !player.enlistedBonuses.includes(b),
  );
  const openRewards = RECRUIT_BONUSES.filter(
    (r) => !player.recruitClaimedTypes.includes(r.kind),
  );
  const enlBot = openBottoms.includes(enlistBottom)
    ? enlistBottom
    : (openBottoms[0] ?? "upgrade");
  const enlRew = openRewards.some((r) => r.kind === recruitBonus)
    ? recruitBonus
    : (openRewards[0]?.kind ?? "power");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.42rem" }}>
      <div className="pill-list">
        {openBottoms.map((b) => (
          <button
            key={b}
            type="button"
            className={`pill-toggle ${enlBot === b ? "is-checked" : ""}`}
            onClick={() => {
              setEnlistBottom(b);
            }}
          >
            Slot: {BOTTOM_LABELS[b]}
          </button>
        ))}
      </div>
      <div className="pill-list">
        {openRewards.map((r) => (
          <button
            key={r.kind}
            type="button"
            className={`pill-toggle ${enlRew === r.kind ? "is-checked" : ""}`}
            onClick={() => {
              setRecruitBonus(r.kind);
            }}
          >
            <SteamIcon iconKey={r.icon} fallback="" /> {r.label}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="btn btn-primary btn-sm"
        disabled={
          isMutating ||
          !canPay ||
          openBottoms.length === 0 ||
          openRewards.length === 0
        }
        onClick={() => {
          triggerSfx("sfx_enlist");
          onCommand({
            type: "BOTTOM_ENLIST",
            seatIndex: player.seatIndex,
            ...basePay,
            enlistBottomAction: enlBot,
            recruitBonusKind: enlRew,
          });
        }}
      >
        Enlist Recruit (+${String(section.bottom.coinReward)})
      </button>
    </div>
  );
}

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
            <button
              key={cId}
              type="button"
              className={`pill-toggle ${resolvedCard === cId ? "is-checked" : ""}`}
              onClick={() => {
                onSelectCard(cId);
              }}
            >
              Card #{String(cId)} (+{String(getCombatCardPower(cId))})
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function BottomFieldSwitch({
  action,
  fieldProps,
}: {
  readonly action: BottomActionId;
  readonly fieldProps: BottomFieldProps;
}): ReactElement {
  switch (action) {
    case "upgrade":
      return <BottomUpgradeFields {...fieldProps} />;
    case "deploy":
      return <BottomDeployFields {...fieldProps} />;
    case "build":
      return <BottomBuildFields {...fieldProps} />;
    case "enlist":
      return <BottomEnlistFields {...fieldProps} />;
  }
}

export function BottomActionComposer({
  state,
  player,
  section,
  workerHexIds,
  isMutating,
  onCommand,
  onPreviewUpgrade,
}: {
  readonly state: ViewerGameState;
  readonly player: ViewerPlayerState;
  readonly section: PlayerMatSectionDef;
  readonly workerHexIds: readonly HexId[];
  readonly isMutating: boolean;
  readonly onCommand: (cmd: ScytheCommand) => void;
  readonly onPreviewUpgrade?:
    ((preview: UpgradePreviewTarget) => void) | undefined;
}): ReactElement {
  const [userPickedRes, setUserPickedRes] = useState<readonly string[] | null>(
    null,
  );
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
  const controlled = getControlledHexIds(state, player.seatIndex);
  const matchingRes = Object.values(state.resources).filter(
    (r) => controlled.has(r.hexId) && r.type === requiredType,
  );
  const matchingIds = new Set(matchingRes.map((r) => r.id));
  const effectivePaidRes =
    userPickedRes === null
      ? matchingRes.slice(0, neededRes).map((r) => r.id)
      : userPickedRes.filter((id) => matchingIds.has(id)).slice(0, neededRes);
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
    onPreviewUpgrade,
  };

  return (
    <div className="action-composer action-composer-red">
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: "0.4rem",
        }}
      >
        <strong style={{ fontSize: "0.84rem", color: "#f6a59e" }}>
          Bottom-Row: {BOTTOM_LABELS[section.bottom.action]} (Need{" "}
          {String(neededRes)}{" "}
          <SteamIcon iconKey={requiredType} fallback={requiredType} />)
        </strong>
        {neededRes > 0 ? (
          <span className="badge">
            {effectivePaidRes.length === neededRes
              ? "Auto-Paid Ready"
              : `${String(effectivePaidRes.length)}/${String(neededRes)}`}
          </span>
        ) : null}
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
      {neededRes > 0 ? (
        <div className="pill-list">
          {matchingRes.length === 0 ? (
            <span style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
              No controlled {requiredType} on board.
            </span>
          ) : (
            matchingRes.map((r) => (
              <button
                key={r.id}
                type="button"
                className={`pill-toggle ${effectivePaidRes.includes(r.id) ? "is-checked" : ""}`}
                onClick={() => {
                  setUserPickedRes(
                    toggleLimited(effectivePaidRes, r.id, neededRes),
                  );
                }}
              >
                <SteamIcon iconKey={r.type} fallback={r.type} /> @{" "}
                {formatHexShort(r.hexId)}
              </button>
            ))
          )}
        </div>
      ) : null}
      <BottomFieldSwitch
        action={section.bottom.action}
        fieldProps={fieldProps}
      />
    </div>
  );
}
