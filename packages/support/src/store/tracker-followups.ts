import type { PrismaClient } from "#prisma/client.ts";
import {
  CaseIdSchema,
  ChannelSchema,
  DeliveryStateSchema,
  EnvironmentSchema,
  ProductSchema,
  StateSchema,
  TrackerIdSchema,
  caseId,
  caseNumber,
} from "@shepherdjerred/ops-model/support/contract.ts";
import {
  needsTrackerReview,
  type TrackerLifecycleReader,
} from "@shepherdjerred/ops-model/support/tracker-lifecycle.ts";
import { z } from "zod";

export const TrackerFollowupsSchema = z.strictObject({
  trackerId: TrackerIdSchema,
  cursor: CaseIdSchema.optional(),
});
type FollowupCursor = Pick<z.output<typeof TrackerFollowupsSchema>, "cursor">;

const pageSize = 20;

export async function trackerFollowups(
  db: PrismaClient,
  input: z.output<typeof TrackerFollowupsSchema> | FollowupCursor,
) {
  const { cursor } = input;
  const rows = await db.supportCase.findMany({
    where: {
      ...("trackerId" in input
        ? { trackerId: input.trackerId }
        : { trackerId: { not: null }, state: { not: "resolved" } }),
      ...(cursor === undefined ? {} : { number: { lt: caseNumber(cursor) } }),
    },
    orderBy: { number: "desc" },
    take: pageSize + 1,
    select: {
      number: true,
      trackerId: true,
      product: true,
      environment: true,
      channel: true,
      state: true,
      dueAt: true,
      deliveryProblem: true,
      messages: {
        where: { kind: "reply" },
        orderBy: { sequence: "desc" },
        take: 1,
        select: { createdAt: true, delivery: { select: { state: true } } },
      },
    },
  });
  const items = rows.slice(0, pageSize).map(({ messages, ...row }) => {
    const reply = messages[0];
    return {
      id: caseId(row.number),
      trackerId: TrackerIdSchema.parse(row.trackerId),
      product: ProductSchema.parse(row.product),
      environment: EnvironmentSchema.parse(row.environment),
      channel: ChannelSchema.parse(row.channel),
      state: StateSchema.parse(row.state),
      dueAt: row.dueAt?.toISOString() ?? null,
      deliveryProblem: row.deliveryProblem,
      lastReply:
        reply === undefined
          ? null
          : {
              createdAt: reply.createdAt.toISOString(),
              delivery:
                reply.delivery === null
                  ? null
                  : DeliveryStateSchema.parse(reply.delivery.state),
            },
    };
  });
  return {
    items,
    nextCursor: rows.length > pageSize ? (items.at(-1)?.id ?? null) : null,
  };
}

export async function trackerFollowupQueue(
  db: PrismaClient,
  input: FollowupCursor,
  reader: TrackerLifecycleReader | undefined,
) {
  const page = await trackerFollowups(db, input);
  if (reader === undefined) {
    return {
      items: [],
      nextCursor: page.nextCursor,
      unavailable: page.items.length,
    };
  }
  const trackerIds = [...new Set(page.items.map(({ trackerId }) => trackerId))];
  const statuses = await Promise.allSettled(
    trackerIds.map(async (id) => [id, await reader(id)] as const),
  );
  const statusById = new Map(
    statuses.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    ),
  );
  let unavailable = 0;
  const items = page.items.flatMap((item) => {
    const terminal = statusById.get(item.trackerId);
    if (terminal === undefined || terminal === null) {
      unavailable++;
      return [];
    }
    return terminal.kind !== "other" &&
      needsTrackerReview(terminal, item.lastReply)
      ? [{ ...item, terminal }]
      : [];
  });
  return { items, nextCursor: page.nextCursor, unavailable };
}
