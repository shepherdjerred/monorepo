import { ruleLinks } from "#client/modals/rule-links.ts";
import { useState, type ReactElement } from "react";
import { TrackPullout } from "./track-pullout.tsx";
import type { PrintedTrackKind } from "#client/modals/printed-tracks.tsx";
import {
  Anvil,
  Bolt,
  Coins,
  Droplet,
  Heart,
  Star,
  Swords,
  Trees,
  Wheat,
  type LucideIcon,
} from "lucide-react";
import {
  InspectTrigger,
  type InspectionEntry,
} from "#client/app/inspection.tsx";
import { focusBoardHexes } from "#client/app/board-interaction.ts";
import { useAssets } from "#client/app/asset-context.tsx";
import type { CanonicalGameState } from "#engine/types/state.ts";
import type {
  ViewerPlayerState,
  ViewerGameState,
} from "#engine/types/projection.ts";
import type { ResourceType } from "#engine/types/effects.ts";
import type { LedgerDelta } from "#engine/types/ledger.ts";
import { getControlledResources } from "#engine/rules/control.ts";
import { formatHexShort } from "#shared/hex-labels.ts";
import {
  getPopularityTier,
  getTierMultipliers,
} from "#engine/rules/scoring.ts";
import {
  BOTTOM_RESOURCE_COST_TYPE,
  PLAYER_MATS,
} from "#engine/data/player-mats.ts";
import { bottomQuote } from "#engine/rules/mat-upgrades.ts";
import { BOTTOM_LABELS } from "./mat-action-options.tsx";
const RESOURCE_KINDS: readonly {
  readonly kind: ResourceType;
  readonly label: string;
  readonly icon: LucideIcon;
}[] = [
  { kind: "food", label: "Grain", icon: Wheat },
  { kind: "wood", label: "Wood", icon: Trees },
  { kind: "metal", label: "Metal", icon: Anvil },
  { kind: "oil", label: "Oil", icon: Droplet },
];

function buildResourceSummaries(
  boardState: CanonicalGameState,
  seatIndex: number,
): readonly {
  readonly kind: ResourceType;
  readonly count: number;
  readonly entry: InspectionEntry;
  readonly label: string;
  readonly icon: LucideIcon;
}[] {
  const controlled = getControlledResources(boardState, seatIndex);
  const player = boardState.players[seatIndex];
  if (!player) throw new Error("Missing resource owner");
  return RESOURCE_KINDS.map(({ kind, label, icon }) => {
    const matching = controlled.filter((r) => r.type === kind);
    const byHex = new Map<string, number>();
    for (const r of matching) {
      byHex.set(r.hexId, (byHex.get(r.hexId) ?? 0) + 1);
    }
    const territories = [...byHex].map(([hex, count]) => ({
      title:
        formatHexShort(hex) + " · " + String(count) + " " + label.toLowerCase(),
      detail: "Select this territory on the map to use its resources.",
      actions: [
        {
          label: "Show on map",
          run: () => {
            focusBoardHexes([hex]);
          },
        },
      ],
    }));
    const section = PLAYER_MATS[player.playerMat].sections.find(
      (s) => BOTTOM_RESOURCE_COST_TYPE[s.bottom.action] === kind,
    );
    if (!section) throw new Error("Missing resource action");
    const q = bottomQuote(player, section, boardState.config);
    const cost =
      BOTTOM_LABELS[q.action] +
      " currently costs " +
      String(q.cost) +
      " " +
      label.toLowerCase() +
      ".";
    const entry: InspectionEntry = {
      title: label + " · " + String(matching.length) + " controlled",
      detail:
        cost +
        "\n" +
        (territories.length === 0
          ? "None on territories you control."
          : "Available on " + territories.map((t) => t.title).join(", ") + "."),
      links: [...territories, ...ruleLinks(cost)],
    };
    return { kind, count: matching.length, entry, icon, label };
  });
}

