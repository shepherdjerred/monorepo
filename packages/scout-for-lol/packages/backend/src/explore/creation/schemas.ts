/**
 * The creation tools' validated input and output shapes.
 *
 * Inputs reuse the same schemas the web forms post (`ReportCreateInputSchema`,
 * `CompetitionWriteSchema`) so a prepared entity and a hand-filled form cannot
 * describe different things. Two fields are deliberately re-declared rather
 * than reused:
 *
 *  - competition `dates` arrive as ISO strings. The web schema coerces a
 *    `Date`, which has no honest JSON Schema rendering for a tool call, so the
 *    tool takes strings and the executor runs them through the web schema.
 *  - subscription `puuid` and `riotId` are NOT tool inputs at all. They are
 *    resolved from Riot at prepare time and frozen into the payload, so the
 *    model cannot author the identity a confirmation will act on.
 *
 * Outputs are bounded on purpose: every one of them is persisted into the
 * conversation trace.
 */

import { z } from "zod";
import {
  CompetitionWriteSchema,
  CreationIntentKindSchema,
  DiscordAccountIdSchema,
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
  PlayerAliasSchema,
  QueueTypeSchema,
  RegionSchema,
  ReportCreateInputSchema,
  ReportIdSchema,
  ReportUpdateInputSchema,
  RiotIdPartsSchema,
  SeasonIdSchema,
} from "@scout-for-lol/data";

/** A guild picker never needs more rows than a person will read. */
export const CREATION_MAX_TARGETS = 25;
/** Matches the dashboard channel picker's practical ceiling. */
export const CREATION_MAX_CHANNELS = 100;
/** The confirmation card's one-line recap, persisted into the trace. */
export const CREATION_MAX_SUMMARY_LENGTH = 400;

const MessageSchema = z.string().min(1).max(1000);

const CreationChannelSchema = z.strictObject({
  id: DiscordChannelIdSchema,
  name: z.string(),
});

/** What one entity kind looks like in one guild: may they, and is there room. */
const CreationTargetEntitySchema = z.strictObject({
  /** RBAC now: they hold the `<entity>:create` permission in this guild. */
  permitted: z.boolean(),
  /**
   * A limit preview. Advisory only — the authoritative check runs again inside
   * the confirm transaction, where it sees the same snapshot as the insert.
   */
  atLimit: z.boolean(),
  limitMessage: z.string().max(500).nullable(),
});

const CreationTargetSchema = z.strictObject({
  guildId: DiscordGuildIdSchema,
  name: z.string(),
  report: CreationTargetEntitySchema,
  subscription: CreationTargetEntitySchema,
  competition: CreationTargetEntitySchema,
  /**
   * Inlined only when exactly one guild is eligible. The binding budget is
   * `EXPLORE_MAX_STEPS`, not the tool-call ceiling, so saving the
   * `list_guild_channels` round trip in the common case is worth the bytes.
   */
  channels: z
    .array(CreationChannelSchema)
    .max(CREATION_MAX_CHANNELS)
    .nullable(),
});

export const CreationTargetsResultSchema = z.strictObject({
  kind: z.enum(["targets", "verification_unavailable"]),
  message: MessageSchema,
  targets: z.array(CreationTargetSchema).max(CREATION_MAX_TARGETS),
});
export type CreationTargetsResult = z.infer<typeof CreationTargetsResultSchema>;

export const CreationChannelsResultSchema = z.strictObject({
  kind: z.enum(["channels", "forbidden_target", "verification_unavailable"]),
  message: MessageSchema,
  channels: z.array(CreationChannelSchema).max(CREATION_MAX_CHANNELS),
});
export type CreationChannelsResult = z.infer<
  typeof CreationChannelsResultSchema
>;

/**
 * The three prepare tools share one result shape.
 *
 * `creation_confirmation_required` is the only kind that carries an intent, and
 * no kind means anything was created — a tool here can mint a proposal and
 * nothing else.
 */
export const CreationPrepareResultSchema = z.strictObject({
  kind: z.enum([
    "creation_confirmation_required",
    "invalid",
    "limit_reached",
    "forbidden_target",
    "verification_unavailable",
  ]),
  message: MessageSchema,
  intent: z
    .strictObject({
      intentId: z.uuid(),
      kind: CreationIntentKindSchema,
      guildId: DiscordGuildIdSchema,
      expiresAt: z.iso.datetime(),
      summary: z.string().min(1).max(CREATION_MAX_SUMMARY_LENGTH),
    })
    .nullable(),
});
export type CreationPrepareResult = z.infer<typeof CreationPrepareResultSchema>;

/**
 * Every creation tool result carries a `kind`. The trace reads only that, so
 * one loose shape covers all three result schemas without restating their
 * enums.
 */
export const CreationToolKindSchema = z.looseObject({ kind: z.string() });

export const ListCreationTargetsToolInputSchema = z.strictObject({});

