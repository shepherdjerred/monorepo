/** First visits, and how far new players get. */
import { Loaded } from "@shepherdjerred/loaded";
import {
  BarList,
  DataTable,
  Panel,
  Select,
  StatTiles,
} from "@shepherdjerred/storm-theme/react";
import {
  NEW_PLAYER_JOURNEY_WINDOWS,
  type NewPlayerJourney,
} from "@shepherdjerred/storm-stats/shared/activity-contract.ts";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import {
  formatCalendarDayLabel,
  formatCount,
  formatInt,
  formatMinutes,
  formatPacificDay,
  formatPercent,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { useServerAddress } from "./address.ts";
import { useTrends } from "./history.tsx";
import { decimalText, percentText } from "./numbers.ts";

const WINDOW_LABELS = {
  "30d": "Last 30 days",
  "90d": "Last 90 days",
  all: "All time",
} as const;

function Journey({ journey }: { readonly journey: NewPlayerJourney }) {
  const { params, set } = useServerAddress();
  const chosen =
    NEW_PLAYER_JOURNEY_WINDOWS.find((id) => id === params.get("journey")) ??
    "30d";
  const window = journey.windows.find((entry) => entry.window === chosen);
  if (window === undefined) return null;
  const steps = window.steps.filter((step) => step.eligible > 0);
  const medians = [
    { key: "mined", label: "Blocks mined", ...window.blocksMined },
    { key: "placed", label: "Blocks placed", ...window.blocksPlaced },
    { key: "used", label: "Things used", ...window.interactions },
  ].filter((entry) => entry.players > 0);
  return (
    <>
      <Panel
        variant="minor"
        title="How far new players get"
        note={formatCount(window.cohortSize, "player")}
      >
        <div className="serverFilters">
          <Select
            label="Joined"
            value={chosen}
            options={NEW_PLAYER_JOURNEY_WINDOWS.map((id) => ({
              value: id,
              label: WINDOW_LABELS[id],
            }))}
            onChange={(next) => {
              set({ journey: next === "30d" ? undefined : next });
            }}
          />
        </div>
        {steps.length === 0 ? (
          <p>No one joined in these days.</p>
        ) : (
          <>
            <BarList
              max={100}
              rows={steps.map((step) => ({
                key: step.key,
                label: step.label,
                value: step.percent,
                display: formatPercent(step.percent, 0),
              }))}
            />
            <details className="serverDetails">
              <summary>How many players each step counts</summary>
              <p>
                Some steps only count players whose progress the server can see.
                {journey.journeyTrackedSince === null
                  ? ""
                  : ` Leaving Spawn has been counted since ${formatPacificDay(journey.journeyTrackedSince)}.`}
              </p>
              <ul>
                {steps.map((step) => (
                  <li key={step.key}>
                    {step.label}: {formatInt(step.reached)} of{" "}
                    {formatInt(step.eligible)}
                  </li>
                ))}
              </ul>
            </details>
          </>
        )}
      </Panel>
      <DataPanel
        variant="minor"
        title="What a new player does"
        note={
          window.sinceDay === null
            ? "All time"
            : `Joined since ${formatCalendarDayLabel(window.sinceDay)}`
        }
        hasData={medians.length > 0}
      >
        <DataTable
          caption="What a new player does"
          rows={medians}
          rowKey={(row) => row.key}
          columns={[
            {
              key: "label",
              header: "Each player",
              rowHeader: true,
              cell: (row) => row.label,
            },
            {
              key: "median",
              header: "Middle player",
              align: "end",
              cell: (row) => decimalText(row.median),
            },
            {
              key: "p75",
              header: "3 in 4 are under",
              align: "end",
              cell: (row) => decimalText(row.p75),
            },
            {
              key: "players",
              header: "Players",
              align: "end",
              cell: (row) => formatInt(row.players),
            },
          ]}
        />
      </DataPanel>
    </>
  );
}

export function NewPlayers() {
  const trends = useTrends();
  const first = Loaded.getOrElse(
    trends.state,
    undefined,
  )?.firstSessionEngagement;
  return (
    <QueryRegion query={trends} label="Loading new players">
      {(data) => (
        <>
          {first === undefined || first.completedFirstSessions === 0 ? null : (
            <Panel>
              <StatTiles
                items={[
                  {
                    key: "stay",
                    value: percentText(first.tenMinutePercent),
                    label: "stay past 10 minutes",
                  },
                  {
                    key: "visit",
                    value: formatMinutes(first.meanActiveMinutes),
                    label: "played on an average first visit",
                  },
                  {
                    key: "measured",
                    value: formatInt(first.completedFirstSessions),
                    label: "first visits measured",
                  },
                ]}
              />
            </Panel>
          )}
          <Journey journey={data.newPlayerJourney} />
        </>
      )}
    </QueryRegion>
  );
}
