import type { KeyboardEvent, ReactElement } from "react";
import { useAssets } from "#client/app/asset-context.tsx";
import {
  ActionPawnToken,
  EnlistCylinderGlyph,
  MatIcon,
  MatIdentityPlaque,
  MineTunnelGlyph,
  ProduceHexGlyph,
  RecruitSilhouettesGlyph,
  StructureBonusSlot,
  UpgradeSlotSquare,
} from "#client/mat/mat-board-glyphs.tsx";
import { FACTIONS } from "#engine/data/factions.ts";
import {
  BOTTOM_RESOURCE_COST_TYPE,
  PLAYER_MATS,
  type PlayerMatSectionDef,
} from "#engine/data/player-mats.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import type {
  BottomActionId,
  RecruitBonusKind,
  StructureKind,
  TopActionId,
} from "#engine/types/state.ts";

export type UpgradePreviewTarget = {
  readonly topSectionIndex: number;
  readonly bottomSectionIndex: number;
} | null;

type MatPhysicalColumnsProps = {
  readonly state: ViewerGameState;
  readonly player: ViewerPlayerState;
  readonly activeNumericSection: number | null;
  readonly canSelect: boolean;
  readonly canSwitch: boolean;
  readonly isMutating: boolean;
  readonly upgradePreview: UpgradePreviewTarget;
  readonly onChoose: (sectionIndex: 0 | 1 | 2 | 3) => void;
  readonly onSwitch: (sectionIndex: 0 | 1 | 2 | 3) => void;
};

const TOP_LABELS: Readonly<Record<TopActionId, string>> = {
  move_gain: "MOVE / GAIN",
  bolster: "BOLSTER",
  trade: "TRADE",
  produce: "PRODUCE",
};

const BOTTOM_LABELS: Readonly<Record<BottomActionId, string>> = {
  upgrade: "UPGRADE",
  deploy: "DEPLOY",
  build: "BUILD",
  enlist: "ENLIST",
};

const BOTTOM_ACTION_ICON: Readonly<Record<BottomActionId, string>> = {
  upgrade: "upgrade_gear",
  deploy: "mech",
  build: "build_house",
  enlist: "enlist_icon",
};

const COLUMN_RECRUIT_REWARD: Readonly<
  Record<
    BottomActionId,
    {
      readonly kind: RecruitBonusKind;
      readonly icon: string;
      readonly label: string;
    }
  >
> = {
  upgrade: {
    kind: "power",
    icon: "power",
    label: "Ongoing: +1 Power when you or neighbors Upgrade",
  },
  deploy: {
    kind: "coin",
    icon: "coin",
    label: "Ongoing: +$1 when you or neighbors Deploy",
  },
  build: {
    kind: "popularity",
    icon: "popularity",
    label: "Ongoing: +1 Popularity when you or neighbors Build",
  },
  enlist: {
    kind: "combat_card",
    icon: "combat_card",
    label: "Ongoing: +1 Combat Card when you or neighbors Enlist",
  },
};

const UPKEEP_SLOTS: readonly {
  readonly workerNum: number;
  readonly icon: string | null;
  readonly label: string;
}[] = [
  { workerNum: 3, icon: null, label: "3rd worker: Free" },
  { workerNum: 4, icon: "power", label: "4th worker: -1 Power upkeep" },
  { workerNum: 5, icon: null, label: "5th worker: Free" },
  {
    workerNum: 6,
    icon: "popularity",
    label: "6th worker: -1 Popularity upkeep",
  },
  { workerNum: 7, icon: null, label: "7th worker: Free" },
  { workerNum: 8, icon: "coin", label: "8th worker: -1 Coin upkeep" },
];

function getSectionUpgrades(
  player: ViewerPlayerState,
  idx: number,
  slot: 0 | 1,
): number {
  return player.upgradesDone.filter((u) => Number(u.split(":")[slot]) === idx)
    .length;
}

