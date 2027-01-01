import {
  formatDateTime,
  formatInt,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { ResponsiveTable } from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import {
  EXPLORE_METRICS,
  type ExploreResponse,
} from "@shepherdjerred/storm-stats/shared/explore.ts";
import {
  CompareDays,
  MetricCards,
  formatted,
  value,
} from "./activity-visuals.tsx";
import { Download, type ExploreProps } from "./explore-tools.tsx";

function dailyCsv(days: ExploreResponse["days"]) {
  return [
    ["period", "date", "coverage", ...EXPLORE_METRICS],
    ...days.flatMap((pair) =>
      (["current", "previous"] as const).map((key) => [
        key,
        pair[key].from,
        pair[key].coverage,
        ...EXPLORE_METRICS.map((metric) => value(pair[key], metric)),
      ]),
    ),
  ];
}

export function ExploreActivity({ data, filters, update }: ExploreProps) {
  const { current, days } = data;
  return (
    <section className="panel">
      <div className="panel-header">
        <h2>Activity comparison</h2>
        <Download
          label="Daily"
          name={"daily-" + current.from}
          rows={dailyCsv(days)}
        />
      </div>
      <MetricCards
        data={data}
        metric={filters.metric}
        onMetric={(metric) => {
          update({ metric });
        }}
      />
      <CompareDays
        data={data}
        metric={filters.metric}
        selectedDay={filters.day}
        onDay={(day) => {
          update({ day });
        }}
      />
      <p className="explore-note">
        Select a metric or day to see the players below. Each period counts
        distinct players and sessions. Returning players first joined before
        that period. A dash means no data.
      </p>
      {data.engagement && <Engagement report={data.engagement} />}
    </section>
  );
}

function Engagement({
  report,
}: {
  report: NonNullable<ExploreResponse["engagement"]>;
}) {
  const measures = [
    ["Completed sessions · minutes", report.completedMinutes],
    ["First session to 10 active minutes · minutes", report.activationMinutes],
    ["Power level", report.powerLevel],
    ["Quests completed", report.quests],
  ] as const;
  const ratio = (group: typeof report.reactivated) =>
    group.eligible === 0
      ? "Awaiting coverage"
      : formatInt(group.players) + " of " + formatInt(group.eligible);
  return (
    <details>
      <summary>Session length, progression and 30-day absences</summary>
      <div className="explore-row">
        <span>
          Back after 30 days away · <strong>{ratio(report.reactivated)}</strong>
        </span>
        <span>
          No return in 30 days · <strong>{ratio(report.noReturn)}</strong>
        </span>
      </div>
      <p className="explore-note">
        These measures use complete 30-day windows before a returning player’s
        first visit in the period and after any player’s final visit in it.
      </p>
      <ResponsiveTable
        compact
        caption="Session and progression distributions for the selected period"
      >
        <thead>
          <tr>
            <th scope="col">Measure</th>
            <th scope="col">Samples</th>
            <th scope="col">Median</th>
            <th scope="col">90th percentile</th>
          </tr>
        </thead>
        <tbody>
          {measures.map(([label, stats]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td>{formatInt(stats.samples)}</td>
              <td>{formatted(stats.median)}</td>
              <td>{formatted(stats.p90)}</td>
            </tr>
          ))}
        </tbody>
      </ResponsiveTable>
      <p className="explore-note">
        Session length covers completed visits starting in this period. Time to
        10 active minutes uses the first interval that reached that mark on a
        new player’s first visit. Progression uses the latest available
        snapshots.
      </p>
    </details>
  );
}

export function FeatureUse({
  features,
}: {
  features: ExploreResponse["features"];
}) {
  return (
    <section className="panel">
      <div className="panel-header">
        <h2>Feature use · {features.coverage}</h2>
        <Download
          name="features"
          label="Features"
          rows={[
            ["feature", "action", "players", "repeat_players", "events"],
            ...features.actions.map((a) => [
              a.feature,
              a.action,
              a.users,
              a.repeatUsers,
              a.events,
            ]),
          ]}
        />
      </div>
      {features.since !== null && (
        <p className="explore-note">
          Tracking from {formatDateTime(features.since)} through{" "}
          {formatDateTime(features.through)}. Repeat players used the same
          action on at least two Pacific days.
        </p>
      )}
      {features.coverage === "unavailable" ? (
        <p>No action tracking for these dates.</p>
      ) : (
        <ResponsiveTable caption="Successful actions during the selected period">
          <thead>
            <tr>
              <th scope="col">Feature</th>
              <th scope="col">Action</th>
              <th scope="col">Players</th>
              <th scope="col">Repeat players</th>
              <th scope="col">Events</th>
            </tr>
          </thead>
          <tbody>
            {features.actions.map((a) => (
              <tr key={a.feature + "/" + a.action}>
                <th scope="row">{formatTitleIdentifier(a.feature)}</th>
                <td>{formatTitleIdentifier(a.action)}</td>
                <td>{formatInt(a.users)}</td>
                <td>{formatInt(a.repeatUsers)}</td>
                <td>{formatInt(a.events)}</td>
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      )}
    </section>
  );
}
