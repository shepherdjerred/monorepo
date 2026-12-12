/**
 * Pure KPI strip builder, filter logic, and 5-lane Submodule × Lane tile
 * matrix for the Attack Surface Map.
 */
import { State, type Figure } from "@shepherdjerred/console-ui";
import { useMemo } from "react";
import {
  SECURITY_LANES,
  type AttackSurfaceKpis,
  type AttackSurfaceSubmodule,
  type AttackSurfaceTile,
  type SecurityLane,
} from "#shared/contract.ts";
import { formatCoverage, laneLabel, TILE_TONE_LABEL } from "#client/format.ts";
import type { LaneDrawerTarget } from "#client/lane-drawer.tsx";
import { ExposureChip } from "#client/ui.tsx";

const VISIBLE_TILE_CAP = 14;

export function surfaceFigures(kpis: AttackSurfaceKpis): Figure[] {
  const findingsSeverity =
    kpis.highCriticalFindings > 0
      ? ("error" as const)
      : kpis.mediumFindings > 0
        ? ("warning" as const)
        : undefined;
  return [
    {
      label: "Verified",
      value: formatCoverage(kpis.verifiedPercent),
      hint: `${String(kpis.verifiedPoints)} of ${String(kpis.totalPoints)} points`,
      ...(kpis.totalPoints > 0 && kpis.verifiedPoints === kpis.totalPoints
        ? { severity: "ok" as const }
        : {}),
    },
    {
      label: "Stale / unverified",
      value: formatCoverage(kpis.staleUnverifiedPercent),
      hint: `${String(kpis.stalePoints)} stale · ${String(kpis.unverifiedPoints)} unverified`,
      ...(kpis.stalePoints > 0 ? { severity: "warning" as const } : {}),
    },
    {
      label: "Mapped points",
      value: kpis.totalPoints,
    },
    {
      label: "Open findings",
      value: kpis.openFindings,
      hint: `${String(kpis.highCriticalFindings)} high/crit · ${String(kpis.mediumFindings)} med`,
      ...(findingsSeverity === undefined ? {} : { severity: findingsSeverity }),
    },
  ];
}

export type SurfaceFilterState = {
  readonly q: string;
  readonly exposure: string;
  readonly status: string;
  readonly lane: string;
  readonly onlyWithFindings: boolean;
};

function matchesTile(
  tile: AttackSurfaceTile,
  filter: SurfaceFilterState,
  submoduleMatchesSearch: boolean,
): boolean {
  if (filter.status !== "" && tile.status !== filter.status) return false;
  if (filter.onlyWithFindings && tile.openFindingCount === 0) return false;
  const needle = filter.q.trim().toLowerCase();
  if (needle === "" || submoduleMatchesSearch) return true;
  return (
    tile.title.toLowerCase().includes(needle) ||
    tile.filePath.toLowerCase().includes(needle) ||
    (tile.symbol?.toLowerCase().includes(needle) ?? false)
  );
}

export function filterSubmodules(
  submodules: readonly AttackSurfaceSubmodule[],
  filter: SurfaceFilterState,
): readonly {
  readonly submodule: AttackSurfaceSubmodule;
  readonly laneTiles: Readonly<
    Record<SecurityLane, readonly AttackSurfaceTile[]>
  >;
}[] {
  const needle = filter.q.trim().toLowerCase();
  const hasTileConstraint =
    filter.status !== "" || filter.onlyWithFindings || needle !== "";

  const rows: {
    readonly submodule: AttackSurfaceSubmodule;
    readonly laneTiles: Readonly<
      Record<SecurityLane, readonly AttackSurfaceTile[]>
    >;
  }[] = [];

  for (const submodule of submodules) {
    if (filter.exposure !== "" && submodule.exposure !== filter.exposure) {
      continue;
    }
    const subMatch =
      needle !== "" &&
      (submodule.name.toLowerCase().includes(needle) ||
        submodule.slug.toLowerCase().includes(needle));

    const filteredLane = (lane: SecurityLane): readonly AttackSurfaceTile[] => {
      if (filter.lane !== "" && filter.lane !== lane) return [];
      return submodule.lanes[lane].tiles.filter((tile) =>
        matchesTile(tile, filter, subMatch),
      );
    };

    const laneTiles: Record<SecurityLane, readonly AttackSurfaceTile[]> = {
      entry_point: filteredLane("entry_point"),
      trust_boundary: filteredLane("trust_boundary"),
      access_control: filteredLane("access_control"),
      sink: filteredLane("sink"),
      security_config: filteredLane("security_config"),
    };

    const totalVisible = SECURITY_LANES.reduce(
      (sum, lane) => sum + laneTiles[lane].length,
      0,
    );
    if (hasTileConstraint && !subMatch && totalVisible === 0) continue;
    rows.push({ submodule, laneTiles });
  }
  return rows;
}

