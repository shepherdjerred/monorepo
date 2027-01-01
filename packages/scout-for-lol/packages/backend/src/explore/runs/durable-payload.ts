import { DiscordGuildIdSchema } from "@scout-for-lol/domain/identity/discord.ts";
import { z } from "zod";
import {
  CoachGameContextSchema,
  DiscordChannelIdSchema,
} from "@scout-for-lol/data";
import type { ScoutUserId } from "@scout-for-lol/domain/identity/brands.ts";
import { ExplorePoolSchema } from "#src/config/explore-policy-definition.ts";
import type { ExploreRateLimitIdentity } from "#src/explore/rate-limit.ts";
import { ExploreSurfaceSchema } from "#src/explore/surface.ts";

/**
 * The `ScoutInteractiveRun.payload` of a durable `kind: "explore"` run.
 *
 * Shared by the writer (`explore/durable-runs.ts`) and the reader
 * (`temporal/interactive-activities.ts`) so a field cannot be added on one side
 * and silently dropped on the other. It is serialized into the database, which
 * is why every addition has to say what a row written before it means.
 */
export const ExploreDurablePayloadSchema = z.strictObject({
  summary: z.looseObject({ runId: z.uuid() }),
  started: z.strictObject({
    model: z.string().min(1).optional(),
    conversationId: z.uuid(),
    title: z.string(),
    messageId: z.uuid(),
    question: z.string(),
    expectedCurrentLeafId: z.uuid().nullable(),
    previousCurrentLeafId: z.uuid().nullable(),
    createdConversation: z.boolean(),
    createdQuestion: z.boolean(),
  }),
  guildIds: z.array(DiscordGuildIdSchema),
  /**
   * Rows written before this field existed carry no surface. Durable Explore
   * runs were previously enqueued only by the web surface, so `"web"` restores
   * what those rows already meant rather than guessing at it. Voice started
   * using this path only after the field existed.
   */
  surface: ExploreSurfaceSchema.default("web"),
  /** Discord channel metadata for mutation drafts; old and non-Discord rows have none. */
  originChannelId: DiscordChannelIdSchema.nullable().default(null),
  /**
   * The game a Scout Desktop turn carried, as the coach policy projected it:
   * only the sections that may reach the agent. Rows written before this field
   * existed, and turns that carried no context or had every section withheld,
   * carry none.
   */
  coach: z
    .strictObject({ context: CoachGameContextSchema })
    .nullable()
    .default(null),
  /** Optional browser IANA timezone from the web client; old/non-web rows have none. */
  browserTimezone: z.string().min(1).max(100).nullable().default(null),
});

/** A stored run's payload, and who asked on the allowance it was admitted to. */
export function durableExploreRun(run: {
  ownerId: ScoutUserId;
  pool: string;
  payload: string;
}) {
  const identity: ExploreRateLimitIdentity = {
    userId: run.ownerId,
    pool: ExplorePoolSchema.parse(run.pool),
  };
  return {
    ...ExploreDurablePayloadSchema.parse(JSON.parse(run.payload)),
    identity,
  };
}
