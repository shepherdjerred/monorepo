/**
 * The simple new-competition form: four ready kinds, who is in and when it
 * ends. Anything else is made in Explore.
 */
import {
  ChampionIdSchema,
  CompetitionCriteriaSchema,
  DiscordChannelIdSchema,
  PlayerIdSchema,
  getChampionDisplayNameById,
  type CompetitionCriteria,
  type CompetitionWrite,
} from "@scout-for-lol/data";
import {
  DEFAULT_COMPETITION_CRON,
  DEFAULT_SCHEDULE_TIMEZONE,
  DEFAULT_V2_COMPETITION_CRON,
} from "@scout-for-lol/data/model/competitions/competition-cron.ts";
import { z } from "zod";
import {
  addCalendarDays,
  fixedDateRangeInTimezone,
} from "#src/lib/competitions/competition-time.ts";
import { RANKED_COMPETITION_QUEUES } from "#src/lib/competitions/criteria-options.ts";
import { howToWin } from "#src/lib/competitions/standings.ts";
import {
  channelGroups,
  type ChannelGroup,
  type PickerChannel,
} from "#src/lib/server/manage.ts";

export const COMPETITION_KINDS = [
  "climb",
  "wins",
  "win-rate",
  "one-champion",
] as const;
export type CompetitionKind = (typeof COMPETITION_KINDS)[number];

export const COMPETITION_KIND_LABELS: Record<
  CompetitionKind,
  { label: string; detail: string }
> = {
  climb: { label: "Biggest climb", detail: "Most LP gained" },
  wins: { label: "Most wins", detail: "Ranked games" },
  "win-rate": { label: "Best win rate", detail: "At least 10 ranked games" },
  "one-champion": { label: "One champion", detail: "Most wins on it" },
};

export const CompetitionKindSchema = z.enum(COMPETITION_KINDS);

/** The server allows 90 days; one less leaves room for a clock change. */
const LAST_END_OFFSET_DAYS = 89;
const DEFAULT_END_OFFSET_DAYS = 29;

/**
 * "Posts in", grouped the way the add-player form groups it: where Scout
 * already posts first, then by category. A channel just picked in setup counts
 * as used and leads the list.
 */
export function competitionChannelGroups(
  channels: readonly PickerChannel[],
  usedIds: ReadonlySet<string>,
  preferredId: string | undefined,
): ChannelGroup[] {
  const preferred = channels.find((channel) => channel.id === preferredId);
  const groups = channelGroups(
    channels,
    preferred === undefined ? usedIds : new Set([...usedIds, preferred.id]),
  );
  return groups.map((group) => ({
    ...group,
    options: group.options.toSorted(
      (left, right) =>
        Number(left.value !== preferredId) -
        Number(right.value !== preferredId),
    ),
  }));
}

/**
 * The channel the form starts on: never one Scout doesn't post in, unless it
 * is the only one there is. Empty means the person has to pick.
 */
export function startingChannelId(
  channels: readonly PickerChannel[],
  usedIds: ReadonlySet<string>,
  preferredId: string | undefined,
): string {
  if (channels.length === 1) return channels[0]?.id ?? "";
  const first = competitionChannelGroups(channels, usedIds, preferredId)[0]
    ?.options[0]?.value;
  return first !== undefined && (first === preferredId || usedIds.has(first))
    ? first
    : "";
}

export function endDateLimits(today: string) {
  return {
    min: today,
    max: addCalendarDays(today, LAST_END_OFFSET_DAYS),
    initial: addCalendarDays(today, DEFAULT_END_OFFSET_DAYS),
  };
}

