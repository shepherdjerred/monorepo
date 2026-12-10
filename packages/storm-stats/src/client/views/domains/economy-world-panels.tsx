import { useState } from "react";
import type { EconomyOverviewResponse } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import type { CreativePlotView } from "@shepherdjerred/storm-stats/shared/player-contract.ts";
import {
  TOWN_KINDS,
  type StargateNetworkSnapshot,
  type TownKind,
  type TownSummarySnapshot,
} from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import {
  formatCount,
  formatDateTime,
  formatInt,
  formatStarRating,
  formatTitleIdentifier,
  formatTrackLevel,
} from "@shepherdjerred/storm-stats/client/format.ts";
import type { ColumnAccessor } from "@shepherdjerred/storm-stats/client/sort.ts";
import { PlayerIdentityLink } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import {
  ResponsiveTable,
  SortableTh,
  useClientTableSort,
} from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import { LiveMapLink } from "./domain-shared.tsx";

type TownFilterKind = "all" | TownKind;

const TOWN_ACCESSORS: Readonly<
  Record<
    | "name"
    | "kind"
    | "governorLevel"
    | "treasury"
    | "members"
    | "claims"
    | "activeLeases"
    | "stargates",
    ColumnAccessor<TownSummarySnapshot>
  >
> = {
  name: { kind: "text", getValue: (row) => row.name },
  kind: { kind: "text", getValue: (row) => row.kind },
  governorLevel: { kind: "number", getValue: (row) => row.governorLevel },
  treasury: { kind: "number", getValue: (row) => row.treasury },
  members: { kind: "number", getValue: (row) => row.members },
  claims: { kind: "number", getValue: (row) => row.claims },
  activeLeases: { kind: "number", getValue: (row) => row.activeLeases },
  stargates: { kind: "number", getValue: (row) => row.stargates },
};

const STARGATE_ACCESSORS: Readonly<
  Record<"name" | "kind" | "gateCount", ColumnAccessor<StargateNetworkSnapshot>>
> = {
  name: { kind: "text", getValue: (row) => row.name },
  kind: { kind: "text", getValue: (row) => row.kind },
  gateCount: { kind: "number", getValue: (row) => row.gateCount },
};

function formatPlotLabel(row: CreativePlotView): string {
  return row.name === null || row.name.trim().length === 0
    ? `Plot (${String(row.plotX)}, ${String(row.plotZ)})`
    : row.name;
}

const PLOT_ACCESSORS: Readonly<
  Record<
    "name" | "ownerName" | "avgRating" | "biome" | "trustedCount",
    ColumnAccessor<CreativePlotView>
  >
> = {
  name: {
    kind: "text",
    getValue: (row) => formatPlotLabel(row),
  },
  ownerName: { kind: "text", getValue: (row) => row.ownerName },
  avgRating: { kind: "number", getValue: (row) => row.avgRating ?? -1 },
  biome: { kind: "text", getValue: (row) => row.biome ?? "" },
  trustedCount: { kind: "number", getValue: (row) => row.trustedCount },
};

function townKindPillClass(kind: TownKind): string {
  switch (kind) {
    case "town":
      return "pill pill-group pill-active";
    case "camp":
      return "pill pill-group pill-irregular";
    case "heritage":
      return "pill pill-group pill-regular";
  }
}