export function AttackSurfaceMatrix({
  submodules,
  filter,
  selectedPointId,
  onSelectPoint,
  onOpenLaneDrawer,
}: {
  readonly submodules: readonly AttackSurfaceSubmodule[];
  readonly filter: SurfaceFilterState;
  readonly selectedPointId: string | null;
  readonly onSelectPoint: (pointId: string) => void;
  readonly onOpenLaneDrawer: (target: LaneDrawerTarget) => void;
}): React.JSX.Element {
  const filteredRows = useMemo(
    () => filterSubmodules(submodules, filter),
    [submodules, filter],
  );

  if (filteredRows.length === 0) {
    return (
      <State kind="empty">
        No submodules or mapped points match the current filters.
      </State>
    );
  }

  return (
    <div
      className="sec-matrix"
      role="region"
      aria-label="Attack surface matrix"
    >
      <div className="sec-matrix-head" aria-hidden="true">
        <div className="sec-matrix-head-cell">Submodule</div>
        {SECURITY_LANES.map((lane) => (
          <div key={lane} className="sec-matrix-head-cell">
            {laneLabel(lane)}
          </div>
        ))}
      </div>
      {filteredRows.map(({ submodule, laneTiles }) => (
        <div key={submodule.id} className="sec-matrix-row">
          <div className="sec-sub-cell">
            <div className="sec-sub-title">
              <span className="sec-sub-name">{submodule.name}</span>
              <span className="ui-num ui-muted">
                {formatCoverage(submodule.coveragePercent)}
              </span>
            </div>
            <div className="sec-sub-meta">
              <ExposureChip exposure={submodule.exposure} />
              <span className="ui-num">
                {String(submodule.verifiedCount)}/{String(submodule.totalCount)}{" "}
                verified
              </span>
            </div>
          </div>
          {SECURITY_LANES.map((lane) => {
            const tiles = laneTiles[lane];
            const visible = tiles.slice(0, VISIBLE_TILE_CAP);
            const overflow = tiles.length - visible.length;
            return (
              <div key={lane} className="sec-lane-cell">
                <span className="sec-lane-mobile-label">{laneLabel(lane)}</span>
                {tiles.length === 0 ? (
                  <span className="sec-lane-empty">—</span>
                ) : (
                  <div className="sec-tile-grid">
                    {visible.map((tile) => (
                      <button
                        key={tile.id}
                        type="button"
                        className="sec-tile"
                        data-tone={tile.tileTone}
                        data-selected={
                          selectedPointId === tile.id ? "true" : undefined
                        }
                        title={`${tile.title} (${tile.filePath}) — ${TILE_TONE_LABEL[tile.tileTone]}`}
                        aria-label={`${tile.title}, ${laneLabel(lane)}, ${TILE_TONE_LABEL[tile.tileTone]}`}
                        onClick={() => {
                          onSelectPoint(tile.id);
                        }}
                      />
                    ))}
                    {overflow > 0 ? (
                      <button
                        type="button"
                        className="sec-tile-more"
                        aria-label={`Show ${String(overflow)} more ${laneLabel(lane)} points in ${submodule.name}`}
                        onClick={() => {
                          onOpenLaneDrawer({ submodule, lane, tiles });
                        }}
                      >
                        +{String(overflow)}
                      </button>
                    ) : null}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