export const ListGuildChannelsToolInputSchema = z.strictObject({
  guildId: DiscordGuildIdSchema,
});

export const PrepareReportToolInputSchema = z.strictObject({
  guildId: DiscordGuildIdSchema,
  ...ReportCreateInputSchema.shape,
});

/**
 * An edit to an existing report. `reportId` is Scout's numeric report id —
 * the model learns it from `get_server_setup`, never from a user-typed name.
 * Every other field is optional; at least one must be set, which the
 * executor checks so an empty edit is a typed refusal rather than a throw.
 * A display-column change is a `queryText` rewrite carrying the new SELECT /
 * RENDER, exactly as `prepare_report_creation` would author it.
 */
export const PrepareReportUpdateToolInputSchema = z.strictObject({
  guildId: DiscordGuildIdSchema,
  reportId: ReportIdSchema,
  ...ReportUpdateInputSchema.shape,
});

/**
 * Subscription filters are omitted deliberately: the filter spec is a
 * dashboard concern with its own editor, and a model-authored queue allow-list
 * would silently narrow which matches a server hears about. A prepared
 * subscription notifies on everything, exactly as the add form's default does,
 * and filters are set afterwards in the dashboard.
 */
/**
 * Who a tracked player is on Discord, in the words a person uses.
 *
 * Never a bare snowflake: a schema field typed as a 17–20 digit string is what
 * made the model ask people for their "numeric Discord user ID" in prod. Scout
 * resolves a username itself, and the asker needs no lookup at all.
 */
export const DiscordMemberReferenceSchema = z.union([
  z
    .strictObject({ asker: z.literal(true) })
    .describe(
      "Only when the player being tracked IS the person asking ('track me'). Never for anyone else.",
    ),
  z
    .strictObject({
      username: z
        .string()
        .trim()
        .min(1)
        .max(100)
        .describe("Their Discord username or server nickname, without the @."),
    })
    .describe("Another member, named the way the user named them."),
  z
    .strictObject({
      id: DiscordAccountIdSchema.describe(
        "A Discord user id the user already gave. Never ask for one.",
      ),
    })
    .describe("A member by id, only when the user supplied it unprompted."),
]);
export type DiscordMemberReference = z.infer<
  typeof DiscordMemberReferenceSchema
>;

export const PrepareSubscriptionToolInputSchema = z.strictObject({
  guildId: DiscordGuildIdSchema,
  channelId: DiscordChannelIdSchema,
  region: RegionSchema,
  riotId: RiotIdPartsSchema,
  alias: PlayerAliasSchema,
  discordMember: DiscordMemberReferenceSchema.nullable()
    .optional()
    .describe(
      "null unless the user said who this player is on Discord. Links the tracked player to that member so match posts can mention them. Never invent one, never guess from the Riot ID, and never ask for it.",
    ),
  joinExistingPlayer: z
    .boolean()
    .default(false)
    .describe(
      "true only when the user said this account belongs to a player the server already tracks under this alias (a second account). Otherwise a taken alias is refused, so two people are never merged under one name.",
    ),
});

export const PrepareSubscriptionUpdateToolInputSchema = z.strictObject({
  guildId: DiscordGuildIdSchema,
  aliases: z
    .union([z.literal("all"), z.array(PlayerAliasSchema).min(1).max(50)])
    .optional()
    .describe(
      'Tracked player aliases to update, or "all" for every matching feed in the server (or in fromChannelId). Defaults to "all" when fromChannelId is set.',
    ),
  fromChannelId: DiscordChannelIdSchema.optional().describe(
    "Source channel to move feeds from or scope filter updates to.",
  ),
  toChannelId: DiscordChannelIdSchema.optional().describe(
    "Destination channel to move matching feeds into.",
  ),
  excludeAram: z
    .boolean()
    .optional()
    .describe(
      "Set true to exclude ARAM queues (ARAM, ARAM Clash, ARAM Mayhem) from matching feeds; set false to clear queue filters.",
    ),
  queues: z
    .array(QueueTypeSchema)
    .min(1)
    .nullable()
    .optional()
    .describe(
      "Explicit queue allow-list for matching feeds, or null to clear queue filters (notify on all queues). Do not combine with excludeAram.",
    ),
});

const CompetitionDatesToolInputSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("FIXED_DATES"),
    startDate: z.iso.datetime(),
    endDate: z.iso.datetime(),
  }),
  z.strictObject({ type: z.literal("SEASON"), seasonId: SeasonIdSchema }),
]);

export const PrepareCompetitionToolInputSchema = z.strictObject({
  ...CompetitionWriteSchema.shape,
  guildId: DiscordGuildIdSchema,
  dates: CompetitionDatesToolInputSchema,
  includeAllTrackedPlayers: z
    .boolean()
    .default(true)
    .describe(
      "When true (default), enrolls all currently tracked players in the server inside the creation transaction (up to maxParticipants). Set false to start with an empty roster.",
    ),
});
