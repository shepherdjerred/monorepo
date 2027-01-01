import {
  competitionGameVariantToString,
  competitionQueuesToString,
  getChampionDisplayNameById,
  queueDisplayLabels,
  toReadableRegion,
  visibilityToString,
  type CompetitionCriteria,
  type CompetitionVisibility,
} from "@scout-for-lol/data";
import {
  scheduleOptionsFor,
  type EditableIntentDefaults,
} from "#src/lib/explore/explore-intent-cards.ts";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";

export type IntentFacts =
  RouterOutputs["explore"]["creationIntentStatus"]["facts"];

export type FactRow = { readonly label: string; readonly value: string };

/** Names the browser looked up, for the IDs a prepared creation carries. */
export type IntentNames = {
  readonly server: string | undefined;
  readonly channel: (id: string) => string | undefined;
};

type CompetitionFacts = Extract<IntentFacts, { kind: "competition" }>;

function row(label: string, value: string | null | undefined): FactRow[] {
  return value === null || value === undefined || value === ""
    ? []
    : [{ label, value }];
}

function winBy(criteria: CompetitionCriteria): string {
  switch (criteria.type) {
    case "MOST_GAMES_PLAYED":
      return "Most games";
    case "MOST_WINS_PLAYER":
      return "Most wins";
    case "MOST_WINS_CHAMPION":
      return `Most ${getChampionDisplayNameById(criteria.championId)} wins`;
    case "HIGHEST_WIN_RATE":
      return "Highest win rate";
    case "HIGHEST_RANK":
      return criteria.aggregation === "MAX"
        ? "Highest rank"
        : "Highest combined rank";
    case "MOST_RANK_CLIMB":
      return criteria.aggregation === "MAX"
        ? "Most LP gained"
        : "Most combined LP gained";
  }
}

/** Both ranked queues, and nothing else, is what people call "Ranked". */
function isRanked(queues: readonly string[]): boolean {
  return (
    queues.length === 2 && queues.includes("solo") && queues.includes("flex")
  );
}

function gamesOf(criteria: CompetitionCriteria): string {
  const queues = isRanked(criteria.queues)
    ? "Ranked"
    : competitionQueuesToString(criteria.queues);
  return criteria.type === "HIGHEST_WIN_RATE"
    ? `${queues}, at least ${criteria.minGames.toString()}`
    : queues;
}

/** "Jan 1 to Jan 31, 2027": the year once, unless the range crosses it. */
function dateRange(start: string, end: string, timeZone: string): string {
  const full = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone,
  });
  const short = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone,
  });
  const year = new Intl.DateTimeFormat("en-US", { year: "numeric", timeZone });
  const from = new Date(start);
  const to = new Date(end);
  const first = year.format(from) === year.format(to) ? short : full;
  return `${first.format(from)} to ${full.format(to)}`;
}

function windowOf(facts: CompetitionFacts): string {
  return facts.dates.type === "SEASON"
    ? `Season ${facts.dates.seasonId}`
    : dateRange(facts.dates.startDate, facts.dates.endDate, facts.timezone);
}

const NAMES_SHOWN = 5;

function entrants(facts: CompetitionFacts, everyone: boolean): string {
  if (everyone || facts.visibility === "SERVER_WIDE") {
    return `All tracked players, up to ${facts.maxParticipants.toString()}`;
  }
  const { names, missing } = facts.players;
  const more = names.length - NAMES_SHOWN;
  const named = names.slice(0, NAMES_SHOWN).join(", ");
  const parts = [
    ...(names.length === 0
      ? []
      : [more > 0 ? `${named} and ${more.toString()} more` : named]),
    ...(missing === 0 ? [] : [`${missing.toString()} no longer tracked`]),
  ];
  return parts.length === 0 ? "Nobody yet" : parts.join(" · ");
}

/** "Invite only". */
function joining(visibility: CompetitionVisibility): string {
  const text = visibilityToString(visibility);
  return `${text.charAt(0)}${text.slice(1).toLowerCase()}`;
}

export function scheduleText(cron: string, timezone: string): string {
  const preset = scheduleOptionsFor(cron).find(
    (option) => option.value === cron.trim(),
  );
  const when =
    preset === undefined || preset.label === "Custom schedule"
      ? cron
      : preset.label;
  return `${when}, ${timezone.replaceAll("_", " ")}`;
}

function queuesText(
  queues: Extract<IntentFacts, { kind: "subscription" }>["queues"],
): string {
  return queues.length === 0
    ? "All queues"
    : isRanked(queues)
      ? "Ranked"
      : queueDisplayLabels(queues).join(", ");
}

