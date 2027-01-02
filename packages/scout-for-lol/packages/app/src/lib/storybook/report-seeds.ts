import {
  DiscordAccountIdSchema,
  DiscordChannelIdSchema,
  P,
  ReportIdSchema,
  ReportRunIdSchema,
  type Permission,
} from "@scout-for-lol/data";
import { computeNextScheduledUpdateAt } from "@scout-for-lol/data/model/competitions/competition-cron.ts";
import { CHANNELS, GUILD_ID } from "#src/lib/storybook/competition-seeds.ts";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";

/** Made-up reports for the report pages' stories. */

export const REPORT_ORGANIZER: Permission[] = [
  P("reports", "read"),
  P("reports", "create"),
  P("reports", "update"),
  P("reports", "run"),
  P("reports", "delete"),
];

export const REPORT_READER: Permission[] = [P("reports", "read")];

const DAY = 86_400_000;
const at = (offset: number) =>
  new Date(Date.now() + offset * DAY).toISOString();
const OWNER = DiscordAccountIdSchema.parse("300000000000000001");
const CHANNEL = CHANNELS[0]?.id ?? DiscordChannelIdSchema.parse("1".repeat(18));

type Report = RouterOutputs["report"]["list"][number];
type Run = RouterOutputs["report"]["get"]["runs"][number];

export function report(id: number, overrides: Partial<Report> = {}): Report {
  const cronExpression = overrides.cronExpression ?? "0 0 * * 1";
  const scheduleTimezone = overrides.scheduleTimezone ?? "America/Los_Angeles";
  return {
    id: ReportIdSchema.parse(id),
    serverId: GUILD_ID,
    ownerId: OWNER,
    channelId: CHANNEL,
    title: "Who should queue together?",
    description: null,
    queryText:
      "SELECT player, COUNT(*) AS games FROM match_participants GROUP BY player RENDER table",
    isEnabled: true,
    isSystemManaged: false,
    systemSource: null,
    sourceCompetitionId: null,
    cronExpression,
    scheduleTimezone,
    nextScheduledRunAt: computeNextScheduledUpdateAt(
      cronExpression,
      new Date(),
      scheduleTimezone,
    ).toISOString(),
    lastScheduledRunAt: null,
    lastScheduledLocalDate: null,
    lastRunStatus: "SUCCESS",
    lastRunError: null,
    createdTime: at(-60),
    updatedTime: at(-60),
    revision: 1,
    ...overrides,
  };
}

export function run(id: number, overrides: Partial<Run> = {}): Run {
  return {
    id: ReportRunIdSchema.parse(id),
    trigger: "SCHEDULED",
    status: "SUCCESS",
    deliveryState: "DELIVERED",
    deliveryError: null,
    startedAt: at(-7 * id + 6),
    completedAt: at(-7 * id + 6),
    durationMs: 420,
    rowsReturned: 3,
    rowsScanned: 90,
    errorMessage: null,
    renderedContent:
      "Northstar and RiverQuartz won 6 of 9\nOakheart and TidalWren won 5 of 8\nMarrow and Oakheart won 4 of 7",
    hasImage: false,
    hasVisualization: false,
    querySnapshot: null,
    visualization: null,
    ...overrides,
  };
}

/** The rows a ranked run keeps: names with one number each, best first. */
export function ranked(
  rows: readonly (readonly [string, number])[],
): Run["visualization"] {
  return {
    version: 1,
    generatedAt: at(-1),
    kind: "LEADERBOARD",
    title: null,
    temporal: null,
    bucket: null,
    display: {
      theme: null,
      palette: null,
      smooth: false,
      stack: "none",
      rollingWindow: null,
      cumulative: false,
      sparkline: false,
      options: null,
    },
    series: [
      {
        id: "All:win_rate",
        label: "win_rate",
        metric: "win_rate",
        displayKind: "percent",
        additive: false,
        points: rows.map(([name, value]) => ({
          key: name,
          label: name,
          start: at(-30),
          end: at(-1),
          value,
          evidence: { games: 9, sampleSize: 9 },
        })),
      },
    ],
    annotations: [],
    trends: [],
  };
}