function ProduceTopContent({
  topUps,
  deployedWorkers,
  millBuilt,
  previewTop,
}: {
  readonly topUps: number;
  readonly deployedWorkers: number;
  readonly millBuilt: boolean;
  readonly previewTop: boolean;
}): ReactElement {
  return (
    <div className="phys-top-inner">
      <div
        className="phys-upkeep-strip"
        title="Worker upkeep slots uncovered as workers deploy"
      >
        {UPKEEP_SLOTS.map((slot) => {
          const uncovered = deployedWorkers >= slot.workerNum;
          return (
            <span
              key={slot.workerNum}
              className={`phys-upkeep-cell ${uncovered ? "is-uncovered" : ""}`}
              title={slot.label}
            >
              {uncovered ? (
                slot.icon === null ? (
                  <span className="phys-upkeep-free">·</span>
                ) : (
                  <MatIcon fallback="-1" iconKey={slot.icon} size={11} />
                )
              ) : (
                <MatIcon fallback="W" iconKey="worker" size={11} />
              )}
            </span>
          );
        })}
      </div>
      <div className="phys-produce-row">
        <div className="phys-tile-olive phys-produce-hexes">
          <span className="phys-slot-square is-open is-hex-slot">
            <ProduceHexGlyph />
          </span>
          <span className="phys-slot-square is-open is-hex-slot">
            <ProduceHexGlyph />
          </span>
          <span
            className={`phys-slot-square is-upgradeable is-hex-slot ${topUps >= 2 ? "is-open" : "is-covered"} ${previewTop && topUps < 2 ? "is-preview-lift" : ""}`}
            title={
              topUps >= 2
                ? "3rd Produce hex unlocked"
                : "Unlock 3rd Produce hex at 2 top upgrades"
            }
          >
            <span aria-hidden="true" className="phys-upgrade-pip" />
            <ProduceHexGlyph />
            {topUps >= 2 ? null : <span className="phys-wood-cube" />}
          </span>
        </div>
        <StructureBonusSlot
          bonusText="+Hex"
          built={millBuilt}
          extraGlyph={<ProduceHexGlyph hasMillBonus={millBuilt} />}
          kind="mill"
          label="MILL"
        />
      </div>
    </div>
  );
}

