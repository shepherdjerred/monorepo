/** The front page's worlds: their pictures, and how the month was split. */
import { MIN_PEOPLE_FOR_PLACES } from "@shepherdjerred/storm-stats/shared/next/shown-places.ts";
import {
  BarList,
  DataTable,
  type DataColumn,
} from "@shepherdjerred/storm-theme/react";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import {
  WORLD_IDS,
  type WorldsResponse,
} from "@shepherdjerred/storm-stats/shared/next/worlds.ts";
import { BANNERS } from "./banners.ts";
import { count, daysNote, hours, worldHref, worldName } from "./names.ts";

const MIN = String(MIN_PEOPLE_FOR_PLACES);
export const FEW_ROUTES = `Trips count only routes that at least ${MIN} players took.`;
const FEW_HOURS = `A world with fewer than ${MIN} players has no hours here, and a second world may go with it.`;

function cardFigures(figures: Row | undefined): string {
  if (figures === undefined) return "";
  const { activeMs, tripsIn } = figures;
  return [
    ...(activeMs === null ? [] : [`${hours(activeMs)} played`]),
    ...(tripsIn === null ? [] : [`${count(tripsIn)} trips in`]),
  ].join(" · ");
}

export function WorldCards({
  data,
}: {
  readonly data: WorldsResponse | undefined;
}) {
  return (
    <ul className="statsWorldCards">
      {WORLD_IDS.map((id) => {
        const figures = data?.worlds.find((world) => world.id === id);
        return (
          <li key={id}>
            <SiteLink href={worldHref(id)}>
              <img src={BANNERS[id]} alt="" loading="lazy" />
              <span className="statsWorldCardText">
                <b>{worldName(id)}</b>
                <span>{cardFigures(figures)}</span>
              </span>
            </SiteLink>
          </li>
        );
      })}
    </ul>
  );
}

type Row = WorldsResponse["worlds"][number];

const figure = (value: number | null, format: (value: number) => string) =>
  value === null ? "Left out" : format(value);

const COLUMNS: DataColumn<Row>[] = [
  {
    key: "world",
    header: "World",
    rowHeader: true,
    cell: ({ id }) => <SiteLink href={worldHref(id)}>{worldName(id)}</SiteLink>,
  },
  {
    key: "hours",
    header: "Hours",
    align: "end",
    cell: ({ activeMs }) => figure(activeMs, hours),
  },
  {
    key: "trips",
    header: "Trips in",
    align: "end",
    cell: ({ tripsIn }) => figure(tripsIn, count),
  },
  {
    key: "deaths",
    header: "Deaths",
    align: "end",
    cell: ({ deaths }) => figure(deaths, count),
  },
];

export function SharePanels({ data }: { readonly data: WorldsResponse }) {
  const played = data.worlds.flatMap(({ id, activeMs }) =>
    activeMs === null ? [] : [{ id, activeMs }],
  );
  // Shares of the worlds shown, so none of them tells what was left out.
  const total = played.reduce((sum, { activeMs }) => sum + activeMs, 0);
  const some = data.worlds.filter(
    ({ activeMs, tripsIn, deaths }) =>
      activeMs !== null || tripsIn !== null || deaths !== null,
  );
  return (
    <>
      <DataPanel
        title="Where people play"
        note={daysNote(data.month)}
        hasData={played.length > 0}
      >
        <BarList
          rows={played
            .toSorted((a, b) => b.activeMs - a.activeMs)
            .map(({ id, activeMs }) => ({
              key: id,
              label: worldName(id),
              href: worldHref(id),
              value: activeMs,
              display: `${hours(activeMs)} · ${String(Math.round((100 * activeMs) / total))}%`,
            }))}
        />
        <p className="statsWorldsNote">
          Shares of the hours in the worlds listed. {FEW_HOURS}
        </p>
      </DataPanel>
      <DataPanel title="World by world" hasData={some.length > 0}>
        <DataTable
          caption="Each world's hours, trips and deaths"
          columns={COLUMNS}
          rows={some}
          rowKey={({ id }) => id}
        />
        <p className="statsWorldsNote">
          Hours over 30 days, trips and deaths over 7. {FEW_HOURS} A world with
          fewer than {MIN} players in the week has no trips or deaths.{" "}
          {FEW_ROUTES}
        </p>
      </DataPanel>
    </>
  );
}
