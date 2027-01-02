/** What a world is and what stands in it. These are places, not people. */
import { BarList } from "@shepherdjerred/storm-theme/react";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { TownLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import {
  WORLD_FACTS,
  mobLevels,
} from "@shepherdjerred/storm-stats/shared/next/worlds-content.ts";
import {
  PLOTS_SENT,
  type WorldResponse,
} from "@shepherdjerred/storm-stats/shared/next/worlds.ts";
import { formatCount } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { count, daysNote } from "./names.ts";

const blocks = (value: number) => `${count(value)} blocks`;

export function AboutPanel({ id }: { readonly id: WorldResponse["id"] }) {
  const { radius, oldBuilds, questGivers, mobScale } = WORLD_FACTS[id];
  const levels = mobLevels(id);
  const facts = [
    ["World border", `${blocks(radius)} from the centre`],
    ...(oldBuilds === 0 ? [] : [["Old builds restored", count(oldBuilds)]]),
    ...(questGivers === 0 ? [] : [["Quest givers", count(questGivers)]]),
    ...(mobScale === 4 ? [["Distance", "Each block counts as four"]] : []),
  ];
  return (
    <DataPanel title="The world" hasData>
      <dl className="statsWorldFacts">
        {facts.map(([term, value]) => (
          <div key={term}>
            <dt>{term}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {levels.length === 0 ? null : (
        <table className="statsWorldLevels">
          <caption>Mob levels by distance from spawn</caption>
          <thead>
            <tr>
              <th scope="col">From</th>
              <th scope="col">Mob levels</th>
            </tr>
          </thead>
          <tbody>
            {levels.map(({ from, min, max }) => (
              <tr key={from}>
                <th scope="row">{from === 0 ? "Spawn" : blocks(from)}</th>
                <td>
                  {min === max
                    ? String(min)
                    : `${String(min)} to ${String(max)}`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {id === "creative" ? null : (
        <p className="statsWorldsNote">
          <SiteLink href="/adventure#mobs">See boss kills</SiteLink>
        </p>
      )}
    </DataPanel>
  );
}

function bandName({ from, to }: { from: number; to: number | null }): string {
  if (from === 0) return `Within ${blocks(to ?? 0)}`;
  return to === null
    ? `Beyond ${blocks(from)}`
    : `${count(from)} to ${blocks(to)}`;
}

export function PlacePanels({
  places,
  month,
}: {
  readonly places: WorldResponse["places"];
  readonly month: WorldResponse["days"]["month"];
}) {
  const { towns, camps, distances, newCamps, plots, plotsCapped } = places;
  return (
    <>
      <DataPanel
        title="Towns here"
        note={camps === 0 ? undefined : `and ${count(camps)} camps`}
        hasData={towns.length > 0 || camps > 0}
      >
        {towns.length === 0 ? (
          <p>No towns yet, only camps.</p>
        ) : (
          <ul className="statsWorldList">
            {towns.map(({ name, claims }) => (
              <li key={name}>
                <TownLink name={name} />
                <span>{count(claims)} claims</span>
              </li>
            ))}
          </ul>
        )}
      </DataPanel>
      <DataPanel
        title="How far out people settle"
        hasData={distances.length > 0}
      >
        <BarList
          rows={distances.map((band) => ({
            key: String(band.from),
            label: bandName(band),
            value: band.places,
          }))}
        />
        <p className="statsWorldsNote">
          Towns and camps by distance from spawn.
        </p>
      </DataPanel>
      <DataPanel
        title="New camps"
        note={daysNote(month)}
        hasData={newCamps.length > 0}
      >
        <BarList
          rows={newCamps.map(({ day, camps: made }) => ({
            key: day,
            label: daysNote({ from: day, to: day }),
            value: made,
          }))}
        />
      </DataPanel>
      <DataPanel
        title="Plots"
        note={
          plotsCapped
            ? `Counted from the top ${String(PLOTS_SENT)} by rating`
            : undefined
        }
        hasData={plots.total > 0}
      >
        <p>{formatCount(plots.total, "plot")} built.</p>
        <ul className="statsWorldPlots">
          {plots.builders.map(({ name, plots: built }) => (
            <li key={name}>
              {name} · {formatCount(built, "plot")}
            </li>
          ))}
        </ul>
      </DataPanel>
    </>
  );
}

export function GetAPlotPanel() {
  return (
    <DataPanel title="Get a plot" hasData>
      <dl className="statsWorldFacts">
        {[
          ["/creative", "Go to Creative"],
          ["/creative auto", "Get the next free plot"],
          ["/creative claim", "Claim the plot you stand on"],
        ].map(([command, does]) => (
          <div key={command}>
            <dt>
              <code>{command}</code>
            </dt>
            <dd>{does}</dd>
          </div>
        ))}
      </dl>
    </DataPanel>
  );
}