function TopRowContent({
  action,
  topUps,
  deployedWorkers,
  builtKinds,
  previewTop,
}: {
  readonly action: TopActionId;
  readonly topUps: number;
  readonly deployedWorkers: number;
  readonly builtKinds: ReadonlySet<StructureKind>;
  readonly previewTop: boolean;
}): ReactElement {
  if (action === "bolster") {
    return (
      <div className="phys-top-inner">
        <div className="phys-action-strip">
          <span className="phys-tile-crimson" title="Pay $1 Coin">
            <span className="phys-pay-word">PAY</span>
            <span className="phys-slot-square is-open">
              <MatIcon fallback="$1" iconKey="coin" size={11} />
            </span>
          </span>
          <div className="phys-tile-olive">
            <span className="phys-slot-square is-open">
              <MatIcon fallback="⚡" iconKey="power" size={12} />
            </span>
            <span className="phys-slot-square is-open">
              <MatIcon fallback="⚡" iconKey="power" size={12} />
            </span>
            <UpgradeSlotSquare
              fallback="⚡"
              iconKey="power"
              previewing={previewTop && topUps === 0}
              unlocked={topUps >= 1}
            />
            <span className="phys-slash">/</span>
            <span className="phys-slot-square is-open">
              <MatIcon fallback="🃏" iconKey="combat_card" size={12} />
            </span>
            <UpgradeSlotSquare
              fallback="🃏"
              iconKey="combat_card"
              previewing={previewTop && topUps === 1}
              unlocked={topUps >= 2}
            />
          </div>
        </div>
        <StructureBonusSlot
          bonusText="+1 ♥"
          built={builtKinds.has("monument")}
          kind="monument"
          label="MONUMENT"
        />
      </div>
    );
  }
  if (action === "produce") {
    return (
      <ProduceTopContent
        deployedWorkers={deployedWorkers}
        millBuilt={builtKinds.has("mill")}
        previewTop={previewTop}
        topUps={topUps}
      />
    );
  }
  if (action === "move_gain") {
    return (
      <div className="phys-top-inner">
        <div className="phys-action-strip">
          <div className="phys-tile-olive">
            <span className="phys-slot-square is-open">
              <MatIcon fallback="M" iconKey="move" size={12} />
            </span>
            <span className="phys-slot-square is-open">
              <MatIcon fallback="M" iconKey="move" size={12} />
            </span>
            <UpgradeSlotSquare
              fallback="M"
              iconKey="move"
              previewing={previewTop && topUps === 1}
              unlocked={topUps >= 2}
            />
            <span className="phys-slash">/</span>
            <span className="phys-slot-square is-open">
              <MatIcon fallback="$1" iconKey="coin" size={12} />
            </span>
            <UpgradeSlotSquare
              fallback="$1"
              iconKey="coin"
              previewing={previewTop && topUps === 0}
              unlocked={topUps >= 1}
            />
          </div>
        </div>
        <StructureBonusSlot
          bonusText="Tunnel"
          built={builtKinds.has("mine")}
          extraGlyph={<MineTunnelGlyph />}
          kind="mine"
          label="MINE"
        />
      </div>
    );
  }
  return (
    <div className="phys-top-inner">
      <div className="phys-action-strip">
        <span className="phys-tile-crimson" title="Pay $1 Coin">
          <span className="phys-pay-word">PAY</span>
          <span className="phys-slot-square is-open">
            <MatIcon fallback="$1" iconKey="coin" size={11} />
          </span>
        </span>
        <div className="phys-tile-olive">
          <span className="phys-slot-square is-open">
            <MatIcon fallback="R" iconKey="trade_wheel" size={12} />
          </span>
          <span className="phys-slot-square is-open">
            <MatIcon fallback="R" iconKey="trade_wheel" size={12} />
          </span>
          <span className="phys-slash">/</span>
          <span className="phys-slot-square is-open">
            <MatIcon fallback="♥" iconKey="popularity" size={12} />
          </span>
          <UpgradeSlotSquare
            fallback="♥"
            iconKey="popularity"
            previewing={previewTop && topUps === 0}
            unlocked={topUps >= 1}
          />
        </div>
      </div>
      <StructureBonusSlot
        bonusText="+1 ⚡"
        built={builtKinds.has("armory")}
        extraGlyph={<RecruitSilhouettesGlyph />}
        kind="armory"
        label="ARMORY"
      />
    </div>
  );
}

function BottomRowContent({
  sec,
  player,
  botUps,
  previewBot,
  factionColor,
}: {
  readonly sec: PlayerMatSectionDef;
  readonly player: ViewerPlayerState;
  readonly botUps: number;
  readonly previewBot: boolean;
  readonly factionColor: string;
}): ReactElement {
  const resType = BOTTOM_RESOURCE_COST_TYPE[sec.bottom.action];
  const activeCost = Math.max(sec.bottom.minCost, sec.bottom.baseCost - botUps);
  const enlisted = player.enlistedBonuses.includes(sec.bottom.action);
  const reward = COLUMN_RECRUIT_REWARD[sec.bottom.action];
  const previewSquareIdx =
    previewBot && botUps < sec.bottom.maxUpgrades
      ? sec.bottom.baseCost - botUps - 1
      : -1;

  return (
    <div className="phys-bot-inner">
      <div className="phys-bot-main">
        <div className="phys-tile-crimson phys-bot-pay">
          <span className="phys-pay-word">PAY</span>
          {Array.from({ length: sec.bottom.baseCost }, (_, idx) => {
            const coveredByCube = idx >= activeCost;
            const hasSocket = idx >= sec.bottom.minCost;
            const isPreview = idx === previewSquareIdx;
            return (
              <span
                key={idx}
                className={`phys-cost-square ${hasSocket ? "has-socket" : ""} ${coveredByCube ? "is-covered" : ""} ${isPreview ? "is-preview-cube" : ""}`}
              >
                <MatIcon
                  fallback={resType[0] ?? "R"}
                  iconKey={resType}
                  size={12}
                />
                {coveredByCube ? (
                  <span
                    className="phys-wood-cube"
                    title="Cost reduced by upgrade cube"
                  />
                ) : null}
              </span>
            );
          })}
        </div>
        <div className="phys-tile-olive phys-bot-gain">
          <span className="phys-slot-square is-open phys-bot-action-icon">
            <MatIcon
              fallback={BOTTOM_LABELS[sec.bottom.action]}
              iconKey={BOTTOM_ACTION_ICON[sec.bottom.action]}
              size={13}
            />
          </span>
          {sec.bottom.coinReward === 0 ? (
            <span className="phys-no-coin">$0</span>
          ) : (
            Array.from({ length: sec.bottom.coinReward }, (_, idx) => (
              <span
                key={idx}
                className="phys-coin-tile"
                title="+$1 Coin reward"
              >
                <MatIcon fallback="$1" iconKey="coin" size={12} />
              </span>
            ))
          )}
        </div>
      </div>

      <div className="phys-recruit-medallion" title={reward.label}>
        <div
          className={`phys-recruit-top-ring ${enlisted ? "is-enlisted" : ""}`}
        >
          <EnlistCylinderGlyph colorHex={factionColor} enlisted={enlisted} />
        </div>
        <div aria-hidden="true" className="phys-recruit-link" />
        <div
          className={`phys-recruit-bottom-disk ${enlisted ? "is-enlisted" : ""}`}
        >
          <MatIcon fallback={reward.kind} iconKey={reward.icon} size={13} />
        </div>
      </div>
    </div>
  );
}

