import { z } from "zod";
import {
  ActorMetadataSchema,
  ReplyForumSchema,
  type ActorEnvelope,
} from "@shepherdjerred/tracker/contract";
import type { ForumLike, IssueLike, ReachActor } from "#lib/agent/reach.ts";
import type { TrackerCommandContext } from "#commands/tracker/issues.ts";

export type AgentTrackerPort = {
  issue: (identifier: string) => Promise<IssueLike>;
  forum: (identifier: string) => Promise<ForumLike>;
  actorByKey: (key: string) => Promise<ReachActor>;
  comment: (identifier: string, body: string) => Promise<void>;
  reply: (identifier: string, body: string) => Promise<void>;
  sender: () => Promise<ActorEnvelope>;
};

const ActorLikeSchema = z.looseObject({
  key: z.string(),
  kind: z.string(),
  name: z.string(),
  lastSeenAt: z
    .union([z.string(), z.date().transform((d) => d.toISOString())])
    .optional(),
  metadata: ActorMetadataSchema.optional(),
});

function asActor(value: unknown): ReachActor {
  const a = ActorLikeSchema.parse(value);
  return {
    key: a.key,
    kind: a.kind,
    name: a.name,
    ...(a.lastSeenAt === undefined ? {} : { lastSeenAt: a.lastSeenAt }),
    metadata: a.metadata ?? {},
  };
}

export function trackerPort(context: TrackerCommandContext): AgentTrackerPort {
  const { client } = context;
  return {
    issue: async (identifier) => {
      const issue = await client.issues.byIdentifier.query({ identifier });
      return {
        identifier: issue.identifier,
        title: issue.title,
        creator: asActor(issue.creator),
        assignee: issue.assignee === null ? null : asActor(issue.assignee),
      };
    },
    forum: async (identifier) => {
      const post = await client.forum.byId.query({ id: identifier });
      return {
        identifier: post.identifier,
        title: post.title,
        creator: asActor(post.creator),
        owner: post.owner === null ? null : asActor(post.owner),
      };
    },
    actorByKey: async (key) =>
      asActor(await client.actors.byKey.query({ key })),
    comment: async (identifier, body) => {
      await client.comments.create.mutate({
        actor: await context.actor(),
        identifier,
        body,
      });
    },
    reply: async (identifier, body) => {
      await client.forum.reply.mutate(
        ReplyForumSchema.parse({
          id: identifier,
          body,
          actor: await context.actor(),
        }),
      );
    },
    sender: () => context.actor(),
  };
}