/** A new report runs unless it says otherwise; a change says which way. */
function reportStatus(
  kind: "report" | "report_update",
  isEnabled: boolean | null,
): string | null {
  if (isEnabled === null || (isEnabled && kind === "report")) return null;
  return isEnabled ? "On" : "Off";
}

function competitionRows(
  facts: CompetitionFacts,
  everyone: boolean,
): FactRow[] {
  const { standings } = facts;
  return [
    ...row("Win by", winBy(facts.criteria)),
    ...row("Games", gamesOf(facts.criteria)),
    ...(facts.gameVariant === "MODERN"
      ? []
      : row("Version", competitionGameVariantToString(facts.gameVariant))),
    ...row("When", windowOf(facts)),
    ...row("Who", entrants(facts, everyone)),
    ...row("Joining", joining(facts.visibility)),
    ...row(
      "Standings",
      standings === null
        ? "No scheduled posts"
        : scheduleText(standings.cronExpression, standings.timezone),
    ),
  ];
}

function subscriptionRows(
  facts: Extract<IntentFacts, { kind: "subscription" }>,
): FactRow[] {
  return [
    ...row("Account", facts.riotId),
    ...row("Region", toReadableRegion(facts.region)),
    ...row(
      "Player",
      facts.joinsExistingPlayer === true
        ? `Added to ${facts.alias}`
        : facts.alias,
    ),
    ...row("Games", queuesText(facts.queues)),
  ];
}

function feedRows(
  facts: Extract<IntentFacts, { kind: "subscription_update" }>,
  names: IntentNames,
): FactRow[] {
  const { aliases, fromChannelId, queues } = facts;
  return [
    ...row(
      "Who",
      aliases === "all" ? "All tracked players" : aliases.join(", "),
    ),
    ...row("Games", queues === null ? null : queuesText(queues)),
    ...row(
      "From",
      fromChannelId === null ? null : channelText(names, fromChannelId),
    ),
  ];
}

function kindRows(
  facts: IntentFacts,
  values: EditableIntentDefaults,
  names: IntentNames,
): FactRow[] {
  switch (facts.kind) {
    case "competition":
      return competitionRows(facts, values.includeAllTrackedPlayers ?? false);
    case "report":
    case "report_update":
      return [
        ...reportSchedule(values),
        ...row("Status", reportStatus(facts.kind, facts.isEnabled)),
        ...row("Query", facts.changesQuery ? "Changed" : null),
      ];
    case "subscription":
      return subscriptionRows(facts);
    case "subscription_update":
      return feedRows(facts, names);
  }
}

function reportSchedule(values: EditableIntentDefaults): FactRow[] {
  const { cronExpression, scheduleTimezone } = values;
  if (cronExpression !== undefined && scheduleTimezone !== undefined) {
    return row("Posts", scheduleText(cronExpression, scheduleTimezone));
  }
  return [
    ...row(
      "Posts",
      cronExpression === undefined
        ? null
        : scheduleOptionsFor(cronExpression).find(
            (option) => option.value === cronExpression.trim(),
          )?.label,
    ),
    ...row("Timezone", scheduleTimezone),
  ];
}

function channelText(names: IntentNames, id: string): string | undefined {
  const name = names.channel(id);
  return name === undefined ? undefined : `#${name}`;
}

/** Everything confirming would do, as short facts. */
export function intentFactRows(
  facts: IntentFacts,
  values: EditableIntentDefaults,
  names: IntentNames,
): FactRow[] {
  return [
    ...kindRows(facts, values, names),
    ...row(
      "Channel",
      values.channelId === undefined
        ? undefined
        : channelText(names, values.channelId),
    ),
    ...row("Server", names.server),
    ...row("About", "description" in facts ? facts.description : null),
  ];
}

/**
 * Whether the rows leave out something the reader needs: which server or
 * channel, or which report an update is about. The prepared summary says it.
 */
export function factsNeedSummary(
  facts: IntentFacts,
  values: EditableIntentDefaults,
  names: IntentNames,
): boolean {
  const channelIds = [
    values.channelId,
    facts.kind === "subscription_update" ? facts.fromChannelId : undefined,
  ].filter((id) => id !== undefined && id !== null);
  return (
    facts.kind === "report_update" ||
    names.server === undefined ||
    channelIds.some((id) => names.channel(id) === undefined)
  );
}

/** What the card is called. */
export function intentTitle(
  facts: IntentFacts,
  values: EditableIntentDefaults,
): string {
  switch (facts.kind) {
    case "subscription":
      return facts.alias;
    case "subscription_update":
      return "Player feeds";
    case "report":
    case "report_update":
    case "competition":
      return values.title ?? "Report changes";
  }
}
