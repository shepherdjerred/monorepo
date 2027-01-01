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
import { z } from "zod";

export const TrackerFollowupsSchema = z.strictObject({
  trackerId: TrackerIdSchema,
  cursor: CaseIdSchema.optional(),
});

const pageSize = 20;

export async function trackerFollowups(
  db: PrismaClient,
  { trackerId, cursor }: z.output<typeof TrackerFollowupsSchema>,
) {
  const rows = await db.supportCase.findMany({
    where: {
      trackerId,
      ...(cursor === undefined ? {} : { number: { lt: caseNumber(cursor) } }),
    },
    orderBy: { number: "desc" },
    take: pageSize + 1,
    select: {
      number: true,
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
