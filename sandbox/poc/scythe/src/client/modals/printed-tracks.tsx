import { type ReactElement } from "react";
import {
  InspectTrigger,
  type InspectionEntry,
} from "#client/app/inspection.tsx";
import { ruleLinks } from "./rule-links.ts";
import { useAssets } from "#client/app/asset-context.tsx";
import { toBoardStateForMovement } from "#client/board/board-state.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import { getPopularityTier, POPULARITY_TIERS } from "#engine/rules/scoring.ts";
import {
  getPlayerBuiltStructures,
  getPlayerDeployedUnits,
} from "#engine/rules/control.ts";
import type {
  ViewerGameState,
  ViewerPlayerState,
} from "#engine/types/projection.ts";
import type { CanonicalGameState, StarCategory } from "#engine/types/state.ts";
import "#client/styles/printed-tracks.css";

const triumphSlots: readonly { label: string; category: StarCategory }[] = [
  { label: "Six upgrades", category: "upgrades" },
  { label: "Four mechs", category: "mechs" },
  { label: "Four structures", category: "structures" },
  { label: "Four recruits", category: "recruits" },
  { label: "Eight workers", category: "workers" },
  { label: "Objective", category: "objective" },
  { label: "First combat victory", category: "combat" },
  { label: "Second combat victory", category: "combat" },
  { label: "18 popularity", category: "popularity" },
  { label: "16 power", category: "power" },
];

function categoryProgress(
  state: CanonicalGameState,
  p: ViewerPlayerState,
  category: StarCategory,
): string {
  switch (category) {
    case "upgrades":
      return `${String(p.upgradesDone.length)}/6`;
    case "mechs":
      return `${String(p.unlockedMechAbilities.length)}/4`;
    case "structures":
      return `${String(getPlayerBuiltStructures(state, p.seatIndex).length)}/4`;
    case "recruits":
      return `${String(p.enlistedBonuses.length)}/4`;
    case "workers":
      return `${String(getPlayerDeployedUnits(state, p.seatIndex, "worker").length)}/8`;
    case "objective":
      return String(p.completedObjectiveIds.length);
    case "combat":
      return String(p.stars.filter((x) => x === "combat").length);
    case "popularity":
      return `${String(p.popularity)}/18`;
    case "power":
      return `${String(p.power)}/16`;
  }
}

type Marker = { player: ViewerPlayerState; count: number };
type Cell = {
  x: number;
  y: number;
  label: string;
  short: string;
  markers: readonly Marker[];
};
function triumphCells(state: ViewerGameState, native: boolean): Cell[] {
  return triumphSlots.map((slot, i) => {
    const markers: Marker[] = [];
    for (const player of state.players) {
      const stars = player.stars.filter(
        (star) => star === slot.category,
      ).length;
      const count =
        slot.category === "combat"
          ? i === 6
            ? Math.min(stars, 1)
            : Math.max(stars - 1, 0)
          : stars;
      if (count > 0) markers.push({ player, count });
    }
    return {
      x: native ? (100 * (48 + i * 78.6)) / 900 : (100 * (62 + i * 48.4)) / 546,
      y: native ? 64 : 58,
      label: slot.label,
      short: slot.category === "combat" ? "Combat" : slot.category,
      markers,
    };
  });
}
const popularityCenters = [
  714, 677, 645, 612, 577, 540, 506, 473, 439, 399, 368, 336, 301, 265, 232,
  200, 167, 134, 90,
];
function payouts({ rates }: (typeof POPULARITY_TIERS)[number]): string {
  return `${String(rates.perStar)} per star, ${String(rates.perTerritory)} per territory, ${String(rates.perResourcePair)} per resource pair`;
}

