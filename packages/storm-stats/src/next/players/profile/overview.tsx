import type { ReactNode } from "react";
import { BarList, Panel, StatTiles } from "@shepherdjerred/storm-theme/react";
import {
  PlayerPageOverviewSchema,
  type PlayerPageOverview,
  type Ranked,
} from "@shepherdjerred/storm-stats/shared/next/players-profile.ts";
import { formatFullDay } from "@shepherdjerred/storm-stats/next/ui/charts/time-series.ts";
import { ColumnChart } from "@shepherdjerred/storm-stats/next/ui/charts/column-chart.tsx";
import {
  formatDecimal,
  formatDurationMs,
  formatInt,
  formatPing,
} from "@shepherdjerred/storm-stats/web/format.ts";
import { formatPlayedHours } from "@shepherdjerred/storm-stats/next/players/format.ts";
import { FactsPanel, ProfileRead } from "./parts.tsx";

/** Only the places worth saying. */
const TOP_PLACES = 10;

function ordinal(place: number): string {
  const teen = place % 100 >= 11 && place % 100 <= 13;
  const suffix = teen ? "th" : (["th", "st", "nd", "rd"][place % 10] ?? "th");
  return `${String(place)}${suffix}`;
}

function tile(
  key: string,
  label: string,
  ranked: Ranked,
  value = formatInt(ranked.value),
) {
  return {
    key,
    label,
    value,
    ...(ranked.place !== null && ranked.place <= TOP_PLACES
      ? { note: `${ordinal(ranked.place)} on the server` }
      : {}),
  };
}

function tiles(data: PlayerPageOverview) {
  return [
    tile(
      "hours",
      "hours played",
      data.activeMs,
      formatPlayedHours(data.activeMs.value),
    ),
    ...(data.blocksMined === null
      ? []
      : [tile("blocks", "blocks mined, all time", data.blocksMined)]),
    tile("mobs", "mobs slain", data.mobsSlain),
    ...(data.stormAdvancements === null
      ? []
      : [tile("unlocks", "Storm advancements", data.stormAdvancements)]),
  ];
}

const hours = (value: number) => `${formatDecimal(value)}h`;

function Shares({
  title,
  shares,
}: {
  readonly title: string;
  readonly shares: PlayerPageOverview["worlds"];
}) {
  if (shares.length === 0) return null;
  return (
    <Panel variant="minor" title={title}>
      <BarList
        rows={shares.map((share) => ({
          key: share.key,
          label: share.label,
          value: share.hours,
          display: hours(share.hours),
        }))}
      />
    </Panel>
  );
}

const RECORDS: Readonly<
  Record<PlayerPageOverview["records"][number]["kind"], string>
> = {
  longestDay: "Longest day",
  longestSession: "Longest session",
  mostMobsDay: "Most mobs in a day",
};

function Records({
  records,
}: {
  readonly records: PlayerPageOverview["records"];
}) {
  // One record on its own isn't worth a panel.
  if (records.length < 2) return null;
  return (
    <FactsPanel
      title="Personal records"
      items={records.map((record) => [
        RECORDS[record.kind],
        <span key={record.kind}>
          {record.kind === "mostMobsDay"
            ? formatInt(record.value)
            : formatDurationMs(record.value)}{" "}
          <span className="stormMuted">{formatFullDay(record.day)}</span>
        </span>,
      ])}
    />
  );
}

function Overview({ data }: { readonly data: PlayerPageOverview }) {
  return (
    <>
      <Panel>
        <StatTiles items={tiles(data)} />
      </Panel>
      <Records records={data.records} />
      {data.days.length === 0 ? null : (
        <Panel variant="minor" title="Hours played each day since they joined">
          <ColumnChart
            label="Hours played each day"
            series={[
              {
                name: "Hours played",
                points: data.days.map((day) => ({
                  day: day.day,
                  value: day.hours,
                })),
              },
            ]}
            format={hours}
          />
        </Panel>
      )}
      <div className="profilePair">
        <Shares title="Where they play" shares={data.worlds} />
        <Shares title="What they play" shares={data.modes} />
      </div>
      <FactsPanel
        title="Time on the server"
        items={[
          ["Sessions", formatInt(data.sessions)],
          ["Average session", formatDurationMs(data.meanSessionMs)],
          ["Time away", formatDurationMs(data.awayMs)],
          ["Average ping", formatPing(data.pingAvgMs)],
        ]}
      />
    </>
  );
}

export function OverviewSection({
  uuid,
}: {
  readonly uuid: string;
}): ReactNode {
  return (
    <ProfileRead
      uuid={uuid}
      section="overview"
      schema={PlayerPageOverviewSchema}
      label="Loading overview"
    >
      {(data) => <Overview data={data} />}
    </ProfileRead>
  );
}
