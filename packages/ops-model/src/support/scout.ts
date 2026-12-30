import { z } from "zod";
import {
  EnvironmentSchema,
  InboundSchema,
  RevisionSchema,
} from "./contract.ts";

export const ScoutRequesterSchema = z.string().regex(/^discord:\d{17,20}$/u);

const ScoutRequesterScopeSchema = z.object({
  environment: EnvironmentSchema,
  requesterId: ScoutRequesterSchema,
});

export const ScoutConversationSchema = ScoutRequesterScopeSchema.extend({
  before: RevisionSchema.optional(),
});

export const ScoutMarkReadSchema = ScoutRequesterScopeSchema.extend({
  messageId: z.uuid(),
});

export const ScoutIntakeStatusSchema = z.object({
  environment: EnvironmentSchema,
  channel: z.enum(["scout-web", "scout-discord"]),
});

const ScoutSourceSchema = z.enum(["WEB", "DISCORD_DM", "DISCORD_MODAL"]);
const ScoutContextSchema = z.strictObject({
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
  body: z.string().trim().min(1).max(4000),
  context: ScoutContextSchema.default({}),
  rating: z.int().min(1).max(5).optional(),
  attachmentIds: z.array(z.uuid()).max(5).default([]),
  discordAttachments: z
    .array(
      z.object({
        id: z.string().max(120),
        url: z.httpUrl().max(2048),
        name: z.string().max(512),
        size: z.int().positive(),
        contentType: z.string().max(512).optional(),
      }),
    )
    .max(5)
    .default([]),
}).refine(
  ({ source, sourceId }) =>
    source === "WEB"
      ? z.uuid().safeParse(sourceId).success
      : /^\d{17,20}$/u.test(sourceId),
  { path: ["sourceId"], message: "Invalid Scout submission identifier" },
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
    body: input.body,
    context:
      input.context.serverId === undefined
        ? {}
        : { server: input.context.serverId },
  });
  return {
    body,
    details: {
      source: input.source,
      context: input.context,
      ...(input.rating === undefined ? {} : { rating: input.rating }),
    },
  };
}
