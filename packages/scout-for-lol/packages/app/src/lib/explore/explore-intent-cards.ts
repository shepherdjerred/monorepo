import { z } from "zod";
import {
  CreationIntentKindSchema,
  DiscordGuildIdSchema,
  type CreationIntentKind,
  type CreationIntentOverrides,
  type DiscordChannelId,
  type ExploreTraceEntry,
} from "@scout-for-lol/data";
import {
  DareConfirmationResultSchema,
  DareDraftResultSchema,
} from "@scout-for-lol/data/model/dares/dare-tool-card.ts";
import type { ScoutAnalyticsEvent } from "#src/lib/analytics-events.ts";
import type { CreatedEntity } from "#src/lib/intent-confirmation.ts";

/**
 * Reading confirmation cards out of a turn's persisted trace.
 *
 * The agent never writes domain state; it emits a tool result describing
 * something a human may then confirm. Both families — the Dares dares
 * and the three Explore creations — put that proposal in the same place, so
 * one parse produces one ordered list of cards and the renderer only chooses
 * a body per kind.
 *
 * Deliberately React-free: parsing untrusted persisted JSON and deciding which
 * of five states a card is in are the two things worth testing, and neither
 * needs a renderer.
 */

/**
 * A draft as a saved chat may hold it. Revisions did not always say who the
 * Dare is for. The query hash and the trial run stay behind: they are the
 * agent's, and a card has no use for them.
 */
const DareDraftDataSchema = DareDraftResultSchema.omit({
  queryHash: true,
  preview: true,
}).partial({ originalText: true, sqlIsBinding: true, targetAliases: true });
export type DareDraftCardData = z.infer<typeof DareDraftDataSchema>;
export type DareIntentCardData = z.infer<typeof DareConfirmationResultSchema>;

const DareToolOutputSchema = z.strictObject({
  kind: z.string(),
  message: z.string(),
  data: z.json().nullable(),
});

/**
 * Dares once carried a stake. Those cards are only in saved chats, and are
 * shown as what they were: nothing in them can be started any more.
 */
const StakedDraftSchema = DareDraftDataSchema.extend({
  openingStake: z.number().int().positive(),
});
const StakeActionSchema = DareConfirmationResultSchema.extend({
  action: z.enum(["fund", "contribute"]),
});
export type PastDareCardData =
  | { was: "draft"; dare: z.infer<typeof StakedDraftSchema> }
  | { was: "action"; dare: z.infer<typeof StakeActionSchema> };

/**
 * A prepare tool's proposal. Strict, and `intent` is non-nullable here on
 * purpose: every refusal kind carries `intent: null`, so a refusal simply
 * fails to parse and produces no card rather than an empty one.
 */
const CreationToolOutputSchema = z.strictObject({
  kind: z.literal("creation_confirmation_required"),
  message: z.string(),
  intent: z.strictObject({
    intentId: z.uuid(),
    kind: CreationIntentKindSchema,
    guildId: DiscordGuildIdSchema,
    expiresAt: z.iso.datetime(),
    summary: z.string().min(1),
  }),
});
export type CreationIntentCardData = z.infer<
  typeof CreationToolOutputSchema
>["intent"];

export type IntentCard =
  | { kind: "dare_draft"; data: DareDraftCardData }
  | { kind: "dare_intent"; data: DareIntentCardData }
  | { kind: "dare_past"; data: PastDareCardData }
  | { kind: "creation_intent"; data: CreationIntentCardData };

function draftCard(data: unknown): IntentCard | null {
  const staked = StakedDraftSchema.safeParse(data);
  if (staked.success)
    return { kind: "dare_past", data: { was: "draft", dare: staked.data } };
  const draft = DareDraftDataSchema.safeParse(data);
  return draft.success ? { kind: "dare_draft", data: draft.data } : null;
}

function actionCard(data: unknown): IntentCard | null {
  const intent = DareConfirmationResultSchema.safeParse(data);
  if (intent.success) return { kind: "dare_intent", data: intent.data };
  const stake = StakeActionSchema.safeParse(data);
  return stake.success
    ? { kind: "dare_past", data: { was: "action", dare: stake.data } }
    : null;
}

