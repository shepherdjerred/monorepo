import { type ReactElement } from "react";
import { useAssets } from "#client/app/asset-context.tsx";
import { type PlayerMatSectionDef } from "#engine/data/player-mats.ts";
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
export type BottomBasePay = {
  readonly paidResourceIds: string[];
  readonly useCoercion: boolean;
  readonly coercionCardId?: number;
};
export type BottomFieldProps = {
  readonly state: ViewerGameState;
  readonly player: ViewerPlayerState;
  readonly section: PlayerMatSectionDef;
  readonly workerHexIds: readonly HexId[];
  readonly basePay: BottomBasePay;
  readonly canPay: boolean;
  readonly isMutating: boolean;
  readonly onCommand: (cmd: ScytheCommand) => void;
};

export const TOP_LABELS: Readonly<Record<TopActionId, string>> = {
  move_gain: "Move / Gain",
  bolster: "Bolster",
  trade: "Trade",
  produce: "Produce",
};
export const BOTTOM_LABELS: Readonly<Record<BottomActionId, string>> = {
  upgrade: "Upgrade",
  deploy: "Deploy",
  build: "Build",
  enlist: "Enlist",
};
export const RESOURCE_TYPES: readonly ResourceType[] = [
  "food",
  "wood",
  "metal",
  "oil",
];
export const BOTTOM_ACTIONS: readonly BottomActionId[] = [
  "upgrade",
  "deploy",
  "build",
  "enlist",
];
export const RECRUIT_BONUSES: readonly {
  readonly kind: RecruitBonusKind;
  readonly label: string;
  readonly icon: string;
}[] = [
  { kind: "power", label: "+2 Power", icon: "power" },
  { kind: "coin", label: "+$2 Coins", icon: "coin" },
  { kind: "popularity", label: "+2 Pop", icon: "popularity" },
  { kind: "combat_card", label: "+2 Cards", icon: "combat_card" },
];
export const STRUCTURE_HINTS: Readonly<
  Record<StructureKind, { readonly label: string; readonly hint: string }>
> = {
  mill: { label: "Mill", hint: "Produces as an extra worker hex" },
  monument: { label: "Monument", hint: "+1 Pop when taking Bolster" },
  armory: { label: "Armory", hint: "+1 Power when taking Trade" },
  mine: { label: "Mine", hint: "Acts as a tunnel for movement" },
};
export const ABILITY_HINTS: Readonly<Record<MechAbilityId, string>> = {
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

export function getSectionUpgrades(
  player: ViewerPlayerState,
  idx: number,
  slot: 0 | 1,
): number {
  return player.upgradesDone.filter((u) => Number(u.split(":")[slot]) === idx)
    .length;
}

export function SteamIcon({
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