function StatIcon({
  iconKey,
  fallback,
  value,
  entry,
  label,
  track,
}: {
  iconKey: string;
  fallback: LucideIcon;
  value: string;
  entry: InspectionEntry;
  label: string;
  track?: Omit<
    Parameters<typeof TrackPullout>[0],
    "children" | "label" | "detail"
  >;
}): ReactElement {
  const { getAssetUrl } = useAssets();
  const Fallback = fallback;
  const url = getAssetUrl("icons/" + iconKey, "standard");
  const content = (
    <>
      {url === null ? (
        <Fallback className="resource-stat-icon" size={18} aria-hidden="true" />
      ) : (
        <img
          className="resource-stat-icon"
          src={url}
          width="18"
          height="18"
          alt=""
        />
      )}
      <b className="resource-stat-value" aria-hidden="true">
        {value}
      </b>
    </>
  );
  return track === undefined ? (
    <InspectTrigger
      className="resource-stat"
      role="img"
      data-stat={iconKey}
      entry={entry}
      aria-label={label}
    >
      {content}
    </InspectTrigger>
  ) : (
    <TrackPullout {...track} label={label} detail={entry.detail ?? ""}>
      {content}
    </TrackPullout>
  );
}
export function EmpireStatsCluster({
  state,
  boardState,
  actingPlayer,
  receipt,
}: {
  readonly state: ViewerGameState;
  readonly boardState: CanonicalGameState;
  readonly actingPlayer: ViewerPlayerState;
  readonly receipt: {
    readonly seq: number;
    readonly deltas: readonly LedgerDelta[];
  } | null;
}): ReactElement {
  const [activeTrack, setActiveTrack] = useState<PrintedTrackKind | null>(null);
  const rate = getTierMultipliers(getPopularityTier(actingPlayer.popularity));
  const details = {
    coin: "Trade and Bolster each cost 1 coin. Your unspent coins also count toward your final score.",
    power:
      "You can bid up to " +
      String(Math.min(7, actingPlayer.power)) +
      " power in a single combat. Reach 16 power to earn a star.",
    popularity:
      "At this popularity, score " +
      String(rate.perStar) +
      " coins per star, " +
      String(rate.perTerritory) +
      " per territory and " +
      String(rate.perResourcePair) +
      " per pair of resources.",
    combat_card:
      "Add a combat card for each participating mech or character. Rusviet’s People's Army can add one more with a worker present.",
    star:
      "The sixth star ends the game. At your current popularity, each star earns " +
      String(rate.perStar) +
      " coins.",
  };
  const stats = [
    {
      kind: "coin",
      label: "Coins",
      icon: Coins,
      value: actingPlayer.coins,
      cap: null,
    },
    {
      kind: "power",
      label: "Power",
      icon: Bolt,
      value: actingPlayer.power,
      cap: 16,
    },
    {
      kind: "popularity",
      label: "Popularity",
      icon: Heart,
      cap: 18,
      value: actingPlayer.popularity,
    },
    {
      kind: "combat_card",
      label: "Combat cards",
      icon: Swords,
      cap: null,
      value: actingPlayer.combatCardCount,
    },
    {
      kind: "star",
      label: "Stars",
      icon: Star,
      cap: 6,
      value: actingPlayer.stars.length,
    },
  ] as const;
  return (
    <div className="topbar-stats-cluster">
      <div
        className="topbar-yields-group"
        role="group"
        aria-label="Faction statistics"
      >
        {stats.map((stat) => {
          const delta =
            receipt?.deltas
              .filter(
                (d) =>
                  d.kind === stat.kind &&
                  d.seatIndex === actingPlayer.seatIndex,
              )
              .reduce((sum, d) => sum + (d.amount ?? 0), 0) ?? 0;
          const cap = stat.cap;
          const value =
            String(stat.value) + (cap === null ? "" : "/" + String(cap));
          return (
            <div key={stat.kind} className="topbar-stat-pill">
              <StatIcon
                label={
                  stat.label +
                  " " +
                  String(stat.value) +
                  (cap === null ? "" : " of " + String(cap))
                }
                iconKey={stat.kind}
                fallback={stat.icon}
                entry={{
                  title: stat.label + " " + value,
                  detail: details[stat.kind],
                  links: ruleLinks(details[stat.kind]),
                }}
                value={value}
                {...(stat.kind === "star" ||
                stat.kind === "power" ||
                stat.kind === "popularity"
                  ? {
                      track: {
                        state,
                        kind: stat.kind === "star" ? "triumph" : stat.kind,
                        active: activeTrack,
                        setActive: setActiveTrack,
                      },
                    }
                  : {})}
              />
              {delta !== 0 && (
                <span
                  role="status"
                  key={receipt?.seq}
                  className="turn-stat-delta"
                >
                  <span className="visually-hidden">{stat.label} </span>
                  {delta > 0 ? "+" : ""}
                  {delta}
                </span>
              )}
            </div>
          );
        })}
      </div>
      <div
        className="topbar-resources-group"
        role="group"
        aria-label="Controlled resources"
      >
        {buildResourceSummaries(boardState, actingPlayer.seatIndex).map((r) => (
          <StatIcon
            key={r.kind}
            iconKey={r.kind}
            fallback={r.icon}
            entry={r.entry}
            label={r.label + " " + String(r.count) + " controlled"}
            value={String(r.count)}
          />
        ))}
      </div>
    </div>
  );
}