export function newCompetitionFormSchema(today: string) {
  const limits = endDateLimits(today);
  return z
    .object({
      kind: CompetitionKindSchema,
      championId: z.string(),
      playerIds: z.array(PlayerIdSchema).max(100),
      endDate: z.string(),
      channelId: z
        .string()
        .min(1, { error: "Pick a channel." })
        .pipe(DiscordChannelIdSchema),
    })
    .superRefine((value, context) => {
      if (value.kind === "one-champion" && value.championId === "") {
        context.addIssue({
          code: "custom",
          path: ["championId"],
          message: "Pick a champion.",
        });
      }
      const end = z.iso.date().safeParse(value.endDate);
      if (!end.success || end.data < limits.min || end.data > limits.max) {
        context.addIssue({
          code: "custom",
          path: ["endDate"],
          message: "Pick an end date within 90 days.",
        });
      }
    });
}

export type NewCompetitionValue = z.input<
  ReturnType<typeof newCompetitionFormSchema>
>;

function criteriaFor(
  kind: CompetitionKind,
  championId: string,
): CompetitionCriteria {
  switch (kind) {
    case "climb":
      return CompetitionCriteriaSchema.parse({
        type: "MOST_RANK_CLIMB",
        queues: ["solo"],
        aggregation: "MAX",
      });
    case "wins":
      return CompetitionCriteriaSchema.parse({
        type: "MOST_WINS_PLAYER",
        queues: [...RANKED_COMPETITION_QUEUES],
      });
    case "win-rate":
      return CompetitionCriteriaSchema.parse({
        type: "HIGHEST_WIN_RATE",
        queues: [...RANKED_COMPETITION_QUEUES],
        minGames: 10,
      });
    case "one-champion":
      return CompetitionCriteriaSchema.parse({
        type: "MOST_WINS_CHAMPION",
        queues: ["ALL"],
        championId: ChampionIdSchema.parse(Number(championId)),
      });
  }
}

/** "January climb": named after the month it starts in. */
function titleFor(
  kind: CompetitionKind,
  championId: string,
  today: string,
): string {
  const month = new Intl.DateTimeFormat("en-US", {
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${today}T12:00:00Z`));
  switch (kind) {
    case "climb":
      return `${month} climb`;
    case "wins":
      return `${month} wins`;
    case "win-rate":
      return `${month} win rate`;
    case "one-champion":
      return `${month} ${getChampionDisplayNameById(Number(championId))} wins`;
  }
}

/** The rule said the way the page says it, so it isn't shown twice. */
function descriptionFor(kind: CompetitionKind, championId: string): string {
  return kind === "win-rate"
    ? "Best win rate over at least 10 ranked games."
    : howToWin(criteriaFor(kind, championId));
}

export type NewCompetitionContext = {
  today: string;
  timezone: string;
  canInvite: boolean;
  canSchedule: boolean;
};

/**
 * What `competition.create` receives. Nobody picked means everyone Scout
 * tracks, which needs the invite permission; without it the roster starts
 * empty and people join themselves.
 */
export function buildNewCompetition(
  value: NewCompetitionValue,
  context: NewCompetitionContext,
): CompetitionWrite {
  const parsed = newCompetitionFormSchema(context.today).parse(value);
  const playerIds = context.canInvite ? parsed.playerIds : [];
  return {
    channelId: parsed.channelId,
    title: titleFor(parsed.kind, parsed.championId, context.today),
    description: descriptionFor(parsed.kind, parsed.championId),
    visibility:
      context.canInvite && playerIds.length === 0 ? "SERVER_WIDE" : "OPEN",
    maxParticipants: 100,
    gameVariant: "MODERN",
    dates: {
      type: "FIXED_DATES",
      ...fixedDateRangeInTimezone(
        context.today,
        parsed.endDate,
        context.timezone,
      ),
    },
    criteria: criteriaFor(parsed.kind, parsed.championId),
    initialPlayerIds: playerIds,
    analysisTimezone: context.timezone,
    scheduledUpdates: context.canSchedule
      ? {
          enabled: true,
          cronExpression: DEFAULT_V2_COMPETITION_CRON,
          timezone: context.timezone,
        }
      : {
          enabled: false,
          cronExpression: DEFAULT_COMPETITION_CRON,
          timezone: DEFAULT_SCHEDULE_TIMEZONE,
        },
  };
}