export function TownsAndCampsTabPanel({
  data,
}: {
  readonly data: EconomyOverviewResponse;
}) {
  const [kindFilter, setKindFilter] = useState<TownFilterKind>("all");
  const filteredTowns =
    kindFilter === "all"
      ? data.towns
      : data.towns.filter((town) => town.kind === kindFilter);

  const townSort = useClientTableSort({
    rows: filteredTowns,
    initial: { column: "treasury", direction: "descending" },
    accessors: TOWN_ACCESSORS,
    labels: {
      name: "Name",
      kind: "Kind",
      governorLevel: "Governor",
      treasury: "Treasury",
      members: "Members",
      claims: "Claims",
      activeLeases: "Leases",
      stargates: "Stargates",
    },
  });

  const stargateSort = useClientTableSort({
    rows: data.stargateNetworks,
    initial: { column: "gateCount", direction: "descending" },
    accessors: STARGATE_ACCESSORS,
    labels: { name: "Network", kind: "Kind", gateCount: "Gates" },
  });

  const filterOptions: readonly {
    readonly id: TownFilterKind;
    readonly label: string;
    readonly count: number;
  }[] = [
    { id: "all", label: "All", count: data.towns.length },
    ...TOWN_KINDS.map((kind) => ({
      id: kind,
      label: formatTitleIdentifier(kind),
      count: data.towns.filter((town) => town.kind === kind).length,
    })),
  ];

  return (
    <div className="stack-lg">
      <div className="panel">
        <div className="panel-header">
          <h2>Towns, Camps &amp; Heritage Settlements</h2>
          <span className="panel-subtitle">
            {formatCount(filteredTowns.length, "settlement")} shown
          </span>
        </div>

        <div
          className="domain-filter-row"
          role="group"
          aria-label="Filter settlements by kind"
        >
          <span className="domain-filter-label">Kind:</span>
          {filterOptions.map((option) => (
            <button
              key={option.id}
              type="button"
              className="domain-filter-pill"
              aria-pressed={kindFilter === option.id}
              onClick={() => {
                setKindFilter(option.id);
              }}
            >
              <span>{option.label}</span>
              <span className="mono">({formatInt(option.count)})</span>
            </button>
          ))}
        </div>

        {townSort.sortedRows.length === 0 ? (
          <p className="panel-subtitle">
            No settlements match the selected filter.
          </p>
        ) : (
          <ResponsiveTable caption="Towns and camps directory">
            <thead>
              <tr>
                <SortableTh label="Name" {...townSort.headerProps("name")} />
                <SortableTh label="Kind" {...townSort.headerProps("kind")} />
                <th scope="col">Owner</th>
                <SortableTh
                  label="Governor"
                  numeric
                  {...townSort.headerProps("governorLevel")}
                />
                <SortableTh
                  label="Treasury"
                  numeric
                  {...townSort.headerProps("treasury")}
                />
                <SortableTh
                  label="Members"
                  numeric
                  {...townSort.headerProps("members")}
                />
                <SortableTh
                  label="Claims"
                  numeric
                  {...townSort.headerProps("claims")}
                />
                <SortableTh
                  label="Leases"
                  numeric
                  {...townSort.headerProps("activeLeases")}
                />
                <SortableTh
                  label="Stargates"
                  numeric
                  {...townSort.headerProps("stargates")}
                />
                <th scope="col">Founded</th>
                <th scope="col">Map</th>
              </tr>
            </thead>
            <tbody>
              {townSort.sortedRows.map((row) => (
                <tr key={row.name}>
                  <th scope="row">{row.name}</th>
                  <td data-label="Kind">
                    <span className={townKindPillClass(row.kind)}>
                      {formatTitleIdentifier(row.kind)}
                    </span>
                  </td>
                  <td data-label="Owner">
                    {row.ownerName === null ? (
                      "—"
                    ) : (
                      <PlayerIdentityLink name={row.ownerName} />
                    )}
                  </td>
                  <td data-label="Governor" className="num-col">
                    {formatTrackLevel(row.governorLevel)}
                  </td>
                  <td data-label="Treasury" className="num-col">
                    <strong>{formatInt(row.treasury)}</strong>
                  </td>
                  <td data-label="Members" className="num-col">
                    {formatInt(row.members)}
                  </td>
                  <td data-label="Claims" className="num-col">
                    {formatInt(row.claims)}
                  </td>
                  <td data-label="Leases" className="num-col">
                    {formatInt(row.activeLeases)}
                  </td>
                  <td data-label="Stargates" className="num-col">
                    {formatInt(row.stargates)}
                  </td>
                  <td data-label="Founded">{formatDateTime(row.createdAt)}</td>
                  <td data-label="Map">
                    {row.homeWorld === null ||
                    row.homeX === null ||
                    row.homeZ === null ? (
                      "—"
                    ) : (
                      <LiveMapLink
                        world={row.homeWorld}
                        x={row.homeX}
                        z={row.homeZ}
                        targetName={row.name}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </ResponsiveTable>
        )}
      </div>

      <div className="panel">
        <div className="panel-header">
          <h2>Stargate Networks</h2>
          <span className="panel-subtitle">
            {formatCount(data.stargateNetworks.length, "network")} registered
          </span>
        </div>
        {stargateSort.sortedRows.length === 0 ? (
          <p className="panel-subtitle">No Stargate networks registered yet.</p>
        ) : (
          <ResponsiveTable caption="Stargate networks directory" compact>
            <thead>
              <tr>
                <SortableTh
                  label="Network"
                  {...stargateSort.headerProps("name")}
                />
                <SortableTh
                  label="Kind"
                  {...stargateSort.headerProps("kind")}
                />
                <th scope="col">Owner</th>
                <th scope="col">Town</th>
                <SortableTh
                  label="Gates"
                  numeric
                  {...stargateSort.headerProps("gateCount")}
                />
              </tr>
            </thead>
            <tbody>
              {stargateSort.sortedRows.map((row) => (
                <tr key={row.name}>
                  <th scope="row">{row.name}</th>
                  <td data-label="Kind">
                    <span className="pill">
                      {formatTitleIdentifier(row.kind)}
                    </span>
                  </td>
                  <td data-label="Owner">
                    {row.ownerName === null ? (
                      "—"
                    ) : (
                      <PlayerIdentityLink name={row.ownerName} />
                    )}
                  </td>
                  <td data-label="Town">{row.townName ?? "—"}</td>
                  <td data-label="Gates" className="num-col">
                    <strong>{formatInt(row.gateCount)}</strong>
                  </td>
                </tr>
              ))}
            </tbody>
          </ResponsiveTable>
        )}
      </div>
    </div>
  );
}

export function CreativePlotsTabPanel({
  data,
}: {
  readonly data: EconomyOverviewResponse;
}) {
  const plotSort = useClientTableSort({
    rows: data.creativePlots,
    initial: { column: "avgRating", direction: "descending" },
    accessors: PLOT_ACCESSORS,
    labels: {
      name: "Plot",
      ownerName: "Owner",
      avgRating: "Rating",
      biome: "Biome",
      trustedCount: "Trusted",
    },
  });

  return (
    <div className="panel">
      <div className="panel-header">
        <h2>Creative Plots Showcase</h2>
        <span className="panel-subtitle">
          {formatCount(data.creativePlots.length, "claimed plot")} in Creative
        </span>
      </div>

      {plotSort.sortedRows.length === 0 ? (
        <p className="panel-subtitle">
          No claimed Creative plots captured yet.
        </p>
      ) : (
        <ResponsiveTable caption="Claimed creative plots directory">
          <thead>
            <tr>
              <SortableTh label="Plot" {...plotSort.headerProps("name")} />
              <SortableTh
                label="Owner"
                {...plotSort.headerProps("ownerName")}
              />
              <SortableTh
                label="Rating"
                numeric
                {...plotSort.headerProps("avgRating")}
              />
              <SortableTh label="Biome" {...plotSort.headerProps("biome")} />
              <th scope="col">Description</th>
              <SortableTh
                label="Trusted"
                numeric
                {...plotSort.headerProps("trustedCount")}
              />
              <th scope="col">Map</th>
            </tr>
          </thead>
          <tbody>
            {plotSort.sortedRows.map((row) => {
              const plotLabel = formatPlotLabel(row);
              const descriptionText =
                row.description === null || row.description.trim().length === 0
                  ? "—"
                  : row.description;
              return (
                <tr key={`${String(row.plotX)}:${String(row.plotZ)}`}>
                  <th scope="row">{plotLabel}</th>
                  <td data-label="Owner">
                    <PlayerIdentityLink
                      uuid={row.ownerUuid}
                      name={row.ownerName}
                      skinHash={row.ownerSkinHash}
                    />
                  </td>
                  <td data-label="Rating" className="num-col">
                    <span className="star-rating">
                      {formatStarRating(row.avgRating ?? 0, row.ratingCount)}
                    </span>
                  </td>
                  <td data-label="Biome">
                    {row.biome === null
                      ? "Default"
                      : formatTitleIdentifier(row.biome)}
                  </td>
                  <td
                    data-label="Description"
                    className="domain-description-cell"
                  >
                    {descriptionText}
                  </td>
                  <td data-label="Trusted" className="num-col">
                    {formatInt(row.trustedCount)}
                  </td>
                  <td data-label="Map">
                    <LiveMapLink
                      world="creative"
                      x={row.worldX}
                      z={row.worldZ}
                      targetName={plotLabel}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </ResponsiveTable>
      )}
    </div>
  );
}
