import {
  formatCalendarDayLabel,
  formatPercent,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { ResponsiveTable } from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import {
  HORIZONS,
  MILESTONES,
  type ExploreResponse,
  type ReturnRate,
} from "@shepherdjerred/storm-stats/shared/explore.ts";
import {
  clearSelection,
  Download,
  type ExploreProps,
  milestones,
  windows,
} from "./explore-tools.tsx";

function rateText(rate: ReturnRate) {
  if (rate.percent !== null) return formatPercent(rate.percent);
  return rate.pending > 0 ? "Pending" : "No data";
}

function Counts({ rate }: { rate: ReturnRate }) {
  return (
    <>
      <strong>{rateText(rate)}</strong>
      {rate.eligible > 0 && (
        <span>
          {rate.returned} / {rate.eligible}
        </span>
      )}
      {rate.live > 0 && <span>{rate.live} live</span>}
      {rate.pending > 0 && rate.eligible > 0 && (
        <span>{rate.pending} pending</span>
      )}
      {rate.unavailable > 0 && <span>{rate.unavailable} unknown</span>}
    </>
  );
}

function cohortCsv(cohorts: ExploreResponse["cohorts"]) {
  return [
    [
      "week",
      "first_seen",
      "window",
      "returned",
      "eligible",
      "percent",
      "live",
      "pending",
      "unknown",
    ],
    ...cohorts.flatMap((group) =>
      HORIZONS.map((key) => {
        const rate = group.rates[key];
        return [
          group.week,
          group.size,
          key,
          rate.returned,
          rate.eligible,
          rate.percent,
          rate.live,
          rate.pending,
          rate.unavailable,
        ];
      }),
    ),
  ];
}

export function ExploreRetention({ data, filters, update }: ExploreProps) {
  const { current, previous } = data;
  return (
    <section className="panel">
      <div className="panel-header">
        <h2>Return visits · {current.newPlayers} new players</h2>
        <Download
          label="Cohorts"
          name={"retention-" + current.from}
          rows={cohortCsv(data.cohorts)}
        />
      </div>
      <p className="explore-note">
        First seen {current.from} – {current.to}. Compare with {previous.from} –{" "}
        {previous.to} ({previous.newPlayers} new players). Choose a return
        window to see the players behind it.
      </p>
      <div className="explore-metrics explore-windows">
        {HORIZONS.map((key) => (
          <button
            type="button"
            key={key}
            aria-pressed={
              filters.cohort === undefined && filters.horizon === key
            }
            disabled={data.rates[key].eligible === 0}
            onClick={() => {
              update({ cohort: undefined, horizon: key, result: "eligible" });
            }}
          >
            {windows[key]}
            <Counts rate={data.rates[key]} />
            <span>vs {rateText(data.previousRates[key])}</span>
          </button>
        ))}
      </div>
      <p className="explore-note">
        Each cell shows returns / eligible players. Days are exact dates after
        joining. Weeks run Monday through Sunday after the join week. Open
        windows count as live. Future windows stay pending and missing records
        stay unknown.
      </p>
      {data.cohorts.length > 0 ? (
        <ResponsiveTable caption="Player return rates by week of first visit">
          <thead>
            <tr>
              <th scope="col">Join week</th>
              <th scope="col">New</th>
              {HORIZONS.map((key) => (
                <th key={key} scope="col">
                  {windows[key]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.cohorts.map((group) => (
              <tr key={group.week}>
                <th scope="row">
                  <button
                    type="button"
                    className="btn"
                    aria-pressed={
                      filters.cohort === group.week && !filters.horizon
                    }
                    onClick={() => {
                      update({ ...clearSelection, cohort: group.week });
                    }}
                  >
                    {formatCalendarDayLabel(group.week)}
                  </button>
                </th>
                <td>{group.size}</td>
                {HORIZONS.map((key) => {
                  const rate = group.rates[key];
                  return (
                    <td key={key}>
                      <button
                        type="button"
                        className="explore-rate"
                        disabled={rate.eligible === 0}
                        aria-pressed={
                          filters.cohort === group.week &&
                          filters.horizon === key
                        }
                        onClick={() => {
                          update({
                            cohort: group.week,
                            horizon: key,
                            result: "eligible",
                          });
                        }}
                      >
                        <Counts rate={rate} />
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      ) : (
        <p>No first visits in this selection.</p>
      )}
    </section>
  );
}

export function Milestones({ data, filters, update }: ExploreProps) {
  return (
    <section className="panel">
      <div className="panel-header">
        <h2>Onboarding and Day 7 returns</h2>
      </div>
      <p className="explore-note">
        Select a group to filter the report. Town membership and completed
        quests come from the latest snapshot and may have changed after Day 7.
        These comparisons show associations.
      </p>
      {filters.milestone && (
        <button
          type="button"
          className="btn"
          onClick={() => {
            update({
              milestone: undefined,
              outcome: undefined,
              ...clearSelection,
            });
          }}
        >
          Compare all milestones
        </button>
      )}
      <ResponsiveTable
        compact
        caption="Day 7 returns among new players by milestone"
      >
        <thead>
          <tr>
            <th scope="col">Milestone</th>
            <th scope="col">Yes</th>
            <th scope="col">No</th>
            <th scope="col">Unknown</th>
          </tr>
        </thead>
        <tbody>
          {MILESTONES.filter(
            (key) => !filters.milestone || filters.milestone === key,
          ).map((key) => (
            <tr key={key}>
              <th scope="row">{milestones[key]}</th>
              {data.comparisons
                .filter((group) => group.milestone === key)
                .map((group) => (
                  <td key={group.outcome}>
                    <button
                      type="button"
                      className="explore-rate"
                      disabled={group.size === 0}
                      aria-pressed={
                        filters.milestone === key &&
                        filters.outcome === group.outcome
                      }
                      onClick={() => {
                        update({
                          ...clearSelection,
                          milestone: key,
                          outcome: group.outcome,
                        });
                      }}
                    >
                      <span>{group.size} players</span>
                      <Counts rate={group.d7} />
                    </button>
                  </td>
                ))}
            </tr>
          ))}
        </tbody>
      </ResponsiveTable>
    </section>
  );
}