function dareCard(
  output: z.infer<typeof DareToolOutputSchema>,
): IntentCard | null {
  switch (output.kind) {
    case "created":
    case "revised":
      return draftCard(output.data);
    case "confirmation_required":
      return actionCard(output.data);
    default:
      return null;
  }
}

function cardFromToolOutput(value: unknown): IntentCard | null {
  const dare = DareToolOutputSchema.safeParse(value);
  if (dare.success) return dareCard(dare.data);
  const creation = CreationToolOutputSchema.safeParse(value);
  return creation.success
    ? { kind: "creation_intent", data: creation.data.intent }
    : null;
}

export function intentCardsFromTrace(trace: ExploreTraceEntry[]): IntentCard[] {
  const cards: IntentCard[] = [];
  for (const entry of trace) {
    if (entry.rawOutput?.kind !== "value") continue;
    const card = cardFromToolOutput(entry.rawOutput.value);
    if (card !== null) cards.push(card);
  }
  return cards;
}

/** Stable identity for a card in the rendered list. */
export function intentCardKey(card: IntentCard): string {
  switch (card.kind) {
    case "dare_draft":
      return draftKey(card.data);
    case "dare_past":
      return card.data.was === "draft"
        ? draftKey(card.data.dare)
        : card.data.dare.intentId;
    case "dare_intent":
    case "creation_intent":
      return card.data.intentId;
  }
}

function draftKey(draft: { dareId: number; revision: number }): string {
  return `dare-draft-${draft.dareId.toString()}-${draft.revision.toString()}`;
}

/** The five states one confirmation card can be read in. */
export type ConfirmationCardState =
  | "pending"
  | "confirming"
  | "confirmed"
  | "expired"
  | "failed";

/**
 * Which state a card is in, given what the server has said so far.
 *
 * An answer always wins over the clock: an intent confirmed at 09:59 must not
 * read as expired at 10:00 simply because the card is still on screen.
 */
export function confirmationCardState(input: {
  outcome: { status: "confirmed" | "failed" } | null;
  confirming: boolean;
  expired: boolean;
}): ConfirmationCardState {
  if (input.outcome !== null) {
    return input.outcome.status === "confirmed" ? "confirmed" : "failed";
  }
  if (input.confirming) return "confirming";
  return input.expired ? "expired" : "pending";
}

/** Where a confirmed creation now lives in the dashboard. */
export function createdEntityLink(created: CreatedEntity): {
  href: string;
  label: string;
} {
  const guildPath = `/g/${created.guildId}`;
  switch (created.entity) {
    case "report":
    case "report_update":
      return {
        href: `${guildPath}/reports/${created.entityId.toString()}`,
        label: "Open the report",
      };
    case "competition":
      return {
        href: `${guildPath}/competitions/${created.entityId.toString()}`,
        label: "Open the competition",
      };
    case "subscription":
    case "subscription_update":
      // Subscriptions have no per-row page; the list is where one is managed.
      return {
        href: `${guildPath}/subscriptions`,
        label: "Open subscriptions",
      };
  }
}

type CreationWords = {
  readonly confirm: string;
  readonly confirming: string;
  readonly waiting: string;
  readonly done: string;
};

const CREATED = { waiting: "Not created", done: "Created" };
const UPDATE_WORDS: CreationWords = {
  confirm: "Update it",
  confirming: "Updating…",
  waiting: "Not updated",
  done: "Updated",
};

/** What confirming each kind is called, before, during and after. */
export const CREATION_WORDS: Record<CreationIntentKind, CreationWords> = {
  report: { ...CREATED, confirm: "Create it", confirming: "Creating…" },
  subscription: {
    confirm: "Track them",
    confirming: "Adding…",
    waiting: "Not tracked",
    done: "Tracked",
  },
  competition: {
    confirm: "Start it",
    confirming: "Starting…",
    waiting: "Not started",
    done: "Created",
  },
  report_update: UPDATE_WORDS,
  subscription_update: UPDATE_WORDS,
};

/** Where a prepared creation stands, in the fewest words. */
export function creationStatus(
  kind: CreationIntentKind,
  state: ConfirmationCardState,
): string {
  const words = CREATION_WORDS[kind];
  if (state === "confirmed") return words.done;
  return state === "expired" ? `Expired · ${words.waiting}` : words.waiting;
}