function buildColumnAriaLabel(params: {
  readonly topLabel: string;
  readonly bottomLabel: string;
  readonly isSelected: boolean;
  readonly blocked: boolean;
  readonly canSwitch: boolean;
}): string {
  const { topLabel, bottomLabel, isSelected, blocked, canSwitch } = params;
  if (isSelected) {
    return `${topLabel} and ${bottomLabel} — active column`;
  }
  if (blocked) {
    return `${topLabel} and ${bottomLabel} — locked (played last turn)`;
  }
  return `${canSwitch ? "Switch to" : "Choose"} ${topLabel} and ${bottomLabel}`;
}

function ColumnHeadIndicator({
  isSelected,
  blocked,
  colorHex,
  factionName,
}: {
  readonly isSelected: boolean;
  readonly blocked: boolean;
  readonly colorHex: string;
  readonly factionName: string;
}): ReactElement | null {
  if (isSelected) {
    return <ActionPawnToken colorHex={colorHex} factionName={factionName} />;
  }
  if (blocked) {
    return (
      <span className="phys-locked-stamp" title="Locked — chosen last turn">
        ⊘
      </span>
    );
  }
  return null;
}

function PhysicalColumnCard({
  sec,
  player,
  deployedWorkers,
  builtKinds,
  activeNumericSection,
  canSelect,
  canSwitch,
  isMutating,
  upgradePreview,
  onChoose,
  onSwitch,
}: {
  readonly sec: PlayerMatSectionDef;
  readonly player: ViewerPlayerState;
  readonly deployedWorkers: number;
  readonly builtKinds: ReadonlySet<StructureKind>;
  readonly activeNumericSection: number | null;
  readonly canSelect: boolean;
  readonly canSwitch: boolean;
  readonly isMutating: boolean;
  readonly upgradePreview: UpgradePreviewTarget;
  readonly onChoose: (sectionIndex: 0 | 1 | 2 | 3) => void;
  readonly onSwitch: (sectionIndex: 0 | 1 | 2 | 3) => void;
}): ReactElement {
  const faction = FACTIONS[player.faction];
  const topUps = getSectionUpgrades(player, sec.sectionIndex, 0);
  const botUps = getSectionUpgrades(player, sec.sectionIndex, 1);
  const isSelected = activeNumericSection === sec.sectionIndex;
  const blocked =
    player.faction !== "rusviet" &&
    player.lastSectionIndex === sec.sectionIndex;
  const clickable =
    !blocked && !isMutating && (canSelect || (canSwitch && !isSelected));
  const topLabel = TOP_LABELS[sec.top.action];
  const bottomLabel = BOTTOM_LABELS[sec.bottom.action];
  const colClass = `mat-section-col phys-col ${isSelected ? "is-selected" : ""} ${blocked ? "is-blocked" : ""} ${clickable ? "is-clickable" : ""}`;
  const slotClass = isSelected ? "is-active-slot" : "";

  const activateColumn = (): void => {
    if (!clickable) {
      return;
    }
    if (canSwitch && !isSelected) {
      onSwitch(sec.sectionIndex);
      return;
    }
    onChoose(sec.sectionIndex);
  };

  const handleKeyDown = (ev: KeyboardEvent<HTMLDivElement>): void => {
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      activateColumn();
    }
  };

  return (
    <div
      aria-disabled={!clickable}
      aria-label={buildColumnAriaLabel({
        topLabel,
        bottomLabel,
        isSelected,
        blocked,
        canSwitch,
      })}
      aria-pressed={isSelected}
      className={colClass}
      data-section={sec.sectionIndex}
      onClick={activateColumn}
      onKeyDown={handleKeyDown}
      role="button"
      tabIndex={clickable ? 0 : -1}
    >
      <div className="mat-section-head phys-col-head">
        <span className="phys-top-title">{topLabel}</span>
        <ColumnHeadIndicator
          blocked={blocked}
          colorHex={faction.colorHex}
          factionName={faction.name}
          isSelected={isSelected}
        />
      </div>

      <div className={`mat-section-top phys-top-box ${slotClass}`}>
        <TopRowContent
          action={sec.top.action}
          builtKinds={builtKinds}
          deployedWorkers={deployedWorkers}
          previewTop={upgradePreview?.topSectionIndex === sec.sectionIndex}
          topUps={topUps}
        />
      </div>

      <div className="phys-middle-art-window">
        {sec.sectionIndex === 3 ? <MatIdentityPlaque player={player} /> : null}
      </div>

      <div className={`mat-section-bottom phys-bot-box ${slotClass}`}>
        <div className="phys-bot-title-row">
          <span>{bottomLabel}</span>
          {clickable ? (
            <span className="phys-col-cue">
              {canSwitch ? "Switch" : "Click"}
            </span>
          ) : null}
        </div>
        <BottomRowContent
          botUps={botUps}
          factionColor={faction.colorHex}
          player={player}
          previewBot={upgradePreview?.bottomSectionIndex === sec.sectionIndex}
          sec={sec}
        />
      </div>
    </div>
  );
}

