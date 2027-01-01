import { useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  DataTable,
  Panel,
  Select,
  type DataColumn,
  type DataSort,
} from "@shepherdjerred/storm-theme/react";
import {
  PlayerLink,
  TownLink,
} from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import type { Settlement } from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import {
  formatCalendarDayLabel,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import {
  filtered,
  filtersAddress,
  parseFilters,
  ShowSchema,
  SortSchema,
  worldName,
  type Filters,
  type Sort,
} from "./data.ts";
import { MapLink } from "./map-link.tsx";

const FIRST_ROWS = 15;

const SORT_LABELS: Readonly<Record<Sort, string>> = {
  land: "Most land",
  members: "Most members",
  power: "Skill power",
  crystals: "Members' crystals",
  newest: "Newest",
  name: "Name",
};

const SHOW_LABELS = { towns: "Towns", camps: "Camps", all: "Both" } as const;

/** A sum over members means nothing when none of them can be listed. */
function sum(town: Settlement, value: number): ReactNode {
  return value === 0 && town.listedMembers === 0 ? (
    <span className="stormMuted">–</span>
  ) : (
    formatInt(value)
  );
}

const number = (
  key: Sort,
  header: string,
  cell: (town: Settlement) => ReactNode,
): DataColumn<Settlement> => ({
  key,
  header,
  align: "end",
  sortable: "descending",
  cell,
});

// towns.css picks columns by position on a phone: keep the order.
const COLUMNS: readonly DataColumn<Settlement>[] = [
  {
    key: "name",
    header: "Name",
    rowHeader: true,
    sortable: "ascending",
    cell: (town) => (
      <>
        <TownLink name={town.name} />
        {town.kind === "camp" ? (
          <span className="townsKind stormMuted">Camp</span>
        ) : null}
        <MapLink town={town} className="townsNameMap">
          Open in LiveMap
        </MapLink>
      </>
    ),
  },
  {
    key: "owner",
    header: "Owner",
    cell: ({ owner }) =>
      owner === null ? (
        <span className="stormMuted">–</span>
      ) : (
        <PlayerLink {...owner} />
      ),
  },
  number("members", "Members", (town) => formatInt(town.members)),
  number("land", "Chunks", (town) => formatInt(town.claims)),
  number("power", "Skill power", (town) => sum(town, town.skillPower)),
  number("crystals", "Crystals", (town) => sum(town, town.crystals)),
  number("newest", "Founded", ({ founded }) =>
    founded === null ? (
      <span className="stormMuted">–</span>
    ) : (
      formatCalendarDayLabel(founded)
    ),
  ),
  {
    key: "map",
    header: "Map",
    align: "end",
    cell: (town) => <MapLink town={town}>LiveMap</MapLink>,
  },
];

/** How the table's header describes the chosen order. */
function tableSort({ sort, reversed }: Filters): DataSort {
  const usual = sort === "name" ? "ascending" : "descending";
  const other = sort === "name" ? "descending" : "ascending";
  return { column: sort, direction: reversed ? other : usual };
}

export function Directory({
  towns,
}: {
  readonly towns: readonly Settlement[];
}): ReactNode {
  const search = useLocation({ select: (location) => location.searchStr });
  const navigate = useNavigate();
  const [all, setAll] = useState(false);
  const filters = parseFilters(search);
  const set = (next: Partial<Filters>) => {
    void navigate({
      href: filtersAddress(search, { ...filters, ...next }),
      replace: true,
      resetScroll: false,
    });
  };
  const worlds = [
    ...new Set(towns.flatMap(({ world }) => (world === null ? [] : [world]))),
  ].toSorted((a, b) => worldName(a).localeCompare(worldName(b)));
  if (filters.world !== "all" && !worlds.includes(filters.world))
    worlds.push(filters.world);
  const rows = filtered(towns, filters);
  return (
    <Panel id="list" title="Towns and camps" variant="minor">
      <div className="townsFilters">
        <Select
          label="Show"
          value={filters.show}
          options={ShowSchema.options.map((value) => ({
            value,
            label: SHOW_LABELS[value],
          }))}
          onChange={(show) => {
            set({ show });
          }}
        />
        <Select
          label="World"
          value={filters.world}
          options={[
            { value: "all", label: "Every world" },
            ...worlds.map((value) => ({ value, label: worldName(value) })),
          ]}
          onChange={(world) => {
            set({ world });
          }}
        />
        <Select
          label="Sort by"
          value={filters.sort}
          options={SortSchema.options.map((value) => ({
            value,
            label: SORT_LABELS[value],
          }))}
          onChange={(sort) => {
            set({ sort, reversed: false });
          }}
        />
      </div>
      <div className="townsTable" data-sort={filters.sort}>
        <DataTable
          caption="Towns and camps"
          columns={COLUMNS}
          rows={all ? rows : rows.slice(0, FIRST_ROWS)}
          rowKey={(town) => town.name}
          sort={tableSort(filters)}
          onSort={(next) => {
            const usual = next.column === "name" ? "ascending" : "descending";
            set({
              sort: SortSchema.parse(next.column),
              reversed: next.direction !== usual,
            });
          }}
          empty="No towns or camps match these filters."
        />
      </div>
      {rows.length > FIRST_ROWS ? (
        <p>
          <button
            type="button"
            className="statsButton"
            onClick={() => {
              setAll(!all);
            }}
          >
            {all ? "Show fewer" : `Show all ${formatInt(rows.length)}`}
          </button>
        </p>
      ) : null}
      <p className="townsNote stormMuted">
        Skill power and crystals add up members who have played since Nov 25,
        2026. The member count includes everyone, and an owner who hasn&apos;t
        played since then isn&apos;t named.
      </p>
    </Panel>
  );
}