const nativePopularityY = [
  591, 561, 532, 501, 472, 442, 411, 381, 350, 321, 291, 262, 233, 203, 173,
  143, 112, 82, 44,
];
function numberedCells(
  kind: "popularity" | "power",
  state: ViewerGameState,
  native: boolean,
): Cell[] {
  const pop = kind === "popularity";
  return Array.from({ length: pop ? 19 : 17 }, (_, value) => {
    const y = native ? nativePopularityY[value] : popularityCenters[value];
    const payout = payouts(POPULARITY_TIERS[getPopularityTier(value)]);
    const powerX = native ? 65 : (100 * (27 + value * 36.3)) / 646;
    const powerY = native ? (100 * (650 - value * 37.35)) / 690 : 62;
    const popularityX = native ? 37 : 40;
    return {
      x: pop ? popularityX : powerX,
      y: pop && y !== undefined ? (100 * y) / (native ? 690 : 805) : powerY,
      short: String(value),
      label: pop
        ? `${String(value)} popularity · ${payout}`
        : `${String(value)} power`,
      markers: state.players
        .filter((p) => p[kind] === value)
        .map((player) => ({ player, count: 1 })),
    };
  });
}

function Track({
  kind,
  cells,
  image,
  native,
  details,
}: {
  kind: "triumph" | "power" | "popularity";
  cells: readonly Cell[];
  image: string | null;
  native: boolean;
  details: (cell: Cell, index: number) => InspectionEntry;
}): ReactElement {
  return (
    <section className={"printed-track-section " + kind}>
      <h3>{kind}</h3>
      <div
        className={`printed-track ${kind}${image === null ? " drawn" : ""}${native ? " native" : ""}`}
      >
        {image !== null && <img src={image} alt="" />}
        {cells.map((cell, index) => {
          const entry = details(cell, index);
          return (
            <InspectTrigger
              key={cell.label}
              entry={entry}
              aria-label={
                cell.label +
                " · " +
                (cell.markers.map((m) => m.player.displayName).join(", ") ||
                  "Empty")
              }
              style={{ left: String(cell.x) + "%", top: String(cell.y) + "%" }}
              className="printed-cell"
            >
              {image === null && (
                <span className="printed-cell-caption">{cell.short}</span>
              )}
              <span className="printed-markers" aria-hidden="true">
                {cell.markers.map(({ player, count }) => (
                  <span
                    key={player.seatIndex}
                    className={`printed-marker ${kind === "triumph" ? "star" : ""}`}
                    style={{
                      backgroundColor: FACTIONS[player.faction].colorHex,
                    }}
                  >
                    {count > 1
                      ? String(count)
                      : player.faction[0]?.toUpperCase()}
                  </span>
                ))}
              </span>
            </InspectTrigger>
          );
        })}
      </div>
    </section>
  );
}
export type PrintedTrackKind = "triumph" | "power" | "popularity";
export function PrintedTrack({
  state,
  kind,
}: {
  state: ViewerGameState;
  kind: PrintedTrackKind;
}): ReactElement {
  const { getAssetUrl } = useAssets();
  const board = toBoardStateForMovement(state);
  const native = getAssetUrl("tracks/native_" + kind);
  const cells =
    kind === "triumph"
      ? triumphCells(state, native !== null)
      : numberedCells(kind, state, native !== null);
  return (
    <Track
      kind={kind}
      native={native !== null}
      cells={cells}
      image={native ?? getAssetUrl("tracks/" + kind)}
      details={(cell, index) => {
        const category = kind === "triumph" ? triumphSlots[index] : undefined;
        const markers = cell.markers.map(
          ({ player, count }) =>
            player.displayName +
            " · " +
            FACTIONS[player.faction].name +
            (count > 1 ? " ×" + String(count) : ""),
        );
        const progress = category
          ? state.players.map(
              (p) =>
                p.displayName +
                " · " +
                categoryProgress(board, p, category.category),
            )
          : [];
        return {
          title: cell.label,
          detail: [
            markers.length > 0 ? markers.join("\n") : "Empty",
            ...progress,
          ].join("\n"),
          links: ruleLinks(cell.label),
        };
      }}
    />
  );
}