export function MatPhysicalColumns({
  state,
  player,
  activeNumericSection,
  canSelect,
  canSwitch,
  isMutating,
  upgradePreview,
  onChoose,
  onSwitch,
}: MatPhysicalColumnsProps): ReactElement {
  const { mode, getAssetUrl } = useAssets();
  const mat = PLAYER_MATS[player.playerMat];
  const matBgUrl =
    mode === "steam" ? getAssetUrl(`mats/player_${player.playerMat}`) : null;
  const deployedWorkers = Object.values(state.units).filter(
    (u) =>
      u.ownerSeat === player.seatIndex &&
      u.kind === "worker" &&
      u.location !== null,
  ).length;
  const builtKinds = new Set<StructureKind>(
    Object.values(state.structures).flatMap((s) =>
      s.ownerSeat === player.seatIndex && s.location !== null ? [s.kind] : [],
    ),
  );

  return (
    <div className="phys-mat-board" data-faction={player.faction}>
      {matBgUrl === null ? null : (
        <img alt="" className="phys-mat-panorama" src={matBgUrl} />
      )}
      <div className="mat-sections-grid phys-mat-columns">
        {mat.sections.map((sec) => (
          <PhysicalColumnCard
            key={sec.sectionIndex}
            activeNumericSection={activeNumericSection}
            builtKinds={builtKinds}
            canSelect={canSelect}
            canSwitch={canSwitch}
            deployedWorkers={deployedWorkers}
            isMutating={isMutating}
            onChoose={onChoose}
            onSwitch={onSwitch}
            player={player}
            sec={sec}
            upgradePreview={upgradePreview}
          />
        ))}
      </div>
    </div>
  );
}