/** What a card is called until its facts arrive. */
export const CREATION_NAME: Record<CreationIntentKind, string> = {
  report: "New report",
  subscription: "New player",
  competition: "New competition",
  report_update: "Report changes",
  subscription_update: "Player feeds",
};

const CREATION_CONFIRMED_EVENT: Record<
  CreationIntentKind,
  ScoutAnalyticsEvent
> = {
  report: "explore_report_created",
  subscription: "explore_subscription_created",
  competition: "explore_competition_created",
  report_update: "explore_report_updated",
  subscription_update: "explore_subscription_updated",
};

/**
 * The event a successful creation reports.
 *
 * Keyed off the entity the server says it created rather than the kind the
 * card was minted for, so the two can never disagree in the funnel.
 */
export function creationConfirmedEvent(
  entity: CreationIntentKind,
): ScoutAnalyticsEvent {
  return CREATION_CONFIRMED_EVENT[entity];
}

export type ExploreScheduleOption = {
  readonly value: string;
  readonly label: string;
};

const EXPLORE_SCHEDULE_PRESETS: readonly ExploreScheduleOption[] = [
  { value: "0 9 * * *", label: "Daily at 9:00 AM" },
  { value: "0 12 * * *", label: "Daily at 12:00 PM" },
  { value: "0 0 * * *", label: "Daily at midnight" },
  { value: "0 9 * * 1", label: "Weekly · Mondays at 9:00 AM" },
  { value: "0 9 * * 0", label: "Weekly · Sundays at 9:00 AM" },
  { value: "0 9 * * 5", label: "Weekly · Fridays at 9:00 AM" },
  { value: "0 18 * * 5", label: "Weekly · Fridays at 6:00 PM" },
  { value: "0 0 * * 1", label: "Weekly · Mondays at midnight" },
  { value: "0 0 * * 0", label: "Weekly · Sundays at midnight" },
  { value: "0 9 1 * *", label: "Monthly · 1st at 9:00 AM" },
  { value: "0 0 1 * *", label: "Monthly · 1st at midnight" },
];

export function scheduleOptionsFor(
  currentCron: string,
): readonly ExploreScheduleOption[] {
  const trimmed = currentCron.trim();
  if (
    trimmed.length === 0 ||
    EXPLORE_SCHEDULE_PRESETS.some((option) => option.value === trimmed)
  ) {
    return EXPLORE_SCHEDULE_PRESETS;
  }
  return [
    { value: trimmed, label: "Custom schedule" },
    ...EXPLORE_SCHEDULE_PRESETS,
  ];
}

export type EditableIntentDefaults = {
  readonly title?: string;
  readonly channelId?: DiscordChannelId;
  readonly cronExpression?: string;
  readonly scheduleTimezone?: string;
  readonly includeAllTrackedPlayers?: boolean;
};

function trimmedStringOverride(
  draftValue: string | undefined,
  initialValue: string | undefined,
): string | undefined {
  const trimmed = draftValue?.trim();
  return trimmed !== undefined && trimmed !== initialValue && trimmed.length > 0
    ? trimmed
    : undefined;
}

export function computeIntentOverrides(
  initial: EditableIntentDefaults | undefined,
  draft: Partial<EditableIntentDefaults>,
): CreationIntentOverrides | undefined {
  if (initial === undefined) return undefined;
  const overrides: CreationIntentOverrides = {};
  const title = trimmedStringOverride(draft.title, initial.title);
  if (title !== undefined) overrides.title = title;
  if (draft.channelId !== undefined && draft.channelId !== initial.channelId) {
    overrides.channelId = draft.channelId;
  }
  const cronExpression = trimmedStringOverride(
    draft.cronExpression,
    initial.cronExpression,
  );
  if (cronExpression !== undefined) overrides.cronExpression = cronExpression;
  const scheduleTimezone = trimmedStringOverride(
    draft.scheduleTimezone,
    initial.scheduleTimezone,
  );
  if (scheduleTimezone !== undefined) {
    overrides.scheduleTimezone = scheduleTimezone;
  }
  if (
    draft.includeAllTrackedPlayers !== undefined &&
    draft.includeAllTrackedPlayers !== initial.includeAllTrackedPlayers
  ) {
    overrides.includeAllTrackedPlayers = draft.includeAllTrackedPlayers;
  }
  return Object.keys(overrides).length === 0 ? undefined : overrides;
}
