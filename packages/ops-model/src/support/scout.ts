import { z } from "zod";
import {
  EnvironmentSchema,
  InboundSchema,
  RevisionSchema,
} from "./contract.ts";
import {
  MAX_SCOUT_SCREENSHOTS,
  ScoutDiscordAttachmentSchema,
} from "./scout-attachments.ts";

export const ScoutRequesterSchema = z.string().regex(/^discord:\d{17,20}$/u);

export const ScoutRequesterScopeSchema = z.object({
  environment: EnvironmentSchema,
  requesterId: ScoutRequesterSchema,
});

export const ScoutConversationSchema = ScoutRequesterScopeSchema.extend({
  before: RevisionSchema.optional(),
});

export const ScoutMarkReadSchema = ScoutRequesterScopeSchema.and(
  z.union([
    z.object({ messageId: z.uuid() }),
    z.object({ sequence: RevisionSchema }),
  ]),
);

export const ScoutEraseSchema = ScoutRequesterScopeSchema.extend({
  confirmation: z.literal("DELETE"),
});

export const ScoutIntakeStatusSchema = z.object({
  environment: EnvironmentSchema,
  channel: z.enum(["scout-web", "scout-discord"]),
});

export const ScoutSourceSchema = z.enum(["WEB", "DISCORD_DM", "DISCORD_MODAL"]);
export const ScoutContextSchema = z.strictObject({
  page: z
    .string()
    .max(300)
    .regex(/^\/app\/[\w./%-]*$/u)
    .optional(),
  matchId: z.string().max(100).optional(),
  serverId: z
    .string()
    .regex(/^\d{17,20}$/u)
    .optional(),
  revision: z.string().max(100).optional(),
});

export const ScoutIntakeSchema = ScoutRequesterScopeSchema.extend({
  requester: z.string().trim().min(1).max(120),
  source: ScoutSourceSchema,
  sourceId: z.string(),
  body: z.string().trim().max(4000),
  context: ScoutContextSchema.default({}),
  rating: z.int().min(1).max(5).optional(),
  attachmentIds: z.array(z.uuid()).max(MAX_SCOUT_SCREENSHOTS).default([]),
  discordAttachments: z
    .array(ScoutDiscordAttachmentSchema)
    .max(MAX_SCOUT_SCREENSHOTS)
    .default([]),
})
  .refine(
    ({ source, sourceId }) =>
      source === "WEB"
        ? z.uuid().safeParse(sourceId).success
        : /^\d{17,20}$/u.test(sourceId),
    { path: ["sourceId"], message: "Invalid Scout submission identifier" },
  )
  .refine(
    ({ body, attachmentIds, discordAttachments }) =>
      body.length + attachmentIds.length + discordAttachments.length > 0,
    { path: ["body"], message: "Send a message or attach a screenshot" },
  )
  .refine(
    ({ source, attachmentIds, discordAttachments }) =>
      (source === "WEB" || attachmentIds.length === 0) &&
      (source === "DISCORD_DM" || discordAttachments.length === 0) &&
      new Set(attachmentIds).size === attachmentIds.length &&
      new Set(discordAttachments.map(({ id }) => id)).size ===
        discordAttachments.length,
    { path: ["attachmentIds"], message: "Invalid Scout screenshot selection" },
  );

type ScoutSource = z.infer<typeof ScoutSourceSchema>;

const eventKinds = {
  WEB: "web",
  DISCORD_DM: "dm",
  DISCORD_MODAL: "modal",
} satisfies Record<ScoutSource, string>;

export function scoutRequesterId(discordId: string): string {
  return ScoutRequesterSchema.parse(`discord:${discordId}`);
}

export function scoutSourceEvent(
  source: ScoutSource,
  requesterId: string,
  sourceId: string,
): string {
  return `${eventKinds[source]}:${ScoutRequesterSchema.parse(requesterId)}:${sourceId}`;
}

export function scoutSourceChannel(source: ScoutSource) {
  return source === "WEB" ? "scout-web" : "scout-discord";
}

export function scoutInbound(input: z.output<typeof ScoutIntakeSchema>) {
  const body = InboundSchema.parse({
    product: "scout",
    environment: input.environment,
    channel: scoutSourceChannel(input.source),
    requesterId: input.requesterId,
    conversationId: input.requesterId,
    requester: input.requester,
    eventId: scoutSourceEvent(input.source, input.requesterId, input.sourceId),
    title: "Scout support conversation",
    body: input.body.length === 0 ? "Screenshot attached." : input.body,
    context:
      input.context.serverId === undefined
        ? {}
        : { server: input.context.serverId },
  });
  return {
    // The private Scout schema allows a verified screenshot as the whole message.
    body: { ...body, body: input.body },
    details: {
      source: input.source,
      context: input.context,
      ...(input.rating === undefined ? {} : { rating: input.rating }),
    },
  };
}
